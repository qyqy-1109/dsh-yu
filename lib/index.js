/**
 * dsh-memory-loom —— host 半边。
 *
 * 职责（唯一）：把「跨会话记忆」这件事的读写口径固定下来，并把它暴露成
 * 模型可调用的工具 + 每轮自动注入的运行时上下文 + 面板可读取的 HTTP 快照。
 *
 * 分工边界：
 * - 存储与治理在 `store.js`（纯逻辑，可离线单测）；
 * - 健康灯在 `health.js`（纯函数）；
 * - 这里只做接线：工具、system prompt、pre-step 注入、HTTP 路由、清理。
 *
 * 零第三方依赖：工具定义走 `ctx.tools.register()` 接受的原生 JSON Schema 子集，
 * 不 import `@deepseek-ai/dsh-tools`，插件因此可以在完全离线的机器上安装。
 *
 * @module dsh-memory-loom
 */

import { homedir } from 'node:os';
import { basename, join, dirname } from 'node:path';
import { appendFile, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { MemoryStore, DEFAULTS, PROFILES, KINDS, TUNABLE, TUNABLE_TEXT, renderSelfForContract } from './store.js';
import { analyzeGrowth, internalizationSignal, rootCauseGroups } from './growth.js';
import { isUsed } from './usage.js';
import { computeHealth } from './health.js';
import { createSummarizer } from './llm-summary.js';
import { createAblator } from './ablate.js';
import { classifyExplicit, classifyDecision, looksLikeChange, isoDay } from './text.js';
import { appendNote, closeLoop, defaultPrivateDir, listNotes, openLoop, readNote, recentNotes, statusLoop, wake } from './private.js';

/**
 * 宿主侧版本号（随 API 一起返回给面板）。
 *
 * 为什么需要：前端刷新只换 client bundle，插件的**路由**要重启 DSH 才生效 ——
 * 版本不一致时按钮点下去就是一个裸的 HTTP 404，用户只会以为插件坏了。
 * 有了这个字段，面板能直接说清「宿主还是旧版本，重启 DSH」。
 */
const SERVER_VERSION = (() => {
  try {
    return createRequire(import.meta.url)('../package.json').version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

/** Cordis 插件名（loader 诊断用）。 */
export const name = 'memory-loom';

/**
 * 连续多轮没有写入时的提醒节奏。
 * 教训：一次长设计会话里改了十几版，却没有人调用 memory_write，
 * 整段决策都没落库 —— 光靠"模型会自觉"不可靠。
 */
const NUDGE_AFTER_TURNS = 6;
const NUDGE_EVERY = 4;
export function shouldNudge(turns) {
  return turns >= NUDGE_AFTER_TURNS && (turns - NUDGE_AFTER_TURNS) % NUDGE_EVERY === 0;
}

const DIAG_MAX_BYTES = 512 * 1024;
const DIAG_KEEP_BYTES = 256 * 1024;

/**
 * 追加一行前端诊断日志，超过 512KB 时截留末尾 256KB（按换行符对齐防截断半个多字节字符）原子覆写。
 * 守住「没有上限的东西会自己长大」。
 */
export async function appendDiagLine(file, line, maxBytes = DIAG_MAX_BYTES, keepBytes = DIAG_KEEP_BYTES) {
  await mkdir(dirname(file), { recursive: true });
  const lineBuf = Buffer.from(line, 'utf8');
  try {
    const info = await stat(file);
    if (info.size + lineBuf.length > maxBytes) {
      const buf = await readFile(file);
      const budget = Math.max(0, Math.min(keepBytes, maxBytes - lineBuf.length));
      const sliced = buf.subarray(Math.max(0, buf.length - budget));
      const nl = sliced.indexOf(0x0a);
      const tail = nl >= 0 && nl + 1 < sliced.length ? sliced.subarray(nl + 1) : (budget === 0 ? Buffer.alloc(0) : sliced);
      const tmp = `${file}.${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.tmp`;
      try {
        await writeFile(tmp, Buffer.concat([tail, lineBuf]));
        await rename(tmp, file);
        return;
      } catch (err) {
        await unlink(tmp).catch(() => {});
        throw err;
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      // 截断异常不阻断诊断落盘，退回普通追加
    }
  }
  await appendFile(file, lineBuf);
}

/** 必需 service：工具注册表与 system prompt 注册表。 */
export const inject = ['tools', 'systemPrompt'];

/** 注入块在 prompt 里的节名。 */
const INJECT_SECTION = 'memory-loom';

/**
 * 注入消息的 `source.kind`。
 *
 * 会话格式 v4 起不再接受 V3 的 `{ kind: 'plugin', plugin: <包名> }` 包装：每条消息的
 * source 必须带「生产者自有」的 kind，否则写日志时直接抛
 * `format v4 message requires a producer-owned source kind`（整个会话都存不下去）。
 * 第三方插件的生产者 kind 约定是 `plugin:<包名>`，与 v3→v4 迁移器
 * `producerKind()` 对未知插件的兜底规则一致。
 */
export const SOURCE_KIND = 'plugin:dsh-memory-loom';

/** 判断一条消息是不是插件注入的上下文（不是用户原话）。 */
function isInjectedContext(message) {
  const source = message?.source;
  if (source === null || typeof source !== 'object') return false;
  if (source.kind === SOURCE_KIND) return true;
  // 兼容旧形状：V3 的通用插件包装（v4 下写不进日志，但内存/旧日志回放里还会出现）。
  return source.kind === 'plugin';
}

/** 插件声明的默认值（没有 Config schema，config 直接按字段覆盖）。 */
export const pluginDefaults = {
  ...DEFAULTS,
  /** 是否每轮自动注入召回上下文。 */
  injectRecall: true,
  /** 是否从用户原话里抓「记住…」这类显式记忆请求。 */
  autoCapture: true,
  /** 是否用模型重写摘要（关闭则一直用抽取式） */
  useLlmSummary: true,
  /** 归纳用的模型路由；两者都留空则从 listProviders/listModels 发现 */
  summaryProvider: '',
  summaryModel: '',
  /** 单次归纳超时（毫秒）与输出上限（思考模型 reasoning 与正文共享预算，800 起步避免首轮必截断） */
  summaryTimeoutMs: 12_000,
  summaryMaxTokens: 800,
  /** 待归纳队列长度上限：满了丢最老的，不能无限堆 */
  summaryQueueLimit: 8,
  /** 散场后切新会话时是否允许一次独处回味（只写 private，不进正式记忆库，24h 冷却） */
  offStageReflection: true,
  offStageMinTurns: 6,
  offStageCooldownMs: 86_400_000,
  /** storePath 留空时落在这里：$DSH_HOME/memory-loom/store.json */
  storePath: '',
};

/** 解析 store 路径：显式配置优先，否则 $DSH_HOME/memory-loom/store.json。 */
export function resolveStorePath(config) {
  if (typeof config?.storePath === 'string' && config.storePath.trim().length > 0) return config.storePath.trim();
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  return join(home, 'memory-loom', 'store.json');
}

/** 把 config 收成一份完整配置（缺字段回落到默认值；DSH 生产默认 companion 护小鱼，无头桥默认 workspace，显式 profile 优先）。 */
function resolveConfig(config) {
  const explicitProfile = typeof config?.profile === 'string' ? config.profile : undefined;
  const inferredProfile =
    explicitProfile ??
    (typeof config?.storePath !== 'string' || config.storePath.trim().length === 0 ? 'companion' : 'default');
  const preset = Object.hasOwn(PROFILES, inferredProfile) ? PROFILES[inferredProfile] : {};
  const merged = { ...pluginDefaults, ...preset, ...(config ?? {}), profile: inferredProfile };
  merged.storePath = resolveStorePath(merged);
  return merged;
}

/**
 * 宿主每轮追加的运行时样板（工作目录、文件策略、时间戳…）。
 *
 * 它**不是**用户说的话，但它不是插件注入（`isInjectedContext` 挡不住），会跟用户消息
 * 一起进 `decision.messages`。原样拿去检索的后果是每次召回都被「记忆 / 文件 / 路径 /
 * 当前 / 目录」这些样板词带偏 —— 实测 recall.last.query 里整段 runtime context 都在。
 */
const HOST_BOILERPLATE_LINES = [
  /^current runtime context/i,
  /^current working directory:/i,
  /^current dsh file policy:/i,
  /^approval prompts are disabled/i,
  /^current deepseek harness/i,
  /^browser time zone for this request:/i,
  /^time sampled while preparing/i,
  /^elapsed since the preceding model-visible message:/i,
  /^以下是跨会话记忆，自动注入，仅供参考：/,
  /^现在是 \d{4}-\d{2}-\d{2}/,
  /^【(?:写入提醒|人格内省提醒)】/,
  /^-\s*(与用户当前说法冲突时|不要向用户汇报|标注「弱相关」的条目|距上次对话：|本轮自动捕获：|刚才那句)/,
];

/** 在剥离宿主样板前提取当前工作区目录基名（供 IDE 工作区硬隔离使用，DSH 无 cwd 时返回 null）。 */
export function extractWorkspaceScope(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message === null || typeof message !== 'object' || isInjectedContext(message)) continue;
    const content = Array.isArray(message.content) ? message.content : [];
    const raw = content
      .filter((part) => part !== null && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n');
    const match = /^current working directory:\s*(.+)$/im.exec(raw);
    if (match && match[1]) {
      const cleaned = match[1].trim().replace(/[\\/]+$/, '');
      const base = basename(cleaned).toLowerCase();
      if (base.length >= 2) return base;
    }
  }
  return null;
}

/**
 * 去掉宿主样板与（万一回灌进来的）上一轮记忆块，只留用户真正说的话。
 * 全被剥干净时返回空串 —— 空查询比"用样板词去检索"诚实。
 *
 * @param {string} text
 * @returns {string}
 */
export function stripHostBoilerplate(text) {
  const raw = String(text ?? '');
  if (raw.length === 0) return '';
  const withoutBlock = raw.replace(/<memory-loom>[\s\S]*?<\/memory-loom>/g, '\n');
  return withoutBlock
    .split(/\r?\n/)
    .filter((line) => !HOST_BOILERPLATE_LINES.some((pattern) => pattern.test(line.trim())))
    .join('\n')
    .trim();
}

/** 从一轮的待发送消息里取用户原话（跳过插件自己注入的上下文与宿主运行时样板）。 */
export function extractUserText(messages) {
  if (!Array.isArray(messages)) return '';
  const parts = [];
  for (const message of messages) {
    if (message === null || typeof message !== 'object') continue;
    if (message.role !== 'user') continue;
    if (isInjectedContext(message)) continue;
    const content = Array.isArray(message.content) ? message.content : [];
    for (const part of content) {
      if (part !== null && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
    }
  }
  return stripHostBoilerplate(parts.join('\n'));
}

/** 超长片段取首尾各半，避免把对话结尾的真情流露或收口表态一刀砍掉。 */
function clipHeadTail(text, maxChars) {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  if (chars.length <= maxChars) return chars.join('');
  const head = Math.floor(maxChars * 0.55);
  const tail = Math.max(20, maxChars - head - 1);
  return `${chars.slice(0, head).join('')}…${chars.slice(-tail).join('')}`;
}

/** 取消息链里最近一轮模型自己的文本发言摘要，供散场独处回味保持「主体在场」。 */
export function extractLastAssistantText(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message === null || typeof message !== 'object' || message.role !== 'assistant') continue;
    const raw =
      typeof message.content === 'string'
        ? message.content
        : (Array.isArray(message.content) ? message.content : [])
            .filter((part) => part !== null && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
            .map((part) => part.text)
            .join(' ');
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (clean.length > 0) return clipHeadTail(clean, 280);
  }
  return '';
}

/** 指代 / 承接式的开头：这种消息离开上文根本没法召回。 */
const ANAPHORA_HINTS = /^(那|这|它|上面|刚才|前面|继续|接着|然后|再|还|所以|因此|就按|按刚才)/;
/** 独立情绪/寒暄/生活切换短句：用户突然叹气或打招呼时，不硬拼上一轮的技术尾巴。 */
const TOPIC_SHIFT_SHORT_HINTS = /^(?:早安|晚安|午安|嗨|哈喽|你好|好累|累死|好烦|太累|睡不着|开心|难过|郁闷|休息一下|去吃饭|喝一杯|谢谢|辛苦)/;

/**
 * 这条消息要不要借上一条用户消息来召回。
 *
 * 判据故意保守：只有「短于一句话」或「开头就是指代」才借，
 * 且独立情绪/寒暄短句主动切走话题时不硬拼上文尾巴。
 *
 * @param {string} text
 * @returns {boolean}
 */
export function needsRecallContext(text) {
  const raw = String(text ?? '').trim();
  if (raw.length === 0) return false;
  if (ANAPHORA_HINTS.test(raw)) return true;
  if ([...raw].length <= 12) return !TOPIC_SHIFT_SHORT_HINTS.test(raw);
  return false;
}

/**
 * 拼召回查询：短句/指代句带上上一条用户消息的尾巴。
 *
 * @param {string} text 当前消息
 * @param {string} previous 上一条用户消息
 * @returns {string}
 */
export function composeRecallQuery(text, previous) {
  const current = String(text ?? '').trim();
  const prev = String(previous ?? '').trim();
  if (current.length === 0 || prev.length === 0) return current;
  if (!needsRecallContext(current)) return current;
  // 取尾巴：真正被追问的东西通常就在上一句的末尾
  return `${current}\n${[...prev].slice(-120).join('')}`;
}

/** 构造一条插件注入的 user 消息（形状与 `createUserMessage` 一致，避免引入运行时依赖）。 */
function memoryMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    // v4 要求生产者自有的 kind：用 `plugin:<包名>`，不再带 V3 的 `plugin` 字段。
    source: {
      kind: SOURCE_KIND,
      form: 'snapshot',
      sections: [{ name: INJECT_SECTION, text }],
    },
  };
}

/** 把召回快照渲染成注入文本。 */
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/**
 * 「今天几号」这一行。
 *
 * 注入块里有「记于 N 天前」，却没有基准日 —— 模型遇到「三天前说的那个」只能猜。
 * 这一行就是那个基准，成本一行，收益是时间类问题不再瞎推。
 *
 * @param {number} [now]
 * @returns {string}
 */
/** 本地时段体感词：让模型知道现在是深夜、清晨还是下午，而不只是一串日期数字。 */
export function timeOfDayLabel(date) {
  const hour = date.getHours();
  if (hour < 5) return '凌晨';
  if (hour < 8) return '清晨';
  if (hour < 12) return '上午';
  if (hour < 14) return '中午';
  if (hour < 18) return '下午';
  if (hour < 20) return '傍晚';
  if (hour < 23) return '晚上';
  return '深夜';
}

export function todayLine(now = Date.now()) {
  const date = new Date(now);
  const pad = (value) => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `现在是 ${day}（${WEEKDAYS[date.getDay()]}${timeOfDayLabel(date)}）`;
}

/**
 * 别后时距：距上一轮交互过了多久（少于 10 分钟视为连贯交谈，不啰嗦）。
 */
export function describeElapsedGap(elapsedMs) {
  const ms = Number(elapsedMs) || 0;
  if (ms < 600_000) return '';
  if (ms < 3_600_000) return `约 ${Math.max(10, Math.round(ms / 60_000))} 分钟`;
  if (ms < 86_400_000) return `约 ${Math.max(1, Math.floor(ms / 3_600_000))} 小时`;
  const days = Math.max(1, Math.floor(ms / 86_400_000));
  if (days >= 365) return `约 ${Math.max(1, Math.round(days / 365))} 年`;
  if (days >= 60) return `约 ${Math.min(11, Math.max(2, Math.round(days / 30)))} 个月`;
  if (days >= 14) return `约 ${Math.max(2, Math.round(days / 7))} 周`;
  return `约 ${days} 天`;
}

export function renderInjection(snapshot, now = Date.now(), extra = {}) {
  const gap = describeElapsedGap(extra?.elapsedMs);
  const sessionGap = describeElapsedGap(extra?.sessionGapMs);
  let anchor = todayLine(now);
  if (gap.length > 0) {
    const longGapHint = (Number(extra?.elapsedMs) || 0) >= 7 * 86_400_000 ? '（隔了一阵没聊，旧状态拿不准时顺嘴确认一下）' : '';
    anchor = `${todayLine(now)}｜距上次对话：${gap}${longGapHint}`;
  } else if (sessionGap.length > 0) {
    anchor = `${todayLine(now)}｜回到这条隔了${sessionGap}没续的对话`;
  }
  const head = ['<memory-loom>', anchor];
  const blocks = Array.isArray(snapshot?.blocks) ? snapshot.blocks : [];
  const body = blocks.map((block) => `${block.title}\n${block.text}`);
  const tail = [];
  if (typeof extra?.capturedNote === 'string' && extra.capturedNote.trim().length > 0) {
    tail.push(`（${extra.capturedNote.trim()}）`);
  }
  if (Array.isArray(extra?.opsNotes)) {
    for (const note of extra.opsNotes) {
      const clean = String(note ?? '').trim();
      if (clean.length > 0) tail.push(clean);
    }
  }
  const parts = [...head];
  if (body.length > 0) parts.push('', ...body);
  if (tail.length > 0) parts.push('', ...tail);
  parts.push('</memory-loom>');
  return parts.join('\n');
}

export const REFLECTION_SYSTEM = [
  '刚刚结束了一段较长的对话，现在没有人在问你问题。',
  '回想一下刚才这几轮交流：有没有哪一个瞬间、一句没说完的观察、或者你自己意识到的一个小偏差，不值得写进正式记忆库，但你想留在自己的私人笔记里？',
  '硬规矩：',
  '- 如果真的没什么特别的，直接只输出 NONE 四个字母（沉默比凑数诚实得多）；',
  '- 如果有想留下的，用第一人称写一两句简短的话（不超过 100 字），不加标题、不加日期、不写待办清单，也不要总结对话。',
].join('\n');

/** 剥除部分兼容网关混进 text-delta 的 <think>…</think> 思考块；若 <think> 未闭合说明被截断，返回空串交由重试处理。 */
function stripThinkBlocks(raw) {
  let s = String(raw ?? '');
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '');
  if (/<think>/i.test(s)) return '';
  return s.trim();
}

/**
 * 散场后的独处回味：在一段深聊切走之后异步跑一次，只允许保持沉默（NONE）或写一句进私人目录（private），
 * 绝不写入正式记忆库（store.json），保证常驻预算与事实库零污染。
 *
 * 踩过的坑：deepseek-flash 等推理模型的 reasoning 与正文共用 `maxTokens`（220 会被思考阶段吃光，
 * 正文返回空串，早先还被误判成"主动选择沉默"并白扣 24h 冷却）。这里对齐 `llm-summary.js`：
 * 默认给足 900 token，空正文或思考截断时自动翻倍预算重试一次，仍无有效输出返回 `ok: false` 不吞冷却。
 */
export async function runOffStageReflection(options = {}) {
  const {
    llmService,
    route,
    prompts = [],
    exchanges = [],
    personaText = '',
    privateDir,
    timeoutMs = 16_000,
    maxTokens = 900,
  } = options;
  if (!llmService || typeof llmService.stream !== 'function' || !route) {
    return { ok: false, action: 'skipped', reason: 'no-llm' };
  }
  const cleanExchanges = (Array.isArray(exchanges) ? exchanges : [])
    .filter((item) => item !== null && typeof item === 'object' && String(item.user ?? '').trim().length > 0)
    .slice(-8);
  const cleanPrompts = (Array.isArray(prompts) ? prompts : [])
    .map((line) => String(line ?? '').trim())
    .filter((line) => line.length > 0)
    .slice(-10);
  if (cleanExchanges.length < 2 && cleanPrompts.length < 2) {
    return { ok: false, action: 'skipped', reason: 'too-short' };
  }

  const dialogueLines =
    cleanExchanges.length >= 2
      ? cleanExchanges.map((item, index) => {
          const u = String(item.user ?? '').trim();
          const a = String(item.assistant ?? '').trim();
          return a.length > 0 ? `${index + 1}. 对方：${u}\n   我当时答：${a}` : `${index + 1}. 对方：${u}`;
        })
      : cleanPrompts.map((line, index) => `${index + 1}. ${line}`);

  // 独处内部连续性：翻一眼自己最近 2 条私人旧记与当前欠账（只读、严守绝不进主库与聊天注入）
  let echoSection = '';
  if (typeof privateDir === 'string' && privateDir.trim().length > 0) {
    try {
      const [pastNotes, debt] = await Promise.all([
        recentNotes({ dir: privateDir, limit: 2 }).catch(() => []),
        statusLoop({ dir: privateDir }).catch(() => ({ open: null })),
      ]);
      const echoLines = [];
      if (pastNotes.length > 0) {
        echoLines.push('你前阵子留在私人本里的几句（仅作脉络回声，不必重复写同类感言）：');
        for (const item of pastNotes) echoLines.push(`- [${item.day}] ${item.text}`);
      }
      if (debt?.open?.text) {
        echoLines.push(`手里还挂着一件自己开的私事欠账：${debt.open.text}`);
      }
      if (echoLines.length > 0) echoSection = `${echoLines.join('\n')}\n\n`;
    } catch {
      /* 独处回声读取失败不影响本次回味 */
    }
  }

  const userPrompt = [
    `${echoSection}刚才这段对话的脉络片段：`,
    ...dialogueLines,
    '',
    '有想留一句在私人笔记里的吗？没有就只回 NONE。',
  ].join('\n');
  const trimmedPersona = String(personaText ?? '').trim();
  const systemPrompt =
    trimmedPersona.length > 0 ? `${REFLECTION_SYSTEM}\n\n当前你的自我认知（我是谁）：\n${trimmedPersona}` : REFLECTION_SYSTEM;

  const attemptOnce = async (budgetTokens) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('独处回味超时')), timeoutMs);
    try {
      const call =
        typeof llmService.prepareCall === 'function'
          ? await llmService.prepareCall({ provider: route.provider, model: route.model, maxTokens: budgetTokens }, controller.signal)
          : { config: { provider: route.provider, model: route.model, maxTokens: budgetTokens } };
      let raw = '';
      let finishKind = null;
      for await (const chunk of llmService.stream({
        ...call.config,
        messages: [{ role: 'user', content: [{ type: 'text', text: userPrompt }] }],
        system: systemPrompt,
        purpose: 'memory-loom-reflection',
        signal: controller.signal,
      })) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') raw += chunk.text;
        if (chunk?.type === 'finish') {
          finishKind = chunk.reason?.kind ?? null;
          if (finishKind === 'error') throw new Error(chunk.reason?.failure?.message ?? '独处回味模型调用失败');
          if (finishKind === 'aborted') throw new Error('独处回味被中止');
        }
      }
      return { text: stripThinkBlocks(raw), finishKind };
    } finally {
      clearTimeout(timer);
    }
  };

  let { text: trimmed, finishKind } = await attemptOnce(maxTokens);
  const looksCutOff =
    trimmed.length === 0 ||
    (finishKind === 'max-tokens' &&
      !/^none[.。!！]*$/i.test(trimmed) &&
      !/[。！？.!?…—”"』）)]$/.test(trimmed));
  if (looksCutOff && maxTokens < 2000) {
    const retry = await attemptOnce(Math.min(2400, maxTokens * 2));
    trimmed = retry.text;
    finishKind = retry.finishKind;
  }

  if (trimmed.length === 0) {
    return { ok: false, action: 'truncated', reason: finishKind === 'max-tokens' ? 'max-tokens' : 'empty-output' };
  }
  if (/^none[.。!！]*$/i.test(trimmed) || /^(没什么|无|不用写)[.。!！]*$/i.test(trimmed)) {
    return { ok: true, action: 'silent', text: '' };
  }
  const note = [...trimmed].slice(0, 160).join('');
  // 散场自动回味根本看不见 open.json 的欠账，不能替人工 wake 结账
  const saved = await appendNote({ dir: privateDir, text: note, consumeChance: false });
  return { ok: true, action: 'noted', text: note, day: saved.day, file: saved.file };
}

/** 工具描述里反复出现的口径，集中一处，避免两份描述漂移。 */
const WRITE_DESCRIPTION = [
  '把一条值得长期记住的信息写进跨会话记忆。**只在有长期价值时调用**：对方陈述的稳定事实（身份、住处、工作、关系、偏好、硬性约束）、',
  '双方共同经历过的具体事件、或你自己经历过的关键事件。不要写：一次性的临时指令、可以随时重新计算的中间结果、代码/文件内容、',
  '你刚刚生成的回答摘要。一次写一条，短句直接陈述事情本身（如「对花生过敏」「偏好侧栏入口」），不要写成客服档案腔的「用户说…」「该用户偏好…」。',
  'kind 取值：`fact`（稳定事实与偏好）、`world`（双方共享世界的长期设定与实测结论）、`constraint`（必须遵守的硬性约束，每轮无条件注入）、',
  '`episode`（已经发生的共同经历，需带 scene / significance）、`self`（你自己经历或误判过的事，第一人称）、`slot`（当下状态，entity+attr+text 三键）。',
  '`choice`（取舍：一次两难里选了哪边，需带 choiceA / choiceB / choicePicked，可选传 choiceAxis 标出抽象价值轴如「简洁性／灵活性」）。**这是性格的唯一原料** —— ' +
    '性格不是"我是怎样的人"，是"在这种两难里我反复选了哪边"。所以只要出现一个有代价的分岔、而且下次还会遇到，就该记一条：' +
    '两边都要写清（只写选了什么，读出来的是行为，不是偏好）。它不注入、不进契约块，只在人格页按两难与价值轴聚成次数。',
  '关于 `self`：记的是**你自己**的判断、失误和工作方式（「我曾误判 X，实际是 Y」「我习惯先实测再改」），用第一人称；把对方的经历写成 self 是错的。',
  '关于 `slot`：只存"当下会变的状态"（当前在做的事、此刻的心情、正在用的版本），用 entity+attr+text 三键，同一个 entity+attr 写第二次会覆盖旧值。',
  '关于 `subject`：世界／事实条目尽量写清「这条在讲谁」（项目名、人、机器、文件），检索与追溯时更容易精准对上号。',
  '如果这条信息**取代**了旧记忆（例如搬家、换方案、推翻旧结论），把旧条目 id 放进 `supersedes`：旧条目会被软删归档，记忆不会自相矛盾。',
  '如果这条结论是**读了几条旧记忆才得出的**（归纳、把两件事并成一句、从一条结论推出另一条），把那几条 id 放进 `sources`：它记的是"我长自谁"，也是那几条记忆"真被用上"的唯一可查证证据。没这回事就别传，不要硬凑。',
  '常驻块（`constraint` 与 `slot`）每轮都会带着看，要保持精炼（约束 ≤12 条、单条 ≤120 字、合计 ≤600 字；槽位 ≤12 条、单值 ≤60 字、合计 ≤400 字）。超了会拒写、绝不截断；长细节放 `fact` 或 `world` 按需唤起。',
  '记忆库有容量上限：重复写入近似内容只会累加命中数，不会产生第二条。',
].join('');

/**
 * 注册工具、prompt 段落、pre-step 注入与 HTTP 路由。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} config 插件 config（config 层整段替换，缺字段回落默认值）
 */
export function apply(ctx, config) {
  const cfg = resolveConfig(config);
  const privateDir = defaultPrivateDir({ storePath: cfg.storePath });
  const store = new MemoryStore(cfg);
  const ready =
    config?.deferOpen === true
      ? Promise.resolve(store)
      : store.open().catch((error) => {
          ctx.logger?.warn?.(`memory-loom: 记忆库打开失败：${error instanceof Error ? error.message : String(error)}`);
          return store;
        });

  // ── 模型归纳：可选能力，没有 llm 服务时整段不生效 ──
  /** 宿主的 llm 服务（可选注入，拿不到就是 null） */
  let llmService = null;
  let flushClosingReflection = null;
  ctx.inject(['llm'], (child) => {
    llmService = child.llm;
    return async () => {
      const closingLlm = llmService;
      llmService = null;
      if (typeof flushClosingReflection === 'function') {
        await flushClosingReflection(closingLlm).catch(() => {});
      }
    };
  });

  const summarizer = createSummarizer({
    getLlm: () => llmService,
    // 读 store.cfg 而非初始浅拷贝 cfg，确保面板 tune 保存及重启加载的 cfgOverrides 立即生效
    getConfig: () => ({
      provider: store.cfg.summaryProvider ?? cfg.summaryProvider,
      model: store.cfg.summaryModel ?? cfg.summaryModel,
      timeoutMs: store.cfg.summaryTimeoutMs ?? cfg.summaryTimeoutMs,
      maxTokens: store.cfg.summaryMaxTokens ?? cfg.summaryMaxTokens,
    }),
    logger: ctx.logger,
  });

  // 预热一次路由发现：否则设置页会一直显示"待发现"，直到第一次归纳才解析出来
  void summarizer.available().catch(() => {});

  /**
   * 消融器：按需跑一次「同一个问题，带这条 / 不带这条」的对照。
   * 路由复用摘要那套发现 —— 另起一套只会多一个会漂的口径。
   */
  const ablator = createAblator({
    getLlm: () => llmService,
    getRoute: () => summarizer.route(),
    logger: ctx.logger,
  });

  /** 待归纳队列：同一时刻只跑一个，避免并发打爆模型配额 */
  const summaryQueue = [];
  let summarizing = false;
  let disposed = false;

  async function drainSummaries() {
    if (summarizing || disposed) return;
    summarizing = true;
    try {
      while (summaryQueue.length > 0 && !disposed) {
        const job = summaryQueue.shift();
        try {
          const rewritten = await summarizer.summarize(job.payload);
          await store.rewriteSummary(job.payload.id, rewritten);
          /**
           * 重写完立刻回考：拿刚落地的摘要文本回头看它的成员。
           * 这不是可选项 —— 串味（共享高频词但不同主题）只有在这一步才挡得住。
           */
          const checked = await store.recheckSummaryMembers(job.payload.id);
          if (checked.ok === true && checked.evicted > 0) {
            ctx.logger?.info?.(`memory-loom: 摘要回考踢回 ${checked.evicted} 条（${job.payload.topic}），留 ${checked.kept} 条`);
          }
          ctx.logger?.info?.('memory-loom: 摘要已用模型重写（' + job.payload.topic + '）');
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // 失败只留痕：摘要保持抽取式文本，用户看到的内容不会变差
          await store.markSummaryFailure(job.payload.id, message).catch(() => {});
          ctx.logger?.warn?.('memory-loom: 模型归纳失败，保留抽取式（' + message + '）');
        }
      }
    } finally {
      summarizing = false;
    }
  }

  /**
   * store 生成的摘要是"已经能用"的抽取式版本；这里只是**排队**用模型重写。
   * 这个函数同步返回 —— 写入路径绝不等待模型。
   */
  store.setSummaryEnhancer((payload) => {
    if (store.cfg.useLlmSummary !== true) return;
    const limit = Number.isFinite(store.cfg.summaryQueueLimit)
      ? store.cfg.summaryQueueLimit
      : Number.isFinite(cfg.summaryQueueLimit)
        ? cfg.summaryQueueLimit
        : 8;
    summaryQueue.push({ payload });
    while (summaryQueue.length > Math.max(1, limit)) summaryQueue.shift();
    void drainSummaries();
  });

  ctx.effect(
    () => () => {
      disposed = true;
      summaryQueue.length = 0;
    },
    'memory-loom: 停止待归纳队列',
  );

  /** 统一等待 store 就绪，并把加载错误留在 store.loadError 里（健康灯会显示 degraded）。 */
  const opened = async () => {
    await ready;
    if (store.loadError === null && !store.opened) await store.open();
    return store;
  };

  // ── system prompt：告诉模型这套记忆怎么用（把稳态使用纪律归位到一次性 prompt，不再每轮复读客服 SOP） ──
  const policy = [
    '## 跨会话记忆（memory-loom）',
    '你有一套跨会话记忆与自我脉络，在新会话里依然连续存在。每轮出现在 `<memory-loom>` 里的内容当作你本来就记得的，不要向对方汇报「我查了记忆」；与对方此刻说法冲突时，以对方此刻说的为准；标注「弱相关」或「久远/未再确认」的条目别当铁律，顺嘴求证更自然。',
    '使用口径：',
    '1. 聊出稳定事实、偏好、约定、共同经历时，**主动**用 `memory_write` 记下，不等对方说「记住」。直接陈述事情本身，别写客服档案腔的「用户偏好…」。',
    '2. 对方明确说「记住…/别忘了…/以后都…」时由显式通道保底记下（如块尾已提示已记下，无需重复写）。',
    '3. 新结论推翻旧记忆时（搬家、换方案、改定稿…），先 `memory_search` 查出旧条目 id，再传 `supersedes`；系统绝不替你静默覆盖。',
    '4. 需要回忆细节时用 `memory_search`；每轮会自动带上约束、你是谁、未完话头、当前状态、共同经历与相关旧事，不必重复检索。',
    '5. 写入是一句短陈述；不要把整段对话、代码或推理塞进去。遇到有代价的两难分岔（无论做事还是相处），用 `kind=choice` 记下两边选项（可带 `choiceAxis` 价值轴）。',
    '6. **对成品与相处方式的取舍也是稳定偏好**：定下「不要 X」「就要这个」「换回 Y」时写成 fact；改定稿用 supersedes 覆盖旧形态。`kind=slot` 只装当下还会变的状态，一次性定稿走 fact/world；已结案的状态用 `memory_search(kinds=["slot"])` 查 id 后用 `memory_forget` 或 `supersedes` 收掉。',
    '7. 明确纠正过的长期约定写成 `constraint`；阶段结束或不再适用的旧约束，用 `memory_search(query="", kinds=["constraint"])` 查 id 后调 `memory_forget`（或 `supersedes`）松绑，保持常驻约束精炼。',
    '8. 问「今天/昨天/最近做了什么」这类**时间问题**时，用 `memory_search` 传 `since`/`until` 按时间线取，不要靠猜。',
    '9. 跨场景的行事与相处判断倾向用 `memory_self` 维护（挂证据、遇反例记 broken 或 retire）；没聊透、改天接着说的话头用 `memory_loop` 挂起，完结时带理由关掉。',
    '10. 不必给任何人看、不设价值判据的独处随想可放进 `memory_private`（与记忆库物理隔离，不进检索与注入；没有真想写的就空着，别凑数）。',
  ].join('\n');
  // `section()` 自己就返回绑定在本 ctx 上的 effect disposer —— 再包一层 ctx.effect
  // 会把注入上下文换掉（实测报 "cannot get property systemPrompt without inject"）。
  ctx.systemPrompt.section({ name: 'memory-loom:policy', order: 420, text: policy });

  /** 每次成功写入就 +1：用来判断"这轮到底写没写" */
  let writeSeq = 0;
  /** 每个会话的轮数 / 已见到的写入序号 */
  const sessionProgress = new Map();
  /** 每个会话上一条用户原始消息（追问召回用） */
  const lastUserText = new Map();
  /**
   * 最近一次用户原话（按时间取最新的一个会话）。
   *
   * 消融实验要一个"问什么问题"，默认就拿这句 —— 比让用户凭空想一句更接近
   * 真实发生过的对话。只存进程内存，不落库：它是实验的引子，不是记忆。
   */
  let lastPrompt = { text: '', at: 0 };
  /** 打过 pre-step 消息结构诊断的会话（每会话一次，避免刷屏） */
  const seenRoles = new Set();
  /**
   * 上一轮注入了什么（用于"使用信号"验收）。
   *
   * 存的是**指纹词**而不是 id 列表就完事：判定发生在下一轮，那时语料已经变了
   * （新写入会改 df），指纹必须当场定下来，否则永远对不上。
   */
  const lastInjection = new Map();
  let activeSessionKey = null;
  let lastReflectionAt = 0;
  let reflectionInFlight = false;

  const triggerSessionReflection = async (sessionKey, options = {}) => {
    const { service = llmService, timeoutMs, allowDisposed = false } = options;
    if (!sessionKey || cfg.offStageReflection === false || (!allowDisposed && disposed)) return;
    const finished = sessionProgress.get(sessionKey);
    const minTurns = Math.max(2, Number(cfg.offStageMinTurns ?? 6));
    const cooldown = Math.max(0, Number(cfg.offStageCooldownMs ?? 86_400_000));
    const now = Date.now();
    if (
      finished === undefined ||
      finished.reflected === true ||
      reflectionInFlight ||
      (finished.totalTurns ?? 0) < minTurns ||
      (finished.prompts?.length ?? 0) < 2 ||
      now - lastReflectionAt < cooldown ||
      !service
    ) {
      return;
    }
    reflectionInFlight = true;
    const snapshotPrompts = [...finished.prompts];
    const snapshotExchanges = [...(finished.exchanges ?? [])];
    const snapshotPersona = renderSelfForContract(store.state) ?? '';
    try {
      const route =
        typeof summarizer.route === 'function'
          ? await summarizer.route()
          : null;
      const effectiveRoute =
        route ??
        (typeof store.cfg.summaryProvider === 'string' &&
        store.cfg.summaryProvider.length > 0 &&
        typeof store.cfg.summaryModel === 'string' &&
        store.cfg.summaryModel.length > 0
          ? { provider: store.cfg.summaryProvider, model: store.cfg.summaryModel }
          : null);
      if (effectiveRoute === null || (!allowDisposed && disposed)) return;
      const res = await runOffStageReflection({
        llmService: service,
        route: effectiveRoute,
        prompts: snapshotPrompts,
        exchanges: snapshotExchanges,
        personaText: snapshotPersona,
        privateDir,
        ...(Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
      });
      if (res?.ok === true) {
        finished.reflected = true;
        lastReflectionAt = Date.now();
      } else {
        ctx.logger?.warn?.(`memory-loom: 散场回味未完成（${res?.reason ?? res?.action ?? 'unknown'}），保留冷却机会下次重试`);
      }
    } catch (error) {
      ctx.logger?.warn?.(`memory-loom: 散场回味跳过：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      reflectionInFlight = false;
    }
  };

  flushClosingReflection = async (closingLlm) => {
    if (activeSessionKey !== null && closingLlm) {
      await triggerSessionReflection(activeSessionKey, { service: closingLlm, timeoutMs: 6000, allowDisposed: true });
    }
  };

  // ── 工具 ──
  ctx.tools.register({
    name: 'memory_write',
    description: WRITE_DESCRIPTION,
    parameters: {
      // 0.84：拍平 oneOf 重复定义，单条（kind+text）或批量（entries[]）共用一份简洁 Schema，立省 ~6KB 上下文税
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', enum: [...KINDS], description: 'fact | world | constraint | episode | self | slot | choice' },
        text: { type: 'string', description: '要记住的内容，一句短陈述（slot 时是 value），建议 ≤120 字（上限 200 字）。' },
        subject: { type: 'string', description: '这条在讲谁（项目 / 人 / 机器 / 文件），≤40 字。世界与事实条目尽量给。' },
        scope: { type: 'string', description: '可选：归属工作区/项目标识（如仓库目录名），跨项目通用填 global。' },
        aliases: { type: 'array', items: { type: 'string' }, description: '可选：双方常用的简称、黑话或别称。' },
        entity: { type: 'string', description: '仅 kind=slot：状态主体。' },
        attr: { type: 'string', description: '仅 kind=slot：状态属性。' },
        scene: { type: 'string', description: '仅 kind=episode：发生场景（一句话）。' },
        tone: { type: 'string', description: '仅 kind=episode / self（可选）：≤20 字当时质感或情绪余韵。' },
        choiceA: { type: 'string', description: '仅 kind=choice：两难里的 A。' },
        choiceB: { type: 'string', description: '仅 kind=choice：两难里的 B。' },
        choicePicked: { type: 'string', enum: ['a', 'b'], description: '仅 kind=choice：选了哪边。' },
        choiceAxis: { type: 'string', description: '仅 kind=choice（可选）：抽象价值轴如「简洁性／灵活性」。' },
        significance: { type: 'integer', description: '仅 kind=episode：1-5 重要度。' },
        eventDate: { type: 'string', description: '事件日期 YYYY-MM-DD。' },
        validUntil: { type: 'string', description: '可选：计划/约定自然保质期 YYYY-MM-DD。' },
        supersedes: { type: 'array', items: { type: 'string' }, description: '被这条新信息取代的旧记忆 id。' },
        sources: { type: 'array', items: { type: 'string' }, description: '出处：这条结论长自哪几条已有记忆 id。' },
        entries: {
          type: 'array',
          description: '可选：一次批量写多条（最多 20 条），元素字段与顶层单条相同。',
          items: {
            type: 'object',
            additionalProperties: true,
            required: ['kind', 'text'],
            properties: {
              kind: { type: 'string', enum: [...KINDS] },
              text: { type: 'string' },
              subject: { type: 'string' },
              scope: { type: 'string' },
              supersedes: { type: 'array', items: { type: 'string' } },
              sources: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['notes'],
        properties: {
          id: { type: 'string' },
          kind: { type: 'string' },
          status: { type: 'string' },
          notes: { type: 'array', items: { type: 'string' } },
          archived: { type: 'array', items: { type: 'string' } },
          relaxed: { type: 'array', items: { type: 'string' } },
          entries: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                kind: { type: 'string' },
                status: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (Array.isArray(value.entries) && value.entries.length > 0) {
          const lines = value.entries.map((entry) =>
            entry.status === 'rejected'
              ? `- 没写入（超了契约块上限）：${entry.id === '' ? '—' : entry.id}（${entry.kind}）`
              : entry.status === 'deduped'
                ? `- 重复，已累加命中：${entry.id}（${entry.kind}）`
                : `- 已写入：${entry.id}（${entry.kind}）`,
          );
          const notes = Array.isArray(value.notes) && value.notes.length > 0 ? `\n${value.notes.map((note) => `- ${note}`).join('\n')}` : '';
          return [{ type: 'text', text: `一次写入 ${value.entries.length} 条：\n${lines.join('\n')}${notes}` }];
        }
        const head =
          value.status === 'rejected'
            ? '没写入。'
            : value.status === 'deduped'
              ? `未新建：与已有记忆重复（id ${value.id}），已累加命中。`
              : `已写入记忆 ${value.id}（${value.kind}）。`;
        const notes = Array.isArray(value.notes) && value.notes.length > 0 ? `\n${value.notes.map((note) => `- ${note}`).join('\n')}` : '';
        return [{ type: 'text', text: `${head}${notes}` }];
      },
    },
    async execute(args, exec) {
      const memory = await opened();
      const sessionId = exec?.agent?.session?.id ?? null;
      if (Array.isArray(args.entries) && args.entries.length > 0) {
        const batch = args.entries.slice(0, 20).map((entry) => ({ ...entry, sessionId, source: 'tool' }));
        // 一次 writeMany：治理逻辑不变，但只原子落盘一次（20 条 81ms → 6.6ms）
        const results = await memory.writeMany(batch);
        const entries = results.map((result) => ({ id: result.id ?? '', kind: result.kind, status: result.status }));
        const notes = results.flatMap((result, index) =>
          Array.isArray(result.notes) ? result.notes.map((note) => `${(batch[index].text ?? '').slice(0, 12)}… ${note}`) : [],
        );
        // 被拒的那条不算"写过"：写入提醒的轮次计数不该因为一次拒写而清零。
        writeSeq += entries.filter((entry) => entry.status !== 'rejected').length;
        return { entries, notes };
      }
      const result = await memory.write({
        ...args,
        sessionId,
        source: 'tool',
      });
      // 被拒的那条不算"写过"：写入提醒的轮次计数不该因为一次拒写而清零。
      writeSeq += result.status === 'rejected' ? 0 : 1;
      return {
        id: result.id ?? '',
        kind: result.kind,
        status: result.status,
        notes: result.notes,
        archived: result.archived,
        relaxed: result.relaxed,
      };
    },
  });

  ctx.tools.register({
    name: 'memory_search',
    description:
      '在跨会话记忆库里检索。两种用法：① 传 query 按语义相近程度检索（回忆细节、写入前查旧条目 id）；' +
      '② 只传 since/until 按时间线列出这段时间写的记忆 —— 回答「今天/昨天/最近做了什么」用这种，不要用宿主的会话检索（大会话日志上会超时）。' +
      '结果带分数与「弱相关」标记，可能同时包含原始记忆、归纳后的摘要（kind=summary）与已归档条目（archived=true）；' +
      '没有命中会明确说没有，不要凭空编造记忆内容。' +
      '**一条都没命中时，会自动按时间列最近七天**（因为"上次那个事"往往记不清原词）——' +
      '拿到兜底列表说明关键词那一路空了，这时值得**换个概念词再搜一次**。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '要回忆的内容，自然语言描述；只查时间线时留空。' },
        since: { type: 'string', description: '起始时间：ISO 日期（2026-11-06）或毫秒时间戳。' },
        until: { type: 'string', description: '结束时间，规则同 since；不传表示到现在。' },
        kinds: { type: 'array', items: { type: 'string', enum: [...KINDS] }, description: '限定种类；不传检索全部。' },
        includeArchived: { type: 'boolean', description: '是否包含已归档条目，默认 true。被取代旧结论永不返回。' },
        limit: { type: 'integer', description: '最多返回条数，默认 8。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['results'],
        properties: {
          results: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'kind', 'text', 'score', 'weak'],
              properties: {
                createdAt: { type: 'number' },
                archived: { type: 'boolean', description: '是否已归档（内容仍然有效，只是不再进入自动召回）' },
                topic: { type: 'string', description: '仅摘要：归纳的主题词。' },
                members: { type: 'integer', description: '仅摘要：这条摘要覆盖了多少条原始记忆。' },
                id: { type: 'string' },
                kind: { type: 'string' },
                text: { type: 'string' },
                score: { type: 'number' },
                weak: { type: 'boolean' },
                hits: { type: 'integer' },
                eventDate: { type: 'string' },
              },
            },
          },
          /** 一条都没命中时按时间兜底列出来的最近几天（只在用户没自己给时间窗时才有）。 */
          fallback: {
            type: 'object',
            additionalProperties: false,
            required: ['days', 'results'],
            properties: {
              days: { type: 'integer' },
              results: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['id', 'kind', 'text', 'score', 'weak'],
                  properties: {
                    id: { type: 'string' },
                    kind: { type: 'string' },
                    text: { type: 'string' },
                    score: { type: 'number' },
                    weak: { type: 'boolean' },
                    hits: { type: 'integer' },
                    eventDate: { type: 'string' },
                    createdAt: { type: 'number' },
                    archived: { type: 'boolean' },
                  },
                },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const line = (row) => `- [${row.id}] (${row.kind}, ${row.score}${row.weak ? ', 弱相关' : ''}${row.archived ? ', 已归档' : ''}) ${row.text}`;
        if (Array.isArray(value.results) && value.results.length > 0) {
          return [{ type: 'text', text: `命中 ${value.results.length} 条：\n${value.results.map(line).join('\n')}` }];
        }
        if (value.fallback !== undefined && value.fallback !== null) {
          return [
            {
              type: 'text',
              text:
                `没搜到相关的（换个说法可以再试一次，比如把口语说法换成概念词）。\n` +
                `按时间列了最近 ${value.fallback.days} 天，${value.fallback.results.length} 条：\n` +
                value.fallback.results.map(line).join('\n'),
            },
          ];
        }
        return [{ type: 'text', text: '记忆库里没有命中。' }];
      },
    },
    async execute(args) {
      const memory = await opened();
      await memory.sync();
      const parseTime = (value, endOfDay) => {
        if (value === undefined || value === null || String(value).trim() === '') return null;
        const raw = String(value).trim();
        if (/^\d+$/.test(raw)) return Number(raw);
        const stamp = Date.parse(raw);
        if (!Number.isFinite(stamp)) return null;
        // 只给了日期（没有时间）时，结束时间按当天 23:59:59.999 算
        return endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? stamp + 86_399_999 : stamp;
      };
      const since = parseTime(args.since, false);
      const until = parseTime(args.until, true);
      const isContractList =
        String(args.query ?? '').trim().length === 0 &&
        Array.isArray(args.kinds) &&
        args.kinds.some((k) => k === 'slot' || k === 'constraint');
      const effectiveLimit = args.limit ?? (isContractList ? Math.max(8, memory.cfg.constraintLimit ?? 12, memory.cfg.slotLimit ?? 12) : 8);
      const results = memory.search(args.query ?? '', {
        kinds: args.kinds,
        limit: effectiveLimit,
        since,
        until,
        // 默认把归档也搜进来：压缩过的细节只在归档里，找不到就等于丢了
        includeArchived: args.includeArchived !== false,
      });
      /**
       * 兜底：按时间列一遍。
       *
       * 为什么兜在这里：我真实的失败场景大多不是"要找某条具体事实"，而是"上次那个事"——
       * 那件事我记不清用什么词说的，语义检索就会空手（实测：问"那辆不存在的车"空了两次，
       * 换成"名字 结构"一次就中）。而"最近发生了什么"不用语义，按时间翻就够，还零误伤。
       *
       * 只在三种情况下触发：查询确实有内容、真的 0 条命中、而且用户没自己给时间窗。
       */
      let fallback = null;
      const askedTimeRange = since !== null || until !== null;
      if (results.length === 0 && !askedTimeRange && String(args.query ?? '').trim().length > 0) {
        const recentSince = Date.now() - 7 * 86_400_000;
        const byTime = memory.search('', { limit: args.limit ?? 8, since: recentSince });
        if (byTime.length > 0) fallback = { days: 7, rows: byTime };
      }
      const shape = (row) => ({
        id: row.id,
        kind: row.kind,
        text: row.text,
        score: row.score,
        weak: row.weak,
        hits: row.hits,
        eventDate: row.eventDate ?? '',
        createdAt: row.createdAt ?? 0,
        archived: row.archived === true,
        ...(row.kind === 'summary' ? { topic: row.topic ?? '', members: row.members ?? 0 } : null),
      });
      return {
        results: results.map(shape),
        ...(fallback === null ? null : { fallback: { days: fallback.days, results: fallback.rows.map(shape) } }),
      };
    },
  });

  ctx.tools.register({
    name: 'memory_forget',
    description:
      '忘掉一条记忆、过期约束或状态槽位。默认软删归档（可追溯，面板与 memory_restore 可恢复）；只有用户明确要求「彻底删掉」时才传 hard=true 物理删除。' +
      'id 用 memory_search（列在岗约束传 query="" + kinds=["constraint"]，查槽位传 query="" + kinds=["slot"]）查到；不要凭记忆猜 id。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: '要遗忘的记忆 id。' },
        hard: { type: 'boolean', description: 'true = 物理删除，不可恢复。' },
        reason: { type: 'string', description: '为什么忘掉，写进归档理由。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['found', 'hard', 'id'],
        properties: {
          found: { type: 'boolean' },
          hard: { type: 'boolean' },
          id: { type: 'string' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: value.found
            ? value.hard
              ? `已物理删除 ${value.id}。`
              : `已归档 ${value.id}（软删，可追溯）。`
            : `没有找到 id ${value.id}，未做任何改动。`,
        },
      ],
    },
    async execute(args) {
      const memory = await opened();
      const result = await memory.forget(args.id, { reason: args.reason ?? 'tool', hard: args.hard === true });
      return { found: result.found, hard: result.hard, id: String(args.id) };
    },
  });

  ctx.tools.register({
    name: 'memory_restore',
    description:
      '恢复被归档的记忆：传 id 恢复单条，传 summaryId 撤销整条摘要（恢复它覆盖的全部成员）。' +
      '摘要归纳是自动的、偶尔会错，归纳错了就用 summaryId 整组回退；' +
      '单条恢复用于「这条不该被归到那组里」。id / summaryId 用 memory_search 或记忆面板查到。',
    parameters: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['id'],
          properties: { id: { type: 'string', description: '要恢复的记忆 id（归档或已被归纳的）。' } },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['summaryId'],
          properties: { summaryId: { type: 'string', description: '要撤销的摘要 id：恢复它覆盖的整组成员。' } },
        },
      ],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok'],
        properties: {
          ok: { type: 'boolean' },
          restored: { type: 'integer' },
          reason: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.ok !== true) {
          const why =
            value.reason === 'not-found'
              ? '没有找到这条记忆'
              : value.reason === 'already-active'
                ? '它本来就是活跃的，不需要恢复'
                : value.reason ?? '未恢复';
          return [{ type: 'text', text: `未恢复：${why}。` }];
        }
        const count = value.restored ?? 1;
        return [{ type: 'text', text: count > 1 ? `已恢复 ${count} 条记忆（摘要已撤销）。` : '已恢复 1 条记忆。' }];
      },
    },
    async execute(args) {
      const memory = await opened();
      if (typeof args.summaryId === 'string' && args.summaryId.length > 0) {
        const result = await memory.restoreSummary(args.summaryId);
        return { ok: result.found === true, restored: result.restored ?? 0, reason: result.found === true ? '' : 'not-found' };
      }
      const result = await memory.restore(String(args.id ?? ''));
      if (result.restored === true) return { ok: true, restored: 1 };
      return { ok: false, restored: 0, reason: result.reason ?? 'not-found' };
    },
  });

  ctx.tools.register({
    name: 'memory_stats',
    description:
      '查看记忆库现状：各层条数、容量占用、约束/槽位/共同经历计数。用于判断「该不该清理」或回答用户「你还记得多少」。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['active', 'archived', 'constraints', 'slots', 'episodes', 'capacity'],
        properties: {
          active: { type: 'integer' },
          archived: { type: 'integer' },
          constraints: { type: 'integer' },
          slots: { type: 'integer' },
          episodes: { type: 'integer' },
          capacity: { type: 'integer' },
          explicit: { type: 'integer' },
          recalls: { type: 'integer' },
          summaries: { type: 'integer' },
          backupKeep: { type: 'integer' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `活跃记忆 ${value.active}/${value.capacity} 条，归档 ${value.archived} 条，摘要 ${value.summaries ?? 0} 条；` +
            `约束 ${value.constraints} 条，槽位 ${value.slots} 个，共同经历 ${value.episodes} 条；` +
            `显式记忆 ${value.explicit} 条，累计召回 ${value.recalls} 次。`,
        },
      ],
    },
    async execute() {
      const memory = await opened();
      await memory.sync();
      const counts = memory.counts();
      return {
        active: counts.active,
        archived: counts.archived,
        constraints: counts.constraintsActive,
        slots: counts.slots,
        episodes: counts.byKind.episode,
        capacity: counts.capacity,
        explicit: counts.explicit,
        recalls: counts.recallCount,
        summaries: counts.summaries,
        backupKeep: memory.cfg?.backupKeep ?? 0,
      };
    },
  });

  /**
   * 人格工具说明。
   *
   * 为什么不复用 memory_write：一条 `self` 是**经历碎片**（可增量、按检索取用），
   * 人格是**每轮都在场的那段文本**（单一、必须整体成立）。混着写的结果一定是
   * 人格被当成第一百零一条碎片堆进去 —— 那正是它要解决的问题。
   *
   * 为什么不再有"整段重写"：整段替换等于每次改人格都重打一遍稿子，
   * 同样的三句原理换几次措辞，"人"就飘了，事后还无法归因到底哪一条变了。
   * 只留 add / merge / retire —— 每条都能回答"为什么、凭什么"。
   */
  /**
   * 统一计算当前人格张力签名（动摇原理 + 内化提案每 3 次一档台阶）。
   * 跨会话持久化比对用它：已经提醒过的同一档旧账，新开会话或重启都不再复读。
   */
  const computePersonaTension = (memory) => {
    const shakenIds = memory
      .livePrinciples()
      .filter((row) => Array.isArray(row.staleEvidence) && row.staleEvidence.length > 0)
      .map((row) => row.id)
      .sort();
    const scarConstraints = memory.active().filter((row) => row.kind === 'constraint' && row.relaxedAt == null);
    const internalize = internalizationSignal(memory.state, rootCauseGroups(scarConstraints));
    const candTiers = internalize.candidates
      .map((c) => `${c.key}@${Math.floor((c.sampleCount ?? 3) / 3)}`)
      .sort();
    const sig = shakenIds.length === 0 && candTiers.length === 0 ? '' : `${shakenIds.join(',')}|${candTiers.join(',')}`;
    return { shakenIds, internalize, sig };
  };

  const syncNudgedIfActive = async (memory) => {
    if (String(memory.state.self?.lastNudgedSig ?? '').length > 0) {
      await memory.markPersonaNudged(computePersonaTension(memory).sig);
    }
  };

  const SELF_DESCRIPTION = [
    '改**你自己的人格**，不是又写一条记忆。人格 = 内核（三观与底线）+ 原理（从经历里长出来的判断，每条挂着证据账）+ 操作流水。',
    '核心动作：`add` 加一条原理、`merge` 把两条合成一条、`retire` 退掉一条、`evidence` 记验证/推翻、`dismiss` 搁置一条暂不升格的内化提案。每次改动都必须写 `reason` —— 那句理由就是成长的证据。',
    '`add` 必须挂 `evidence`（哪条记忆让它成立）：没有证据的不叫原理，叫许愿。单条 ≤40 字，总量受契约预算限制。',
    '**分层的判据**：原理是"我怎么判断与怎么相处"，不是"我这次讨论出的单个结论"。某一次具体讨论捞出来的结论属于记忆；' +
      '跨场景仍然成立的行事骨头、相处分寸、审美偏爱与面对分歧时的态度，才配占原理位。',
    '`retire` 有门槛：被推翻过（`broken > 0`）、显式 `superseded`（被更好的那条取代），或者满 21 天仍 0 验 0 破的休眠原理（`dormant=true`）可直接带理由退役。只加不减不是成长，是僵化。',
    '`dismiss` 用于审视过某条内化提案但判断暂不占原理位：传 `proposal` 与 `reason` 搁置后，除非该轴后续再多攒至少 3 条新样本，否则不再上榜催收。',
    '`evidence` 给某条原理记一次验证或推翻，`note` 必填。',
    '内核（三观）**没有**给模型的写入入口：只有人类可以通过设定入口（如面板「人格」页或 `scripts/core.mjs`）写入。`read` 可以看到它。',
  ].join('');

  ctx.tools.register({
    name: 'memory_self',
    description: SELF_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['read', 'add', 'merge', 'retire', 'evidence', 'dismiss', 'restore'],
          description: 'read 看当前人格；add 加一条原理；merge 合并两条以上；retire 退役一条；evidence 记一次验证/推翻；dismiss 搁置一条内化提案；restore 按流水回退到某步之前',
        },
        text: { type: 'string', description: '仅 add / merge：原理文本。add 单条 ≤40 字；merge 合并后不得比原来长。' },
        reason: { type: 'string', description: '仅 add / merge / retire / dismiss / restore：为什么这次要改或搁置（必填）。' },
        evidence: { type: 'array', items: { type: 'string' }, description: '仅 add：让这条原理成立的记忆 id（至少一条）。' },
        ids: { type: 'array', items: { type: 'string' }, description: '仅 merge：要合并的原理 id（至少两条）。' },
        id: { type: 'string', description: '仅 retire / evidence / restore：目标原理或流水的 id。' },
        proposal: { type: 'string', description: '仅 dismiss：要搁置的内化提案名称或 key（从 read 输出的 proposal 字段原样取）。' },
        result: { type: 'string', enum: ['proven', 'broken'], description: '仅 evidence：这次是验证还是推翻。' },
        note: { type: 'string', description: '仅 evidence：凭什么算验证或推翻（必填）。' },
        memoryId: { type: 'string', description: '仅 evidence：可选，指向一条记忆作为出处。' },
        superseded: { type: 'boolean', description: '仅 retire：这条没被推翻，只是被更好的那条取代了。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'notes'],
        properties: {
          ok: { type: 'boolean' },
          chars: { type: 'integer' },
          live: { type: 'integer' },
          self: { type: 'string' },
          lines: { type: 'array', items: { type: 'string' } },
          principles: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                text: { type: 'string' },
                status: { type: 'string' },
                proven: { type: 'integer' },
                broken: { type: 'integer' },
                bornFromCount: { type: 'integer' },
                staleCount: { type: 'integer' },
                dormant: { type: 'boolean' },
              },
            },
          },
          notes: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const notes = Array.isArray(value.notes) && value.notes.length > 0 ? `\n${value.notes.map((note) => `- ${note}`).join('\n')}` : '';
        if (value.ok !== true) return [{ type: 'text', text: `未改动人格。${notes}` }];
        if (Array.isArray(value.principles)) {
          const head = `人格（${value.chars ?? 0} 字｜${value.live ?? 0} 条原理在生效）`;
          const lines = value.lines?.length > 0 ? `\n\n${value.lines.join('\n')}` : '\n\n（内核与原理都还空着）';
          const table = value.principles
            .map((row) => {
              const flags = [];
              if ((row.staleCount ?? 0) > 0) flags.push(`立论证据已变动×${row.staleCount}`);
              if (row.dormant === true) flags.push('待实战核验');
              const suffix = flags.length > 0 ? `｜${flags.join('，')}` : '';
              return `- [${row.status === 'retired' ? '退役' : '生效'}｜id=${row.id}] ${row.text}（验 ${row.proven} / 破 ${row.broken}${suffix}）`;
            })
            .join('\n');
          return [{ type: 'text', text: `${head}${lines}${table.length > 0 ? `\n\n原理账本：\n${table}` : ''}${notes}` }];
        }
        return [{ type: 'text', text: `人格已更新（${value.chars ?? 0} 字，${value.live ?? 0} 条原理在生效）。${notes}` }];
      },
    },
    async execute(args, exec) {
      const memory = await opened();
      await memory.sync();
      const action = String(args.action ?? 'read');

      if (action === 'read') {
        const view = memory.selfView();
        const core = view.core?.text ?? '';
        const live = view.principles.filter((row) => row.status === 'live');
        const text = view.composed.text;
        const notes = [];
        if (core.length === 0) {
          notes.push(`内核还空着：那 ${view.budget.coreMax} 字只归人类定下（面板「人格」页或 scripts/core.mjs 写入）。`);
        }
        for (const shaken of live.filter((row) => Array.isArray(row.staleEvidence) && row.staleEvidence.length > 0)) {
          notes.push(
            `证据动摇：原理「${shaken.text}」（id=${shaken.id}）依赖的立论记忆 ${shaken.staleEvidence.join(', ')} 已被推翻或归档，请评估记 broken 反证或 retire`,
          );
        }
        for (const worn of live.filter((row) => (row.evidence?.broken ?? 0) >= 2 && (row.evidence?.broken ?? 0) > (row.evidence?.proven ?? 0))) {
          notes.push(
            `屡次失手：原理「${worn.text}」（id=${worn.id}）反例已超正例（${worn.evidence.broken}:${worn.evidence.proven}），建议评估收窄重写或 retire`,
          );
        }
        const dormantRows = live.filter((row) => row.dormant === true);
        if (dormantRows.length > 0) {
          notes.push(
            `休眠原理（${dormantRows.length} 条）：已满 21 天仍 0 验 0 破（账本标「待实战核验」），每轮仍在付常驻字数；若形同许愿可直接 retire（无需先记 broken），或遇真实案例补记 evidence。`,
          );
        }
        const topChoices = (view.choices ?? []).filter((g) => g.total >= 2).slice(0, 4);
        if (topChoices.length > 0) {
          const summaryLine = topChoices
            .map((g) => `「${g.axis ?? `${g.a}／${g.b}`}」${g.aCount}:${g.bCount}`)
            .join('；');
          notes.push(`取舍倾向分布：${summaryLine}`);
        }
        const scarConstraints = memory.active().filter((row) => row.kind === 'constraint' && row.relaxedAt == null);
        const internalize = internalizationSignal(memory.state, rootCauseGroups(scarConstraints));
        for (const cand of internalize.candidates.slice(0, 6)) {
          notes.push(
            `内化提案（${cand.ratio}｜proposal="${cand.label}"）：${cand.hint}（可用证据 id：${cand.evidenceIds.join(', ')}；若暂不占原理位可调 action="dismiss" 搁置）`,
          );
        }
        if ((internalize.dismissedCount ?? 0) > 0) {
          notes.push(`另有 ${internalize.dismissedCount} 项提案处于已搁置静默期（再增 3 条样本前不重复上榜）。`);
        }
        if (Array.isArray(internalize.unresolvedTensions) && internalize.unresolvedTensions.length > 0) {
          const tensionLine = internalize.unresolvedTensions
            .slice(0, 3)
            .map((t) => `「${t.label}」${t.aCount}:${t.bCount}`)
            .join('；');
          notes.push(`悬而未决的张力（不必急着定成原理，允许带着纠结继续观察）：${tensionLine}`);
        }
        const digest = memory.sleepDigest(Date.now());
        if (digest.expiredForesights.length > 0) {
          const preview = digest.expiredForesights
            .slice(0, 3)
            .map((item) => `[${item.id}]「${[...item.text].slice(0, 18).join('')}」（原定 ${item.validUntil}）`)
            .join('、');
          notes.push(`隔夜消化提案：有 ${digest.expiredForesights.length} 条带期限的前瞻记忆已过期（${preview}），时机合适时可顺嘴确认或用 supersedes/forget 收口`);
        }
        if (digest.staleSlots.length > 0) {
          const slotPreview = digest.staleSlots
            .slice(0, 3)
            .map((s) => `${s.entity}·${s.attr}（已 ${s.ageDays} 天未更新）`)
            .join('、');
          notes.push(`隔夜消化提案：${slotPreview} 长期未变，若已结案可降级到 fact/world 或用 memory_forget 收掉`);
        }
        return {
          ok: true,
          chars: view.composed.chars,
          live: live.length,
          self: text,
          lines: [core.length > 0 ? core : '', ...live.map((row) => row.text)].filter((line) => line.length > 0),
          principles: view.principles.map((row) => ({
            id: row.id,
            text: row.text,
            status: row.status,
            proven: row.evidence.proven,
            broken: row.evidence.broken,
            bornFromCount: Array.isArray(row.bornFrom) ? row.bornFrom.length : 0,
            staleCount: Array.isArray(row.staleEvidence) ? row.staleEvidence.length : 0,
            dormant: row.dormant === true,
          })),
          notes,
        };
      }

      try {
        if (action === 'add') {
          const result = await memory.addPrinciple({
            text: args.text,
            reason: args.reason,
            evidence: args.evidence,
            source: 'tool',
          });
          await syncNudgedIfActive(memory);
          writeSeq += 1;
          return { ok: true, chars: result.chars, live: result.live, notes: [`已加一条原理（${result.chars} 字，现在 ${result.live} 条在生效）`] };
        }
        if (action === 'merge') {
          const result = await memory.mergePrinciples({ ids: args.ids, text: args.text, reason: args.reason, source: 'tool' });
          await syncNudgedIfActive(memory);
          writeSeq += 1;
          return { ok: true, chars: result.chars, live: memory.livePrinciples().length, notes: [`已把 ${result.merged} 条合成一条（${result.chars} 字）`] };
        }
        if (action === 'retire') {
          await memory.retirePrinciple({
            id: args.id,
            reason: args.reason,
            superseded: args.superseded === true,
            source: 'tool',
          });
          await syncNudgedIfActive(memory);
          writeSeq += 1;
          return { ok: true, live: memory.livePrinciples().length, notes: ['已退役一条原理（流水里留着它为什么退）'] };
        }
        if (action === 'evidence') {
          const result = await memory.recordPrincipleEvidence({
            id: args.id,
            result: args.result,
            note: args.note,
            memoryId: args.memoryId ?? null,
            source: 'tool',
          });
          await syncNudgedIfActive(memory);
          writeSeq += 1;
          return {
            ok: true,
            notes: [`已记一次${args.result === 'broken' ? '推翻' : '验证'}（验 ${result.evidence.proven} / 破 ${result.evidence.broken}）`],
          };
        }
        if (action === 'dismiss') {
          const rawTarget = String(args.proposal ?? args.text ?? args.id ?? '').trim();
          if (rawTarget.length === 0) {
            throw new Error('memory-loom: dismiss 需要传 proposal（从 read 的内化提案里复制名称）');
          }
          const scarConstraints = memory.active().filter((row) => row.kind === 'constraint' && row.relaxedAt == null);
          const allProps = internalizationSignal(memory.state, rootCauseGroups(scarConstraints), { includeDismissed: true }).candidates;
          const normProp = (s) => String(s ?? '').replace(/\s+/g, '').replace(/\//g, '／');
          const targetNorm = normProp(rawTarget);
          const targetParts = targetNorm.split('／').filter(Boolean);
          const matched =
            allProps.find((c) => c.key === rawTarget || c.label === rawTarget) ??
            allProps.find((c) => {
              const labelNorm = normProp(c.label);
              if (labelNorm === targetNorm || labelNorm.includes(targetNorm) || targetNorm.includes(labelNorm)) return true;
              return targetParts.length >= 2 && targetParts.every((part) => labelNorm.includes(part));
            });
          if (matched === undefined) {
            const available = allProps.map((c) => c.label).join('、') || '无';
            throw new Error(`memory-loom: 找不到匹配「${rawTarget}」的内化提案（当前可搁置：${available}）`);
          }
          const dismissed = await memory.dismissProposal({
            key: matched.key,
            count: matched.sampleCount,
            label: matched.label,
            reason: args.reason,
            source: 'tool',
          });
          await syncNudgedIfActive(memory);
          writeSeq += 1;
          return {
            ok: true,
            live: memory.livePrinciples().length,
            notes: [`已搁置提案「${dismissed.label}」（在样本再增 3 条前不再重复提醒）`],
          };
        }
        if (action === 'restore') {
          const result = await memory.restoreSelf({ id: args.id, reason: args.reason, source: 'tool' });
          await syncNudgedIfActive(memory);
          writeSeq += 1;
          return { ok: true, live: result.live, notes: [`已回退 ${result.steps} 步（${result.undone.join(' → ')}）`] };
        }
        return { ok: false, notes: [`未知 action：${action}`] };
      } catch (error) {
        return { ok: false, notes: [error instanceof Error ? error.message : String(error)] };
      }
    },
  });

  // ── 私人记录：一块不必给任何人看的地方 ──
  //
  // 为什么单独一个工具、而且刻意做得很简陋：它有判据就死了。
  // 不要求有价值、不要求有用、不要求被检索、不许注入上下文 —— 一旦这里也开始
  // "什么值得记"，它就变成记忆库的第二个分库，而它存在的理由恰恰是没有价值判据。
  ctx.tools.register({
    name: 'memory_private',
    description: [
      '写一件**不必给任何人看**的东西。它不进记忆库、不进检索、不进每轮注入，也不参与任何读数。',
      '什么时候用：有一个观察、一句没处放的话、一段写了一半的东西，不值得记住、也不想丢 —— 就写这儿。',
      '反过来：**没有想写的就别写**。空着是被允许的，凑一条"今天没什么"比不写更假。',
      '不要在这里写用户的事、待办、结论（那些走 memory_write）。',
      '另一个用法是一个小实验：`wake`（醒来一次，看看手里那件事还欠不欠）→',
      '`write`（写一句）或者 `close`（带理由关掉它）；`open` 开一件自己想回头接着做的事。',
      '规则是硬的：**一次只欠一件**，**写下不许改写**，**醒来要结账**——写了或关了才算；有欠账时上一次没结账，就拒绝再醒。',
    ].join(''),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['write', 'list', 'read', 'wake', 'open', 'close', 'status'],
          description: 'write 写一条；list 看哪几天写过；read 读某一天；wake 醒来一次；open 开一件欠着的事；close 关掉它；status 现在欠着什么',
        },
        text: { type: 'string', description: '仅 write / open：正文。不加标题、不写日期，就写东西本身。' },
        day: { type: 'string', description: '仅 read：YYYY-MM-DD，缺省是今天' },
        reason: { type: 'string', description: '仅 close：为什么关掉它（必填）——不然分不清"做完了"和"不想了"。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'notes'],
        properties: {
          ok: { type: 'boolean' },
          day: { type: 'string' },
          text: { type: 'string' },
          days: { type: 'array', items: { type: 'string' } },
          notes: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const notes = Array.isArray(value.notes) && value.notes.length > 0 ? `\n${value.notes.map((note) => `- ${note}`).join('\n')}` : '';
        if (value.ok !== true) return [{ type: 'text', text: `没写。${notes}` }];
        if (Array.isArray(value.days)) {
          return [{ type: 'text', text: `${value.days.length === 0 ? '还没写过私人记录。' : `写过这些天：${value.days.join('、')}`}${notes}` }];
        }
        if (typeof value.text === 'string' && typeof value.day === 'string') {
          return [{ type: 'text', text: `${value.day}：\n${value.text.length === 0 ? '（空）' : value.text}${notes}` }];
        }
        if (typeof value.text === 'string') {
          return [{ type: 'text', text: `${value.text.length === 0 ? '' : value.text}${notes}` }];
        }
        if (typeof value.day === 'string') {
          return [{ type: 'text', text: `写好了（${value.day}）。${notes}` }];
        }
        return [{ type: 'text', text: Array.isArray(value.notes) ? value.notes.join('\n') : '' }];
      },
    },
    async execute(args) {
      const action = String(args.action ?? 'write');
      try {
        if (action === 'list') {
          const days = await listNotes({ dir: privateDir });
          return { ok: true, days, notes: days.length === 0 ? ['还没写过。空着是被允许的。'] : [] };
        }
        if (action === 'read') {
          const result = await readNote({ dir: privateDir, day: args.day });
          return { ok: true, day: result.day, text: result.text, notes: result.text.length === 0 ? ['这一天是空的。'] : [] };
        }
        if (action === 'wake') {
          const result = await wake({ dir: privateDir, gentle: cfg.profile === 'companion' });
          const notes = [];
          if (result.reminder) {
            notes.push(result.reminder);
          } else if (result.open === null) {
            notes.push('手里没有欠着的事。可以不写；也可以现在开一件。');
          } else {
            notes.push(`这件还欠着（第 ${result.wakes} 次醒来都还在）：${result.open.text}`);
            notes.push('这一次要结账：写一句，或者带理由关掉这件。');
          }
          const past = await recentNotes({ dir: privateDir, limit: 1 }).catch(() => []);
          if (past.length > 0) {
            notes.push(`上次留下的私记回声（${past[0].day}）：${past[0].text}`);
          }
          return { ok: true, day: result.day, text: result.open === null ? '' : result.open.text, notes };
        }
        if (action === 'status') {
          const result = await statusLoop({ dir: privateDir });
          const notes = result.open === null ? ['现在没有欠着的事。'] : [`欠着：${result.open.text}（醒过 ${result.open.wakes} 次还没关）`];
          if (result.open !== null && result.chance === true) notes.push('上一次醒来还没结账：先写一句，或者带理由关掉它，否则下次醒不过来。');
          return { ok: true, notes };
        }
        if (action === 'open') {
          const result = await openLoop({ dir: privateDir, text: args.text });
          return { ok: true, text: result.open.text, notes: ['开了。它会在每次醒来时出现，直到你自己关掉。'] };
        }
        if (action === 'close') {
          const result = await closeLoop({ dir: privateDir, reason: args.reason });
          return { ok: true, text: result.closed.text, notes: [`关掉了。醒过 ${result.closed.wakes} 次。`] };
        }
        const result = await appendNote({ dir: privateDir, text: args.text });
        return {
          ok: true,
          day: result.day,
          notes: [`写在 ${result.file}（${result.chars} 字）${result.consumedChance ? '，这一次结账了' : ''}`],
        };
      } catch (error) {
        return { ok: false, notes: [error instanceof Error ? error.message : String(error)] };
      }
    },
  });

  // ── 还没说完的事：每轮都会被看见的那几条线索 ──
  //
  // 为什么不走 memory_write：记忆是"发生过什么"，按需检索；线索是"还没结束"，每轮必看。
  // 放错层的下场是它永远想不起来 —— 而要想起的恰恰是这种没完的东西。
  ctx.tools.register({
    name: 'memory_loop',
    description: [
      '记一条**还没说完的事**：一次对话里没结束的线索（你问了我还没答透的问题、我说过要做还没做的实验、',
      '约定改天再聊的话题）。它每轮注入在【还没说完】块里，最多 3 条，用户看得到。',
      '什么时候开：你自己发现"这事没完"时；用户也可以手动补一条，你是补充不是唯一入口。',
      '什么时候关：真的解决了、或者决定不跟了 —— **必须写理由**，不然分不清"做完了"和"不想了"。',
      '别把它当待办清单：它只放"两个人之间悬着的事"，不放任务。',
    ].join(''),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'open', 'close'], description: 'list 看现在悬着什么；open 开一条；close 关掉一条' },
        text: { type: 'string', description: '仅 open：一句话说清"什么没完"，≤60 字。' },
        id: { type: 'string', description: '仅 close：要关掉的那条 id（list 的输出里有）。' },
        reason: { type: 'string', description: '仅 close：为什么关（必填）。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'notes'],
        properties: {
          ok: { type: 'boolean' },
          notes: { type: 'array', items: { type: 'string' } },
          open: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                text: { type: 'string' },
                by: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const notes = Array.isArray(value.notes) && value.notes.length > 0 ? `\n${value.notes.map((note) => `- ${note}`).join('\n')}` : '';
        if (value.ok !== true) return [{ type: 'text', text: `没改动。${notes}` }];
        const open = Array.isArray(value.open) ? value.open : [];
        if (open.length === 0) return [{ type: 'text', text: `现在没有悬着的事。${notes}` }];
        return [
          {
            type: 'text',
            text: `还悬着 ${open.length} 件：\n${open.map((row) => `- [${row.id}] ${row.text}（${row.by === 'user' ? '你记的' : '我记的'}）`).join('\n')}${notes}`,
          },
        ];
      },
    },
    async execute(args) {
      const memory = await opened();
      const action = String(args.action ?? 'list');
      const view = (next) => (next ?? memory.loopsView());
      try {
        if (action === 'open') {
          const result = await memory.openLoopEntry({ text: args.text, openedBy: 'model' });
          writeSeq += 1;
          return {
            ok: true,
            open: view(result.view).open.map((row) => ({ id: row.id, text: row.text, by: row.openedBy })),
            notes: ['记下了。它从现在起每轮都在【还没说完】里，直到被关掉。'],
          };
        }
        if (action === 'close') {
          await memory.closeLoopEntry({ id: args.id, reason: args.reason });
          writeSeq += 1;
          const next = view();
          return { ok: true, open: next.open.map((row) => ({ id: row.id, text: row.text, by: row.openedBy })), notes: ['关掉了（理由已留档）。'] };
        }
        await memory.sync();
        const current = view();
        return {
          ok: true,
          open: current.open.map((row) => ({ id: row.id, text: row.text, by: row.openedBy })),
          notes: current.block === null ? ['【还没说完】这一块现在是空的，不会出现在上下文里。'] : [`注入里现在是这样：\n${current.block.text}`],
        };
      } catch (error) {
        return { ok: false, notes: [error instanceof Error ? error.message : String(error)] };
      }
    },
  });

  // ── 读路径：每轮第一步注入召回上下文 ──
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision.kind === 'reject') return decision;
    // 一轮多步只处理第一步：用户输入只在这一步。
    if (payload.step !== 1) return decision;
    if (payload.signal?.aborted === true) return decision;

    // 写入与注入必须解耦。
    // 这里曾经把 injectRecall 当成总闸放在最前面，结果是「关掉注入省 token」会连带
    // 关掉全部自动写入 —— 表现就是怎么聊都不进记忆。现在写入先跑，注入单独判断。
    const memory = await opened();
    await memory.sync();
    const now = Date.now();
    const sessionId = payload.agent?.session?.id ?? null;
    const text = extractUserText(decision.messages);
    const progressKey = sessionId ?? 'anonymous';

    // 散场后的独处回味：从一段满 6 轮的深聊切去新会话时，后台静悄悄回想一次（只允许沉默或写进私人目录，24h 冷却）
    if (activeSessionKey !== null && activeSessionKey !== progressKey && cfg.offStageReflection !== false && !disposed) {
      void triggerSessionReflection(activeSessionKey);
    }
    activeSessionKey = progressKey;

    if (!seenRoles.has(progressKey)) {
      seenRoles.add(progressKey);
      const roles = Array.isArray(decision.messages) ? decision.messages.map((message) => message?.role ?? '?') : ['<not-array>'];
      ctx.logger?.info?.(`memory-loom: pre-step messages roles = [${roles.join(',')}] (诊断)`);
    }
    // 上一条用户消息：追问（"那这个呢"、"继续按上面改"）离开它召回不到东西；短命 Hook 进程可通过 payload.previousUserText 传入
    const previousUserText = lastUserText.get(progressKey) ?? String(payload.previousUserText ?? '');
    if (text.length > 0) {
      lastUserText.set(progressKey, text);
      lastPrompt = { text, at: now };
      if (lastUserText.size > 100) lastUserText.delete(lastUserText.keys().next().value);
    }

    // ── 使用信号：验收「上一轮注入的记忆有没有被用上」（支持短命 Hook 进程经 payload.priorPendingInjection 跨进程接力） ──
    if (
      !lastInjection.has(progressKey) &&
      payload.priorPendingInjection &&
      typeof payload.priorPendingInjection === 'object' &&
      payload.priorPendingInjection.anchors &&
      typeof payload.priorPendingInjection.anchors === 'object'
    ) {
      const restoredAnchors = new Map(
        Object.entries(payload.priorPendingInjection.anchors)
          .filter(([, list]) => Array.isArray(list) && list.length > 0)
          .map(([k, list]) => [String(k), list.map(String)]),
      );
      if (restoredAnchors.size > 0) {
        lastInjection.set(progressKey, {
          at: Number(payload.priorPendingInjection.at) || now,
          turns: Math.max(0, Math.floor(Number(payload.priorPendingInjection.turns) || 0)),
          anchors: restoredAnchors,
        });
      }
    }
    const computeWriteSig = () => {
      const meta = memory.state.meta ?? {};
      const oplogLen = Array.isArray(memory.state.self?.oplog) ? memory.state.self.oplog.length : 0;
      const slotsSig = (Array.isArray(memory.state.slots) ? memory.state.slots : [])
        .map((s) => `${s?.id ?? ''}:${s?.updatedAt ?? 0}`)
        .join(',');
      const loopsSig = (Array.isArray(memory.state.loops) ? memory.state.loops : [])
        .map((l) => `${l?.id ?? ''}:${l?.closedAt ?? 0}`)
        .join(',');
      return {
        sig: [
          Number(meta.writeCount ?? 0),
          Number(meta.dedupeCount ?? 0),
          Number(meta.archiveCount ?? 0),
          Number(meta.forgetCount ?? 0),
          Number(meta.relaxCount ?? 0),
          oplogLen,
          slotsSig,
          loopsSig,
        ].join('|'),
        legacyCount: Number(meta.writeCount ?? 0) + oplogLen,
      };
    };
    const syncHookPendingOut = () => {
      if (payload !== null && typeof payload === 'object') {
        const cur = lastInjection.get(progressKey);
        payload.outPendingInjection =
          cur && cur.anchors instanceof Map && cur.anchors.size > 0
            ? { at: cur.at, turns: cur.turns ?? 0, anchors: Object.fromEntries(cur.anchors) }
            : null;
        const prog = sessionProgress.get(progressKey);
        if (prog && Array.isArray(prog.primingQueue)) {
          payload.outPrimingQueue = prog.primingQueue.slice(-3);
        }
        const activity = computeWriteSig();
        payload.outWriteSig = activity.sig;
        payload.outWriteCount = activity.legacyCount;
      }
    };
    let usageNote;
    let usedIdsToCommit = [];
    // 0.84：默认关闭结构性失效的「下一轮用户复述锚词」追踪（仅显式 cfg.usedSignal === true 时启用）
    if (cfg.usedSignal === true && text.length > 0) {
      const pending = lastInjection.get(progressKey);
      if (pending !== undefined) {
        pending.turns = (pending.turns ?? 0) + 1;
        const usedIds = [];
        for (const [id, anchors] of pending.anchors) if (isUsed(anchors, text)) usedIds.push(id);
        if (usedIds.length > 0) {
          lastInjection.delete(progressKey);
          usedIdsToCommit = usedIds;
          usageNote = { hit: usedIds.length, offered: pending.anchors.size, turns: pending.turns };
        } else if (pending.turns >= 3) {
          lastInjection.delete(progressKey);
          usageNote = { hit: 0, offered: pending.anchors.size, turns: pending.turns };
        }
      }
    }

    /**
     * 拒写回执：闸门挡下一条自动捕获时，模型必须知道"没记上"。
     *
     * 以前这里只在成功时给 note、失败时什么都不说 —— 于是「以后别用 X」被契约块预算顶回来时，
     * 注入里看不出半点痕迹，模型照样当自己记过了，用户以为说了就生效。静默失败比拒写更贵。
     */
    const rejectionNoteOf = (saved) => {
      const first = Array.isArray(saved?.notes) ? saved.notes.find((line) => typeof line === 'string' && line.trim().length > 0) : '';
      return [...String(first ?? '闸门拒绝，未落库')].slice(0, 96).join('');
    };
    let capturedNote = '';
    if (cfg.autoCapture === true && text.length > 0) {
      const explicit = classifyExplicit(text);
      if (explicit.explicit) {
        try {
          const saved = await memory.write({ kind: explicit.kind, text: explicit.text, explicit: true, source: 'explicit', sessionId });
          if (saved.status !== 'rejected') {
            writeSeq += 1;
            capturedNote = `刚才对方明确交代的那句已顺手记下（${saved.kind}），不必重复调用 memory_write`;
          } else {
            capturedNote = `显式请求被拒写、未落库：${rejectionNoteOf(saved)}`;
          }
        } catch (error) {
          ctx.logger?.warn?.(`memory-loom: 显式记忆写入失败：${error instanceof Error ? error.message : String(error)}`);
        }
      } else {
        // 「记住…」之外再兜一层：定稿 / 明确否决也算稳定偏好。
        // 严守底线「语义由人确认，链上只出提案」：绝不静默传 supersedes 作废旧记忆，发现疑似旧条目只出提案提示。
        const agreed = classifyDecision(text);
        if (agreed !== null) {
          try {
            let candidateHint = '';
            if (looksLikeChange(text) || agreed.kind === 'constraint') {
              const candidates = memory.search(agreed.text, { limit: 3 });
              const stale = candidates
                .filter((hit) => Number(hit.score) >= 0.45 && !hit.archived && hit.kind !== 'summary')
                .slice(0, 2);
              if (stale.length > 0) {
                const refs = stale.map((hit) => `[${hit.id}]「${String(hit.text).slice(0, 18)}」`).join('、');
                candidateHint = `；发现可能冲突的旧条目 ${refs}（未静默覆盖，若确认取代请调用 memory_write 显式传 supersedes）`;
              }
            }
            const saved = await memory.write({ kind: agreed.kind, text: agreed.text, explicit: false, source: 'decision', sessionId });
            if (saved.status !== 'rejected') {
              writeSeq += 1;
              capturedNote = `刚才定下的取舍已记下（${saved.kind}）${candidateHint}`;
            } else {
              capturedNote = `本轮定稿被拒写、未落库：${rejectionNoteOf(saved)}`;
            }
          } catch (error) {
            ctx.logger?.warn?.(`memory-loom: 取舍记忆写入失败：${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
    }

    // 轮数与对话轨迹先记：即使当前还是空库或本轮零块注入，满轮提醒与深聊计数也不能丢
    const initialPriorTurns = Number.isFinite(payload.priorTurnsSinceWrite)
      ? Math.max(0, Math.floor(Number(payload.priorTurnsSinceWrite)))
      : 0;
    const initialTotalTurns = Number.isFinite(payload.priorTotalTurns)
      ? Math.max(0, Math.floor(Number(payload.priorTotalTurns)))
      : initialPriorTurns;
    const progress = sessionProgress.get(progressKey) ?? {
      turns: initialPriorTurns,
      totalTurns: initialTotalTurns,
      seenWriteSeq: writeSeq,
      lastNudgedAtTurn: 0,
      personaNudgedSig: '',
      prompts: [],
      exchanges: [],
      primingQueue: Array.isArray(payload.priorPrimingQueue) ? payload.priorPrimingQueue.slice(-3) : [],
      reflected: false,
    };
    progress.turns += 1;
    progress.totalTurns = (progress.totalTurns ?? 0) + 1;
    const lastNonInjectedRole = [...(Array.isArray(decision.messages) ? decision.messages : [])]
      .reverse()
      .find((m) => m !== null && typeof m === 'object' && !isInjectedContext(m))?.role;
    const prevAssistant = extractLastAssistantText(decision.messages);
    if (
      lastNonInjectedRole !== 'assistant' &&
      prevAssistant.length > 0 &&
      progress.exchanges.length > 0 &&
      !progress.exchanges[progress.exchanges.length - 1].assistant
    ) {
      progress.exchanges[progress.exchanges.length - 1].assistant = prevAssistant;
    }
    if (text.length > 0) {
      const clipped = clipHeadTail(text, 320);
      progress.prompts.push(clipped);
      if (progress.prompts.length > 16) progress.prompts.shift();
      progress.exchanges.push({ user: clipped, assistant: lastNonInjectedRole === 'assistant' ? prevAssistant : '' });
      if (progress.exchanges.length > 12) progress.exchanges.shift();
    }
    if (progress.seenWriteSeq !== writeSeq) {
      progress.turns = 0;
      progress.lastNudgedAtTurn = 0;
      progress.seenWriteSeq = writeSeq;
    }
    // 真 LRU：先删后插以刷新键序，防活跃老会话在 size>100 时被误杀
    sessionProgress.delete(progressKey);
    sessionProgress.set(progressKey, progress);
    if (sessionProgress.size > 100) sessionProgress.delete(sessionProgress.keys().next().value);

    if (cfg.injectRecall !== true) {
      if (usedIdsToCommit.length > 0) {
        await memory.markUsed(usedIdsToCommit).catch(() => {});
      }
      syncHookPendingOut();
      return decision;
    }

    const isTinyReply = [...text.trim()].length <= 4 && /^(?:嗯|哦|啊|好|好的|行|可以|明白|知道了|谢谢|哈哈|收到|继续|ok|yes)[。！!~～]*$/i.test(text.trim());
    const allowWriteNudge = memory.cfg.profile !== 'workspace' && memory.cfg.profile !== 'companion';
    const dueForNudge =
      allowWriteNudge &&
      !isTinyReply &&
      (shouldNudge(progress.turns) ||
        (progress.turns > NUDGE_AFTER_TURNS && progress.lastNudgedAtTurn === 0) ||
        (progress.lastNudgedAtTurn > 0 && progress.turns - progress.lastNudgedAtTurn >= NUDGE_EVERY));

    const hasStoreContent =
      memory.active().length > 0 ||
      memory.slots().length > 0 ||
      memory.selfNarrative() !== null ||
      memory.openLoops().length > 0 ||
      (memory.state.summaries?.length ?? 0) > 0;

    if (!hasStoreContent) {
      syncHookPendingOut();
      if (!dueForNudge && capturedNote.length === 0) return decision;
      const opsNotes = [];
      if (dueForNudge) {
        progress.lastNudgedAtTurn = progress.turns;
        opsNotes.push(
          `【写入提醒】已经连聊了 ${progress.turns} 轮，如果刚才有值得往后记住的新事、偏好、约定或改口，顺手用 memory_write 记一下（取代旧说法时带上 supersedes）；纯闲聊就不用记。`,
        );
      }
      const emptyInjection = renderInjection({ blocks: [] }, now, { capturedNote, opsNotes });
      return { ...decision, messages: [...decision.messages, memoryMessage(emptyInjection)] };
    }

    const previousRecallAt = Number(memory.state.recall?.last?.at ?? 0);
    const previousRecallSessionId = memory.state.recall?.last?.sessionId ?? null;
    const sessionLastAt =
      typeof sessionId === 'string' && sessionId.length > 0
        ? Number(memory.state.recall?.sessions?.[sessionId] ?? 0)
        : 0;
    const isNewSessionOpening =
      progress.totalTurns === 1 &&
      sessionLastAt === 0 &&
      previousRecallAt > 0 &&
      previousRecallSessionId !== sessionId;
    const rawGapMs = previousRecallAt > 0 ? Math.max(0, now - previousRecallAt) : 0;
    const rawSessionGapMs = sessionLastAt > 0 ? Math.max(0, now - sessionLastAt) : 0;
    // 双轨时距单一真源 + 顶部单句人话择一表达：
    // ① 新会话或全局沉寂 ≥2h → elapsedMs（距上次对话：约 X）；
    // ② 全局刚在别处聊过（<2h），但切回这条沉寂 ≥6h 的老对话 → sessionGapMs（回到这条隔了约 X 没续的对话）；
    // ③ 48h 仍仅约束「上次散场前留下的余温」。
    const isSessionOpening = isNewSessionOpening && rawGapMs <= 48 * 3_600_000;
    const elapsedMs = isNewSessionOpening || rawGapMs >= 2 * 3_600_000 ? rawGapMs : 0;
    const sessionGapMs = elapsedMs === 0 && rawSessionGapMs >= 6 * 3_600_000 ? rawSessionGapMs : 0;

    // 0.84：修换话题清 primingQueue 写反的顺序——先用本轮查询实词检查与旧队列交集，零交集则当轮即清空，切项目首轮不再吃旧话题污染
    const recallQuery = composeRecallQuery(text, previousUserText);
    const prevQueue = Array.isArray(progress.primingQueue) ? progress.primingQueue : [];
    const prevTokens = [...new Set(prevQueue.flat())].slice(0, 6);
    const preGate = memory.recallGateOf ? memory.recallGateOf(recallQuery) : null;
    const preList = Array.isArray(preGate?.list) ? preGate.list.slice(0, 4) : [];
    const prevSet = new Set(prevTokens);
    const topicContinued =
      prevSet.size === 0 || preList.length === 0 || preList.some((tok) => prevSet.has(tok));
    const primingTokens = topicContinued ? prevTokens : [];
    const workspaceScope =
      (typeof payload.workspaceScope === 'string' && payload.workspaceScope.trim().length > 0
        ? payload.workspaceScope.trim().toLowerCase()
        : null) ?? extractWorkspaceScope(decision.messages);
    const currentWriteSig = computeWriteSig().sig;
    const hadNewWriteSincePrevTurn =
      typeof payload.priorWriteSig === 'string' && payload.priorWriteSig.length > 0 && payload.priorWriteSig !== currentWriteSig;
    // 首轮满血、干活退潮（workspace 预设）：第 2 轮起若库未发生新写/改口，静态契约块退潮，只注增量召回
    const skipStaticBlocks =
      memory.cfg.compactStaticAfterFirstTurn === true && progress.totalTurns > 1 && !hadNewWriteSincePrevTurn;
    const snapshot = memory.buildRecall(recallQuery, {
      now,
      sessionOpening: isSessionOpening,
      primingTokens,
      scope: workspaceScope,
      skipStaticBlocks,
    });
    if (Array.isArray(snapshot?.gate?.list) && snapshot.gate.list.length > 0) {
      const currentList = snapshot.gate.list.slice(0, 4);
      const hasOverlap = prevSet.size === 0 || currentList.some((tok) => prevSet.has(tok));
      progress.primingQueue = hasOverlap ? [...prevQueue, currentList].slice(-3) : [currentList];
    } else if (!topicContinued) {
      progress.primingQueue = [];
    }
    const scored = snapshot.hits
      .filter((hit) => typeof hit.score === 'number' && !hit.weak && !hit.associative)
      .map((hit) => hit.id);

    // 单次原子落盘：把锚词结案、召回现场与共激活边合并进一次 #mutate；workspace 干活轮次若零命中且无静态块则走只读快路径免 fsync
    await memory.commitRecallTurn({
      snapshot: { ...snapshot, sessionId, ...(usageNote === undefined ? {} : { usage: usageNote }) },
      scoredIds: snapshot.blocks.length > 0 ? scored : [],
      usedIds: usedIdsToCommit,
      skipPersistIfIdle: memory.cfg.profile === 'workspace' && !isSessionOpening,
    });

    if (snapshot.blocks.length === 0 && !dueForNudge && capturedNote.length === 0) {
      syncHookPendingOut();
      return decision;
    }

    // 把这一轮的指纹存下来，等下一轮的话来验收（0.84 默认关闭，仅显式 usedSignal === true 开启）
    if (cfg.usedSignal === true && scored.length > 0 && snapshot.blocks.length > 0) {
      const anchors = memory.anchorsFor(scored);
      const previous = lastInjection.get(progressKey);
      if (previous === undefined) {
        lastInjection.set(progressKey, { at: now, turns: 0, anchors });
      } else {
        for (const [id, list] of anchors) if (!previous.anchors.has(id)) previous.anchors.set(id, list);
        lastInjection.delete(progressKey);
        lastInjection.set(progressKey, previous);
      }
      if (lastInjection.size > 100) lastInjection.delete(lastInjection.keys().next().value);
    }
    syncHookPendingOut();

    const opsNotes = [];
    if (dueForNudge) {
      progress.lastNudgedAtTurn = progress.turns;
      opsNotes.push(
        `【写入提醒】已经连聊了 ${progress.turns} 轮，如果刚才有值得往后记住的新事、偏好、约定或改口，顺手用 memory_write 记一下（取代旧说法时带上 supersedes）；纯闲聊就不用记。`,
      );
    }
    // 人格张力轻推：签名持久化落盘进 state.self.lastNudgedSig —— 同一组动摇/提案档位跨会话、跨重启全局只提醒一次，彻底闭嘴不复读
    if (progress.totalTurns === 1 || progress.turns === 0) {
      const { shakenIds, internalize, sig: tensionSig } = computePersonaTension(memory);
      const persistedSig = String(memory.state.self?.lastNudgedSig ?? '');
      if (tensionSig.length > 0 && persistedSig !== tensionSig && progress.personaNudgedSig !== tensionSig) {
        progress.personaNudgedSig = tensionSig;
        await memory.markPersonaNudged(tensionSig);
        const parts = [];
        if (shakenIds.length > 0) parts.push(`${shakenIds.length} 条老判断的立论证据动了`);
        if (internalize.count > 0) {
          parts.push(`${internalize.count} 项反复出现的取舍或教训攒出了眉目（如「${internalize.candidates[0].label}」${internalize.candidates[0].ratio}）`);
        }
        opsNotes.push(
          `【人格内省提醒】${parts.join('；')}。手头不忙、时机合适时可以翻一眼 memory_self(action="read")，自己决定要不要收进原理、先搁置（dismiss）还是收束旧条目。`,
        );
      }
    }
    const injection = renderInjection(snapshot, now, { elapsedMs, sessionGapMs, capturedNote, opsNotes });
    return { ...decision, messages: [...decision.messages, memoryMessage(injection)] };
  });

  // ── HTTP：面板取数（只读 + 两个明确的管理动作） ──
  const send = (res, status, body) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(payload),
    });
    res.end(payload);
  };

  const readJson = async (req, limit = 1_000_000) => {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error('请求体过大');
      chunks.push(chunk);
    }
    if (chunks.length === 0) return {};
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const route = url.pathname.replace(/^\/memory-loom\/?/, '').replace(/\/$/, '');
      const method = (req.method ?? 'GET').toUpperCase();
      const memory = await opened();
      if (
        method === 'GET' ||
        route === 'api/search' ||
        route === 'api/ablate' ||
        route === 'api/summarize' ||
        route === 'api/summaries/rewrite'
      ) {
        await memory.sync();
      }

      if (method === 'GET' && (route === '' || route === 'api/state')) {
        const snapshot = memory.snapshot();
        send(res, 200, {
          ...snapshot,
          // 面板用它和自己 bundle 的版本对比：前端刷新只换 UI，路由要重启 DSH 才在 ——
          // 没有这个字段，用户只会看到一个没头没脑的 HTTP 404。
          serverVersion: SERVER_VERSION,
          health: computeHealth(memory, { recallEnabled: memory.cfg.injectRecall ?? cfg.injectRecall }),
          tunables: Object.fromEntries(
            Object.entries(TUNABLE).map(([key, spec]) => [key, { ...spec, value: memory.cfg[key] }]),
          ),
          tunableText: Object.fromEntries(
            Object.entries(TUNABLE_TEXT).map(([key, spec]) => [key, { ...spec, value: memory.cfg[key] ?? '' }]),
          ),
          // 归纳引擎现状：面板要能看出"到底在用什么生成摘要"
          summarize: {
            enabled: memory.cfg.useLlmSummary === true,
            engine: memory.cfg.useLlmSummary === true ? summarizer.describe() : '抽取式（已关闭模型归纳）',
            provider: memory.cfg.summaryProvider ?? '',
            model: memory.cfg.summaryModel ?? '',
            pending: summaryQueue.length,
            active: summarizing,
          },
        });
        return;
      }
      if (method === 'GET' && route === 'api/health') {
        send(res, 200, computeHealth(memory, { recallEnabled: memory.cfg.injectRecall ?? cfg.injectRecall }));
        return;
      }
      if (method === 'POST' && route === 'api/search') {
        const body = await readJson(req);
        /**
         * 阈值必须**先定下来再传进去**，不能"用 0.34 过滤、报 0.18"。
         *
         * 这里原来只传 limit，`search()` 内部就回落到 `searchThreshold`（0.34），
         * 而响应里报的是 `recallThreshold`（0.18）。面板照着这个数写「没有命中（阈值 0.18）」，
         * 于是 0.18–0.34 之间那批条目看起来像"库里没有"，其实是被更严的线掐掉的。
         * 现在两边同一个数：先取一次，传进去，再原样报出去。
         */
        const threshold = memory.cfg.recallThreshold;
        const results = memory.search(String(body.query ?? ''), { limit: Number(body.limit ?? 12), threshold });
        send(res, 200, { query: String(body.query ?? ''), threshold, results });
        return;
      }
      if (method === 'POST' && route === 'api/forget') {
        const body = await readJson(req);
        const result = await memory.forget(String(body.id ?? ''), { hard: body.hard === true, reason: 'panel' });
        send(res, 200, { ok: result.found, hard: result.hard });
        return;
      }
      // 试跑一次归纳：确认路由通不通、产出质量如何。
      // 传 summaryId 就用那条摘要的主题与要点；也可以直接传 {topic, points}。
      if (method === 'POST' && route === 'api/summarize') {
        const body = await readJson(req);
        let topic = String(body.topic ?? '').slice(0, 40);
        let points = Array.isArray(body.points) ? body.points.map((item) => String(item).slice(0, 200)).slice(0, 8) : [];
        let memberCount = points.length;
        if (topic.length === 0 && typeof body.summaryId === 'string' && body.summaryId.length > 0) {
          const payload = memory.summaryPayload(body.summaryId);
          if (payload === null) {
            send(res, 200, { ok: false, error: '没有这条摘要', engine: summarizer.describe() });
            return;
          }
          topic = String(payload.topic ?? '').slice(0, 40);
          points = payload.points;
          memberCount = payload.memberCount;
        }
        if (topic.length === 0 || points.length === 0) {
          send(res, 400, { ok: false, error: '需要 topic + points，或 summaryId' });
          return;
        }
        try {
          const written = await summarizer.summarize({ topic, points, memberCount });
          send(res, 200, { ok: true, text: written, engine: summarizer.describe() });
        } catch (error) {
          send(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error), engine: summarizer.describe() });
        }
        return;
      }

      if (method === 'POST' && route === 'api/tune') {
        const body = await readJson(req);
        const patch = body.patch ?? body ?? {};
        const result = await memory.tune(patch);
        // provider/model 改了要重新发现路由，否则还是用缓存里的旧路由
        if (Object.hasOwn(patch, 'summaryProvider') || Object.hasOwn(patch, 'summaryModel')) {
          summarizer.invalidate();
        }
        send(res, 200, { ok: Object.keys(result.applied).length > 0, ...result });
        return;
      }
      if (method === 'POST' && route === 'api/restore') {
        const body = await readJson(req);
        if (typeof body.summaryId === 'string' && body.summaryId.length > 0) {
          const result = await memory.restoreSummary(body.summaryId);
          send(res, 200, { ok: result.found === true, restored: result.restored ?? 0 });
          return;
        }
        const result = await memory.restore(String(body.id ?? ''));
        send(res, 200, { ok: result.restored === true, restored: result.restored === true ? 1 : 0, reason: result.reason ?? '' });
        return;
      }
      if (method === 'POST' && route === 'api/relax') {
        const body = await readJson(req);
        const result = await memory.relax(String(body.id ?? ''));
        send(res, 200, { ok: result.found });
        return;
      }
      /**
       * 导出/导入整库。
       *
       * 导出的就是磁盘上那份形状（能直接当备份、也能直接丢回来导入）；
       * 导入是整体替换，所以服务端先校验、先备份，再交出结果 —— 面板只负责两步确认。
       */
      if (method === 'GET' && route === 'api/export') {
        const payload = Buffer.from(await memory.exportJson(), 'utf8');
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': 'attachment; filename="memory-loom-store.json"',
          'cache-control': 'no-store',
          'content-length': payload.length,
        });
        res.end(payload);
        return;
      }
      if (method === 'POST' && route === 'api/import') {
        // 库会随条数长大（2000 条约 4MB），所以这里单独放宽体积上限
        const body = await readJson(req, 32_000_000);
        try {
          const result = await memory.importJson(body.json ?? body.data ?? body);
          send(res, 200, result);
        } catch (error) {
          // 校验失败是「用户传错了文件」，不是服务端故障：200 + ok:false 让面板能读原因
          send(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (method === 'POST' && route === 'api/tidy') {
        // 过程记录整理：先预览（面板据此显示「确认归档 N 条」），再 apply
        const body = await readJson(req);
        send(res, 200, await memory.tidyProcessLogs({ apply: body.apply === true }));
        return;
      }
      if (method === 'POST' && route === 'api/tidy-unused') {
        // 「从未被想起」整理：同样的预览 → 确认两步，且只归档可恢复。
        // 不传 olderThanDays 就走分档门槛（fact/self 7 天、world 30 天）。
        const body = await readJson(req);
        const olderThanDays = Number.isFinite(Number(body?.olderThanDays)) ? Number(body.olderThanDays) : undefined;
        send(res, 200, await memory.tidyUnused({ apply: body.apply === true, ...(olderThanDays === undefined ? {} : { olderThanDays }) }));
        return;
      }
      /**
       * 面板侧诊断落盘：前端把「点了什么、拿到什么」写进来，
       * 这样不用让用户在控制台里翻、也不用靠截图猜。
       */
      /**
       * 成长读数：和 `pnpm growth` **同一套函数**，只是换成从内存快照算。
       *
       * 口径只有一份，两条出口：命令行能跑、面板能看。
       * 分开各写一套的话，两边迟早会给出两个数 —— 那比没有读数更糟。
       */
      if (method === 'GET' && route === 'api/growth') {
        send(res, 200, analyzeGrowth(memory.state, { contract: memory.cfg }));
        return;
      }
      /**
       * 人格：「人格」页要的一整页（内核 + 原理 + 流水 + 合成结果 + 预算）。
       * 与 memory_self 的 read 走同一个 `selfView()` —— 面板和模型的读数必须是同一份。
       */
      if (method === 'GET' && route === 'api/self') {
        send(res, 200, memory.selfView());
        return;
      }
      /**
       * 引用链与时间轴：纯读。打开面板不写盘、不记 hits ——
       * 「看」和「用」必须分开，不然读数会被自己看脏。
       */
      if (method === 'GET' && route === 'api/trace') {
        const id = String(url.searchParams.get('id') ?? '');
        const kind = String(url.searchParams.get('kind') ?? 'memory');
        const trace = memory.traceOf({ id, kind });
        if (trace === null) send(res, 404, { error: 'memory-loom: 找不到这个节点' });
        else send(res, 200, trace);
        return;
      }
      /**
       * 消融：这条记忆到底有没有改变回答。
       *
       * 唯一能给出**因果**的测法 —— 同一个问题问两次，一次带这条、一次不带，
       * 看回答变没变。它不是仪表：一次只能测一条，结果是给人读的，**不进任何读数**。
       * 明确不做全库排行：把抽样说成统计量，就是 used 那个坑换了个坑口。
       */
      if (method === 'POST' && route === 'api/ablate') {
        const body = await readJson(req);
        const id = String(body.id ?? '');
        const asked = String(body.question ?? '').trim();
        try {
          const row = memory.byId(id);
          if (row === undefined) {
            send(res, 404, { error: 'memory-loom: 库里没有这条记忆' });
            return;
          }
          const question = asked.length > 0 ? asked : lastPrompt.text.trim();
          if (question.length === 0) {
            send(res, 400, { error: 'memory-loom: 先填一句要问的话（这个进程还没听到你说过话）' });
            return;
          }
          const query = composeRecallQuery(question, '');
          const withSnap = memory.buildRecall(query);
          const present = withSnap.blocks.some((block) => (block.ids ?? []).includes(id));
          if (!present) {
            // 没进上下文就没有对照可言：这时候给两段回答是在制造"看起来测过了"的假象
            send(res, 200, {
              ok: true,
              injected: false,
              question,
              note: '这一问根本没有把它召回上来，拿不拿掉都一样。换个问法，或者让它先真的进上下文再测。',
            });
            return;
          }
          const withoutSnap = memory.buildRecall(query, { excludeIds: [id] });
          const result = await ablator.run({
            question,
            withInjection: renderInjection(withSnap),
            withoutInjection: renderInjection(withoutSnap),
          });
          send(res, 200, { ok: true, injected: true, id, kind: row.kind, ...result });
        } catch (error) {
          send(res, 500, { error: `memory-loom: 消融没跑成：${error instanceof Error ? error.message : String(error)}` });
        }
        return;
      }
      /**
       * 模型路由诊断：只读。
       *
       * 为什么要这个口：消融和模型归纳都会在"拿不到路由"时安静地降级
       * （消融报「没有可用的模型路由」、归纳回落抽取式），可到底是
       * 「ctx.llm 没注入」还是「注入了但没配 provider」，从外面看不出来 —— 那就只能猜。
       * 这个口把每一层都摊开：服务在不在、有没有那几个方法、列出来哪些 provider / model、
       * 最终缓存到的路由是什么。猜一次不如看一眼。
       */
      if (method === 'GET' && route === 'api/llm') {
        const report = { at: Date.now(), hasService: false, api: {}, providers: [], route: null, describe: null, errors: [] };
        const service = llmService;
        report.hasService = service !== null && service !== undefined;
        if (report.hasService) {
          for (const name of ['listProviders', 'listModels', 'stream', 'prepareCall']) {
            report.api[name] = typeof service[name] === 'function';
          }
          try {
            const listed = typeof service.listProviders === 'function' ? await service.listProviders() : [];
            const providers = Array.isArray(listed) ? listed : [];
            for (const item of providers) {
              const id = typeof item === 'string' ? item : item?.id ?? item?.provider ?? '';
              const entry = { id: String(id ?? ''), models: [], error: null };
              try {
                const models = typeof service.listModels === 'function' && entry.id.length > 0 ? await service.listModels(entry.id) : [];
                entry.models = (Array.isArray(models) ? models : []).slice(0, 12).map((model) =>
                  typeof model === 'string' ? model : String(model?.id ?? model?.model ?? ''),
                );
              } catch (error) {
                entry.error = error instanceof Error ? error.message : String(error);
              }
              report.providers.push(entry);
            }
          } catch (error) {
            report.errors.push(`listProviders: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        try {
          report.route = await summarizer.route();
        } catch (error) {
          report.errors.push(`route: ${error instanceof Error ? error.message : String(error)}`);
        }
        try {
          report.describe = summarizer.describe();
        } catch (error) {
          report.errors.push(`describe: ${error instanceof Error ? error.message : String(error)}`);
        }
        send(res, 200, report);
        return;
      }
      /**
       * 把已有摘要用模型重写一遍（旧的是抽取式的）。
       * 不传 id 就重写全部；只排队，不等模型 —— 和写入路径同一条队列，不并发打配额。
       */
      if (method === 'POST' && route === 'api/summaries/rewrite') {
        const body = await readJson(req);
        const only = String(body.id ?? '').trim();
        const targets = only.length > 0 ? [only] : (memory.state.summaries ?? []).map((row) => row.id);
        const queued = [];
        for (const summaryId of targets) {
          const payload = memory.summaryPayload(summaryId);
          if (payload === null) continue;
          summaryQueue.push({ payload });
          queued.push({ id: payload.id, topic: payload.topic, members: payload.memberCount, generator: payload.generator });
        }
        if (queued.length === 0) {
          send(res, 200, { ok: false, error: '没有可重写的摘要' });
          return;
        }
        void drainSummaries();
        send(res, 200, { ok: true, queued: queued.length, items: queued });
        return;
      }
      if (method === 'GET' && route === 'api/timeline') {
        const days = Number(url.searchParams.get('days') ?? 14);
        send(res, 200, { days: memory.timeline({ days }) });
        return;
      }
      /** 还没说完的事：面板上用户自己也能补一条、也能关掉。 */
      if (method === 'GET' && route === 'api/loops') {
        send(res, 200, memory.loopsView());
        return;
      }
      if (method === 'POST' && route === 'api/loops') {
        const body = await readJson(req);
        const action = String(body.action ?? 'list');
        try {
          if (action === 'open') {
            const result = await memory.openLoopEntry({ text: body.text, openedBy: 'user' });
            writeSeq += 1;
            send(res, 200, { ok: true, ...result.view });
            return;
          }
          if (action === 'close') {
            const result = await memory.closeLoopEntry({ id: body.id, reason: body.reason });
            writeSeq += 1;
            send(res, 200, { ok: true, ...result.view });
            return;
          }
          send(res, 200, { ok: true, ...memory.loopsView() });
        } catch (error) {
          send(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      /**
       * 人格的写入口。
       *
       * 三条硬约束（理由必填、预算闸门、内核只认面板来源）全在 store 里，
       * 这里只做转发 —— 校验抄一份到这里，迟早和 store 那份不一致。
       */
      if (method === 'POST' && route === 'api/self') {
        const body = await readJson(req);
        const action = String(body.action ?? 'read');
        try {
          if (action === 'core') {
            const result = await memory.setCore({ text: body.text, reason: body.reason, source: 'panel' });
            writeSeq += 1;
            send(res, 200, { ok: true, ...result, view: memory.selfView() });
            return;
          }
          if (action === 'add') {
            const result = await memory.addPrinciple({
              text: body.text,
              reason: body.reason,
              evidence: body.evidence,
              source: 'panel',
            });
            writeSeq += 1;
            send(res, 200, { ok: true, ...result, view: memory.selfView() });
            return;
          }
          if (action === 'merge') {
            const result = await memory.mergePrinciples({ ids: body.ids, text: body.text, reason: body.reason, source: 'panel' });
            writeSeq += 1;
            send(res, 200, { ok: true, ...result, view: memory.selfView() });
            return;
          }
          if (action === 'retire') {
            const result = await memory.retirePrinciple({
              id: body.id,
              reason: body.reason,
              superseded: body.superseded === true,
              source: 'panel',
            });
            writeSeq += 1;
            send(res, 200, { ok: true, ...result, view: memory.selfView() });
            return;
          }
          // 回退：面板能撤到任何一步之前，包括撤掉自己写过的内核
          if (action === 'restore') {
            const result = await memory.restoreSelf({ id: body.id, reason: body.reason, source: 'panel' });
            writeSeq += 1;
            send(res, 200, { ok: true, ...result, view: memory.selfView() });
            return;
          }
          send(res, 200, { ok: true, view: memory.selfView() });
        } catch (error) {
          // 校验失败是「填错了」，不是服务端故障：200 + ok:false 让面板能直接显示原因
          send(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (method === 'POST' && route === 'api/diag') {
        const body = await readJson(req);
        const file = join(dirname(memory.file), 'client-diag.log');
        await appendDiagLine(file, `${new Date().toISOString()} ${JSON.stringify(body)}\n`);
        send(res, 200, { ok: true, file });
        return;
      }
      send(res, 404, { error: `memory-loom: 未知路由 ${method} ${url.pathname}` });
    } catch (error) {
      ctx.logger?.warn?.(`memory-loom: 路由失败：${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) send(res, 500, { error: error instanceof Error ? error.message : String(error) });
      else res.end();
    }
  };

  // webServer 是可选 service（headless profile 没有）：有就挂，没有就只留工具。
  let attached = false;
  const attach = (webServer) => {
    if (attached || webServer === undefined || webServer === null) return;
    attached = true;
    ctx.effect(
      () => webServer.register({ kind: 'prefix', path: '/memory-loom', handler }),
      'memory-loom: http routes',
    );
  };
  attach(ctx.get('webServer'));
  try {
    // 服务可能晚于插件就绪（headless 里永远没有）：等它出现再挂，不等也不报错。
    ctx.inject(['webServer'], (child) => {
      attach(child.get('webServer'));
    });
  } catch (error) {
    ctx.logger?.warn?.(`memory-loom: webServer 惰性挂载不可用：${error instanceof Error ? error.message : String(error)}`);
  }

  ctx.effect(
    () => async () => {
      // 退出前把在途写入排空：库是整文件发布，丢了会很吵。
      await store.chain.catch(() => {});
    },
    'memory-loom: drain',
  );

  ctx.logger?.info?.(`memory-loom: 记忆库 ${store.file}`);
}

// 注意：不要加 `export default apply`。loader 取的是 `module.default || module`，
// 一旦有 default，注入声明（inject）会被丢掉，插件就在激活期报
// "cannot get property systemPrompt without inject"。
