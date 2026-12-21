/**
 * 记忆库：存储 + 写路径治理 + 读路径召回。
 *
 * 和「旧识」的对应关系（同一套口径，介质从 SQLite 换成单个 JSON 文件）：
 * - `memories`：提炼后的事实短句（不存对话原文），带 actor / event_date / scene /
 *   significance / hits / archived_at；`status` 实现软删归档，`relaxedAt` 是约束解除，
 *   不是删除 —— 被放宽的约束留在活跃集里留档。
 * - `slots`：覆盖式状态槽位（entity × attr 唯一），不参与淘汰。
 * - `summaries`：滚动摘要位（本插件不自动生成，留给上层写入，健康灯会如实说 empty）。
 * - `events`：只增的机制埋点，回答「去重到底有没有用」这类问题。
 * - `recall`：最近一次召回现场（查询、逐条得分、注入了哪些块），面板据此可视化。
 *
 * 并发：所有写操作串行化（`#mutate`），文件用「同目录临时文件 + fsync + rename」原子发布。
 * 读操作不加锁 —— 读的是内存快照，加锁换不到正确性。
 *
 * @module dsh-memory-loom/store
 */

import { copyFile, mkdir, open as openFile, readFile, readdir, rename, stat as statFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describeAge, findEventDate, hasNegation, isoDay, looksLikeChange, looksLikeProcessLog, similarity, isSameClaim, stripClaimFraming, tokenize } from './text.js';
import { planSummaries, labelOf, isGenericLabel } from './summary.js';
import { buildCorpus, bm25Score, coverageScore, contentTokens, idfOf, isStopToken, isFunctionEdgeBigram } from './rank.js';
import { anchorsOf } from './usage.js';
import { expandQueryTokens } from './aliases.js';
import { coActivate, pruneEdges, visibleEdges, graphStats, strengthOf } from './graph.js';

/** 记忆种类。`self` 是「她的经历」一类第一人称条目，保留原项目的分层。 */
export const KINDS = ['fact', 'world', 'constraint', 'episode', 'self', 'slot', 'choice'];

/**
 * 「同根因」门槛：两条约束讲的是不是同一件事。
 *
 * 0.18 落在真实库实测出来的空隙里：讲同一件事的那对相似度 0.28，其余任意两对都 ≤ 0.09。
 * 这个数同时被成长读数（`lib/growth.js` 的 `rootCauseThreshold` 默认值）引用 ——
 * 写入期提示和事后度量必须是同一把尺子，否则会出现「写的时候没提醒、事后又说它俩同根因」，
 * 两句话互相打脸，人就再也不信任何一句。
 */
export const SAME_ROOT_THRESHOLD = 0.18;

/**
 * `archivedReason` 的合法取值。
 *
 * 为什么要有这个枚举：它是**统计口径**，不是备注栏。2026-11-07 有一次手工归档把整段说明
 * 写进了这个字段（"四项待优化已全部实现（restore、摘要可检索…），这条结论已过期"），
 * 于是按原因分组时它自成一类，而真正的原因（过期）反而看不出去了。
 *
 * 不认识的原因不丢，也不冒充：归到 `other`，原文进事件 `detail`。
 */
export const ARCHIVE_REASONS = new Set([
  'superseded',
  'capacity',
  'world-capacity',
  'summarized',
  'bulk-log',
  'unused',
  'explicit',
  'panel',
  'other',
]);

/**
 * 把任意输入收敛成一个合法 `archivedReason`。
 * @returns {{reason: string, detail: string|null}}
 */
export function normalizeArchiveReason(raw) {
  const text = String(raw ?? '').trim();
  if (text.length === 0) return { reason: 'explicit', detail: null };
  if (ARCHIVE_REASONS.has(text)) return { reason: text, detail: null };
  return { reason: 'other', detail: text.slice(0, 200) };
}


/** 会被淘汰的 kind：world / constraint / explicit 永久豁免（原项目口径）。 */
/**
 * 可淘汰 / 可压缩的种类。**这里永远不该出现 `summary`** ——
 * 摘要不能再被压成摘要（两代封顶），有测试盯着这一条。
 */
export const EVICTABLE = new Set(['fact', 'self']);

/**
 * 「从未被想起」整理的**分档**门槛（天）。
 *
 * 为什么分档、而不是一刀切排除 world：真实库体检里 `hits = 0` 的 38 条中，
 * **fact 一条都没有**（11 条全被召回过了），而 world 占了 27 条 ——
 * 也就是说死重的主体恰恰是 world，把它一刀切排除之后，这个功能在真实库上挑不出东西。
 *
 * 但 world 里也真有"长期设定"（形态、否决、偏好），它们本来就该常驻、不该按热度淘汰，
 * 所以给它更长的耐心：30 天。没被召回不是因为不重要，可能是还没遇到那个问题。
 *
 * `episode` / `constraint` / `slot` 不在表里 = 永不入选：
 * 共同经历不可再生、约束和槽位每轮无条件注入（`hits` 的语义跟别的层根本不是一回事）。
 */
/**
 * `self`（自体踩坑与工作习惯反思）给 21 天宽限：它介于琐碎事实（7 天）与长期世界设定（30 天）之间，
 * 是提炼行事原理的主要原料，7 天就进死重候选会在攒够同类样本前先把前几次教训扫掉。
 */
const UNUSED_DAYS = { fact: 7, self: 21, world: 30 };

/** 容量与阈值默认值。全部可被插件 config 覆盖。 */
/**
 * 面板可调的参数与合法区间。
 *
 * 只开放"调手感"的旋钮；storePath / 物理删除相关的不开放 ——
 * 在界面上点两下就把库写坏，是比"没有调参入口"严重得多的问题。
 */
export const TUNABLE = {
  maxActiveMemories: { min: 100, max: 20000, step: 100, label: '活跃上限' },
  maxArchive: { min: 0, max: 5000, step: 100, label: '归档上限' },
  compactAt: { min: 0, max: 20000, step: 100, label: '压缩触发线' },
  summaryMinMembers: { min: 3, max: 50, step: 1, label: '成簇最少条数' },
  maxWorld: { min: 20, max: 5000, step: 20, label: 'world 上限' },
  dedupeThreshold: { min: 0.5, max: 0.99, step: 0.01, label: '查重阈值' },
  recallThreshold: { min: 0.05, max: 0.9, step: 0.01, label: '召回阈值' },
  halfLifeDays: { min: 1, max: 365, step: 1, label: '半衰天数' },
  edgeMaxDegree: { min: 2, max: 64, step: 1, label: '单点关系上限' },
  edgeMinWeight: { min: 0.05, max: 8, step: 0.05, label: '关系存活阈值' },
  recallMinContentTokens: { min: 0, max: 6, step: 1, label: '检索最少内容词' },
};

/**
 * 夹取一个可调参数；非法值返回 null（调用方据此报错）。
 * @param {string} key
 * @param {unknown} value
 * @returns {number|null}
 */
export function clampTunable(key, value) {
  const spec = TUNABLE[key];
  if (spec === undefined) return null;
  const numeric = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(numeric)) return null;
  return Math.min(spec.max, Math.max(spec.min, numeric));
}

/**
 * 面板可调的**文本型**参数（只能填字符串的那几个）。
 * 与 TUNABLE 同一套思路：白名单 + 长度校验，不留后门。
 */
export const TUNABLE_TEXT = {
  summaryProvider: { label: '归纳 provider', maxLength: 120 },
  summaryModel: { label: '归纳 model', maxLength: 120 },
};

/**
 * 校验一个文本型可调参数。
 * @param {string} key
 * @param {unknown} value
 * @returns {string|null}
 */
export function clampTunableText(key, value) {
  const spec = TUNABLE_TEXT[key];
  if (spec === undefined) return null;
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw.length === 0) return '';
  if (raw.length > spec.maxLength) return raw.slice(0, spec.maxLength);
  return raw;
}

export const DEFAULTS = {
  storePath: '',
  maxActiveMemories: 2000,
  maxArchive: 500,
  eventsKeep: 5000,
  /** 高频召回埋点（recall / recall.entries）独立配额：留够约 100 轮取证窗口，不冲掉低频写入/改写/归档历史 */
  recallEventsKeep: 200,
  dedupeThreshold: 0.72,
  /** 主动压缩触发线：活跃条数到这个数就开始把同主题冗余归纳掉（不必等到硬上限） */
  compactAt: 1200,
  /** 压缩总开关。关掉之后 #compact 一行都不跑（测试与"我就想看原始条目"的场景用）。 */
  compactEnabled: true,
  /** 压缩冷却：距上次超过这么久、或新增这么多条，才跑一次聚类（聚类要遍历，不能每写一条都跑）。 */
  compactCooldownMs: 600_000,
  compactDelta: 20,
  /** 与簇主题相似度低于这个地板的成员不进摘要 —— 留作例外。 */
  summaryOutlierFloor: 0.18,
  /** 被摘要回考踢回的成员，多少天内不再进候选（免得同一个簇下一轮又把它吸回去）。 */
  compactBlockDays: 7,
  /** 一簇至少多少条才值得归纳 */
  summaryMinMembers: 6,
  /** 一条摘要最多几个要点 */
  summaryPoints: 4,
  /** 一次最多归纳几簇（避免一次写入做太多活） */
  summaryClusterLimit: 4,
  /** 摘要保留条数上限 */
  maxSummaries: 60,
  /**
   * world 的上限。
   *
   * **240 → 600（0.76.0）**。这是一次改判，理由是说清自己的：
   *
   * 我之前反对提高它（"240 条里 117 条从没被召回，把抽屉做大不解决为什么会有这么多"）。
   * 真去把 240 条看了一遍，那个判断是错的：
   * - 里面只有 12 条是"某版本已 push"这种发布记录，其余 228 条是**方法、设定、实测结论**；
   * - 而 world 根本不是"每轮常驻"的层——它每次只按相关度注入 topK 3 条，
   *   成本是检索候选集和 store.json 体积（40k 字 / 2.4MB），不是每轮的上下文。
   *
   * 240 这个数是当年按"常驻设定池"拍的，跟它现在的用途（共享知识池）不符。
   * 满了就挤掉一条真结论 —— 那不是容量管理，那是随机删除。
   *
   * 真正该分流的不是"多出来的"，是**发布记录混进了知识池**（见 `looksLikeReleaseNote` 的提示）。
   */
  maxWorld: 600,
  /**
   * 世界层的"同一件事的另一版"体检线（见 `#nearWorldSibling`）。
   *
   * 为什么不用现成的两条线：`searchThreshold` 0.34 是"相关"，报它等于每写一条都狼来了；
   * `dedupeThreshold` 0.72 是"同一件事"，那一段已经走查重。
   * 0.4 是量出来的（2026-12-01，库里 240 条活跃 world 两两比对）：
   * 0.5 线上有 0 对——规则形同虚设；0.4 线上 6 对，逐对看过全是该合并的
   * （「回放扫描 0.2.0 基线」vs「0.2.1 基线」、「0.57.0 已 push」vs「0.57/0.58/0.59 已收口」这类）。
   */
  worldSiblingThreshold: 0.4,
  /** 破坏性操作（物理删除归档）前留几份备份 */
  backupKeep: 3,
  /** 两次备份的最小间隔，避免频繁写盘 */
  backupIntervalMs: 600_000,
  /** 单次压缩最多看多少条（按权重取高的一侧），保证有界 */
  summarySampleLimit: 800,
  /** 归纳只压缩权重靠后的部分：最高的这一比例保持活跃（重要结论不该被 absorb） */
  compactKeepRatio: 0.3,
  /** 是否允许用模型重写摘要（store 只负责通知，真正调模型在上层） */
  useLlmSummary: true,
  recallThreshold: 0.18,
  /** 检索覆盖度阈值：问句里混着高频词，低于这个值基本是瞎猜 */
  searchThreshold: 0.34,
  weakMargin: 1.3,
  recallTopK: 3,
  worldTopK: 3,
  episodeTop: 2,
  constraintLimit: 12,
  slotLimit: 12,
  halfLifeDays: 30,
  maxTextLength: 400,
  /**
   * 共激活图（`edges`）的参数。
   *
   * 这一层**只观测、不参与注入决策**：边只影响面板怎么画，不影响哪条记忆被召回。
   * 先让它跑一段时间，看长出来的关系是不是真的有意义，再决定要不要让它反过来影响召回。
   *
   * - `coActivate: false` 可整层关掉（老库、或用户不想让库再多这一层数据）
   * - `edgeFanout`：一轮召回最多让前几条参与配对（8 条 = 28 对），防噪声灌图
   * - `edgeMaxDegree`：每点上限。没有上限就会长出全连接图，等于没有结构
   * - `edgeMaxEdges`：全局上限，防 store.json 被这一层拖肥
   * - `edgeMinWeight`：衰减到这个值以下算死边，直接剪掉
   */
  coActivate: true,
  edgeFanout: 8,
  edgeMaxDegree: 12,
  edgeMaxEdges: 6000,
  edgeMinWeight: 0.25,
  /**
   * 读闸门：一条查询至少要有几个「内容词」才值得去翻记忆库。
   *
   * 0 表示不设闸门（老行为）。为什么需要它：注入是**常量开销**，
   * 实测「今天先做什么」这种问题也会灌进去 5 块 1536 字符 —— 而它并不需要记忆。
   * 判据为什么不用「相关度」：覆盖率的分母只有查询词，短查询撞上一个二元组就是 1.0，
   * 实测「继续」「现在几点了」的峰值覆盖率是 1.000，比一半真相关查询还高（详见 `contentTokens`）。
   *
   * 闸门只掐世界/事实/摘要三块；约束、槽位、共同经历是"每轮无条件注入"的契约，永远照旧。
   */
  recallMinContentTokens: 2,
  /**
   * 每条记忆取几个「指纹词」用于判定"有没有被用上"。
   *
   * 3 是权衡：取 1 个容易撞词，取 5 个要求太高（下一轮你得同时提到好几个词）。
   */
  usedAnchorCount: 3,
  /**
   * 写前是否复查磁盘（外部改动先并进来再写）。
   *
   * 默认开：单窗口也会遇到手工编辑 store.json、导入、备份恢复这些"外部改动"，
   * 不开的话下一次写就把它们整份覆盖掉。多实例同时写时它只能减少互相覆盖，
   * 不能替代跨进程锁。要老行为就设 false。
   */
  autoReload: true,
  /**
   * 自我叙事的字数上限。
   *
   * 800 是「一段话说清自己是谁」的量级。超过它就不是叙事，是把条目换个地方堆 ——
   * 而堆是这套系统已经证明会变胖的那种长法（密度跌、注意力摊薄）。
   */
  maxSelfNarrativeLength: 800,
  /**
   * 人格三层预算（见 docs/specs/self-growth-v0.md D1）。
   *
   * 这些不是"建议值"而是写入闸门：超了直接拒绝，不做自动截断 ——
   * 自动截断等于静默丢掉人格片段，正是这套东西要防的事。
   */
  maxSelfCoreLength: 120,
  maxPrincipleLength: 40,
  principleLimit: 9,
  selfContractBudget: 600,
  selfOplogLimit: 200,
  /** 还没说完的线索：最多几条、总长多少字、单条多长、满几天折成一行（每轮都付钱，必须有顶）。 */
  loopLimit: 3,
  loopBlockBudget: 120,
  maxLoopLength: 60,
  loopStaleDays: 7,
  /**
   * 契约块闸门：每轮无条件注入的那几块，单条与整块都有顶。
   *
   * 为什么必须在写入时拒、而不是在渲染时截断：截断是**静默丢**。一条约束被砍掉后半句，
   * 读起来仍然像一条完整的禁令，而它已经不是原来那条了 —— 这正是这套东西要防的事。
   * 先例是 `maxSelfCoreLength`（超了直接抛，不做自动截断）。
   *
   * 数字来历（2026-12-01 实测）：契约块 3026 字/轮，其中约束 1001（7 条）、槽位 1177（9 条）。
   * 槽位里三条是流程状态收口报告（241/167/130 字），约束里有一条 400 字满额的是诊断报告。
   * 两类东西的共同点：**写完就过期**，却每轮按正文复述一遍。
   * 依据 Anthropic《The components of agent memory》：注入层要小，且当索引不当正文
   * （Claude Code 只读 `MEMORY.md` 前 200 行 / 25KB，剩下的靠它自己去查）。
   *
   * 存量已经超预算的库走棘轮：**只许写更小的**，不许继续长大（见 `#contractGate`）。
   */
  maxConstraintLength: 120,
  maxSlotValueLength: 60,
  constraintBlockBudget: 600,
  slotBlockBudget: 400,
  /**
   * 叙事留几版历史。
   *
   * **轨迹本身就是证据**：三个版本都在讲同一件事 = 没长；每版都在换说法、去掉旧结论 = 在长。
   * 但也不需要留成完整档案，12 版够看半年的走向。
   */
  selfNarrativeVersions: 12,
  /**
   * 每条记忆最多记几个「被想起的语境」。
   *
   * 8 够看出分歧了；再多不是信息，是长大 —— 而且这一层是**每条被召回的记忆都要长**的，
   * 放大一位就是全库一起放大。
   */
  contextCap: 8,
  /** 宿主预设：'default'（兼容老单测）| 'companion'（DSH 小鱼陪伴模式）| 'workspace'（IDE 工程工作区模式） */
  profile: 'default',
  /** 共激活边只观测不注入（显式 true 才放开旧共激活联想） */
  coActivateInject: false,
  /** v0.90 范式 B：启用规模无关标准 BM25 检索 + 薄记忆目录地图（取代双轨魔数与情绪正则） */
  bm25Recall: false,
  /** 注入【记忆目录】作为全局地图，提示模型按需调 memory_search */
  showMemoryIndex: false,
  /** 常驻 2 条最新非工程生活近况（companion 模式直接取代 40 词情绪正则） */
  showRecentLife: false,
  /** 注入条目附带短 ID（[#abcdef]） */
  showShortId: false,
  /** 丢弃低分弱相关条目 */
  dropWeakRecall: false,
  /** 每轮注入是否展示原理三档谦逊括号后缀 */
  showHumilitySuffix: true,
  /** 超 7 天未推进话头是否在注入里刷催收工单 */
  showLoopStaleNudge: true,
  /** 是否在有 scope 时默认按当前工作区硬隔离 world */
  scopeIsolation: false,
  /** 首轮后静态契约块退潮（仅首轮或库有新写入时注入静态块） */
  compactStaticAfterFirstTurn: false,
  /** 允许凭诚实理由自然退役原理 */
  flexiblePrincipleRetire: false,
  /** 省略 recall.entries 里 200 词零消费 blockTokens */
  compactRecallEvents: false,
  /** IDF 实词覆盖率查重模式：'off' | 'shadow' | 'enforce' */
  idfDedupeMode: 'off',
};

/**
 * 双宿主预设（v0.90 范式 B：单一极简 BM25 + 记忆目录引擎，双宿主零魔数分流）：
 * - `companion`（DSH 小鱼）：护住日记/散场回味/LLM 摘要/15 条原则/38 条经历，常驻 2 条生活近况取代情绪正则 + 薄目录 + BM25 直觉层；
 * - `workspace`（Antigravity IDE）：cwd 工作区硬隔离 + 首轮满血次轮退潮 + 薄目录 + BM25 直觉层 + 短 ID。
 */
export const PROFILES = {
  companion: {
    profile: 'companion',
    principleLimit: 15,
    maxPrincipleLength: 64,
    selfContractBudget: 900,
    bm25Recall: true,
    showMemoryIndex: true,
    showRecentLife: true,
    dropWeakRecall: true,
    showHumilitySuffix: false,
    showLoopStaleNudge: false,
    showShortId: true,
    flexiblePrincipleRetire: true,
    scopeIsolation: false,
    compactStaticAfterFirstTurn: false,
    compactRecallEvents: true,
    idfDedupeMode: 'shadow',
  },
  workspace: {
    profile: 'workspace',
    worldTopK: 2,
    bm25Recall: true,
    showMemoryIndex: true,
    showRecentLife: false,
    dropWeakRecall: true,
    showHumilitySuffix: false,
    showLoopStaleNudge: false,
    showShortId: true,
    flexiblePrincipleRetire: true,
    scopeIsolation: true,
    compactStaticAfterFirstTurn: true,
    compactRecallEvents: true,
    idfDedupeMode: 'enforce',
  },
};

/**
 * 序列化整库状态：顶层与记忆条目维持 2 空格缩进（便于人工 diff 与排查），
 * 高频派生的 `edges` 与 `events` 改为「每元素单行 JSON」，避免 `recall.entries` 的
 * `blockTokens` 把单轮埋点展开成两百多行、拖胖单文件写入体积。
 *
 * 按顶层键逐段拼接，不用正则替换整串 JSON（记忆正文自身可能谈及 `"events"` 字段名）。
 */
function formatCompactArray(items) {
  if (!Array.isArray(items) || items.length === 0) return '[]';
  const lines = items.map((item) => `    ${JSON.stringify(item) ?? 'null'}`);
  return `[\n${lines.join(',\n')}\n  ]`;
}

/** 压缩单条记忆里的稀疏默认值（读时 #normalizeShape 100% 还原），立砍 55%+ store.json 磁盘体积且不丢任何语义。 */
function stripSparseMemoryDefaults(row) {
  if (row === null || typeof row !== 'object') return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined) continue;
    if (v === false && k === 'explicit') continue;
    if (v === 0 && (k === 'hits' || k === 'recallHits' || k === 'usedCount' || k === 'revisedCount')) continue;
    if (Array.isArray(v) && v.length === 0 && (k === 'contexts' || k === 'supersedes' || k === 'sources' || k === 'recallTimestamps')) continue;
    out[k] = v;
  }
  return out;
}

function serializeStoreState(state) {
  if (state === null || typeof state !== 'object' || Array.isArray(state)) {
    return `${JSON.stringify(state, null, 2)}\n`;
  }
  const entries = [];
  for (const [key, value] of Object.entries(state)) {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') continue;
    const keyJson = JSON.stringify(key);
    if (key === 'edges' || key === 'events') {
      entries.push(`  ${keyJson}: ${formatCompactArray(value)}`);
      continue;
    }
    if (key === 'memories' && Array.isArray(value)) {
      entries.push(`  ${keyJson}: ${formatCompactArray(value.map(stripSparseMemoryDefaults))}`);
      continue;
    }
    const serialized = JSON.stringify(value, null, 2);
    if (serialized === undefined) continue;
    const indented = serialized.replace(/\n/g, '\n  ');
    entries.push(`  ${keyJson}: ${indented}`);
  }
  if (entries.length === 0) return '{}\n';
  return `{\n${entries.join(',\n')}\n}\n`;
}

/** 空库形状。 */
function emptyState() {
  const now = Date.now();
  return {
    version: 1,
    createdAt: now,
    updatedAt: now,
    memories: [],
    slots: [],
    summaries: [],
    /**
     * 共激活边：`{a, b, w, at}`，端点 a < b。
     * 只由「同一轮一起被召回」产生，不由文本相似度产生 —— 理由见 `lib/graph.js` 头注释。
     */
    edges: [],
    /** 面板改过的参数覆盖项（重启后仍然生效） */
    cfgOverrides: {},
    events: [],
    recall: { last: null, count: 0, sessions: {} },
    /** 还没说完的事（见 normalizeLoopEntry 与 loopsBlockOf 的注释）。 */
    loops: [],
    /** 双人共享黑话 / 专属简称（Shared Common Ground）：双向查询扩展，零向量接住默契暗语。 */
    sharedTerms: [],
    /**
     * 自我叙事：一段**被重写**而不是被追加的自我描述。
     *
     * 为什么它不能只是又一堆 `self` 条目：`self` 是"我经历过什么"（碎片、可增量、按检索取用），
     * 叙事是"我是谁"（单一、必须整体成立、每轮都在场）。两者形态不同，
     * 混在一层里的结果是：十一条碎片各自被检索到一点，从来没有一个完整的我。
     *
     * `versions` 存旧版全文，最新的一版在 `current`。重写时旧版整份压进历史，
     * 所以「成长」是可以回看的东西，而不是一句自我宣称。
     */
    selfNarrative: { current: null, versions: [] },
    /**
     * 自我（人格）的真身：内核 + 带证据账的原理 + 操作日志。
     *
     * `selfNarrative` 从 0.51 起只是它的**合成视图**：每次自我改动后重算一次，
     * 好让注入、成长曲线、面板这些老读者一行不用改。真相在 `self` 里 ——
     * 因为"我是谁"必须拆成可 diff 的碎片（哪一条、为什么、凭什么），
     * 而"整段文本"只能是它的投影。
     */
    self: emptySelf(),
    meta: { writeCount: 0, dedupeCount: 0, archiveCount: 0, relaxCount: 0, forgetCount: 0 },
  };
}

/**
 * 收一条叙事版本：形状不对的整条丢掉（叙事是"要么完整成立、要么不存在"的东西，
 * 半条叙事比没有更糟 —— 它会被当成我的自我描述读进来）。
 */
function normalizeNarrativeEntry(row) {
  if (row === null || typeof row !== 'object') return null;
  const text = String(row.text ?? '').trim();
  if (text.length === 0) return null;
  return {
    ...row,
    id: String(row.id ?? ''),
    text,
    at: Number(row.at) || 0,
    reason: String(row.reason ?? ''),
    source: String(row.source ?? 'tool'),
    sessionId: row.sessionId == null ? null : String(row.sessionId),
    chars: [...text].length,
  };
}

/** 兼容老库：没有自我叙事就是"还没写过"，不是坏数据。 */
function normalizeNarrative(raw) {
  if (raw === null || typeof raw !== 'object') return { current: null, versions: [] };
  const current = normalizeNarrativeEntry(raw.current);
  const versions = (Array.isArray(raw.versions) ? raw.versions : []).map(normalizeNarrativeEntry).filter((row) => row !== null);
  return { ...raw, current, versions };
}

/** 一条"还没说完"的线索；形状不对的整条丢掉（半条线索比没有更糟，它会污染注入）。 */
function normalizeLoopEntry(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const text = String(raw.text ?? '').trim();
  if (text.length === 0) return null;
  return {
    ...raw,
    id: String(raw.id ?? ''),
    text,
    openedAt: Number(raw.openedAt) || 0,
    openedBy: raw.openedBy === 'user' ? 'user' : 'model',
    closedAt: Number(raw.closedAt) || null,
    closeReason: raw.closeReason == null ? null : String(raw.closeReason),
  };
}

/**
 * 注入用的【还没说完】块：**只此一份**。
 *
 * buildRecall 和 growth 的 contractCost 都调它 —— 两边各写一套的下场就是
 * 0.49.1 那次：曲线算出来的契约块比实际注入少一截，于是曲线替自己的开销打了掩护。
 *
 * 三条硬规矩：
 * ① 最多 `loopLimit` 条、总长不超过 `loopBlockBudget` 字（每轮都付钱的东西必须有顶）；
 * ② 超了不静默丢，末尾写「还有 N 条」——静默丢等于忘了本该记着的事；
 * ③ 没有线索时返回 null，整块不出现（不占预算，也不留一个空标题）。
 * 满一天的线索在预算允许时附注「N 天前留下的话头」，给久别重逢一点真实时间感。
 */
export function loopsBlockOf(loops, cfg = {}, now = Date.now()) {
  const limit = Math.max(1, Number(cfg.loopLimit ?? 3));
  const budget = Math.max(20, Number(cfg.loopBlockBudget ?? 120));
  const staleDays = Math.max(1, Number(cfg.loopStaleDays ?? 7));
  const staleMs = staleDays * 86_400_000;
  const open = (Array.isArray(loops) ? loops : [])
    .filter((row) => row !== null && typeof row === 'object' && row.closedAt == null && String(row.text ?? '').trim().length > 0)
    .sort((left, right) => (left.openedAt ?? 0) - (right.openedAt ?? 0)); // 先开的先摆：老的更容易被忘掉
  if (open.length === 0) return null;

  const fresh = [];
  const stale = [];
  for (const row of open) {
    if (row.openedAt > 0 && now - row.openedAt >= staleMs) stale.push(row);
    else fresh.push(row);
  }

  const picked = [];
  let used = 0;
  for (const row of fresh.slice(0, limit)) {
    const base = `- ${String(row.text).trim()}`;
    const ageDays = row.openedAt > 0 ? Math.floor((now - row.openedAt) / 86_400_000) : 0;
    const dated = ageDays >= 1 ? `${base}（${ageDays} 天前留下的话头）` : base;
    const line = used + [...dated].length + 1 <= budget ? dated : base;
    const cost = [...line].length + 1;
    if (used + cost > budget) break;
    picked.push({ row, line });
    used += cost;
  }

  const lines = picked.map((item) => item.line);
  const restFresh = fresh.length - picked.length;
  if (restFresh > 0) {
    lines.push(`（还有 ${restFresh} 条）`);
  }
  if (stale.length > 0 && cfg.showLoopStaleNudge !== false) {
    lines.push(
      lines.length === 0
        ? `- 有 ${stale.length} 条话头挂满 ${staleDays} 天未推进（复盘调 memory_loop(list) 决定继续或带理由关掉）`
        : `（另有 ${stale.length} 条挂满 ${staleDays} 天未推进，调 memory_loop(list) 复盘清理）`,
    );
  }
  if (lines.length === 0) {
    if (cfg.showLoopStaleNudge === false && fresh.length === 0) return null;
    // 守住「open 非空永不静默丢掉」铁律
    lines.push(`（还有 ${open.length} 条）`);
  }
  return { name: 'loops', title: '【还没说完】', text: lines.join('\n'), count: picked.length, ids: picked.map((item) => item.row.id) };
}

/**
 * 注入侧的自我块渲染：平时与 `composeSelfText` 逐字相同；
 * 当某条生效中的原理曾被反例击穿（`broken > 0`）或立论证据已被推翻（`staleEvidence`）时，
 * 在该句末尾附上认知谦逊提示，让模型在边界地带懂得收着说，同时不污染 `selfNarrative` 的历史投影。
 */
export function renderSelfForContract(state, cfg = {}) {
  const self = state?.self;
  const hasCore = self?.core !== null && self?.core !== undefined && String(self.core.text ?? '').trim().length > 0;
  const live = Array.isArray(self?.principles)
    ? self.principles.filter((row) => row !== null && typeof row === 'object' && row.status !== 'retired' && String(row.text ?? '').trim().length > 0)
    : [];
  if (!hasCore && live.length === 0) {
    const fallback = String(state?.selfNarrative?.current?.text ?? '').trim();
    return fallback.length > 0 ? fallback : null;
  }
  const showHumility = cfg?.showHumilitySuffix !== false;
  const parts = [];
  if (hasCore) parts.push(String(self.core.text).trim());
  if (live.length > 0) {
    const lines = live.map((row) => {
      const base = String(row.text).trim();
      if (!showHumility) return base;
      const broken = Math.max(0, Number(row.evidence?.broken) || 0);
      const proven = Math.max(0, Number(row.evidence?.proven) || 0);
      if (broken >= 2 && broken > proven) return `${base}（这条屡次失手 ${broken}:${proven}，当下先收着判断）`;
      if (broken > 0 && proven < broken * 3) return `${base}（曾看走眼 ${broken} 次，遇反例收着说）`;
      if (broken === 0 && Array.isArray(row.staleEvidence) && row.staleEvidence.length > 0) {
        return `${base}（这条的立论证据已变动，拿不准时先收着）`;
      }
      return base;
    });
    parts.push(lines.join('\n'));
  }
  const joined = parts.join('\n');
  return joined.length > 0 ? joined : null;
}

/**
 * 常驻契约块唯一构造器：`MemoryStore.buildRecall` 与 `growth.contractCost` 共用同一份。
 *
 * 任何常驻注入块的增减或格式改动只改这一处，彻底根治「注入了但度量漏算」的双重口径漂移。
 *
 * @param {object} state
 * @param {object} [cfg]
 * @param {{now?: number, end?: number, excludeIds?: string[], extraBlocks?: Function}} [options]
 */
export function buildContractBlocks(state, cfg = {}, options = {}) {
  const now = options.now ?? Date.now();
  const exclude = new Set((Array.isArray(options.excludeIds) ? options.excludeIds : []).map((id) => String(id)));
  const limitConstraint = cfg.constraintLimit ?? 12;
  const limitSlot = cfg.slotLimit ?? 12;
  const topEpisode = cfg.episodeTop ?? 2;

  const active = (state?.memories ?? []).filter((row) => row.status === 'active');
  const allConstraints = active
    .filter((row) => row.kind === 'constraint')
    .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
  const constraints = allConstraints.filter((row) => row.relaxedAt == null && !exclude.has(row.id)).slice(0, limitConstraint);
  const staleConstraints = allConstraints.filter((row) => row.relaxedAt != null).length;

  const slots = [...(state?.slots ?? [])]
    .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
    .filter((row) => !exclude.has(row.id))
    .slice(0, limitSlot);

  const episodes = active
    .filter((row) => row.kind === 'episode')
    .sort((left, right) => (right.significance ?? 0) - (left.significance ?? 0) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
    .slice(0, topEpisode)
    .filter((row) => !exclude.has(row.id));

  const blocks = [];
  if (constraints.length > 0) {
    blocks.push({
      name: 'constraints',
      title: '【必须遵守的约束】',
      count: constraints.length,
      text: constraints.map((row, index) => `${index + 1}. ${row.text}`).join('\n'),
      ids: constraints.map((row) => row.id),
    });
  }

  const narrativeText = renderSelfForContract(state, cfg);
  if (narrativeText !== null) {
    blocks.push({ name: 'narrative', title: '【我是谁】', count: 1, text: narrativeText, ids: [] });
  }

  const loopsBlock = loopsBlockOf(state?.loops, cfg, now);
  if (loopsBlock !== null) {
    blocks.push({ name: 'loops', title: loopsBlock.title, count: loopsBlock.count, text: loopsBlock.text, ids: loopsBlock.ids });
  }

  if (slots.length > 0) {
    blocks.push({
      name: 'slots',
      title: '【此刻的状态】',
      count: slots.length,
      text: slots
        .map((row) => {
          const updatedAt = Number(row.updatedAt ?? row.createdAt ?? 0);
          const staleNote =
            updatedAt > 0 && now - updatedAt >= 7 * 86_400_000
              ? `（更新于 ${describeAge(updatedAt, now)}）`
              : '';
          return `- ${row.entity}·${row.attr}：${row.value}${staleNote}`;
        })
        .join('\n'),
      ids: slots.map((row) => row.id),
    });
  }

  if (episodes.length > 0) {
    blocks.push({
      name: 'episodes',
      title: '【一起经历过的事】',
      count: episodes.length,
      text: episodes
        .map((row) => {
          const meta = [
            row.scene ? String(row.scene).trim() : '',
            row.tone ? String(row.tone).trim() : '',
            row.eventDate ? String(row.eventDate).trim() : '',
          ].filter(Boolean);
          return `- ${row.text}${meta.length > 0 ? `（${meta.join(' · ')}）` : ''}`;
        })
        .join('\n'),
      ids: episodes.map((row) => row.id),
    });
  }

  if (typeof options.extraBlocks === 'function') {
    try {
      const extras = options.extraBlocks(state, cfg, { now, end: options.end ?? now });
      if (Array.isArray(extras)) {
        for (const extra of extras) {
          if (extra === null || typeof extra !== 'object') continue;
          const text = String(extra.text ?? '').trim();
          if (text.length === 0) continue;
          blocks.push({
            name: String(extra.name ?? 'extra'),
            title: String(extra.title ?? '【补充契约】'),
            count: Math.max(1, Number(extra.count) || 1),
            text,
            ids: Array.isArray(extra.ids) ? extra.ids.map(String) : [],
          });
        }
      }
    } catch {
      /* 扩展契约块报错不阻断主流程 */
    }
  }

  return {
    blocks,
    constraints,
    slots,
    episodes,
    staleConstraints,
    total: constraints.length + slots.length + episodes.length,
  };
}

/** 本地日子（YYYY-MM-DD）：时间轴按"那一天"分组，不按 UTC —— 人在本地过日期。 */function localDay(ts) {
  const date = new Date(Number(ts) || 0);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 空的自我：内核空缺不是坏数据，是"还没写"。 */
function emptySelf() {
  return { core: null, principles: [], oplog: [], versions: [], dismissedProposals: {}, lastNudgedSig: '' };
}

/** 生效满 21 天且仍 0 验 0 破的原理视为休眠（可不攒反例直接带理由退役）。 */
export const DORMANT_PRINCIPLE_MS = 21 * 86_400_000;
export function isDormantPrinciple(row, now = Date.now()) {
  return (
    row !== null &&
    typeof row === 'object' &&
    row.status === 'live' &&
    (row.evidence?.proven ?? 0) === 0 &&
    (row.evidence?.broken ?? 0) === 0 &&
    Number(row.born) > 0 &&
    now - Number(row.born) >= DORMANT_PRINCIPLE_MS
  );
}

/**
 * 把内核与生效中的原理合成一段文本 —— 每轮注入的就是它。
 *
 * 不加项目符号、只用换行连接：迁移时必须能和老叙事一字不差地还原，
 * 多一个 "- " 就等于偷偷改了字节（这一条踩过三次了）。
 */
function composeSelfText(core, principles) {
  const parts = [];
  const head = String(core ?? '').trim();
  if (head.length > 0) parts.push(head);
  const lines = (Array.isArray(principles) ? principles : [])
    .filter((row) => row !== null && typeof row === 'object' && row.status !== 'retired')
    .map((row) => String(row.text ?? '').trim())
    .filter((line) => line.length > 0);
  if (lines.length > 0) parts.push(lines.join('\n'));
  return parts.join('\n');
}

/**
 * 把一整段自我叙事拆成原理。
 *
 * 两级拆：先按行（作者自己划的段），太长再按句（。！？；）。
 * 为什么要有第二级：真实库里那段 127 字是**一整行**的，只按行拆会得到
 * 一条 130 字的"原理"——而原理该是判断，不是叙述。拆句不猜语义、不改一个字。
 * 拆完仍然超长的就留着：字数上限只约束新写入，历史数据不追罚。
 */
function splitNarrative(text, maxChars) {
  const pieces = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    if ([...trimmed].length <= maxChars) {
      pieces.push(trimmed);
      continue;
    }
    const sentences = trimmed
      .split(/(?<=[。！？；!?;])/u)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    pieces.push(...(sentences.length > 1 ? sentences : [trimmed]));
  }
  return pieces;
}

function normalizeCore(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const text = String(raw.text ?? '').trim();
  if (text.length === 0) return null;
  const at = Number(raw.updatedAt ?? raw.lockedAt) || 0;
  return {
    ...raw,
    text,
    chars: [...text].length,
    lockedAt: Number(raw.lockedAt) || at,
    updatedAt: at,
    by: 'user',
  };
}

function normalizePrinciple(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const text = String(raw.text ?? '').trim();
  if (text.length === 0) return null;
  const { staleEvidence: rawStale, ...rest } = raw;
  const evidence = raw.evidence !== null && typeof raw.evidence === 'object' ? raw.evidence : {};
  const staleEvidence = Array.isArray(rawStale) ? rawStale.map(String).filter((id) => id.length > 0) : [];
  return {
    ...rest,
    id: String(raw.id ?? ''),
    text,
    born: Number(raw.born) || 0,
    bornFrom: (Array.isArray(raw.bornFrom) ? raw.bornFrom : []).map(String),
    evidence: {
      ...evidence,
      proven: Math.max(0, Number(evidence.proven) || 0),
      broken: Math.max(0, Number(evidence.broken) || 0),
      lastAt: Number(evidence.lastAt) || null,
      lastPointer: evidence.lastPointer == null ? null : String(evidence.lastPointer),
    },
    status: raw.status === 'retired' ? 'retired' : 'live',
    retiredAt: Number(raw.retiredAt) || null,
    retiredReason: raw.retiredReason == null ? null : String(raw.retiredReason),
    ...(staleEvidence.length > 0 ? { staleEvidence } : {}),
  };
}

function normalizeOplogEntry(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const op = String(raw.op ?? '');
  if (op.length === 0) return null;
  return {
    ...raw,
    id: String(raw.id ?? ''),
    ts: Number(raw.ts) || 0,
    op,
    target: raw.target == null ? null : String(raw.target),
    before: raw.before == null ? null : String(raw.before),
    after: raw.after == null ? null : String(raw.after),
    reason: String(raw.reason ?? ''),
    evidence: (Array.isArray(raw.evidence) ? raw.evidence : []).map(String),
    source: String(raw.source ?? 'tool'),
    /** 合并时被合进来的那几条 id：回退要靠它把原文复职。 */
    targets: (Array.isArray(raw.targets) ? raw.targets : []).map(String),
    /** 被哪一次回退撤掉了（null = 仍然生效）。流水只标记，不删除。 */
    undoneAt: Number(raw.undoneAt) || null,
  };
}

/**
 * 这条看着像「发布记录」吗（某版本已 push / 已提交 / 已落地）。
 *
 * 为什么要认它：world 里混了 12 条版本发布记录，占着"共享知识池"的名额，
 * 而它们的寿命只有一次——发完就成历史。真正该常驻的是"以后再照着做"的设定与结论。
 * 判据只做**提示**，不拦：一次误判拦掉一条真结论，比多留一条发布记录贵得多。
 */
export function looksLikeReleaseNote(text) {
  const raw = String(text ?? '');
  if (!/\b\d+\.\d+\.\d+\b|v\d+\.\d+/.test(raw)) return false;
  return /已\s*push|已push|已提交|已发布|落地|已收口|已合并|合入/.test(raw);
}

function normalizeDismissedProposals(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!key || val === null || typeof val !== 'object') continue;
    out[key] = {
      dismissedAtCount: Math.max(1, Math.floor(Number(val.dismissedAtCount) || 1)),
      label: String(val.label ?? key),
      reason: String(val.reason ?? ''),
      at: Number(val.at) || 0,
    };
  }
  return out;
}

/** 兼容老库：没有 self 字段就是"还没迁移"，交给迁移补，不当成坏数据。 */
function normalizeSelf(raw) {
  if (raw === null || typeof raw !== 'object') return emptySelf();
  return {
    ...raw,
    core: normalizeCore(raw.core),
    principles: (Array.isArray(raw.principles) ? raw.principles : []).map(normalizePrinciple).filter((row) => row !== null),
    oplog: (Array.isArray(raw.oplog) ? raw.oplog : []).map(normalizeOplogEntry).filter((row) => row !== null),
    versions: (Array.isArray(raw.versions) ? raw.versions : []).map(normalizeNarrativeEntry).filter((row) => row !== null),
    dismissedProposals: normalizeDismissedProposals(raw.dismissedProposals),
    lastNudgedSig: typeof raw.lastNudgedSig === 'string' ? raw.lastNudgedSig : '',
  };
}

/** 把任意输入收敛成一条干净的记忆行；缺关键字段直接抛，不写半条。 */
function normalizeInput(input, cfg) {
  const kind = String(input.kind ?? 'fact');
  if (!KINDS.includes(kind)) throw new Error(`memory-loom: unknown kind "${kind}" (expected ${KINDS.join('|')})`);
  const text = String(input.text ?? '').trim().slice(0, cfg.maxTextLength);
  if (kind === 'slot') {
    const entity = String(input.entity ?? '').trim();
    const attr = String(input.attr ?? '').trim();
    if (entity.length === 0 || attr.length === 0) throw new Error('memory-loom: slot 需要 entity 与 attr 三键齐全');
    if (text.length === 0) throw new Error('memory-loom: slot 需要 text 作为 value');
    return { kind, text, entity, attr };
  }
  if (text.length === 0) throw new Error('memory-loom: text 不能为空');
  /**
   * 取舍（choice）：一次两难里选了哪边。
   *
   * 为什么要结构化存三键而不是只写一句话：性格读的是 `picked` 的**分布与频次**，
   * 而"我在 A 和 B 之间选了 A"这句话没法用正则可靠地拆回来。
   * `text` 仍然保留给人读（一句话说清），机器读的是三键。
   */
  const choice = kind === 'choice' ? normalizeChoice(input) : null;
  const significance = kind === 'episode' ? Math.min(5, Math.max(1, Number(input.significance ?? 3))) : null;
  /**
   * 主体：这条记忆在讲谁（项目 / 人 / 机器 / 文件）。
   *
   * 为什么放在**写入侧**而不是事后从文本里解析：实测过，做不到。
   * 325 条活跃记忆里只有 66 条（20%）在开头 40 字点了项目名，其余全是"0.73.1 已 push"
   * 这种省略主语的写法 —— 版本型 claim 9 条里只有 1 条能在值附近找到项目；不认得主体，
   * 任何两个数字都能凑成"冲突"（实测 13 条命中 13 条噪声，其中 `10.0.19045` 是系统 build）。
   *
   * 主体是**结构信息**，和槽位的 entity 同一个道理：写的时候给一句话的成本，比事后猜便宜得多。
   * 老条目没有就是没有，不追罚、不猜补 —— 猜补正是刚被证伪的那件事。
   */
  const subject = String(input.subject ?? '').trim().slice(0, 40) || null;
  const rawScope = String(input.scope ?? '').trim().toLowerCase().slice(0, 60);
  const scope = rawScope.length > 0 ? rawScope : null;
  const rawValidUntil = typeof input.validUntil === 'string' ? input.validUntil.trim() : '';
  const validUntil = /^\d{4}-\d{2}-\d{2}$/.test(rawValidUntil) ? rawValidUntil : null;
  const rawTone = typeof input.tone === 'string' ? input.tone.trim() : '';
  const tone = (kind === 'episode' || kind === 'self') && rawTone.length > 0 ? [...rawTone].slice(0, 20).join('') : null;
  return {
    kind,
    text,
    subject,
    scope,
    entity: null,
    attr: null,
    scene: kind === 'episode' ? (String(input.scene ?? '').trim() || null) : null,
    tone,
    validUntil,
    significance,
    actor: String(input.actor ?? (kind === 'self' ? 'assistant' : kind === 'episode' ? 'shared' : 'user')),
    choice,
  };
}

/**
 * 收一个取舍三键：A 是什么、B 是什么、选了哪个。
 *
 * 三键缺一就直接拒绝 —— 半个取舍是没有信息量的：
 * 只有"选了什么"而没有"另一条路是什么"，读不出偏好，只能读出行为。
 */
function splitAxisPoles(rawAxis) {
  const text = String(rawAxis ?? '').trim().slice(0, 40);
  if (text.length === 0) return null;
  const parts = text
    .split(/\s*(?:／|\/|\bvs\.?\b|｜|\|)\s*/iu)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 2 && parts[0] !== parts[1]) {
    const [poleA, poleB] = parts[0] <= parts[1] ? [parts[0], parts[1]] : [parts[1], parts[0]];
    return { axis: `${poleA}／${poleB}`, rawPoles: parts, poles: [poleA, poleB] };
  }
  return { axis: text, rawPoles: null, poles: null };
}

/**
 * 通用双向决策张力词表（零项目专有名词、只用于读侧聚合孤立无轴取舍，绝不回写磁盘原行）。
 *
 * 严格要求双向对立：必须一侧命中 `reA` 且另一侧命中 `reB`（反向不同时成立）才归入，
 * 单边沾词或具体人生选择（如城市去留）一律保持独立，宁缺毋滥。
 */
const GENERAL_TENSION_AXES = [
  {
    axis: '守界克制／越界代劳',
    poleA: '守界克制',
    poleB: '越界代劳',
    reA: /不越界|不动|碰不到|零迁移|只记|闭口|等批准|无并发|决定权交回|人在环|只出.{0,4}建议|退回已知/,
    reB: /恢复回去|直接用|连.{0,6}一起改|搬库|全自动|立即改|先上车|继续在.{0,4}点一句|接着排查/,
  },
  {
    axis: '实证交底／省事包装',
    poleA: '实证交底',
    poleB: '省事包装',
    reA: /拆开答|交底|明说|露出短板|不回填|可查证|复跑|失败模式/,
    reB: /背一段完整|预期压低|往.{0,4}上靠|回填|重造全库|概念大全|轻量回答/,
  },
  {
    axis: '收敛治本／扩容堆砌',
    poleA: '收敛治本',
    poleB: '扩容堆砌',
    reA: /提成.{0,4}原理|升成原理|不动上限|同族|单跳|改的是根子|结构性|只留一套|删.{0,4}分支|只留核心|砍掉分支|固化.{0,4}常数/,
    reB: /一次性事故|再找.{0,4}样本|提到\s*\d+|调大|技巧清单|子\s*agent|多留.{0,4}(?:开关|兼容|路径)|双格式|开放.{0,4}旋钮|可调参数/,
  },
  {
    axis: '解耦隔离／耦合捷径',
    poleA: '解耦隔离',
    poleB: '耦合捷径',
    reA: /独立服务|状态.{0,4}外置|只做入口|双底座|派生目录|可整目录删/,
    reB: /复用宿主|当架构地基|唯一底座|塞进/,
  },
];

/** 短极名（2~8 字，如「简洁性」vs「系统极简」）的亲和度：二元组相似度与汉字重合率取高。 */
function poleAffinity(left, right) {
  const a = String(left ?? '').trim();
  const b = String(right ?? '').trim();
  if (a.length === 0 || b.length === 0) return 0;
  if (a === b) return 1;
  const bi = similarity(a, b);
  const charsA = new Set([...a].filter((ch) => /[\u3400-\u4dbf\u4e00-\u9fff0-9a-z]/i.test(ch) && !/[性度化感式型力]$/.test(ch)));
  const charsB = new Set([...b].filter((ch) => /[\u3400-\u4dbf\u4e00-\u9fff0-9a-z]/i.test(ch) && !/[性度化感式型力]$/.test(ch)));
  let shared = 0;
  for (const ch of charsA) if (charsB.has(ch)) shared += 1;
  const union = charsA.size + charsB.size - shared;
  const chSim = union > 0 ? shared / union : 0;
  return Math.max(bi, chSim * 0.85);
}

function inferChoiceTension(a, b) {
  for (const lens of GENERAL_TENSION_AXES) {
    const aPos = lens.reA.test(a) && lens.reB.test(b);
    const bPos = lens.reA.test(b) && lens.reB.test(a);
    if (aPos === bPos) continue;
    return { lens, aIsPoleA: aPos };
  }
  return null;
}

/**
 * 统一的取舍聚合器（`choiceSummary` 与 `growth.internalizationSignal` 唯一共用）：
 * 1. 显式 `choiceAxis` 优先，且两极同时近义（如「架构简洁／向下兼容」与「简洁性／兼容性」）自动极性对齐归并；
 * 2. 完全同对 `(a, b)` 已出现 ≥2 次的保留原对，不改写字面；
 * 3. 孤立无轴单条（`total === 1`）先尝试对齐已有显式轴，再走双向张力词表（满 2 条才成组，标 `inferred: true`）。
 */
export function groupChoiceRows(rows) {
  const choiceRows = (Array.isArray(rows) ? rows : []).filter(
    (row) => row !== null && row !== undefined && row.status === 'active' && row.kind === 'choice' && row.choice != null,
  );
  const axisGroups = [];
  const rawPairMap = new Map();

  const addToBucket = (bucket, which, row) => {
    if (which === 'a') bucket.aCount += 1;
    else bucket.bCount += 1;
    bucket.total += 1;
    bucket.ids.push(row.id);
    bucket.lastAt = Math.max(bucket.lastAt, Number(row.createdAt) || 0);
  };

  for (const row of choiceRows) {
    const { a, b, picked, axis, axisPicked } = row.choice;
    if (typeof axis === 'string' && axis.length > 0) {
      const parsed = splitAxisPoles(axis);
      const poleA = parsed?.poles !== null ? parsed.poles[0] : a;
      const poleB = parsed?.poles !== null ? parsed.poles[1] : b;
      const which = axisPicked ?? picked;

      let matchedGroup = axisGroups.find((g) => g.axis === axis);
      let flipped = false;
      if (matchedGroup === undefined && parsed?.poles !== null) {
        for (const candidate of axisGroups) {
          if (!candidate.hasPoles) continue;
          const sameA = poleAffinity(poleA, candidate.a);
          const sameB = poleAffinity(poleB, candidate.b);
          const flipA = poleAffinity(poleA, candidate.b);
          const flipB = poleAffinity(poleB, candidate.a);
          const sameAvg = (sameA + sameB) / 2;
          const flipAvg = (flipA + flipB) / 2;
          if (sameA >= 0.12 && sameB >= 0.12 && sameAvg >= 0.2 && sameAvg >= flipAvg + 0.08) {
            matchedGroup = candidate;
            flipped = false;
            break;
          }
          if (flipA >= 0.12 && flipB >= 0.12 && flipAvg >= 0.2 && flipAvg >= sameAvg + 0.08) {
            matchedGroup = candidate;
            flipped = true;
            break;
          }
        }
      }

      if (matchedGroup === undefined) {
        matchedGroup = {
          a: poleA,
          b: poleB,
          axis,
          hasPoles: parsed?.poles !== null,
          inferred: false,
          aCount: 0,
          bCount: 0,
          total: 0,
          ids: [],
          lastAt: 0,
        };
        axisGroups.push(matchedGroup);
      }
      const alignedWhich = flipped ? (which === 'a' ? 'b' : 'a') : which;
      addToBucket(matchedGroup, alignedWhich, row);
      continue;
    }

    const key = `${a}\u0000${b}`;
    let pair = rawPairMap.get(key);
    if (pair === undefined) {
      pair = { a, b, axis: null, inferred: false, aCount: 0, bCount: 0, total: 0, ids: [], lastAt: 0, rows: [] };
      rawPairMap.set(key, pair);
    }
    addToBucket(pair, picked, row);
    pair.rows.push(row);
  }

  const keptPairs = [];
  const pendingInferred = new Map();

  for (const pair of rawPairMap.values()) {
    // 同一字面 (a, b) 已重复出现 ≥2 次：保留原始选项名（测试与精确复现实验依赖原字面）
    if (pair.total >= 2) {
      const { rows: _rows, ...clean } = pair;
      void _rows;
      keptPairs.push(clean);
      continue;
    }
    const row = pair.rows[0];
    const { a, b, picked } = row.choice;

    // 先尝试吸附到库里已有的显式价值轴
    let absorbed = false;
    for (const axGroup of axisGroups) {
      if (!axGroup.hasPoles) continue;
      const sameScore = (similarity(a, axGroup.a) + similarity(b, axGroup.b)) / 2;
      const flipScore = (similarity(a, axGroup.b) + similarity(b, axGroup.a)) / 2;
      if (Math.max(sameScore, flipScore) >= 0.24 && Math.abs(sameScore - flipScore) > 0.04) {
        const aligned = sameScore >= flipScore ? picked : (picked === 'a' ? 'b' : 'a');
        addToBucket(axGroup, aligned, row);
        absorbed = true;
        break;
      }
    }
    if (absorbed) continue;

    // 再走通用双向对立张力透镜（攒够 ≥2 条才聚成组，单条退回原字面）
    const inferred = inferChoiceTension(a, b);
    if (inferred !== null) {
      const which = (inferred.aIsPoleA && picked === 'a') || (!inferred.aIsPoleA && picked === 'b') ? 'a' : 'b';
      const bucket = pendingInferred.get(inferred.lens.axis) ?? {
        a: inferred.lens.poleA,
        b: inferred.lens.poleB,
        axis: inferred.lens.axis,
        inferred: true,
        aCount: 0,
        bCount: 0,
        total: 0,
        ids: [],
        lastAt: 0,
        fallbackPair: pair,
      };
      addToBucket(bucket, which, row);
      pendingInferred.set(inferred.lens.axis, bucket);
      continue;
    }

    const { rows: _rows, ...clean } = pair;
    void _rows;
    keptPairs.push(clean);
  }

  const inferredGroups = [];
  for (const bucket of pendingInferred.values()) {
    if (bucket.total >= 2) {
      const { fallbackPair: _fp, ...clean } = bucket;
      void _fp;
      inferredGroups.push(clean);
    } else {
      const { rows: _rows, ...clean } = bucket.fallbackPair;
      void _rows;
      keptPairs.push(clean);
    }
  }

  return [
    ...axisGroups.map(({ hasPoles: _hp, ...rest }) => (void _hp, rest)),
    ...inferredGroups,
    ...keptPairs,
  ].sort((left, right) => right.lastAt - left.lastAt);
}

function normalizeChoice(input) {
  const raw = input.choice !== null && typeof input.choice === 'object' ? input.choice : input;
  const a = String(raw.a ?? raw.choiceA ?? '').trim();
  const b = String(raw.b ?? raw.choiceB ?? '').trim();
  const picked = String(raw.picked ?? raw.choicePicked ?? '').trim().toLowerCase();
  if (a.length === 0 || b.length === 0) {
    throw new Error('memory-loom: kind=choice 需要两个选项（a 与 b）—— 只有一个选项就不叫取舍');
  }
  if (a === b) throw new Error('memory-loom: 取舍的两个选项不能是同一件事');
  if (picked !== 'a' && picked !== 'b') throw new Error('memory-loom: kind=choice 需要 picked，取值只能是 a 或 b');
  /**
   * 位置必须与「我选了哪边」无关。
   *
   * 真实教训（0.56.2）：前 12 条取舍**全部** picked=b，因为写的人（我）习惯把
   * "我实际选的那条"放在 b、"另一条路"放在 a —— 位置本身被当成了结论。
   * 于是 picked 恒定，账本记的是排版，不是偏好。
   *
   * 所以这里按码点定序，`picked` 跟着翻：语义（选了哪个字符串）一个字不变，
   * 位置由代码定，写的人无权决定。
   */
  const [finalA, finalB, finalPicked] = a <= b ? [a, b, picked] : [b, a, picked === 'a' ? 'b' : 'a'];
  const parsedAxis = splitAxisPoles(raw.axis ?? raw.choiceAxis ?? input.choiceAxis);
  if (parsedAxis === null) {
    return { a: finalA, b: finalB, picked: finalPicked };
  }
  let axisPicked = null;
  if (parsedAxis.poles !== null) {
    const [poleA, poleB] = parsedAxis.poles;
    const pickedText = picked === 'a' ? a : b;
    const otherText = picked === 'a' ? b : a;
    const sameScore = similarity(pickedText, poleA) + similarity(otherText, poleB);
    const swapScore = similarity(pickedText, poleB) + similarity(otherText, poleA);
    if (sameScore > swapScore + 1e-6) axisPicked = 'a';
    else if (swapScore > sameScore + 1e-6) axisPicked = 'b';
    else {
      const callerPole = picked === 'a' ? parsedAxis.rawPoles[0] : parsedAxis.rawPoles[1];
      axisPicked = callerPole === poleA ? 'a' : 'b';
    }
  }
  return {
    a: finalA,
    b: finalB,
    picked: finalPicked,
    axis: parsedAxis.axis,
    ...(axisPicked === null ? {} : { axisPicked }),
  };
}

/**
 * ACT-R 风格间隔激活度权重：
 * - 有 `recallTimestamps` 时按每次真实召回的幂律衰减求和（体现间隔效应：跨天多次想起比单日刷屏更扎根）；
 * - 老库缺 `recallTimestamps` 时平滑退化到 `recallHits/hits + 幂律衰减`，保证零破坏兼容；
 * - 叠加真实提取强化 `usedCount`、因果引用 `citations`、情感/重要度护盾，并对反复被改写条目温和折扣。
 */
export function weightOf(memory, now = Date.now(), halfLifeDays = DEFAULTS.halfLifeDays, citations = 0) {
  const halfLife = Math.max(1, Number(halfLifeDays) || DEFAULTS.halfLifeDays);
  const timestamps = Array.isArray(memory.recallTimestamps)
    ? memory.recallTimestamps.filter((ts) => Number.isFinite(ts) && ts > 0)
    : [];
  const salienceGuard =
    (typeof memory.tone === 'string' && memory.tone.trim().length > 0) || (Number(memory.significance) || 0) >= 4
      ? 1.5
      : 1;
  const effectiveHalfLife = halfLife * salienceGuard;

  let baseLevel;
  if (timestamps.length > 0) {
    let powerSum = 0;
    for (const ts of timestamps) {
      const ageDays = Math.max(0, (now - ts) / 86_400_000);
      powerSum += (1 + ageDays / effectiveHalfLife) ** -0.5;
    }
    const createdAge = Math.max(0, (now - (memory.createdAt ?? now)) / 86_400_000);
    const originTerm = (1 + createdAge / effectiveHalfLife) ** -0.5;
    baseLevel = originTerm + 0.55 * Math.log1p(powerSum);
  } else {
    const anchor = memory.lastHitAt ?? memory.updatedAt ?? memory.createdAt ?? now;
    const ageDays = Math.max(0, (now - anchor) / 86_400_000);
    const decay = (1 + ageDays / effectiveHalfLife) ** -0.5;
    const recallSignal = Number.isFinite(memory.recallHits) ? Math.max(0, memory.recallHits) : Math.max(0, memory.hits ?? 0);
    baseLevel = (1 + 0.35 * Math.log1p(recallSignal)) * decay;
  }

  // 0.84：废除结构性趋零的 usedCount 倒灌排序（只留真实因果引用与修订折扣）
  const causalBoost = 0.45 * Math.log1p(Math.max(0, Number(citations) || 0));
  const revisedPenalty = 1 / (1 + 0.12 * Math.max(0, Number(memory.revisedCount) || 0));
  return (baseLevel + causalBoost) * revisedPenalty;
}

/** 生活近况区过滤工程排错/版本工单，让 companion 陪伴底色保持纯粹人味。 */
function looksLikeTechWorkItem(text) {
  return /(?:\b(?:bug|schema|fallback|commit|push|ci|api|json|mcp|hook|store|http|ws|rpc)\b|0\.\d+\.\d+|报错|单测|回归|兜底|插件|接口|代码|脚本|invalid output)/i.test(
    String(text ?? ''),
  );
}

/** 前瞻保质期是否已过（本地日期口径）：仅当 validUntil 严格早于今天才视为已过期。 */
function isExpiredValidUntil(validUntil, now) {
  if (typeof validUntil !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) return false;
  return validUntil < isoDay(now);
}

/** 一条记忆的模型可读标签。 */
function kindLabel(kind) {
  return (
    {
      fact: '事实',
      world: '世界',
      constraint: '约束',
      episode: '共同经历',
      self: '她的经历',
      slot: '状态',
      choice: '取舍',
    }[kind] ?? kind
  );
}

export class MemoryStore {
  /**
   * @param {{file: string} & Partial<typeof DEFAULTS>} options 文件路径与阈值覆盖
   */
  constructor(options = {}) {
    const profilePreset = typeof options.profile === 'string' && Object.hasOwn(PROFILES, options.profile) ? PROFILES[options.profile] : {};
    this.cfg = { ...DEFAULTS, ...profilePreset, ...options };
    if (typeof this.cfg.storePath !== 'string' || this.cfg.storePath.length === 0) {
      this.file = options.file;
    } else {
      this.file = this.cfg.storePath;
    }
    if (typeof this.file !== 'string' || this.file.length === 0) throw new Error('memory-loom: storePath is required');
    this.state = emptyState();
    this.opened = false;
    this.loadError = null;
    this.chain = Promise.resolve();
  }

  /**
   * 把面板改过的参数覆盖项应用到运行配置上。
   * 越界的值一律丢弃 —— 旧版本写进去的坏值不该让库起不来。
   */
  #applyOverrides() {
    const overrides = this.state?.cfgOverrides;
    if (overrides === null || typeof overrides !== 'object') return;
    for (const [key, value] of Object.entries(overrides)) {
      if (Object.hasOwn(TUNABLE_TEXT, key)) {
        const normalized = clampTunableText(key, value);
        if (normalized === null) continue;
        this.cfg[key] = normalized;
        continue;
      }
      const clamped = clampTunable(key, value);
      if (clamped === null) continue;
      this.cfg[key] = clamped;
    }
  }

  /** 面板保存一次参数：夹取后写入覆盖项并持久化。 */
  async tune(patch) {
    return this.#mutate(async () => {
      const applied = {};
      const rejected = [];
      for (const [key, value] of Object.entries(patch ?? {})) {
        // 文本型（provider / model）：允许清空，表示"回落到自动发现"
        if (Object.hasOwn(TUNABLE_TEXT, key)) {
          const normalized = clampTunableText(key, value);
          if (normalized === null) {
            rejected.push(key);
            continue;
          }
          this.cfg[key] = normalized;
          this.state.cfgOverrides[key] = normalized;
          applied[key] = normalized;
          continue;
        }
        const clamped = clampTunable(key, value);
        if (clamped === null) {
          rejected.push(key);
          continue;
        }
        this.cfg[key] = clamped;
        this.state.cfgOverrides[key] = clamped;
        applied[key] = clamped;
      }
      if (Object.keys(applied).length > 0) this.#event('cfg.tune', applied);
      return { applied, rejected };
    });
  }

  /**
   * 挂一个摘要增强器：压缩生成摘要后**同步**通知它，由上层决定要不要用模型重写。
   *
   * 约定：增强器必须立刻返回（自己内部异步），store 不会 await 它 ——
   * 写入路径不允许等待模型，否则一次归纳超时就会拖住整次写入。
   *
   * @param {((payload: {id: string, topic: string, text: string, points: string[]}) => void) | null} fn
   */
  /** 把一条记忆的词挂进倒排索引与 id 索引（写入路径增量维护，避免全量重建）。 */
  #indexRow(row) {
    const list = this.state.memories;
    if (this.idIndexCache !== undefined && this.idIndexCache.ref === list && row?.id !== undefined) {
      if (!this.idIndexCache.map.has(row.id)) this.idIndexCache.map.set(row.id, row);
      this.idIndexCache.len = list.length;
      this.idIndexCache.first = list[0];
      this.idIndexCache.last = list[list.length - 1];
    }
    if (this.corpusPostings === undefined) return;
    for (const token of new Set(tokenize(row.text))) {
      const bucket = this.corpusPostings.get(token);
      if (bucket === undefined) this.corpusPostings.set(token, new Set([row.id]));
      else bucket.add(row.id);
    }
  }

  /**
   * 找一条和它同根因的**活跃约束**（写入期体检用）。
   *
   * 只体检约束层：它是每轮无条件注入的常量开销，重复一条的代价是永久的
   * （世界/事实只在被检索到时才付钱，重复一次只是占个名额）。
   * 已解除的约束不算同类 —— 它已经不是禁令了，和它合并没有意义。
   *
   * @param {{id: string, text: string}} row 刚写入的约束
   * @returns {{row: object, score: number}|null}
   */
  #sameRootSibling(row) {
    let best = null;
    for (const other of this.active()) {
      if (other.kind !== 'constraint' || other.id === row.id || other.relaxedAt != null) continue;
      const score = similarity(row.text, other.text);
      if (score < SAME_ROOT_THRESHOLD) continue;
      if (best === null || score > best.score) best = { row: other, score };
    }
    return best;
  }

  /**
   * 找一条"讲的是同一件事的另一版"的**活跃世界设定**（写入期体检用）。
   *
   * 为什么只体检 world：它是全库最胖的一层（2026-12-01：240/240，39k 字，占活跃文本 84%，
   * 其中 117 条从没被召回过）。而它满了以后写一条挤一条 —— 换句话说，
   * 每一条"某个项目当前状态"的重复记录，代价是**另一条记忆被静默换出**。
   *
   * 判据分两段：`[worldSiblingThreshold, dedupeThreshold)`。
   * 上界以上属于"同一件事"（走查重，不会新增）；下界以下只是"相关"，报它等于狼来了。
   * 中间这一段才是真正该合并的：同一个对象的第二个版本。
   */
  #nearWorldSibling(row) {
    let best = null;
    for (const other of this.active()) {
      if (other.kind !== 'world' || other.id === row.id) continue;
      const score = similarity(row.text, other.text);
      if (score < this.cfg.worldSiblingThreshold || score >= this.cfg.dedupeThreshold) continue;
      if (best === null || score > best.score) best = { row: other, score };
    }
    return best;
  }

  setSummaryEnhancer(fn) {
    this.summaryEnhancer = typeof fn === 'function' ? fn : null;
  }

  /** 读取磁盘上的库；不存在就建空库（不写盘，等第一次写入）。 */
  async open() {
    try {
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      this.state = this.#normalizeShape(parsed);
      this.loadError = null;
    } catch (error) {
      if (error?.code === 'ENOENT') {
        this.state = emptyState();
        this.loadError = null;
        // 首次启动就把空库落盘：面板要显示真实库路径，用户要能直接备份这个文件。
        this.opened = true;
        this.#applyOverrides();
        await this.#persist();
        return this;
      } else {
        // 损坏或瞬时读错的库绝对不能静默覆盖：锁定为只读异常态、不记 diskSignature、不跑迁移写盘
        this.loadError = error instanceof Error ? error.message : String(error);
        this.state = emptyState();
        this.diskSignature = undefined;
        this.opened = true;
        this.#applyOverrides();
        return this;
      }
    }
    this.opened = true;
    // 面板改过的参数在这里生效（越界值丢弃）
    this.#applyOverrides();
    // 主题词是派生数据：规则升级后按新规则重算老库里那些没信息量的标签（「归纳·新增」这类）。
    // 只改泛词/空词/版本片段，别的一概不动，改了就落盘，免得每次启动都重来一遍。
    if (this.#relabelStaleSummaries()) await this.#persist();
    // 同理：`revisedCount` 是后加的字段，历史埋点里已经有改写记录，补一次让它别从 0 起算。
    if (this.#backfillRevisions()) await this.#persist();
    // 0.51：「一整段自我叙事」拆成内核 + 原理 + 操作流水。幂等，老库只迁一次。
    if (this.#migrateSelf()) await this.#persist();
    // 0.73.1：`archivedReason` 收敛回枚举（历史上有一条把整段说明写进了这个字段）。
    if (this.#normalizeArchiveReasons()) await this.#persist();
    // 校准历史原理的 proven 计数：出生挂的 bornFrom 不算事后验证次数，按 oplog 幂等重算一次
    if (this.#recalibratePrincipleProven()) await this.#persist();
    // 记住当前磁盘签名：不然第一次写前的复查会把"open 时读到的那份"也当成外部改动
    await this.#rememberDiskSignature();
    return this;
  }

  /**
   * 把 `archivedReason` 收敛回枚举（幂等，老库只改一次）。
   *
   * 2026-11-07 有一次手工归档把整段说明写进了 `archivedReason`，于是按原因分组时
   * 它自成一类，真正的原因反而看不出来。原文已经没地方找了（当年没存），
   * 但从此以后同样的错会在 `memory.archive` 事件的 `detail` 里留住。
   *
   * @returns {boolean} 是否有改动
   */
  #normalizeArchiveReasons() {
    let changed = false;
    for (const row of this.state.memories) {
      if (row.archivedReason == null) continue;
      if (ARCHIVE_REASONS.has(row.archivedReason)) continue;
      const before = String(row.archivedReason).slice(0, 200);
      row.archivedReason = 'other';
      this.#event('archive.reason-normalized', { id: row.id, before });
      changed = true;
    }
    return changed;
  }

  /**
   * 幂等校准老库原理的 `evidence.proven`：早期 `addPrinciple` 把 `bornFrom.length` 填进了 `proven`，
   * 导致一次未验证的原理直接显示「验3」。按 `self.oplog` 里的真实事后验证记录重算一次。
   */
  #recalibratePrincipleProven() {
    if (this.state.meta.provenRecalibrated === true) return false;
    const self = this.state.self;
    let changed = false;
    if (self !== null && typeof self === 'object' && Array.isArray(self.principles)) {
      const provenCounts = new Map();
      for (const op of Array.isArray(self.oplog) ? self.oplog : []) {
        if (op?.op === 'evidence' && op.after === 'proven' && op.undoneAt == null && op.target != null) {
          const tid = String(op.target);
          provenCounts.set(tid, (provenCounts.get(tid) ?? 0) + 1);
        }
      }
      for (const op of Array.isArray(self.oplog) ? self.oplog : []) {
        if (op?.op === 'merge' && op.undoneAt == null && op.target != null && Array.isArray(op.targets)) {
          const mergedId = String(op.target);
          const sum = op.targets.reduce((acc, srcId) => acc + (provenCounts.get(String(srcId)) ?? 0), 0);
          provenCounts.set(mergedId, (provenCounts.get(mergedId) ?? 0) + sum);
        }
      }
      for (const principle of self.principles) {
        const actual = provenCounts.get(String(principle.id)) ?? 0;
        if ((principle.evidence?.proven ?? 0) !== actual) {
          principle.evidence = { ...(principle.evidence ?? {}), proven: actual };
          changed = true;
        }
      }
      if (changed) this.#event('self.proven-recalibrated', { principles: self.principles.length });
    }
    this.state.meta.provenRecalibrated = true;
    return changed;
  }

  /**
   * 把老库里没信息量的摘要主题词按当前规则重算。
   *
   * 为什么不在压缩时只管新摘要：老摘要会一直在面板上显示「归纳·新增」，
   * 而主题词本身就是派生值（成员和文本都在库里），重算没有任何信息损失。
   *
   * @returns {boolean} 是否有改动
   */
  #relabelStaleSummaries() {
    let changed = false;
    for (const summary of this.state.summaries) {
      if (!isGenericLabel(summary.topic)) continue;
      const memberIds = new Set(Array.isArray(summary.memberIds) ? summary.memberIds : []);
      const members = this.state.memories.filter((row) => memberIds.has(row.id));
      if (members.length === 0) continue;
      const next = labelOf(members);
      if ([...String(next ?? '')].length < 2 || next === summary.topic) continue;
      const before = String(summary.topic ?? '');
      summary.topic = next;
      // 文本里若还带着旧前缀，一起换掉：面板上标题和正文不能各说一套
      if (before.length > 0) summary.text = String(summary.text ?? '').replace(`【归纳·${before}】`, `【归纳·${next}】`);
      this.#event('summary.relabel', { id: summary.id, from: before, to: next });
      changed = true;
    }
    return changed;
  }

  /**
   * 从历史埋点里补一次「被改写」计数（一次性，跑过就置标记）。
   *
   * 字段是后加的，而库里**已经发生过**改写：`memory.supersede` / `constraint.relax`
   * 这两个事件的 payload 里都带着被改的 id。不补的话新读数会从 0 起算，
   * 看起来像"这库从没改写过任何东西"——而日志里明明记着。
   *
   * 只认**带 id 的**那两类事件：`write.change-hint` 早期的 payload 没有 `targetId`，
   * 补不出来就不补，不猜一个上去。幂等靠 `meta.revisedBackfill`，
   * 而且每次只往高处补（`>= count` 就跳过），所以活数据不会被压回去。
   *
   * @returns {boolean} 是否有改动
   */
  #backfillRevisions() {
    if (this.state.meta.revisedBackfill === true) return false;
    const tally = new Map();
    for (const event of this.state.events) {
      const ids = event?.payload?.ids;
      if (event?.kind !== 'memory.supersede' && event?.kind !== 'constraint.relax') continue;
      if (!Array.isArray(ids)) continue;
      for (const id of ids) {
        const current = tally.get(String(id)) ?? { count: 0, at: 0 };
        tally.set(String(id), { count: current.count + 1, at: Math.max(current.at, Number(event.ts) || 0) });
      }
    }
    let changed = false;
    for (const [id, entry] of tally) {
      const row = this.byId(id);
      if (row === undefined) continue;
      if ((row.revisedCount ?? 0) >= entry.count) continue;
      row.revisedCount = entry.count;
      row.lastRevisedAt = entry.at;
      changed = true;
    }
    this.state.meta.revisedBackfill = true;
    return changed;
  }

  /** 兼容历史/半损坏结构：缺字段补齐，坏行丢弃（不静默改写语义）。 */
  #normalizeShape(parsed) {
    const base = emptyState();
    if (parsed === null || typeof parsed !== 'object') throw new Error('store: root must be an object');
    const memories = Array.isArray(parsed.memories) ? parsed.memories : [];
    return {
      ...base,
      ...parsed,
      memories: memories
        .filter((row) => row !== null && typeof row === 'object' && typeof row.text === 'string' && KINDS.includes(row.kind))
        .map((row) => ({
          significance: null,
          scene: null,
          eventDate: null,
          hits: 0,
          /**
           * 被**用上**的次数（与 `hits` 的"被召回"分开记）。
           * 老库没有这个字段，补 0；两把尺子不能混，混了就分不清"被展示"和"有用"。
           */
          usedCount: 0,
          lastUsedAt: null,
          /**
           * 被**改写**的次数（被 supersedes 取代、或被近似新条目撞上）。
           *
           * 这是比 `usedCount` 更硬的价值信号：`usedCount` 数的是"下一轮又被复述"，
           * 而真实库里它结构性趋零（锚词是中文二元组，用户不会复述我的内部词汇）；
           * `revisedCount` 数的是"这条不够用" —— 被推翻、被解除、被改写成新说法。
           * 一条被改写过的记忆，比一条被复述过的记忆信息量大得多。
           */
          revisedCount: 0,
          lastRevisedAt: null,
          /**
           * 被**想起来**的语境：每次靠检索命中它时，把查询的内容词签名记一条。
           *
           * 为什么要这个：`hits` 只说"被展示了多少次"，说不清**是不是总在同一个话题里**。
           * 一条永远只在同一个问法下被想起来的记忆，等于没迁移；而迁移是这套系统
           * 唯一骗不了人的成长证据 —— 所以得先把它变成可算的东西。
           * 常驻块（约束/槽位/共同经历）没有分数，天然不记：它们每轮都在，谈不上"想起来"。
           */
          contexts: [],
          explicit: false,
          status: 'active',
          archivedAt: null,
          archivedReason: null,
          relaxedAt: null,
          supersedes: [],
          /**
           * 出处：这条结论是从哪几条已有记忆里推出来的。
           *
           * 与 `supersedes` 方向相反 —— 那个是"我作废了谁"，这个是"我长自谁"。
           * 「出处→用途」那条链缺的就是这一节：没有它，一条记忆只能证明
           * 自己"被展示过"，证明不了"它促成了什么"。
           */
          sources: [],
          supersededBy: null,
          sessionId: null,
          source: 'tool',
          /** 仅 kind=choice：一次两难里选了哪边。其余 kind 恒为 null。 */
          choice: null,
          restoredAt: null,
          ...row,
          /**
           * 主体：这条在讲谁。老条目没有这一字段就是 `null` —— 不回填、不猜补。
           * 必须在 `...row` 之后做规范化，防止脏/空串/超长 `row.subject` 盖回原值。
           */
          subject: typeof row.subject === 'string' && row.subject.trim().length > 0 ? row.subject.trim().slice(0, 40) : null,
          scope: typeof row.scope === 'string' && row.scope.trim().length > 0 ? row.scope.trim().toLowerCase().slice(0, 60) : null,
          recallHits:
            typeof row.recallHits === 'number'
              ? Math.max(0, row.recallHits)
              : row.lastHitAt != null
                ? Math.max(0, Number(row.hits) || 0)
                : 0,
        })),
      slots: Array.isArray(parsed.slots) ? parsed.slots : [],
      sharedTerms: Array.isArray(parsed.sharedTerms)
        ? parsed.sharedTerms
            .filter((item) => item !== null && typeof item === 'object' && typeof item.term === 'string' && item.term.trim().length > 0)
            .map((item) => ({
              term: String(item.term).trim().slice(0, 40),
              aliases: Array.isArray(item.aliases)
                ? [...new Set(item.aliases.map((a) => String(a ?? '').trim().slice(0, 40)).filter(Boolean))].slice(0, 12)
                : [],
              sources: Array.isArray(item.sources) ? [...new Set(item.sources.map(String).filter(Boolean))].slice(0, 12) : [],
              createdAt: Number(item.createdAt) || base.createdAt,
            }))
        : [],
      summaries: Array.isArray(parsed.summaries) ? parsed.summaries : [],
      // 边只认形状完整的行：端点非空、权重是正数。半损坏的边静默丢弃 ——
      // 它是派生观测数据，丢了只是少一条连线，不该让整库起不来。
      edges: (Array.isArray(parsed.edges) ? parsed.edges : []).filter(
        (row) =>
          row !== null &&
          typeof row === 'object' &&
          typeof row.a === 'string' &&
          typeof row.b === 'string' &&
          row.a.length > 0 &&
          row.b.length > 0 &&
          row.a !== row.b &&
          Number.isFinite(Number(row.w)) &&
          Number(row.w) > 0 &&
          Number.isFinite(Number(row.at)),
      ).map((row) => ({ a: row.a, b: row.b, w: Number(row.w), at: Number(row.at) })),
      cfgOverrides: parsed.cfgOverrides !== null && typeof parsed.cfgOverrides === 'object' ? parsed.cfgOverrides : {},
      events: Array.isArray(parsed.events) ? parsed.events : [],
      selfNarrative: normalizeNarrative(parsed.selfNarrative),
      self: normalizeSelf(parsed.self),
      recall:
        parsed.recall && typeof parsed.recall === 'object'
          ? {
              last: parsed.recall.last ?? null,
              count: Number(parsed.recall.count) || 0,
              sessions:
                parsed.recall.sessions && typeof parsed.recall.sessions === 'object' && !Array.isArray(parsed.recall.sessions)
                  ? parsed.recall.sessions
                  : {},
            }
          : base.recall,
      /**
       * 还没说完的事：我们之间没结束的线索。每轮注入（最多 3 条、总长 120 字）。
       * 注意它和 `lib/private.js` 里那个「欠账」不是一回事：
       * 欠账是我自己开的、不给人看的；线索是**两个人之间**没完的，必须被看见。
       */
      loops: (Array.isArray(parsed.loops) ? parsed.loops : []).map(normalizeLoopEntry).filter((row) => row !== null),
      meta: { ...base.meta, ...(parsed.meta ?? {}) },
    };
  }

  /** 原子发布：临时文件 → fsync → rename。 */
  async #persist() {
    this.state.updatedAt = Date.now();
    const body = serializeStoreState(this.state);
    await mkdir(dirname(this.file), { recursive: true });
    const temp = join(dirname(this.file), `.${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.tmp`);
    const handle = await openFile(temp, 'w');
    try {
      await handle.writeFile(body, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      let lastErr;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try {
          await rename(temp, this.file);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (err?.code !== 'EPERM' && err?.code !== 'EBUSY' && err?.code !== 'EACCES') throw err;
          await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
        }
      }
      if (lastErr) throw lastErr;
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
    // 记下"这次写完之后磁盘长什么样"：没有这个基线，下一次写前的复查会把
    // 我们自己的写入当成"别人改了文件"，于是每次都先丢一遍内存状态。
    await this.#rememberDiskSignature();
  }

  /** 记录磁盘上的 (size, mtimeMs) 签名；拿不到就算了（不要阻断写）。 */
  async #rememberDiskSignature() {
    try {
      const info = await statFile(this.file);
      this.diskSignature = `${info.size}:${Math.round(info.mtimeMs)}`;
    } catch {
      this.diskSignature = undefined;
    }
  }

  /**
   * 写前复查：磁盘若被外部改过（另一个实例、手工编辑、导入、网盘同步），
   * 先把磁盘那份读进来，再让本次写入叠加上去。
   *
   * 为什么只在**写前**做：读路径（每轮注入）里重载会把本轮的召回现场冲掉，
   * 而且读多写少，放读路径等于让每次注入都多一次 stat + 可能的全量 parse。
   *
   * 判据是 size + mtime 双签名，不是内容哈希：2000 条约 4MB，每次写都全量哈希不值得；
   * 代价是"长度与毫秒都恰好相同的外部改动"会漏检 —— 这种概率远低于每次哈希的成本。
   *
   * @returns {Promise<boolean>} 是否真的重载了
   */
  async #syncFromDisk() {
    if (this.cfg.autoReload === false) return false;
    let info;
    try {
      info = await statFile(this.file);
    } catch {
      return false; // 文件被删/读不到：交给本次写入重建，不做重载
    }
    const signature = `${info.size}:${Math.round(info.mtimeMs)}`;
    if (this.diskSignature === undefined) {
      this.diskSignature = signature;
      return false;
    }
    if (signature === this.diskSignature) return false;

    let parsed;
    try {
      parsed = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (error) {
      // 若内存里本来就不是健康库（loadError !== null），绝不放行覆盖；
      // 若内存已有健康态而外部文件被写坏，则保留内存状态并记 store.reload-failed 留痕
      this.#event('store.reload-failed', { message: error instanceof Error ? error.message : String(error) });
      if (this.loadError !== null) {
        throw new Error(`memory-loom: 磁盘记忆库读取失败，已中止写入保护原库（${error instanceof Error ? error.message : String(error)}）`);
      }
      this.diskSignature = signature;
      return false;
    }

    const before = this.state.memories.length;
    this.state = this.#normalizeShape(parsed);
    this.diskSignature = signature;
    this.revision = (this.revision ?? 0) + 1;
    this.corpusCache = undefined;
    this.corpusPostings = undefined;
    this.idIndexCache = undefined;
    this.#event('store.reload', { memories: this.state.memories.length, before });
    return true;
  }

  /** 供宿主在读前轻量复查一次外部磁盘变更（纳入串行链，避免与在途写事务交错替换 this.state）。 */
  async sync() {
    const run = this.chain.then(async () => {
      if (this.loadError !== null) return false;
      try {
        return await this.#syncFromDisk();
      } catch {
        return false;
      }
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 串行执行一个写事务：读改写不交错，失败不影响后续。 */
  #mutate(fn) {
    const run = this.chain.then(async () => {
      if (this.loadError !== null) {
        throw new Error(`memory-loom: 库加载异常已锁定只读，拒绝写入覆盖原库（${this.loadError}）`);
      }
      // 先把外部改动并进来，再跑这次事务 —— 否则后写的会把别人的整份库覆盖掉
      await this.#syncFromDisk();
      const result = await fn(this.state);
      // 任何变更都让语料缓存失效（检索按需重建，平时命中缓存）
      this.revision = (this.revision ?? 0) + 1;
      await this.#persist();
      return result;
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 追加一条机制埋点；自身绝不抛（埋点坏了不能影响主流程）。 */
  #event(kind, payload) {
    try {
      this.state.events.push({ ts: Date.now(), kind, payload: payload ?? {} });
      const recallCap = Math.max(2, Number(this.cfg.recallEventsKeep ?? 200));
      if (kind === 'recall' || kind === 'recall.entries') {
        let recallCount = 0;
        for (const item of this.state.events) {
          if (item?.kind === 'recall' || item?.kind === 'recall.entries') recallCount += 1;
        }
        let drop = recallCount - recallCap;
        if (drop > 0) {
          this.state.events = this.state.events.filter((item) => {
            if (drop > 0 && (item?.kind === 'recall' || item?.kind === 'recall.entries')) {
              drop -= 1;
              return false;
            }
            return true;
          });
        }
      } else if (
        kind === 'memory.context' ||
        kind === 'memory.usage' ||
        kind === 'edge.coactivate' ||
        kind === 'store.reload'
      ) {
        const auxSet = new Set(['memory.context', 'memory.usage', 'edge.coactivate', 'store.reload']);
        const auxCap = Math.max(4, Math.floor(recallCap / 2));
        let auxCount = 0;
        for (const item of this.state.events) {
          if (auxSet.has(item?.kind)) auxCount += 1;
        }
        let drop = auxCount - auxCap;
        if (drop > 0) {
          this.state.events = this.state.events.filter((item) => {
            if (drop > 0 && auxSet.has(item?.kind)) {
              drop -= 1;
              return false;
            }
            return true;
          });
        }
      }
      const overflow = this.state.events.length - this.cfg.eventsKeep;
      if (overflow > 0) this.state.events.splice(0, overflow);
    } catch {
      /* 埋点失败静默 */
    }
  }

  /** 按引用与长度校验的懒加载 id 索引，把 pruneEdges / 引用反查中的 O(M) 线性查找降为 O(1)。 */
  #idMap() {
    const list = this.state.memories;
    const cache = this.idIndexCache;
    if (
      cache !== undefined &&
      cache.ref === list &&
      cache.len === list.length &&
      cache.first === list[0] &&
      cache.last === list[list.length - 1]
    ) {
      return cache.map;
    }
    const map = new Map();
    for (const row of list) {
      if (row !== null && row !== undefined && row.id !== undefined && !map.has(row.id)) {
        map.set(row.id, row);
      }
    }
    this.idIndexCache = {
      ref: list,
      len: list.length,
      first: list[0],
      last: list[list.length - 1],
      map,
    };
    return map;
  }

  /** 当前活跃记忆（含 relaxed 的约束：它们还在活跃集里留档）。 */
  active() {
    return this.state.memories.filter((row) => row.status === 'active');
  }

  /** 已归档（软删）记忆。 */
  archived() {
    return this.state.memories.filter((row) => row.status === 'archived');
  }

  /** 按 id 取一条（含归档）。 */
  byId(id) {
    return this.#idMap().get(id);
  }

  /**
   * 写入一条记忆，走完整治理链：
   * 查重 → 作废/解除旧条目 → 落库 → 容量淘汰 → 归档修剪。
   *
   * @param {object} input kind/text/entity/attr/scene/significance/supersedes/explicit/sessionId/source
   * @returns {Promise<{id: string|null, kind: string, status: 'created'|'deduped'|'superseded-only'|'rejected', notes: string[], archived: string[], relaxed: string[]}>}
   */
  /**
   * 契约块闸门：单条长度 + 整块预算。判据只写这一处 —— `write()` 与 `previewWrite()`
   * 都调它，两边才可能给出同一个答案（同 `#nearestNearby` 的理由）。
   *
   * 棘轮：整块已经超预算的库，**只许写更小的**。这不是宽容，是顺序问题 ——
   * 存量是历史，追罚只会让人丢掉此刻真正该记的那条；但让它继续长大更糟。
   * 所以门槛不是"立刻降到预算内"，而是"这一次不许把合计推高"。
   *
   * @returns {{ok: true, chars: number, after: number, budget: number}|{ok: false, chars: number, after: number, budget: number, note: string}}
   */
  /**
   * 因果引用计数：统计每条记忆被多少条「活跃结论的 sources」或「生效原理的 bornFrom」立为证据。
   *
   * 为什么与 `hits` 分开：`hits` 只是曝光（被塞进上下文），而 `sources` / `bornFrom` 是结构性承重墙 ——
   * 一条从未在检索里露面、却支撑着一条核心原理的底层事实，绝不能按「零曝光」当废料扫掉。
   *
   * @returns {Map<string, number>}
   */
  #citationCounts() {
    const counts = new Map();
    for (const row of this.active()) {
      for (const sourceId of row.sources ?? []) {
        counts.set(String(sourceId), (counts.get(String(sourceId)) ?? 0) + 1);
      }
    }
    for (const principle of this.livePrinciples()) {
      for (const evidenceId of principle.bornFrom ?? []) {
        counts.set(String(evidenceId), (counts.get(String(evidenceId)) ?? 0) + 1);
      }
    }
    return counts;
  }

  /**
   * 判断目标条目是否已有尚未被 supersedes/relax 消化的 `write.change-hint` 记账，
   * 防止「先写了变化口吻（+1）→ 听劝再补 supersedes（又 +1）」把一次改口算成两次。
   */
  #hasUnconsumedChangeHint(targetId) {
    const id = String(targetId);
    const events = this.state.events ?? [];
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (event?.kind === 'memory.supersede' || event?.kind === 'constraint.relax') {
        if (Array.isArray(event?.payload?.ids) && event.payload.ids.map(String).includes(id)) return false;
      }
      if (event?.kind === 'write.change-hint' && String(event?.payload?.targetId ?? '') === id) {
        return true;
      }
    }
    return false;
  }

  /**
   * 底层证据被推翻/解除/删除时，反向摇晃依赖它的生效原理：
   * 不替人自动退役原理（语义由人或模型确认），但把 `staleEvidence` 挂上去并在返回值里点名提醒。
   */
  #shakePrinciplesFor(overturnedIds, byId = null) {
    const targetSet = new Set((overturnedIds ?? []).map(String).filter((id) => id.length > 0));
    if (targetSet.size === 0) return [];
    const shaken = [];
    for (const principle of this.state.self?.principles ?? []) {
      if (principle.status === 'retired') continue;
      const hitIds = (principle.bornFrom ?? []).map(String).filter((id) => targetSet.has(id));
      if (hitIds.length === 0) continue;
      const next = [...new Set([...(principle.staleEvidence ?? []), ...hitIds])];
      principle.staleEvidence = next;
      this.#event('self.evidence-shaken', {
        principleId: principle.id,
        memoryIds: hitIds,
        by: byId,
      });
      shaken.push({ id: principle.id, text: principle.text, memoryIds: hitIds });
    }
    return shaken;
  }

  #contractGate(normalized, supersedes = []) {
    const charsOf = (value) => [...String(value ?? '')].length;
    if (normalized.kind !== 'constraint' && normalized.kind !== 'slot') {
      return { ok: true, chars: charsOf(normalized.text), after: 0, budget: 0 };
    }
    const chars = charsOf(normalized.text);

    if (normalized.kind === 'slot') {
      const retiredSlotIds = new Set(supersedes.map(String));
      const existing = this.state.slots.find((row) => row.entity === normalized.entity && row.attr === normalized.attr);
      const retiredSlots = this.state.slots.filter((row) => retiredSlotIds.has(row.id) && row !== existing);
      const retiredChars = retiredSlots.reduce((sum, row) => sum + charsOf(row.value), 0);
      const before = this.state.slots.reduce((sum, row) => sum + charsOf(row.value), 0);
      const after = before - (existing === undefined ? 0 : charsOf(existing.value)) - retiredChars + chars;
      const budget = this.cfg.slotBlockBudget;
      const countAfter = this.state.slots.length - retiredSlots.length + (existing === undefined ? 1 : 0);
      if (existing === undefined && countAfter > this.cfg.slotLimit) {
        return {
          ok: false,
          chars,
          after,
          budget,
          note:
            `状态槽位已满 ${this.state.slots.length}/${this.cfg.slotLimit} 条：每轮无条件注入不做静默截断。` +
            '请先用 memory_search(kinds=["slot"]) 查出过期槽位 id，调 memory_forget 归档或用 memory_write(kind="fact", supersedes=[slotId]) 降级。',
        };
      }
      if (chars > this.cfg.maxSlotValueLength) {
        return {
          ok: false,
          chars,
          after,
          budget,
          note:
            `状态槽位只装「值」，不装报告：这条 ${chars} 字，超过 ${this.cfg.maxSlotValueLength} 字上限。` +
            '它是每轮都要复述的一行。' +
            '这段内容如果该留着，写进 fact 或 world（被检索到才付钱），槽位里只留一句现况。',
        };
      }
      /**
       * 只拦"越写越多"。持平必须放行 —— 闸门上线前就已经超预算的老库（真实库就是），
       * 若连同长度的改写都拒，那条写着「当前版本 0.77.0」的过期状态就永远改不回来：
       * 拒写的目的是逼人收敛，不是把错话冻在库里。
       */
      if (after > budget && after > before) {
        return {
          ok: false,
          chars,
          after,
          budget,
          note:
            `槽位这块每轮固定注入已经 ${before} 字（预算 ${budget}），这一次会把合计推到 ${after}：先合并或删掉一条过期的状态，` +
            '或者把这段写进 fact/world。',
        };
      }
      return { ok: true, chars, after, budget };
    }

    const retired = new Set(supersedes.map(String));
    const live = this.constraints().filter((row) => row.relaxedAt == null);
    const removedRows = live.filter((row) => retired.has(row.id));
    const afterCount = live.length - removedRows.length + 1;
    const before = live.reduce((sum, row) => sum + charsOf(row.text), 0);
    const removed = removedRows.reduce((sum, row) => sum + charsOf(row.text), 0);
    const after = before - removed + chars;
    const budget = this.cfg.constraintBlockBudget;
    if (chars > this.cfg.maxConstraintLength) {
      return {
        ok: false,
        chars,
        after,
        budget,
        note:
          `约束每轮无条件注入，单条上限 ${this.cfg.maxConstraintLength} 字，这条 ${chars} 字。` +
          '它大概是「一次诊断 + 一条做法」两件事：做法写成约束，诊断写成 fact（检索时才付钱）。',
      };
    }
    if (afterCount > this.cfg.constraintLimit && afterCount > live.length) {
      return {
        ok: false,
        chars,
        after,
        budget,
        note:
          `活跃约束已有 ${live.length} 条（上限 ${this.cfg.constraintLimit}），再新增就会在注入时掉出窗口：` +
          '请用 supersedes 合并/替换旧约束，或把同类禁令收束成一条原理。',
      };
    }
    // 同上：只拦增长。老库已经 611 字（预算 600），持平换一条更准的说法必须过得去。
    if (after > budget && after > before) {
      return {
        ok: false,
        chars,
        after,
        budget,
        note:
          `约束这块每轮固定注入已经 ${before} 字（预算 ${budget}），这一次会把合计推到 ${after}：` +
          '先把同类约束合并成一条，或者用 supersedes 换掉旧的。',
      };
    }
    return { ok: true, chars, after, budget };
  }

  /**
   * 查重扫描：同 kind 的活跃条目里找最像的那条（不判阈值、不判极性，只给"最像的"）。
   *
   * `write()` 和 `previewWrite()` 共用这一份 —— 判据只写一处，两边才可能给出同一个答案。
   * `choice` 直接返回 null：取舍是事件不是事实，同一个两难选十次就是十次。
   */
  #nearestDuplicate(normalized) {
    return this.#nearestNearby(normalized).sameKind;
  }

  /**
   * 一次扫描给出两个"最像"：同 kind 的（拿去查重）与跨 kind 的（只报、不并）。
   *
   * 跨 kind 为什么只报不并：`kind` 是**语义角色**，不是标签。同一句话既可能是 `world`
   * （共享设定，被检索到才付钱），也可能是 `constraint`（每轮无条件注入）。把 constraint
   * 并进 world，省下的是一条重复，丢掉的是"必须遵守"这个身份——那是静默的行为改变，
   * 比留一条重复贵得多。README 的底线也是同一句：语义由人确认，链上只出提案。
   *
   * 原来的坑不在"没自动合并"，在**拦不住又看不见**：同一信息以 fact 与 world 并存，
   * 写入报"新建成功"，谁都不知道库里早有一条。现在至少写的那一刻就说出来。
   */
  #nearestNearby(normalized) {
    // `choice` 不做查重：取舍是事件不是事实，同一个两难选同一边选十次就是十次；
    // 去重会把频次吃掉，而频次是性格唯一的度量。verify 会查 `skipDedupe` 这个名字在不在。
    const skipDedupe = normalized.kind === 'choice';
    // 长度预筛：相似度 = 0.5*Jaccard + 0.5*containment，上界是 0.5 + 0.5*(短/长)。
    // 长度差 2.5 倍以上时上界已低于 0.72，没必要做分词比对 —— 库大了这条能省一大截。
    // 同时剥掉显式外壳与第一/三人称主语（「记住：我对花生过敏」vs「用户对花生过敏」）再比一次，避免双通道写重。
    const probeLength = normalized.text.length;
    const strippedProbe = stripClaimFraming(normalized.text);
    // 倒排索引预筛：只有和新文本共享至少一个词的条目才可能近似。
    const probeTokens = [...new Set([...tokenize(normalized.text), ...tokenize(strippedProbe)])];
    // 倒排索引按需建一次，之后靠写入时增量补充 —— 不能每次写都重建。
    if (this.corpusPostings === undefined) {
      this.corpusPostings = buildCorpus(this.state.memories.map((row) => ({ id: row.id, text: row.text }))).postings;
    }
    const candidateIds = new Set();
    for (const token of probeTokens) {
      const bucket = this.corpusPostings?.get(token);
      if (bucket === undefined) continue;
      for (const id of bucket) candidateIds.add(id);
    }
    const scanRows = candidateIds.size > 0 ? this.state.memories.filter((row) => candidateIds.has(row.id)) : this.state.memories;
    let sameKind = null;
    let crossKind = null;
    for (const row of scanRows) {
      if (row.status !== 'active') continue;
      // 这一次写的是取舍：它自己不查重，也不参与比对。
      if (skipDedupe) continue;
      // 别拿一条取舍当别人的"近重复"：选十次就是十次。
      if (row.kind === 'choice') continue;
      const rowLength = String(row.text ?? '').length;
      const rawRatio = Math.min(probeLength, rowLength) / Math.max(probeLength, rowLength, 1);
      const strippedRow = stripClaimFraming(row.text);
      const strippedRatio =
        strippedProbe.length >= 2 && strippedRow.length >= 2
          ? Math.min(strippedProbe.length, strippedRow.length) / Math.max(strippedProbe.length, strippedRow.length, 1)
          : 0;
      if (Math.max(rawRatio, strippedRatio) < 0.4) continue;
      const rawScore = similarity(normalized.text, row.text);
      const framedScore =
        strippedProbe.length >= 2 &&
        strippedRow.length >= 2 &&
        (row.actor ?? 'user') === (normalized.actor ?? 'user')
          ? similarity(strippedProbe, strippedRow)
          : 0;
      const score = Math.max(rawScore, framedScore);
      if (row.kind === normalized.kind) {
        if (sameKind === null || score > sameKind.score) sameKind = { row, score };
      } else if (crossKind === null || score > crossKind.score) {
        crossKind = { row, score };
      }
    }
    return { sameKind, crossKind };
  }

  /**
   * 只判不写：这条候选进治理链会被怎么处理。评估线用它算 NOOP 率与残差。
   *
   * 判据必须是和真实写入**同一份**，否则量出来的是另一个系统的命中率。
   * 所以这里只复述判据，不动状态、不落事件、不涨 hits。
   */
  previewWrite(input) {
    const normalized = normalizeInput(input, this.cfg);
    const threshold = this.cfg.dedupeThreshold;
    /**
     * 契约块闸门也在这里复述一遍：评估线量的是"这条候选进了治理链会怎样"，
     * 如果这里只说会新建、真写的时候又被尺寸闸拒掉，那把尺子量的就是另一个系统。
     */
    const supersedes = Array.isArray(input.supersedes) ? input.supersedes.map(String) : [];
    const gate = this.#contractGate(normalized, supersedes);
    if (gate.ok !== true) {
      return {
        action: 'reject',
        kind: normalized.kind,
        score: null,
        nearestId: null,
        contradicted: false,
        threshold,
        crossKindNear: null,
        reason: gate.note,
      };
    }
    if (normalized.kind === 'slot') {
      const existing = this.state.slots.find((row) => row.entity === normalized.entity && row.attr === normalized.attr);
      return { action: 'slot', kind: 'slot', score: null, nearestId: existing === undefined ? null : existing.id, contradicted: false, threshold };
    }
    const nearby = this.#nearestNearby(normalized);
    const nearest = nearby.sameKind;
    /**
     * 跨 kind 的近重复（只报不并，理由见 `#nearestNearby`）。
     * 评估线要把这条算进"污染读数"——它原来在代码里完全不可见，
     * 于是"库里到底有几件事被写了两遍"谁都答不上来。
     */
    const crossKindNear =
      nearby.crossKind === null
        ? null
        : {
            id: nearby.crossKind.row.id,
            kind: nearby.crossKind.row.kind,
            score: Number(nearby.crossKind.score.toFixed(3)),
            near: nearby.crossKind.score >= threshold,
          };
    if (nearest === null) {
      return { action: 'create', kind: normalized.kind, score: null, nearestId: null, contradicted: false, threshold, crossKindNear };
    }
    const high = nearest.score >= threshold;
    const same = isSameClaim(normalized.text, nearest.row.text);
    const explicitlySuperseded = supersedes.includes(nearest.row.id);
    return {
      action: high && same && !explicitlySuperseded ? 'dedupe' : 'create',
      kind: normalized.kind,
      score: nearest.score,
      nearestId: nearest.row.id,
      contradicted: high && !same,
      threshold,
      crossKindNear,
    };
  }

  #prepareWrite(input) {
    const normalized = normalizeInput(input, this.cfg);
    const supersedes = Array.isArray(input.supersedes) ? input.supersedes.map(String) : [];
    /**
     * 出处：这条新结论是从哪几条旧记忆里推出来的。
     *
     * 只做去重，存在性在落库前逐条核 —— 那时才知道自己的 id（不能把自己当出处）。
     * 不存在的 id 丢掉并说一句，不抛错：一次 id 笔误不该连带整条记忆写不进去。
     */
    const sources = Array.isArray(input.sources) ? [...new Set(input.sources.map(String))].filter((id) => id.length > 0) : [];
    const explicit = input.explicit === true || input.source === 'explicit';
    const sessionId = input.sessionId == null ? null : String(input.sessionId);
    return { input, normalized, supersedes, sources, explicit, sessionId };
  }

  async write(input) {
    const prepared = this.#prepareWrite(input);
    return this.#mutate(() => this.#applyWrite(prepared));
  }

  async #applyWrite(prepared) {
    const { input, normalized, supersedes, sources, explicit, sessionId } = prepared;
    const notes = [];
    {
      const now = Date.now();

      /**
       * ⓪ 契约块闸门：每轮都要付钱的那两块（约束 / 槽位）先过尺寸关。
       *
       * 放在最前面，因为它是"不写"：走到后面时半条已经进了治理链（查重计数、事件、
       * 取代、淘汰都跑过了），再回退就得靠事务把它们一起撤掉。
       * 拒写也落一条事件：这个数要能被读到，否则"库为什么老是写不进去"又会变成靠感觉。
       */
      const gate = this.#contractGate(normalized, supersedes);
      if (gate.ok !== true) {
        this.#event('write.rejected', {
          kind: normalized.kind,
          chars: gate.chars,
          after: gate.after,
          budget: gate.budget,
        });
        return { id: null, kind: normalized.kind, status: 'rejected', notes: [gate.note], archived: [], relaxed: [] };
      }

      // ① 状态槽位是覆盖式写入，不参与查重与淘汰；若显式带 supersedes 指向旧槽位，一并归档退租。
      if (normalized.kind === 'slot') {
        const existing = this.state.slots.find((row) => row.entity === normalized.entity && row.attr === normalized.attr);
        let slotId;
        if (existing === undefined) {
          slotId = randomUUID();
          this.state.slots.push({
            id: slotId,
            entity: normalized.entity,
            attr: normalized.attr,
            value: normalized.text,
            createdAt: now,
            updatedAt: now,
            sessionId,
          });
          this.#event('slot.create', { entity: normalized.entity, attr: normalized.attr });
          notes.push(`新建状态槽位 ${normalized.entity}·${normalized.attr}`);
        } else {
          slotId = existing.id;
          if (existing.value !== normalized.text) notes.push(`旧值「${existing.value}」被覆盖`);
          existing.value = normalized.text;
          existing.updatedAt = now;
          existing.sessionId = sessionId ?? existing.sessionId;
          this.#event('slot.update', { entity: normalized.entity, attr: normalized.attr });
        }
        const archivedSlots = [];
        for (const targetId of supersedes) {
          if (targetId === slotId) continue;
          const oldSlot = this.state.slots.find((row) => row.id === targetId);
          if (oldSlot !== undefined) {
            this.#retireSlotToArchive(oldSlot, { now, reason: 'superseded', supersededBy: slotId });
            archivedSlots.push(oldSlot.id);
          }
        }
        if (archivedSlots.length > 0) {
          this.state.meta.archiveCount += archivedSlots.length;
          this.#event('memory.supersede', { by: slotId, ids: archivedSlots });
          notes.push(`归档 ${archivedSlots.length} 个被替换的旧槽位`);
          await this.#trimArchive();
        }
        return { id: slotId, kind: 'slot', status: 'created', notes, archived: archivedSlots, relaxed: [] };
      }

      // ② 查重：同 kind 的活跃条目里找近似句，命中就只加命中数。
      //
      // 例外：`choice` 不做查重。取舍是**事件**不是事实 —— 同一个两难里选同一边，
      // 选十次就是十次；去重之后"频次"就没了，而频次正是性格唯一的度量。
      // 在这件事上查重不是节省，是把证据吃掉。
      // 查重扫描与 previewWrite 共用 `#nearestDuplicate` 这一份判据 ——
      // 判据抄第二份，两边迟早给出两个答案。评估线（scripts/score-candidates.mjs）只读调用它。
      const nearby = this.#nearestNearby(normalized);
      let best = nearby.sameKind;
      /**
       * 把"最像的那条"先留住，再让查重逻辑去清理它。
       *
       * 为什么要在 `best = null` 之前抓一份：查重判据里有两条会**故意**放弃合并 ——
       * 极性相反、编号不同。而这两种恰恰是最该记成"被改写"的场景
       * （「喜欢深色」被「不喜欢深色了，改成浅色」推翻，相似度 0.74）。
       * 丢了这份引用，最有力的证伪样本正好全漏掉。
       */
      const nearest = best;
      // 相似度够高只是必要条件：极性（有/无否定）或编号不同，一律不合并
      if (best !== null && best.score >= this.cfg.dedupeThreshold && !isSameClaim(normalized.text, best.row.text)) {
        best = null;
      }
      /**
       * 显式点名要取代的那条，即使写得几乎一样也不是"又说了一遍"，而是改写。
       *
       * 这里踩到过：把 7 条约束收成 5 条时，压缩后的新句和最旧那条相似度 0.76，
       * 查重先命中 → 返回 `deduped`，`supersedes` 根本没轮到执行 —— 一次明说的合并被静默吞掉，
       * 库里还是 7 条。查重的作用是"没说要改时别重复"，说了要改就必须让它改。
       * `nearest` 已在上面留好，`write.change-hint` 那步照旧能拿到它。
       */
      if (best !== null && best.score >= this.cfg.dedupeThreshold && supersedes.includes(best.row.id)) {
        best = null;
      }
      if (best !== null && best.score >= this.cfg.dedupeThreshold) {
        // 查重命中 = 同一件事又说了一遍，算加强，不算改写：它没推翻任何东西。
        best.row.hits = (best.row.hits ?? 0) + 1;
        best.row.updatedAt = now;
        this.state.meta.dedupeCount += 1;
        this.#event('write.dedup', { id: best.row.id, score: Number(best.score.toFixed(3)), kind: normalized.kind });
        /**
         * 同一条结论又说了一遍，但这次是从另外几条记忆推出来的：
         * 出处并进去。句子一样不等于证据一样，丢掉这层就再也说不出"它被谁支撑过"。
         */
        const before = (best.row.sources ?? []).length;
        const merged = new Set(best.row.sources ?? []);
        for (const sourceId of sources) {
          if (sourceId === best.row.id) continue;
          if (this.byId(sourceId) === undefined) continue;
          merged.add(sourceId);
        }
        if (merged.size > before) {
          best.row.sources = [...merged];
          notes.push(`这条又被另外 ${merged.size - before} 条记忆支撑了一次，出处已并进去`);
        }
        return {
          id: best.row.id,
          kind: normalized.kind,
          status: 'deduped',
          notes: [`与已有条目重复（相似度 ${best.score.toFixed(2)}），只累加命中`, ...notes],
          archived: [],
          relaxed: [],
        };
      }

      /**
       * 跨 kind 近重复：不合并，但**必须说出来**。
       *
       * 这里原来静默通过，于是同一件事长期以 fact 和 world 各存一份：
       * 单看哪一条都对，合起来是"库里有两份真相"，而写的人以为只写了一次。
       * 不自动并的理由见 `#nearestNearby`：kind 是语义角色，并了就是静默改行为。
       * 所以这里只做到"写的那一刻知情"——调用方拿到 note 后可以补 supersedes，
       * 也可以判明是两回事，任一种都比不知情强。
       */
      const cross = nearby.crossKind;
      if (cross !== null && cross.score >= this.cfg.dedupeThreshold) {
        notes.push(
          `跨 kind 近重复：${cross.row.kind} 里已有一条 ${cross.score.toFixed(2)} 像的（${cross.row.id}：` +
            `「${String(cross.row.text).slice(0, 20)}…」）。未合并——kind 是语义角色，合并会改掉它的作用。` +
            '确认是同一件事就用 supersedes 指定那条 id。',
        );
        this.#event('write.cross-kind-near', {
          id: cross.row.id,
          crossKind: cross.row.kind,
          score: Number(cross.score.toFixed(3)),
          newKind: normalized.kind,
        });
      }

      // 0.84：IDF 实词覆盖率两档温和查重（破除裸二元组 0.72 死线；companion 默认 shadow 先观察不误并，workspace 默认 enforce）
      const idfMode = this.cfg.idfDedupeMode ?? 'off';
      if (idfMode !== 'off' && normalized.kind !== 'choice' && normalized.kind !== 'episode' && supersedes.length === 0) {
        const sameKindRows = this.active().filter((r) => r.kind === normalized.kind);
        if (sameKindRows.length > 0) {
          const corpus = this.#corpusOf(false);
          const qTokens = tokenize(normalized.text);
          const normSubj = typeof normalized.subject === 'string' ? normalized.subject.trim().toLowerCase() : '';
          const nearHits = [];
          for (const cand of sameKindRows) {
            const cSubj = typeof cand.subject === 'string' ? cand.subject.trim().toLowerCase() : '';
            if (normSubj.length > 0 && cSubj.length > 0 && normSubj !== cSubj) continue;
            const dTokens = corpus.tokensById.get(cand.id) ?? tokenize(cand.text);
            const cov = coverageScore(qTokens, dTokens, corpus);
            const rev = coverageScore(dTokens, qTokens, corpus);
            const harmonic = cov + rev > 0 ? (2 * cov * rev) / (cov + rev) : 0;
            if (harmonic >= 0.32) {
              nearHits.push({ row: cand, score: harmonic, sameClaim: isSameClaim(normalized.text, cand.text) });
            }
          }
          nearHits.sort((a, b) => b.score - a.score);
          const topNear = nearHits[0];
          if (topNear && topNear.score >= 0.55 && topNear.sameClaim) {
            if (idfMode === 'enforce' && input.force !== true) {
              topNear.row.hits = (topNear.row.hits ?? 0) + 1;
              topNear.row.updatedAt = now;
              this.state.meta.dedupeCount += 1;
              this.#event('write.dedupe', { id: topNear.row.id, kind: normalized.kind, score: Number(topNear.score.toFixed(3)), via: 'idf' });
              return {
                id: topNear.row.id,
                kind: normalized.kind,
                status: 'deduped',
                notes: [`与已有条目语义高度重复（IDF ${topNear.score.toFixed(2)}），已合并命中`, ...notes],
                archived: [],
                relaxed: [],
              };
            }
            this.#event('write.near-dup-shadow', { id: topNear.row.id, kind: normalized.kind, score: Number(topNear.score.toFixed(3)) });
            notes.push(`近重复观察：已有高度相近条目 [#${topNear.row.id.slice(0, 6)}]（IDF ${topNear.score.toFixed(2)}），若为更新请用 supersedes 取代`);
          } else if (topNear && topNear.score >= 0.35) {
            const refs = nearHits
              .slice(0, 2)
              .map((h) => `[${h.row.id.slice(0, 6)}]「${String(h.row.text).slice(0, 18)}」`)
              .join('、');
            notes.push(`发现近似旧条目 ${refs}（IDF ${topNear.score.toFixed(2)}），若属改口/更新请用 supersedes 取代旧条`);
          }
        }
      }

      const row = {
        id: randomUUID(),
        kind: normalized.kind,
        text: normalized.text,
        /** 这条在讲谁（项目/人/机器）；老条目没有就是 null，不猜补 */
        subject: normalized.subject ?? null,
        ...(normalized.scope !== null ? { scope: normalized.scope } : {}),
        actor: normalized.actor,
        scene: normalized.scene ?? null,
        ...(normalized.tone !== null ? { tone: normalized.tone } : {}),
        ...(normalized.validUntil !== null ? { validUntil: normalized.validUntil } : {}),
        significance: normalized.significance ?? null,
        /** 仅 kind=choice：{ a, b, picked }。性格读的是 picked 的分布。 */
        choice: normalized.choice ?? null,
        eventDate:
          input.eventDate === null
            ? null
            : (input.eventDate ?? findEventDate(normalized.text, now, { allowRelative: normalized.kind === 'episode' })),
        hits: 0,
        recallHits: 0,
        restoredAt: null,
        usedCount: 0,
        revisedCount: 0,
        contexts: [],
        explicit,
        status: 'active',
        createdAt: now,
        updatedAt: now,
        lastHitAt: null,
        lastUsedAt: null,
        lastRevisedAt: null,
        archivedAt: null,
        archivedReason: null,
        relaxedAt: null,
        supersedes,
        /** 出处：下面 ②.5 逐条核过存在性才填进来 */
        sources: [],
        supersededBy: null,
        sessionId,
        source: input.source === 'explicit' ? 'explicit' : 'tool',
      };

      // ②.5 出处体检：自己不算出处；不在库里的丢掉并留一句，不让 id 笔误毁掉整条写入。
      for (const sourceId of sources) {
        if (sourceId === row.id) continue;
        if (this.byId(sourceId) === undefined) {
          notes.push(`sources 里的 id 不在库里，已忽略：${sourceId}`);
          continue;
        }
        row.sources.push(sourceId);
      }

      // ③ 作废/解除：约束走「解除」留档，其余软删归档。两种都算「被改写」。
      const archived = [];
      const relaxed = [];
      for (const targetId of supersedes) {
        const target = this.byId(targetId);
        if (target === undefined) {
          const oldSlot = this.state.slots.find((item) => item.id === targetId);
          if (oldSlot !== undefined) {
            this.#retireSlotToArchive(oldSlot, { now, reason: 'superseded', supersededBy: row.id });
            archived.push(oldSlot.id);
          }
          continue;
        }
        if (target.status !== 'active') continue;
        // 若此前已因 looksLikeChange 为同一目标提前记过一次改写，本次补 supersedes 直接消化，不重复 +1
        if (!this.#hasUnconsumedChangeHint(target.id)) {
          target.revisedCount = (target.revisedCount ?? 0) + 1;
        }
        target.lastRevisedAt = now;
        if (target.kind === 'constraint') {
          target.relaxedAt = now;
          target.updatedAt = now;
          relaxed.push(target.id);
        } else {
          target.status = 'archived';
          target.archivedAt = now;
          target.archivedReason = 'superseded';
          target.supersededBy = row.id;
          archived.push(target.id);
        }
      }
      if (relaxed.length > 0) {
        this.state.meta.relaxCount += relaxed.length;
        this.#event('constraint.relax', { ids: relaxed });
        notes.push(`解除 ${relaxed.length} 条旧约束（保留留档，不再当禁令）`);
      }
      if (archived.length > 0) {
        this.state.meta.archiveCount += archived.length;
        this.#event('memory.supersede', { by: row.id, ids: archived });
        notes.push(`作废 ${archived.length} 条被推翻的旧条目`);
      }
      const shaken = this.#shakePrinciplesFor([...archived, ...relaxed], row.id);
      for (const item of shaken) {
        notes.push(
          `立论证据已变动：原理「${item.text}」（id=${item.id}）依赖的旧记忆已被推翻，请用 memory_self 记一次 broken 反证或评估 retire`,
        );
      }

      // ④ 先落库，再谈淘汰 —— 顺序反了会出现「旧的没了、新的也没写下」的空窗。
      this.state.memories.push(row);
      this.#indexRow(row);
      this.state.meta.writeCount += 1;
      this.#event('write.create', { id: row.id, kind: row.kind, explicit, supersedes: supersedes.length, sources: row.sources.length });
      if (row.sources.length > 0) this.#event('memory.derive', { id: row.id, from: row.sources });
      if (looksLikeChange(row.text) && supersedes.length === 0) {
        /**
         * 没有显式 `supersedes`，但这句话在讲"换了/改成/不再"。
         * 如果附近真有一条长得像的旧条目，就当**它**被改写了 —— 这是本插件唯一的
         * 「旧条目不够用」证据来源，不记下来就白丢了。
         *
         * 门槛借用 `searchThreshold`（0.34）而不是 0.72：0.72 是"同一件事"，
         * 而改写标志的是"同一件事的不同版本"，版本之间本来就不会那么像。
         */
        const anchor = nearest !== null && nearest.score >= this.cfg.searchThreshold ? nearest : null;
        if (anchor !== null) {
          anchor.row.revisedCount = (anchor.row.revisedCount ?? 0) + 1;
          anchor.row.lastRevisedAt = now;
          notes.push(
            `这条带状态变化口吻，最像的旧条目是「${String(anchor.row.text).slice(0, 16)}…」，已记为被改写；` +
              '如果确实是它，请用 supersedes 指定那条的 id',
          );
          this.#event('write.change-hint', {
            id: row.id,
            targetId: anchor.row.id,
            score: Number(anchor.score.toFixed(3)),
          });
        } else {
          notes.push('这条带状态变化口吻：如果它取代了某条旧记忆，请用 supersedes 指定那条的 id');
          this.#event('write.change-hint', { id: row.id });
        }
      }

      // ④.5 约束写入前的同根因体检：只提示，不改行为。
      // 约束是**每轮无条件注入**的，所以它增长的代价是永久的；让它默认走「合并」而不是「追加」。
      if (row.kind === 'constraint') {
        const sibling = this.#sameRootSibling(row);
        if (sibling !== null) {
          this.#event('constraint.same-root', {
            id: row.id,
            targetId: sibling.row.id,
            score: Number(sibling.score.toFixed(3)),
          });
          notes.push(
            `这条和已有约束「${String(sibling.row.text).slice(0, 16)}…」同根因（相似度 ${sibling.score.toFixed(2)}）：` +
              '建议合并进那一条、或写一条把两者都包住的原理，而不是新增 —— 约束每轮都要付这笔钱',
          );
        }
      }

      // ④.6 世界层的"同一件事的另一版"体检：只提示，不改写。
      // 这一条管的是增长，不是重复：world 满了以后每条新增都在换出别人。
      if (row.kind === 'world') {
        const twin = this.#nearWorldSibling(row);
        if (twin !== null) {
          this.#event('world.sibling', { id: row.id, targetId: twin.row.id, score: Number(twin.score.toFixed(3)) });
          notes.push(
            `这条和已有 world「${String(twin.row.text).slice(0, 18)}…」讲的是同一件事的另一版（相似度 ${twin.score.toFixed(2)}）：` +
              '如果它是更新，用 supersedes 换掉那条，别新增 —— world 已经满了，新增一条的代价是另一条被换出去',
          );
        }
      }

      // ④.7 发布记录不该进知识池：只提示，不拦。
      if (row.kind === 'world' && looksLikeReleaseNote(row.text)) {
        this.#event('world.release-note', { id: row.id });
        notes.push(
          '这条像发布记录（某版本已 push / 已提交）：它的寿命只有一次，发完就是历史。' +
            'world 留给"以后再照着做"的设定与结论；这类可以写 fact（按需检索），或者干脆只留在归档里。',
        );
      }

      // ④.8 人格生长反馈（只提示张力与呼应，绝不后台代改人格）：
      //  a) 写无轴 choice 时顺手提示已有价值轴；若本次写入让某组取舍跨过内化门槛（≥3 次且 ≥75%），当场捅破窗户纸；
      //  b) 写 self / choice 或带 supersedes 推翻旧事时，若与某条在岗原理显著呼应，提醒顺手记一笔 proven 或 broken。
      if (row.kind === 'choice') {
        const grouped = this.choiceSummary();
        if (!row.choice?.axis) {
          const knownAxes = grouped
            .filter((g) => typeof g.axis === 'string' && g.axis.length > 0 && !g.inferred)
            .map((g) => g.axis)
            .slice(0, 4);
          if (knownAxes.length > 0) {
            notes.push(`下次写取舍可传 choiceAxis 复用已有价值轴：${knownAxes.join('、')}`);
          }
        }
        const hitGroup = grouped.find((g) => Array.isArray(g.ids) && g.ids.includes(row.id));
        if (hitGroup !== undefined && hitGroup.total >= 3) {
          const domCount = Math.max(hitGroup.aCount, hitGroup.bCount);
          const liveBornFrom = new Set(this.livePrinciples().flatMap((p) => (p.bornFrom ?? []).map(String)));
          const cited = hitGroup.ids.filter((cid) => liveBornFrom.has(String(cid))).length;
          if (domCount / hitGroup.total >= 0.75 && cited < 2) {
            const dominant = hitGroup.aCount >= hitGroup.bCount ? hitGroup.a : hitGroup.b;
            const label = hitGroup.axis ?? `${hitGroup.a} ／ ${hitGroup.b}`;
            notes.push(
              `内化张力：在「${label}」上已 ${domCount}/${hitGroup.total} 次偏向「${dominant}」，可调 memory_self(action="add") 提炼为一条行事原理`,
            );
          }
        }
      }
      if (row.kind === 'self' || row.kind === 'choice' || supersedes.length > 0) {
        const resonant = this.#resonantPrinciple(row);
        if (resonant !== null) {
          notes.push(
            `原理呼应：这条触及在岗原理「${String(resonant.text).slice(0, 20)}…」（id=${resonant.id}）—— 若属实战应验或反例击穿，可调 memory_self(action="evidence") 记一笔 proven / broken`,
          );
        }
      }

      // ⑤a world 自己的上限（它豁免容量淘汰，但也不能无限长）
      const worldEvicted = this.#evictWorld(now);
      if (worldEvicted.length > 0) {
        /**
         * 静默换人的代价：240/240 满了以后，每写一条 world 就挤掉一条，
         * 而 `notes` 只说"归档 1 条最久没用的"——写的人根本不知道自己的新增等于删掉了什么。
         * 这不是"记多了"，这是**用没被看见的方式换掉了记忆**。所以点名。
         */
        notes.push(
          `world 已满，这条挤掉了 ${worldEvicted.length} 条最久没用的设定：` +
            worldEvicted.map((row) => `「${String(row.text).slice(0, 18)}…」`).join('、') +
            '（进归档：`memory_search` 带 includeArchived 还搜得到，也可单条恢复）。' +
            '如果它们还有用，就把它写进那一条里，不要再新增。',
        );
      }

      // ⑤b 主动压缩：到 compactAt 就把同主题冗余归纳成摘要，而不是等撑到硬上限
      const compacted = this.#compact(now);
      if (compacted.summaries > 0) {
        notes.push(`归纳了 ${compacted.summaries} 组同主题记忆（归档 ${compacted.members} 条，可追溯）`);
      }

      // ⑤c 容量淘汰：只动可淘汰集合，删不够就显式说。
      const evicted = this.#evict(now);
      if (evicted.length > 0) notes.push(`超出容量，归档 ${evicted.length} 条权重最低的旧记忆`);

      // ⑥ 归档上限修剪。
      const trimmed = await this.#trimArchive();
      if (trimmed.length > 0) {
        notes.push(
          `归档里可删的那部分超出 ${this.cfg.maxArchive}，物理删除最老的 ${trimmed.length} 条（已先备份）：` +
            trimmed.map((row) => `「${String(row.text).slice(0, 18)}…」`).join('、'),
        );
      }

      // 共享黑话 / 专属简称挂载：传了 aliases 时，自动把 subject（或首项）与 aliases 登记进 sharedTerms 并溯源到当前条目
      if (Array.isArray(input.aliases) && input.aliases.length > 0) {
        const cleanAliases = [...new Set(input.aliases.map((a) => String(a ?? '').trim().slice(0, 40)).filter(Boolean))].slice(0, 8);
        const anchorTerm = normalized.subject ?? cleanAliases[0] ?? '';
        if (anchorTerm.length > 0 && cleanAliases.length > 0) {
          const added = this.#upsertSharedTerm(anchorTerm, cleanAliases, row.id, now);
          if (added) notes.push(`已登记共享默契词「${anchorTerm}」↔ ${cleanAliases.join('／')}`);
        }
      }

      return { id: row.id, kind: row.kind, status: 'created', notes, archived, relaxed };
    }
  }

  /** 活跃集超出上限时淘汰权重最低的可淘汰条目（world/constraint/explicit 不动）。 */
  /** world 超上限时归档权重最低的（explicit 豁免）。 */
  #evictWorld(now) {
    const worlds = this.active().filter((row) => row.kind === 'world');
    const overflow = worlds.length - this.cfg.maxWorld;
    if (overflow <= 0) return [];
    const citations = this.#citationCounts();
    const doomed = worlds
      .filter((row) => row.explicit !== true)
      .sort(
        (left, right) =>
          weightOf(left, now, this.cfg.halfLifeDays, citations.get(left.id) ?? 0) -
          weightOf(right, now, this.cfg.halfLifeDays, citations.get(right.id) ?? 0),
      )
      .slice(0, overflow);
    const evicted = [];
    for (const row of doomed) {
      row.status = 'archived';
      row.archivedAt = now;
      row.archivedReason = 'world-capacity';
      evicted.push(row);
    }
    if (evicted.length > 0) {
      this.state.meta.archiveCount += evicted.length;
      // 点名，不只报数：被挤掉的是哪一条，事后得能对上号（"最久没用的"不等于"没用的"）
      this.#event('world.evict', { count: evicted.length, ids: evicted.map((row) => row.id) });
    }
    if (evicted.length !== overflow) {
      this.#event('world.evict-shortfall', { overflow, evicted: evicted.length });
    }
    return evicted;
  }

  /**
   * 主动压缩：把同主题的一堆条目归纳成一条摘要，原条目转归档。
   *
   * 与 #evict 的区别：#evict 是「丢掉最不重要的」，这里是「把冗余压成一条」。
   * 前者会损失信息，后者只是把已说过的同类结论合并，且原文在归档里可追溯。
   */
  #compact(now) {
    const result = { summaries: 0, members: 0 };
    if (this.cfg.compactEnabled === false) return result;
    /**
     * `compactAt: 0` 仍然表示"关掉压缩"。
     *
     * 它以前就是那个意思（0 等于永不到线），老配置和测试都靠它；改成按冗余触发之后，
     * 这个约定不能悄悄失效 —— 否则一堆"只想看原始条目"的用例会突然被压掉。
     * 大于 0 时它退化成兜底上限：活跃超过它就无视冷却直接跑。
     */
    if (Number(this.cfg.compactAt ?? 0) <= 0) return result;
    if (this.state.summaries.length >= this.cfg.maxSummaries) return result;

    const active = this.active();
    /**
     * 触发判据（0.62.0 改）：不再看"库存到 1200"，看**同主题冗余够不够**。
     *
     * 按总条数触发等于按库存量决定要不要压缩：库一小就永远不响（真库 220 条、
     * 门槛 1200，三个月没跑过一次），库一大就一次性大扫除。
     *
     * 现在：冷却到了、或新增够多，就跑一次聚类，压不压得出来交给簇。真压不出来
     * 就是空跑一次（几毫秒），比"永远不跑"好。`compactAt` 保留成兜底上限：
     * 活跃超过它就无视冷却直接跑，免得大库被冷却拖住。
     */
    const guard = this.compactGuard ?? { activeAt: 0, at: 0 };
    const cooldown = Number(this.cfg.compactCooldownMs ?? 600_000);
    const delta = Number(this.cfg.compactDelta ?? 20);
    const hardCap = Number(this.cfg.compactAt ?? 0);
    const overHardCap = hardCap > 0 && active.length >= hardCap;
    if (!overHardCap && now - guard.at < cooldown && active.length - guard.activeAt < delta) return result;
    this.compactGuard = { activeAt: active.length, at: now };

    // 只归纳可淘汰种类：constraint / slot 是硬信息，不能进摘要
    const citations = this.#citationCounts();
    // 共同经历（episode）承载关系温度与时间锚点，不进入自动碾压摘要压缩
    const evictable = active
      .filter((row) => EVICTABLE.has(row.kind) && row.kind !== 'episode' && row.explicit !== true)
      // 被回考踢回过的，冷却期内不进候选：否则同一个簇下一轮又把它吸回去，来回拉锯
      .filter((row) => (row.compactBlocked?.until ?? 0) <= now)
      .sort(
        (left, right) =>
          weightOf(right, now, this.cfg.halfLifeDays, citations.get(right.id) ?? 0) -
          weightOf(left, now, this.cfg.halfLifeDays, citations.get(left.id) ?? 0),
      );
    // 只归纳"尾部"：权重最高的那一截保持活跃。
    // 否则一次压缩会把「用户偏好 X」这种核心事实也一起吸进摘要，原文变归档。
    const keepRatio = Math.min(0.8, Math.max(0, this.cfg.compactKeepRatio ?? 0.3));
    const minSize = this.cfg.summaryMinMembers ?? 6;
    /**
     * 保护头部的量不能大到把候选池挤到成不了簇。
     * 小库（几十条）上 floor(n*0.3) 一扣就只剩两三条，聚类永远凑不够人 ——
     * 那会把"小库也能压"这条改回原样。所以给它一个下界兜住：至少留 minSize 条候选。
     */
    const keepHead = Math.min(Math.floor(evictable.length * keepRatio), Math.max(0, evictable.length - minSize));
    const candidates = evictable
      .slice(keepHead, keepHead + (this.cfg.summarySampleLimit ?? 800))
      .map((row) => ({ id: row.id, text: row.text, kind: row.kind }));
    if (candidates.length < minSize) return result;

    const plans = planSummaries(candidates, {
      minSize,
      points: this.cfg.summaryPoints ?? 4,
      maxLength: this.cfg.maxTextLength,
      clusterLimit: this.cfg.summaryClusterLimit ?? 4,
    });
    for (const plan of plans) {
      /**
       * 闸三：压的时候留下"例外"。
       *
       * 跟簇的**中心成员**（medoid）明显对不上的，从 members 里剔出去，留在活跃。
       * "但有一次例外"最值钱，也最容易被一句概括压掉。
       *
       * 为什么拿 medoid 当基准、不拿 `plan.text`：摘要文本是抽出来的关键词拼的，
       * 它跟每条原文的字面重合都很低。第一版就是拿它当基准，结果真库上四组簇
       * 全被判成"全是离群"（summary.skip-outliers ×4），一条摘要都压不出来。
       * 簇内互比才是"这几条是不是在说同一件事"的正确问法。
       */
      const texts = plan.memberIds
        .map((memberId) => this.byId(memberId))
        .filter((row) => row !== undefined)
        .map((row) => ({ id: row.id, text: String(row.text ?? '') }));
      if (texts.length < (this.cfg.summaryMinMembers ?? 6)) {
        this.#event('summary.skip-outliers', { topic: plan.topic, was: plan.memberIds.length, kept: texts.length });
        continue;
      }
      // medoid：与簇内其他人平均最像的那一条
      let medoid = texts[0];
      let bestAvg = -1;
      for (const candidate of texts) {
        let sum = 0;
        for (const other of texts) {
          if (other.id === candidate.id) continue;
          sum += similarity(candidate.text, other.text);
        }
        const avg = sum / Math.max(1, texts.length - 1);
        if (avg > bestAvg) {
          bestAvg = avg;
          medoid = candidate;
        }
      }
      const floor = Number(this.cfg.summaryOutlierFloor ?? 0.18);
      /**
       * 离群的判据是**相对的**，不是绝对相似度。
       *
       * 真库实测：同一个簇里两两相似度只有 0.08–0.26（IDF 覆盖率本来就压得低），
       * 拿绝对地板 0.18 去筛，22 条的簇只剩 4 条、7 条的簇只剩 1-2 条 —— 一条摘要都压不出来。
       * 所以改成"比簇内中位数差一半以上的才算离群"，再垫一个 0.05 的硬地板防全灭。
       */
      const others = texts.filter((row) => row.id !== medoid.id).map((row) => similarity(row.text, medoid.text));
      const sorted = [...others].sort((left, right) => left - right);
      const median = sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)];
      const cutoff = Math.max(0.05, Math.min(floor * 4, median * 0.5));
      const kept = texts
        .filter((row) => {
          if (row.id === medoid.id) return true;
          const sim = similarity(row.text, medoid.text);
          if (sim < cutoff) return false;
          // 高相似但极性相反（肯定 vs 否定）= 反例或例外，留在活跃集，不吸进同一条摘要抹平
          if (sim >= 0.6 && hasNegation(row.text) !== hasNegation(medoid.text)) return false;
          return true;
        })
        .map((row) => row.id);
      if (kept.length < (this.cfg.summaryMinMembers ?? 6)) {
        this.#event('summary.skip-outliers', { topic: plan.topic, was: plan.memberIds.length, kept: kept.length });
        continue;
      }
      const summaryId = randomUUID();
      const doomed = new Set(kept);
      let archivedCount = 0;
      for (const row of this.state.memories) {
        if (!doomed.has(row.id) || row.status !== 'active') continue;
        row.status = 'archived';
        row.archivedAt = now;
        row.archivedReason = 'summarized';
        row.summarizedBy = summaryId;
        archivedCount += 1;
      }
      if (archivedCount === 0) continue;
      /**
       * 文本头里的"共 N 条"要按**真正归档的**条数重写。
       *
       * `summary.js` 生成时只知道整簇（离群剔除之前），而这里存的是剔除后的
       * `memberIds: kept` / `memberCount: archivedCount`。原来两边各说一套：
       * 摘要卡上「共 12 条」与「覆盖 8 条」并排，点"查看原文"又只剩 8 条 ——
       * 人算不清这一簇到底压掉了多少，也不知道是不是丢了几条。
       */
      const summaryText = String(plan.text).replace(/共\s*\d+\s*条/, `共 ${archivedCount} 条`);
      this.state.summaries.push({
        id: summaryId,
        sessionId: null,
        topic: plan.topic,
        text: summaryText,
        memberIds: kept,
        memberCount: archivedCount,
        createdAt: now,
        source: 'compact',
        // 先标成抽取式：模型重写要是有结果，再改成 llm —— 降级路径必须是"已经能用"的那条
        generator: 'extractive',
      });
      this.#event('summary.compact', { id: summaryId, topic: plan.topic, members: archivedCount });
      // 交给上层异步增强（不在这里 await，写入路径绝不等待模型）：
      // 直接传 summaryPayload(summaryId) —— 剔除离群与反例后的完整成员原文 + 时间脉络，不再喂 46 字截断残片。
      if (typeof this.summaryEnhancer === 'function' && (this.cfg.useLlmSummary ?? true)) {
        try {
          const richPayload = this.summaryPayload(summaryId);
          this.summaryEnhancer(
            richPayload !== null
              ? { ...richPayload, text: summaryText }
              : {
                  id: summaryId,
                  topic: plan.topic,
                  text: summaryText,
                  points: Array.isArray(plan.points) ? plan.points : [],
                  memberCount: archivedCount,
                },
          );
        } catch {
          // 增强器自己报错不该影响写入
        }
      }
      result.summaries += 1;
      result.members += archivedCount;
    }
    if (result.summaries > 0) {
      // 摘要自身也有上限：超了丢最老的，并同步清掉被裁摘要成员的 summarizedBy 指针（根绝永久不死僵尸归档）
      const overflow = this.state.summaries.length - this.cfg.maxSummaries;
      if (overflow > 0) {
        const droppedSummaries = this.state.summaries.slice(0, overflow);
        const droppedIds = new Set(droppedSummaries.map((item) => item.id));
        for (const mem of this.state.memories) {
          if (mem.summarizedBy != null && droppedIds.has(mem.summarizedBy)) {
            mem.summarizedBy = null;
          }
        }
        this.state.summaries = this.state.summaries.slice(overflow);
      }
      this.state.meta.archiveCount += result.members;
    }
    return result;
  }

  #evict(now) {
    const active = this.active();
    const overflow = active.length - this.cfg.maxActiveMemories;
    if (overflow <= 0) return [];
    const citations = this.#citationCounts();
    const candidates = active
      .filter((row) => EVICTABLE.has(row.kind) && row.explicit !== true)
      .sort(
        (left, right) =>
          weightOf(left, now, this.cfg.halfLifeDays, citations.get(left.id) ?? 0) -
          weightOf(right, now, this.cfg.halfLifeDays, citations.get(right.id) ?? 0),
      );
    const evicted = [];
    for (const row of candidates.slice(0, overflow)) {
      row.status = 'archived';
      row.archivedAt = now;
      row.archivedReason = 'capacity';
      evicted.push(row.id);
    }
    if (evicted.length > 0) {
      this.state.meta.archiveCount += evicted.length;
      this.#event('memory.evict', { ids: evicted, overflow, evicted: evicted.length });
    }
    if (evicted.length !== overflow) {
      // 上限达不成必须显式：这条在「旧识」里也是 WARNING 而不是静默。
      this.#event('memory.evict-shortfall', { overflow, evicted: evicted.length });
    }
    return evicted;
  }

  /**
   * 破坏性操作前留一份备份。
   *
   * 归档修剪是真删（不可恢复），而 store.json 是单文件 —— 一次误判或断电就没了。
   * 这里在物理删除前复制一份带时间戳的副本，保留最近 `backupKeep` 份；
   * 有冷却，避免每次写入都写盘。
   *
   * @param {string} reason
   */
  async #backup(reason, force = false) {
    const interval = this.cfg.backupIntervalMs ?? 600_000;
    const now = Date.now();
    if (!force && this.lastBackupAt !== undefined && now - this.lastBackupAt < interval) return;
    this.lastBackupAt = now;
    try {
      const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
      const target = `${this.file}.bak-${stamp}`;
      await copyFile(this.file, target);
      const dir = dirname(this.file);
      const prefix = `${this.file.split(/[\\/]/).pop()}.bak-`;
      const backups = (await readdir(dir)).filter((name) => name.startsWith(prefix)).sort();
      const keep = this.cfg.backupKeep ?? 3;
      for (const stale of backups.slice(0, Math.max(0, backups.length - keep))) {
        await unlink(join(dir, stale)).catch(() => {});
      }
      this.#event('store.backup', { reason, file: target.split(/[\\/]/).pop() });
    } catch (error) {
      // 备份失败不阻断主流程，但要留痕
      this.#event('store.backup-failed', { reason, message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** 归档超过上限时物理删除最老的（**被摘要盖住的除外**）。 */
  async #trimArchive() {
    const archived = this.archived().sort((left, right) => (left.archivedAt ?? 0) - (right.archivedAt ?? 0));
    const overflow = archived.length - this.cfg.maxArchive;
    if (overflow <= 0) return [];
    /**
     * 被摘要盖住的那几条永不物理删除：它们是摘要的原文。
     *
     * 删了之后摘要就指着空气，撤销归纳也回不来 —— 而"能落回原文"是整套压缩循环
     * 唯一的可信度来源（见 docs/specs/compaction-v2.md 闸一）。
     * 宁可让归档池超一点，也不让指针断。
     */
    const trimmable = archived.filter((row) => row.summarizedBy == null);
    const trimmableOverflow = trimmable.length - this.cfg.maxArchive;
    if (trimmableOverflow <= 0) {
      this.#event('archive.trim-skipped', { kept: overflow, reason: 'summarized-members' });
      return [];
    }
    // 真删之前先留一份备份：单文件库，一次误判就没法回头了。
    await this.#backup('trim-archive');
    const victims = trimmable.slice(0, trimmableOverflow);
    const doomed = new Set(victims.map((row) => row.id));
    this.state.memories = this.state.memories.filter((row) => !doomed.has(row.id));
    // 点名，不只报数：物理删除是这套东西里唯一不可回退的动作（备份不算回退，得人工翻），
    // 只留一个 count 的话，事后没人说得清"到底少了什么"。
    this.#event('archive.trim', { count: victims.length, ids: victims.map((row) => row.id) });
    return victims;
  }

  /**
   * 给已有条目补主体（人工补，不猜）。
   *
   * 为什么要有这个入口：主体是写入时给的（事后从自由文本推只有 20% 命中，猜错会造出假冲突），
   * 所以老条目要么永远没有主体、要么由人一条条补。补的时候只改一个字段，
   * 不碰文本、不碰权重、不重置任何计数 —— 记一条 `memory.annotate` 事件，谁在什么时候改的能查。
   *
   * @param {string} id
   * @param {{subject?: string|null}} patch
   * @returns {Promise<{ok: boolean, reason?: string, before?: string|null, after?: string|null}>}
   */
  async annotate(id, patch = {}) {
    const raw = patch?.subject;
    const subject = raw === null || raw === undefined ? null : String(raw).trim().slice(0, 40) || null;
    return this.#mutate(async () => {
      const row = this.byId(String(id));
      if (row === undefined) return { ok: false, reason: 'not-found' };
      const before = row.subject ?? null;
      if (before === subject) return { ok: false, reason: 'unchanged', before, after: subject };
      row.subject = subject;
      // 不动 updatedAt：它是"这条被改写过"的读数，补一个注解不是改写
      this.#event('memory.annotate', { id: row.id, before, after: subject });
      return { ok: true, before, after: subject };
    });
  }

  /**
   * 把一条活跃槽位退下常驻席位，转为保留原 `id` 与 `slotOrigin` 的归档事实留痕（支持 `restore` 无损回滚）。
   */
  #retireSlotToArchive(slot, { now = Date.now(), reason = 'other', supersededBy = null } = {}) {
    this.state.slots = this.state.slots.filter((item) => item.id !== slot.id);
    const archivedRow = {
      id: slot.id,
      kind: 'fact',
      text: `${slot.entity}·${slot.attr}：${slot.value}`,
      actor: 'system',
      subject: slot.entity,
      eventDate: null,
      scene: null,
      significance: null,
      choice: null,
      sources: [],
      supersedes: [],
      status: 'archived',
      relaxedAt: null,
      archivedAt: now,
      archivedReason: reason,
      ...(supersededBy ? { supersededBy } : {}),
      slotOrigin: {
        entity: slot.entity,
        attr: slot.attr,
        value: slot.value,
        createdAt: slot.createdAt ?? now,
        updatedAt: slot.updatedAt ?? now,
        sessionId: slot.sessionId ?? null,
      },
      hits: 0,
      recallHits: 0,
      usedCount: 0,
      revisedCount: reason === 'superseded' ? 1 : 0,
      lastRevisedAt: reason === 'superseded' ? now : null,
      createdAt: slot.createdAt ?? now,
      updatedAt: now,
      lastHitAt: null,
      restoredAt: null,
      sessionId: slot.sessionId ?? null,
    };
    this.state.memories.push(archivedRow);
    this.#indexRow(archivedRow);
    this.corpusCache = undefined;
    return archivedRow;
  }

  /**
   * 软删归档（同时支持记忆与状态槽位）；`hard` 为真时物理删除（只给明确的遗忘意图用）。
   * @param {string} id
   * @param {{reason?: string, hard?: boolean}} [options]
   */
  async forget(id, options = {}) {
    const { reason, detail } = normalizeArchiveReason(options.reason);
    const hard = options.hard === true;
    return this.#mutate(async () => {
      const targetId = String(id);
      const row = this.byId(targetId);
      if (row === undefined) {
        const slot = this.state.slots.find((candidate) => candidate.id === targetId);
        if (slot === undefined) return { found: false, hard };
        if (hard) {
          this.state.slots = this.state.slots.filter((candidate) => candidate.id !== slot.id);
          this.state.meta.forgetCount += 1;
          this.#event('slot.forget', { id: slot.id, entity: slot.entity, attr: slot.attr, hard: true });
          return { found: true, hard: true };
        }
        this.#retireSlotToArchive(slot, { now: Date.now(), reason });
        this.state.meta.archiveCount += 1;
        this.#event(
          'slot.archive',
          detail === null
            ? { id: slot.id, entity: slot.entity, attr: slot.attr, reason }
            : { id: slot.id, entity: slot.entity, attr: slot.attr, reason, detail },
        );
        await this.#trimArchive();
        return { found: true, hard: false };
      }
      if (hard) {
        this.state.memories = this.state.memories.filter((candidate) => candidate.id !== row.id);
        this.corpusCache = undefined;
        this.corpusPostings = undefined;
        this.idIndexCache = undefined;
        this.state.meta.forgetCount += 1;
        this.#event('memory.forget', { id: row.id, hard: true, kind: row.kind });
        this.#shakePrinciplesFor([row.id], null);
        return { found: true, hard };
      }
      row.status = 'archived';
      row.archivedAt = Date.now();
      row.archivedReason = reason;
      this.corpusCache = undefined;
      this.corpusPostings = undefined;
      this.state.meta.archiveCount += 1;
      // 原因不在枚举里就把原文留在事件里：归档原因要能分组统计，但"当时为什么"不能丢
      this.#event('memory.archive', detail === null ? { id: row.id, reason, kind: row.kind } : { id: row.id, reason, kind: row.kind, detail });
      this.#shakePrinciplesFor([row.id], null);
      // 归档上限是恒定不变式：手工归档也要修剪，不能只靠下一次写入。
      await this.#trimArchive();
      return { found: true, hard };
    });
  }

  /**
   * 批量写入：在同一写事务里逐条走完整治理（查重/取代/淘汰），仅在批次开头同步一次磁盘、末尾原子落盘一次，
   * 防止批内反复 `#syncFromDisk()` 把尚未刷盘的前序写入重载抹掉，也杜绝并发写入中途插队。
   *
   * @param {Array<object>} inputs
   * @returns {Promise<Array<object>>} 每条的结果，顺序与输入一致
   */
  async writeMany(inputs) {
    const list = Array.isArray(inputs) ? inputs : [];
    if (list.length === 0) return [];
    const preparedList = list.map((input) => this.#prepareWrite(input));
    return this.#mutate(async () => {
      const results = [];
      for (const prepared of preparedList) {
        results.push(await this.#applyWrite(prepared));
      }
      return results;
    });
  }

  /**
   * 用模型重写过的文本替换摘要（抽取式 → 模型式）。
   *
   * 只在模型真的给出可用文本时调用；任何失败都不该走到这里 ——
   * 摘要必须永远有一条能用的文本，不能因为"模型没回"变成空壳。
   *
   * @param {string} summaryId
   * @param {string} text
   * @returns {Promise<boolean>}
   */
  async rewriteSummary(summaryId, text) {
    const clean = String(text ?? '').trim();
    if (clean.length === 0) return false;
    return this.#mutate(async () => {
      const row = this.state.summaries.find((item) => item.id === String(summaryId));
      if (row === undefined) return false;
      row.text = clean.slice(0, this.cfg.maxTextLength * 2);
      row.generator = 'llm';
      row.rewrittenAt = Date.now();
      this.#event('summary.rewrite', { id: row.id, chars: clean.length });
      return true;
    });
  }

  /**
   * 摘要回考：拿模型写好的摘要，回头考它自己的成员。
   *
   * 为什么需要第三道闸：进簇时用的是**簇内互比**（medoid），它能挡住明显不同的东西，
   * 挡不住"共享高频词但说的不是一件事"的——比如一句讲"插件／DSH"的元笔记，
   * 会被吸进某款产品的簇里。串味的根因就是这种**只共享高频词**的相似。
   *
   * 判据：成员必须与摘要共享至少一个**稀有词**（全库出现不超过 √N 次的词）。
   * 只共享高频词的一律踢回活跃，并给它一段冷却，免得下一轮又被同一个簇吸进去。
   * 只有模型写的摘要才拿来回考；抽取式的不考 —— 那等于拿关键词考关键词。
   */
  async recheckSummaryMembers(summaryId) {
    return this.#mutate(() => {
      const summaryIndex = (this.state.summaries ?? []).findIndex((row) => row.id === String(summaryId));
      if (summaryIndex < 0) return { ok: false, reason: 'not-found' };
      const summary = this.state.summaries[summaryIndex];
      if (summary.generator !== 'llm') return { ok: false, reason: 'extractive' };
      const members = (summary.memberIds ?? []).map((memberId) => this.byId(memberId)).filter((row) => row !== undefined);
      if (members.length === 0) return { ok: false, reason: 'no-members' };

      /**
       * 稀有度要按**全库**算，不是只看活跃。
       * 成员此刻是归档状态，如果只拿活跃建语料，"插件""面板"这种词在活跃区里几乎没人用，
       * 会被算成稀有词 —— 于是串味的那条照样过关（实测就这么翻过车）。
       */
      const corpus = buildCorpus(this.state.memories.map((row) => ({ id: row.id, text: String(row.text ?? '') })));
      const total = Math.max(1, corpus.N);
      // 稀有 = 全库出现不超过 √N 次（两百来条时约 14 次）。"插件""用户"这种词一律不算数。
      const rareMaxDf = Math.max(2, Math.round(Math.sqrt(total)));
      /**
       * 用和检索同一套口径的词（`isStopToken`：单字、问句填词、时间词都去掉）。
       * 裸 tokenize 会给出"的是""件面"这种碎片，它们在库里 df 很低、看着"稀有"，
       * 于是串味的那条照样过关 —— 实测就是这么翻的车。
       */
      const tokensOf = (text) => [...new Set(tokenize(String(text ?? '')))].filter((token) => !isStopToken(token));
      const summaryTokens = new Set(tokensOf(summary.text));
      const sharesRare = (text) => {
        for (const token of tokensOf(text)) {
          if (!summaryTokens.has(token)) continue;
          if ((corpus.df.get(token) ?? 0) <= rareMaxDf) return true;
        }
        return false;
      };

      const evicted = members.filter((row) => !sharesRare(row.text));
      if (evicted.length === 0) {
        this.#event('summary.recheck', { id: summary.id, topic: summary.topic, kept: members.length, evicted: 0, rareMaxDf });
        return { ok: true, kept: members.length, evicted: 0, rareMaxDf };
      }

      const until = Date.now() + (this.cfg.compactBlockDays ?? 7) * 86_400_000;
      const evictedIds = new Set(evicted.map((row) => row.id));
      /**
       * 整个查找 + 改动都在 `#mutate` 里（`#syncFromDisk` 之后）完成：
       * 旧版先在锁外拿 `summary` 引用再进 `#mutate`，一旦发生重载，`summary` 就成了脱钩孤儿，
       * 改完根本写不回 `this.state.summaries`。
       */
      this.state.memories = this.state.memories.map((row) => {
        if (!evictedIds.has(row.id)) return row;
        return {
          ...row,
          // 踢回活跃：它是被错误归类的，不是被摘要取代的，所以归档痕迹一起擦掉
          status: 'active',
          archivedAt: null,
          archivedReason: null,
          summarizedBy: null,
          compactBlocked: { topic: summary.topic, until },
        };
      });
      this.corpusCache = undefined;
      this.corpusPostings = undefined;
      this.idIndexCache = undefined;
      const keptIds = (summary.memberIds ?? []).filter((memberId) => !evictedIds.has(memberId));
      const emptied = keptIds.length === 0;
      summary.memberIds = keptIds;
      summary.memberCount = keptIds.length;
      if (!emptied) {
        summary.text = String(summary.text ?? '').replace(/共\s*\d+\s*条/, `共 ${keptIds.length} 条`);
      }
      this.#event('summary.recheck', {
        id: summary.id,
        topic: summary.topic,
        kept: keptIds.length,
        evicted: evicted.length,
        emptied,
        rareMaxDf,
      });
      return { ok: true, kept: keptIds.length, evicted: evicted.length, emptied, rareMaxDf };
    });
  }

  /** 记录一次增强失败（只留痕，不改数据）。 */
  async markSummaryFailure(summaryId, message) {    return this.#mutate(async () => {
      const row = this.state.summaries.find((item) => item.id === String(summaryId));
      if (row === undefined) return false;
      row.llmError = String(message ?? '').slice(0, 200);
      this.#event('summary.rewrite-failed', { id: row.id, message: row.llmError });
      return true;
    });
  }

  /**
   * 恢复一条归档记忆。
   *
   * 为什么需要：摘要归纳是**自动**的，判断偶尔会错；一旦归纳错，原文只能在归档里躺着，
   * 没有一键回来的路就等于真丢了。恢复时把 updatedAt 推到当前时刻，
   * 否则它带着旧权重会被下一次淘汰立刻挑中，等于没恢复。
   *
   * @param {string} id
   * @returns {Promise<{found: boolean, restored: boolean, reason?: string}>}
   */
  async restore(id) {
    return this.#mutate(async () => {
      const row = this.byId(String(id));
      if (row === undefined) return { found: false, restored: false, reason: 'not-found' };
      if (row.status === 'active') return { found: true, restored: false, reason: 'already-active' };
      // 由槽位软归档转来的条目：若原 entity·attr 未被新槽位占用且槽位预算允许，无损还原回 state.slots
      if (row.slotOrigin && typeof row.slotOrigin === 'object') {
        const { entity, attr, value, createdAt: slotBornAt, sessionId: slotSession } = row.slotOrigin;
        const collision = this.state.slots.some((item) => item.entity === entity && item.attr === attr);
        const slotLen = (v) => [...String(v ?? '')].length;
        const slotChars = this.state.slots.reduce((sum, item) => sum + slotLen(item.value), 0);
        if (
          !collision &&
          this.state.slots.length < this.cfg.slotLimit &&
          slotChars + slotLen(value) <= this.cfg.slotBlockBudget
        ) {
          const now = Date.now();
          this.state.memories = this.state.memories.filter((candidate) => candidate.id !== row.id);
          this.corpusCache = undefined;
          this.corpusPostings = undefined;
          this.idIndexCache = undefined;
          this.state.slots.push({
            id: row.id,
            entity,
            attr,
            value,
            createdAt: slotBornAt ?? row.createdAt ?? now,
            updatedAt: now,
            sessionId: slotSession ?? null,
          });
          this.#event('slot.restore', { id: row.id, entity, attr });
          return { found: true, restored: true };
        }
        delete row.slotOrigin;
      }
      const summaryId = row.summarizedBy;
      row.status = 'active';
      row.archivedAt = null;
      row.archivedReason = null;
      row.summarizedBy = null;
      row.updatedAt = Date.now();
      this.corpusCache = undefined;
      this.corpusPostings = undefined;
      // 单条恢复也要从摘要里摘掉，否则摘要声称覆盖 N 条、实际只剩 N-1，
      // 面板「查看原文」的数字会对不上。
      if (summaryId !== null && summaryId !== undefined) {
        const summary = this.state.summaries.find((item) => item.id === summaryId);
        if (summary !== undefined) {
          if (Array.isArray(summary.memberIds)) summary.memberIds = summary.memberIds.filter((memberId) => memberId !== row.id);
          summary.memberCount = Array.isArray(summary.memberIds)
            ? summary.memberIds.length
            : Math.max(0, (summary.memberCount ?? 1) - 1);
        }
      }
      // 恢复本身就是一次"用到"，给一点权重并记下恢复时刻，避免刚回来又被淘汰/清死重挑中（但不虚增真实召回计数 recallHits）
      const now = Date.now();
      row.hits = (row.hits ?? 0) + 1;
      row.lastHitAt = now;
      row.restoredAt = now;
      this.#event('memory.restore', { id: row.id, kind: row.kind });
      return { found: true, restored: true };
    });
  }

  /**
   * 撤销一整条摘要：恢复它覆盖的全部成员，并删掉这条摘要。
   * 用于「这组归纳错了」的整组回退。
   *
   * @param {string} summaryId
   * @returns {Promise<{found: boolean, restored: number}>}
   */
  async restoreSummary(summaryId) {
    return this.#mutate(async () => {
      const index = this.state.summaries.findIndex((row) => row.id === String(summaryId));
      if (index < 0) return { found: false, restored: 0 };
      const summary = this.state.summaries[index];
      const memberIds = new Set(Array.isArray(summary.memberIds) ? summary.memberIds : []);
      let restored = 0;
      const now = Date.now();
      for (const row of this.state.memories) {
        if (!memberIds.has(row.id) || row.status === 'active') continue;
        row.status = 'active';
        row.archivedAt = null;
        row.archivedReason = null;
        row.summarizedBy = null;
        row.updatedAt = now;
        row.hits = (row.hits ?? 0) + 1;
        row.lastHitAt = now;
        row.restoredAt = now;
        restored += 1;
      }
      this.state.summaries.splice(index, 1);
      this.corpusCache = undefined;
      this.corpusPostings = undefined;
      this.#event('summary.restore', { id: summary.id, restored });
      return { found: true, restored };
    });
  }

  /**
   * 导出整库为 JSON 文本（面板「导出」用）。
   *
   * 导出的就是磁盘上那份形状 —— 不做另一套备份格式：这个文件既能当备份，
   * 也能原样丢回来导入，出问题时不至于还要「先把格式转一下」。
   *
   * @returns {Promise<string>}
   */
  async exportJson() {
    return serializeStoreState(this.state);
  }

  /**
   * 导入一整份库（面板「导入」用）：整体替换。
   *
   * 替换是危险动作，所以三条护栏：
   * ① 先过 `#normalizeShape` —— 结构不对直接抛，现有数据一个字都不碰；
   * ② 空库拒绝覆盖（误传个空文件不该把记忆清空）；
   * ③ 落盘前**强制**备份一份（不受 #backup 的 10 分钟冷却限制）。
   *
   * @param {string|object} input
   * @returns {Promise<{ok: boolean, memories: number, summaries: number}>}
   */
  async importJson(input) {
    let parsed = input;
    if (typeof input === 'string') {
      try {
        parsed = JSON.parse(input);
      } catch (error) {
        throw new Error(`不是合法的 JSON：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('导入内容必须是一个对象');
    }
    if (!Array.isArray(parsed.memories)) throw new Error('导入内容缺少 memories 数组');
    const next = this.#normalizeShape(parsed);
    if (next.memories.length === 0) throw new Error('导入的记忆库是空的，已拒绝覆盖');
    await this.#backup('import', true);
    return this.#mutate(() => {
      next.updatedAt = Date.now();
      this.state = next;
      // 导入的老库同样要迁：自我叙事拆成原理，别让「人格」页读到一片空白
      this.#migrateSelf();
      // 语料缓存与倒排索引都指向旧库：一起丢掉，下次检索按新 revision 重建
      this.corpusCache = undefined;
      this.corpusPostings = undefined;
      this.idIndexCache = undefined;
      this.#event('store.import', { memories: next.memories.length, summaries: next.summaries.length });
      return { ok: true, memories: next.memories.length, summaries: next.summaries.length };
    });
  }

  /**
   * 过程记录整理：把 changelog 式条目（「v0.30.1 修…」「写入机制 v0.19.0：…」）批量归档。
   *
   * 为什么需要：这类条目会随开发自己长出来 —— 它们记的是「哪一版改了什么」，
   * 对「现在怎么定」没价值，却占着活跃名额、稀释召回。
   * 但过程也可能日后要查，所以只**归档**（`reason: bulk-log`，随时可单条恢复），不删。
   *
   * 两条硬约束：只动可淘汰种类（fact / self / episode）、`explicit`（用户亲口说的）一条都不碰。
   *
   * @param {{apply?: boolean}} [options] `apply:false` 只预览，不改数据
   * @returns {Promise<{ok: boolean, dryRun: boolean, count: number, preview: Array<{id: string, text: string}>, archived?: number}>}
   */
  async tidyProcessLogs(options = {}) {
    const apply = options.apply === true;
    if (!apply) {
      await this.#syncFromDisk();
      const candidates = this.active().filter(
        (row) => EVICTABLE.has(row.kind) && row.explicit !== true && looksLikeProcessLog(row.text),
      );
      const preview = candidates.slice(0, 5).map((row) => ({ id: row.id, text: row.text }));
      return { ok: true, dryRun: true, count: candidates.length, preview };
    }
    return this.#mutate(async () => {
      // 在 #syncFromDisk 之后按最新状态取引用，杜绝重载后改在脱钩旧快照对象上
      const freshCandidates = this.active().filter(
        (row) => EVICTABLE.has(row.kind) && row.explicit !== true && looksLikeProcessLog(row.text),
      );
      const preview = freshCandidates.slice(0, 5).map((row) => ({ id: row.id, text: row.text }));
      if (freshCandidates.length === 0) {
        return { ok: true, dryRun: false, count: 0, preview, archived: 0 };
      }
      const now = Date.now();
      for (const row of freshCandidates) {
        row.status = 'archived';
        row.archivedAt = now;
        row.archivedReason = 'bulk-log';
        row.updatedAt = now;
      }
      this.corpusCache = undefined;
      this.corpusPostings = undefined;
      this.state.meta.archiveCount += freshCandidates.length;
      this.#event('memory.tidy', { archived: freshCandidates.length });
      await this.#trimArchive();
      return { ok: true, dryRun: false, count: freshCandidates.length, preview, archived: freshCandidates.length };
    });
  }

  /**
   * 「从未被想起」的候选：够老、可淘汰、一次都没被召回过的条目。
   *
   * 为什么需要：真实库体检里 84 条活跃有 42% 的 `hits = 0` —— 它们占着活跃名额、
   * 稀释召回，却从来没帮上忙。
   *
   * 为什么**不自动删**：`hits` 是**曝光**信号（被注入才算），不是价值信号。
   * 一条从没被召回的记忆可能是"写得很好、只是还没遇到对的问题"。
   * 判错的代价是丢掉一条本来有用的结论，判对的收益只是省一点上下文 ——
   * 所以这里只出**候选清单**，动不动由人决定，且只归档可恢复。
   *
   * 判据里最要紧的是**分档门槛**（见 `UNUSED_DAYS`）：
   * - `fact` / `self` 满 7 天没被召回就算候选；
   * - `world` 要满 30 天 —— 它里面既有"某次排查的根因"这种过程知识，也有真正的长期设定，
   *   而"没被召回"对后者说明不了什么；
   * - `episode` / `constraint` / `slot` 永不入选：不可再生，或者 `hits` 的语义与别的层不同。
   * 拿曝光信号去删这几类，是最典型的误杀。
   *
   * @param {{olderThanDays?: number}} [options] 显式给天数则覆盖分档（测试与面板手动清理用）
   * @returns {Array<object>}
   */
  /** 真实被召回次数：与查重/恢复累加的 `hits` 分离，专供死重清理与 60 天久远标记判断。 */
  #recalledCountOf(row) {
    if (row === null || row === undefined) return 0;
    if (typeof row.recallHits === 'number') return row.recallHits;
    return row.lastHitAt != null ? (row.hits ?? 0) : 0;
  }

  unusedCandidates(options = {}) {
    const override = Number.isFinite(options.olderThanDays) ? Math.max(0, options.olderThanDays) : null;
    const now = Date.now();
    const citations = this.#citationCounts();
    return this.active().filter((row) => {
      const days = override ?? UNUSED_DAYS[row.kind];
      if (days === undefined) return false;
      // 已被活跃结论（sources）或生效原理（bornFrom）立为因果依据的底层记忆豁免清理
      if ((citations.get(row.id) ?? 0) > 0) return false;
      const anchorAt = Math.max(row.createdAt ?? 0, row.restoredAt ?? 0);
      return (
        row.explicit !== true &&
        this.#recalledCountOf(row) === 0 &&
        (row.usedCount ?? 0) === 0 &&
        (row.supersededBy ?? null) === null &&
        anchorAt < now - days * 86_400_000
      );
    });
  }

  /**
   * 整理「从未被想起」的条目：先预览，确认后批量归档（`reason: unused`，可单条恢复）。
   *
   * @param {{apply?: boolean, olderThanDays?: number}} [options] 不给天数就按 `UNUSED_DAYS` 分档
   * @returns {Promise<{ok: boolean, dryRun: boolean, count: number, preview: Array<{id: string, text: string}>, archived?: number}>}
   */
  async tidyUnused(options = {}) {
    const apply = options.apply === true;
    const olderThanDays = Number.isFinite(options.olderThanDays) ? Math.max(0, options.olderThanDays) : undefined;
    const candidates = this.unusedCandidates(olderThanDays === undefined ? {} : { olderThanDays });
    const preview = candidates.slice(0, 5).map((row) => ({ id: row.id, text: row.text }));
    /**
     * 还没到期的那些。
     *
     * 面板必须能回答"为什么是 0 条" —— 库还年轻的时候（真实库才两天）候选必然是 0，
     * 如果只回一个 0，按钮点下去就像坏了（"共鸣"那次就是这么被当成没反应的）。
     */
    const now = Date.now();
    const citations = this.#citationCounts();
    const never = this.active().filter(
      (row) =>
        UNUSED_DAYS[row.kind] !== undefined &&
        row.explicit !== true &&
        (citations.get(row.id) ?? 0) === 0 &&
        this.#recalledCountOf(row) === 0 &&
        (row.usedCount ?? 0) === 0,
    );
    let soonest = null;
    for (const row of never) {
      const anchorAt = Math.max(row.createdAt ?? 0, row.restoredAt ?? 0);
      const wait = UNUSED_DAYS[row.kind] - (now - anchorAt) / 86_400_000;
      if (wait > 0 && (soonest === null || wait < soonest)) soonest = wait;
    }
    const stats = {
      /** 从没被想起、且属于"会到期"的那几类 */
      never: never.length,
      /** 其中已经满门槛、现在就能清的 */
      ready: candidates.length,
      /** 最早还有几天到期（全部到期时为 0，够不着为 null） */
      soonestInDays: soonest === null ? (never.length > 0 ? 0 : null) : Math.ceil(soonest),
    };
    if (!apply || candidates.length === 0) {
      return { ok: true, dryRun: !apply, count: candidates.length, preview, stats };
    }
    const ids = candidates.map((row) => row.id);
    return this.#mutate(async () => {
      const now = Date.now();
      let archived = 0;
      for (const id of ids) {
        // 按 id 重新取：写前可能刚从磁盘并进来一份更新过的状态，旧引用会失效
        const row = this.byId(id);
        if (row === undefined || row.status !== 'active') continue;
        row.status = 'archived';
        row.archivedAt = now;
        row.archivedReason = 'unused';
        row.updatedAt = now;
        archived += 1;
      }
      if (archived > 0) {
        this.corpusCache = undefined;
        this.corpusPostings = undefined;
        this.state.meta.archiveCount += archived;
        this.#event('memory.tidy-unused', { archived });
        await this.#trimArchive();
      }
      return { ok: true, dryRun: false, count: archived, preview, stats, archived };
    });
  }

  /** 解除一条约束（保留留档，不当禁令）。 */
  async relax(id) {
    return this.#mutate(() => {
      const row = this.byId(String(id));
      if (row === undefined || row.kind !== 'constraint' || row.status !== 'active') return { found: false };
      row.relaxedAt = Date.now();
      row.updatedAt = Date.now();
      this.state.meta.relaxCount += 1;
      this.#event('constraint.relax', { ids: [row.id], manual: true });
      this.#shakePrinciplesFor([row.id], null);
      return { found: true };
    });
  }

  /**
   * 批量累加命中（只记"被召回了一次"，不建关系）。
   *
   * 召回路径实际用的是 `coRecall()` —— 它做同一件事，外加把这一批记成共激活关系，
   * 而且只落一次盘。`touch` 留给"只想加命中、不关心关系"的调用方（例如回放工具）。
   */
  async touch(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return;
    return this.#mutate(() => {
      const now = Date.now();
      for (const id of ids) {
        const row = this.byId(String(id));
        if (row === undefined) continue;
        row.hits = (row.hits ?? 0) + 1;
        row.recallHits = (row.recallHits ?? 0) + 1;
        row.lastHitAt = now;
      }
    });
  }

  /**
   * 一轮召回落地：累加命中，并把这批 id 记成「一起被想起来过」。
   *
   * 为什么合成一个方法：命中和共激活说的是同一件事（这一轮这几条被一起注入了），
   * 分两次调用就会落两次盘 —— 每次落盘都是一整份 JSON 的字符串化 + fsync + rename。
   *
   * 参与配对的只有**检索命中且非弱相关**的条目（调用方用 `hit.score` 是否数字来筛）。
   * 常驻块（约束 / 槽位 / 共同经历）每轮都注入，和所有东西都共现，
   * 放进来会让图塌成以约束为中心的星形 —— 那等于没有结构。
   *
   * @param {string[]} ids 本轮一起被召回的记忆 id
   * @returns {Promise<{pairs: number, created: number, updated: number, pruned: number}>}
   */
  #applyCoRecall(ids, now = Date.now()) {
    const list = Array.isArray(ids) ? ids : [];
    for (const id of list) {
      const row = this.byId(String(id));
      if (row === undefined) continue;
      row.hits = (row.hits ?? 0) + 1;
      row.recallHits = (row.recallHits ?? 0) + 1;
      row.lastHitAt = now;
      // ACT-R 间隔效应采样：同一 6 小时窗口内多次命中折叠更新末尾时间戳，保留最近 10 个独立时间点
      const stamps = Array.isArray(row.recallTimestamps) ? [...row.recallTimestamps] : [];
      if (stamps.length > 0 && now - stamps[stamps.length - 1] < 6 * 3_600_000) {
        stamps[stamps.length - 1] = now;
      } else {
        stamps.push(now);
        if (stamps.length > 10) stamps.splice(0, stamps.length - 10);
      }
      row.recallTimestamps = stamps;
    }
    if (this.cfg.coActivate === false || list.length < 2) return { pairs: 0, created: 0, updated: 0, pruned: 0 };
    const stat = coActivate(this.state.edges, list, {
      now,
      halfLifeDays: this.cfg.halfLifeDays,
      fanout: this.cfg.edgeFanout,
      // 跨项目主体护栏：两个不同非空 subject 之间不建共激活边，防止偶发同轮召回焊死跨项目假桥
      canLink: (leftId, rightId) => {
        const leftRow = this.byId(leftId);
        const rightRow = this.byId(rightId);
        const sA = typeof leftRow?.subject === 'string' ? leftRow.subject.trim().toLowerCase() : '';
        const sB = typeof rightRow?.subject === 'string' ? rightRow.subject.trim().toLowerCase() : '';
        return !(sA.length > 0 && sB.length > 0 && sA !== sB);
      },
    });
    const pruned = pruneEdges(this.state.edges, {
      now,
      halfLifeDays: this.cfg.halfLifeDays,
      minWeight: this.cfg.edgeMinWeight,
      maxDegree: this.cfg.edgeMaxDegree,
      maxEdges: this.cfg.edgeMaxEdges,
      // 物理删除过的记忆，它的边没有意义：留着只会占着额度
      alive: (id) => this.byId(id) !== undefined,
    });
    this.state.edges = pruned.edges;
    if (stat.created > 0 || stat.updated > 0) {
      this.#event('edge.coactivate', { pairs: stat.pairs, created: stat.created, updated: stat.updated, pruned: pruned.dropped });
    }
    return { ...stat, pruned: pruned.dropped };
  }

  async coRecall(ids) {
    return this.#mutate(() => this.#applyCoRecall(ids, Date.now()));
  }

  #applyRecordRecall(snapshot, now = Date.now()) {
    const prevSessions =
      this.state.recall?.sessions && typeof this.state.recall.sessions === 'object' && !Array.isArray(this.state.recall.sessions)
        ? { ...this.state.recall.sessions }
        : {};
    const sid = typeof snapshot?.sessionId === 'string' && snapshot.sessionId.trim().length > 0 ? snapshot.sessionId.trim() : null;
    if (sid !== null) {
      const ts = Number.isFinite(Number(snapshot?.at)) && Number(snapshot.at) > 0 ? Number(snapshot.at) : now;
      delete prevSessions[sid];
      prevSessions[sid] = ts;
      const keys = Object.keys(prevSessions);
      if (keys.length > 64) {
        const sorted = keys.sort((a, b) => Number(prevSessions[a] ?? 0) - Number(prevSessions[b] ?? 0));
        for (const oldKey of sorted.slice(0, keys.length - 64)) delete prevSessions[oldKey];
      }
    }
    this.state.recall = { last: snapshot, count: (this.state.recall?.count ?? 0) + 1, sessions: prevSessions };
    const contextTokens = Array.isArray(snapshot?.gate?.list) ? snapshot.gate.list : [];
    if (contextTokens.length > 0) {
      const cap = Math.max(1, Number(this.cfg.contextCap ?? 8));
      const signature = [...new Set(contextTokens.map(String))].slice(0, 6).sort().join('|');
      let added = 0;
      for (const hit of Array.isArray(snapshot?.hits) ? snapshot.hits : []) {
        if (typeof hit?.score !== 'number') continue;
        // 联想顺带捞出或弱相关条目不得写入 contexts，防止跨项目语境污染 primingBonus 与 transferSignal
        if (hit.associative === true || hit.weak === true) continue;
        const row = this.byId(String(hit.id));
        if (row === undefined || row.status !== 'active') continue;
        const contexts = Array.isArray(row.contexts) ? row.contexts : [];
        if (contexts.some((item) => item?.t === signature)) continue;
        contexts.push({ t: signature, at: now });
        if (contexts.length > cap) contexts.splice(0, contexts.length - cap);
        row.contexts = contexts;
        added += 1;
      }
      if (added > 0) this.#event('memory.context', { added, tokens: contextTokens.length });
    }
    this.#event('recall', {
      query: String(snapshot?.query ?? '').slice(0, 60),
      budget: snapshot?.gate?.budget ?? null,
      tokens: snapshot?.gate?.tokens ?? null,
      chars: snapshot?.size?.chars ?? 0,
      blocks: snapshot?.size?.blocks ?? 0,
      entries: snapshot?.size?.entries ?? 0,
    });
    if (snapshot?.usage !== undefined && snapshot?.usage !== null) this.#event('memory.usage', snapshot.usage);
    const injected = [];
    for (const hit of Array.isArray(snapshot?.hits) ? snapshot.hits : []) {
      if (hit?.id === undefined) continue;
      const row = this.byId(String(hit.id));
      if (row === undefined) continue;
      injected.push({ id: String(hit.id), kind: String(row.kind ?? ''), scored: typeof hit.score === 'number' });
      if (injected.length >= 24) break;
    }
    const compactEvents = this.cfg.compactRecallEvents === true;
    const blockTokens = compactEvents
      ? undefined
      : [...new Set(tokenize((Array.isArray(snapshot?.blocks) ? snapshot.blocks : []).map((block) => String(block?.text ?? '')).join('\n')))]
          .filter((token) => [...token].length >= 2 && !isStopToken(token))
          .slice(0, 200);
    this.#event('recall.entries', {
      instrumentVersion: compactEvents ? 'ctx-ids-v2' : 'ctx-ids-v1',
      sessionId: snapshot?.sessionId ?? null,
      entryIds: injected,
      ...(blockTokens !== undefined ? { blockTokens } : {}),
      at: now,
    });
  }

  /** 记录一次召回现场（面板的「召回轨迹」）。 */
  async recordRecall(snapshot) {
    return this.#mutate(() => this.#applyRecordRecall(snapshot, Date.now()));
  }

  /** 写入一条摘要（本插件不自动生成，供上层或手工挂载）。 */
  async addSummary(input) {
    return this.#mutate(() => {
      const now = Date.now();
      const row = {
        id: randomUUID(),
        sessionId: input.sessionId == null ? null : String(input.sessionId),
        text: String(input.text ?? '').slice(0, this.cfg.maxTextLength * 2),
        createdAt: now,
      };
      this.state.summaries.push(row);
      this.#event('summary.create', { id: row.id });
      return row;
    });
  }

  /**
   * 召回用的语料统计（带缓存）。
   *
   * 归档条目默认不参与：优先给"现在有效"的结论——但允许显式打开，
   * 压缩之后细节藏在归档里，找不到就等于丢了。
   *
   * @param {boolean} includeArchived
   * @returns {{N: number, df: Map<string, number>, tokensById: Map<string, string[]>, postings: Map<string, Set<string>>}}
   */
  #corpusOf(includeArchived = false) {
    const candidateRows = includeArchived
      ? this.state.memories.filter((row) => row.archivedReason !== 'superseded' || row.status === 'active')
      : this.active();
    const key = `${this.revision ?? 0}:${includeArchived ? 'all' : 'active'}`;
    if (this.corpusCache === undefined || this.corpusCache.key !== key) {
      this.corpusCache = {
        key,
        corpus: buildCorpus([
          ...candidateRows.map((row) => {
            // 把 subject 与 scene 纳入查询倒排索引，同时仅把显式主语或「标题：正文」里的标题段作为 BM25F 标题域（不给无冒号的短废话双倍词频）
            const extra = [row.subject, row.scene].filter((part) => typeof part === 'string' && part.trim().length > 0).join(' ');
            const rawText = String(row.text ?? '');
            const colonIdx = rawText.search(/[：:]/);
            const lead = colonIdx > 0 && colonIdx <= 36 ? rawText.slice(0, colonIdx) : '';
            const title = [row.subject, lead].filter((part) => typeof part === 'string' && part.trim().length > 0).join(' ');
            return { id: row.id, text: extra.length > 0 ? `${extra} ${row.text}` : row.text, title };
          }),
          ...this.state.summaries.map((row) => ({ id: row.id, text: row.text, title: row.topic ?? '' })),
        ]),
      };
    }
    const corpus = this.corpusCache.corpus;
    this.corpusPostings = corpus.postings;
    return corpus;
  }

  /**
   * 读闸门：这条查询有没有「可检索的内容」。
   *
   * 返回 `{open, tokens, need}`。`open === false` 时 `buildRecall` 只注入常驻块。
   * 判据与阈值都写在 `contentTokens` 上（`lib/rank.js`），这里只负责取语料和读配置。
   *
   * @param {string} query
   * @returns {{open: boolean, tokens: number, need: number}}
   */
  /**
   * 记一次「被用上」。
   *
   * 和 `touch` / `coRecall` 的区别：那两个记的是**被注入**（每轮都会发生），
   * 这个记的是**被用上**（下一轮你说话时出现了这条记忆的指纹词）。两把尺子分开存，
   * 谁也不污染谁 —— 合在一起就再也分不清"被展示"和"有用"了。
   *
   * 0.82.0 起 `usedCount` 已经进了 `weightOf`（`usedBoost` 项）——原文的「只记不改」不再成立；
   * `used` 与 `hits` 仍分账：hits 记被注入，used 记下一轮真被用上。
   *
   * @param {string[]} ids
   * @returns {Promise<{used: number}>}
   */
  #applyMarkUsed(ids, now = Date.now()) {
    const list = Array.isArray(ids) ? ids : [];
    let used = 0;
    const hitIds = [];
    for (const id of list) {
      const row = this.byId(String(id));
      if (row === undefined) continue;
      row.usedCount = (row.usedCount ?? 0) + 1;
      row.lastUsedAt = now;
      hitIds.push(row.id);
      used += 1;
    }
    if (used > 0) this.#event('memory.used', { ids: hitIds, count: used });
    return { used };
  }

  async markUsed(ids) {
    return this.#mutate(() => this.#applyMarkUsed(ids, Date.now()));
  }

  /**
   * 单轮召回一次性落盘：把「上一轮锚词结案 + 本轮召回现场 + 共激活边累加」合进同一个 `#mutate`。
   *
   * 原先 pre-step 每轮分三次 await（markUsed / recordRecall / coRecall），每次都是一整份 JSON
   * 序列化 + tmp + fsync + rename；合并后单轮只刷一次磁盘，且原子一致。
   *
   * @param {{snapshot: object, scoredIds?: string[], usedIds?: string[]}} payload
   */
  async commitRecallTurn({ snapshot, scoredIds = [], usedIds = [], skipPersistIfIdle = false } = {}) {
    // 0.84 只读快路径：workspace 干活轮次若零命中且零 usedIds 且非首轮，不触发整库 fsync 写放大
    if (
      skipPersistIfIdle === true &&
      scoredIds.length === 0 &&
      usedIds.length === 0 &&
      (snapshot?.blocks?.length ?? 0) === 0
    ) {
      return { used: 0, co: { pairs: 0, created: 0, updated: 0, pruned: 0 }, skippedPersist: true };
    }
    return this.#mutate(() => {
      const now = Date.now();
      const used = Array.isArray(usedIds) && usedIds.length > 0 ? this.#applyMarkUsed(usedIds, now) : { used: 0 };
      if (snapshot !== undefined && snapshot !== null) this.#applyRecordRecall(snapshot, now);
      const co = Array.isArray(scoredIds) && scoredIds.length > 0 ? this.#applyCoRecall(scoredIds, now) : { pairs: 0, created: 0, updated: 0, pruned: 0 };
      return { used: used.used, co };
    });
  }

  // ── 自我（人格） ──
  //
  // 从 0.51 起不再"整段重写"：整段替换等于每轮重打一遍人格稿子 —— 同样三句原理
  // 换几次措辞，"人"就飘了，而且事后无法归因到底哪一条变了。
  // 这里只接受 diff：加一条 / 合两条 / 退一条，每条都带理由。
  // 真相在 `state.self`；`state.selfNarrative` 是它的合成视图（注入、成长曲线、
  // 面板都在读它，所以那些地方一行都不用改）。

  /** 双人共享黑话 / 专属简称只读列表。 */
  sharedTerms() {
    return Array.isArray(this.state.sharedTerms) ? [...this.state.sharedTerms] : [];
  }

  #upsertSharedTerm(term, aliases, sourceId, now = Date.now()) {
    const cleanTerm = String(term ?? '').trim().slice(0, 40);
    const cleanAliases = [
      ...new Set(
        (Array.isArray(aliases) ? aliases : [])
          .map((a) => String(a ?? '').trim().slice(0, 40))
          .filter((a) => a.length > 0 && a !== cleanTerm),
      ),
    ].slice(0, 12);
    if (cleanTerm.length === 0 || cleanAliases.length === 0) return false;
    if (!Array.isArray(this.state.sharedTerms)) this.state.sharedTerms = [];
    const existing = this.state.sharedTerms.find((entry) => entry.term === cleanTerm);
    if (existing !== undefined) {
      existing.aliases = [...new Set([...(existing.aliases ?? []), ...cleanAliases])].slice(0, 12);
      existing.sources = sourceId
        ? [...new Set([...(existing.sources ?? []), String(sourceId)])].slice(0, 12)
        : (existing.sources ?? []);
    } else {
      this.state.sharedTerms.push({
        term: cleanTerm,
        aliases: cleanAliases,
        sources: sourceId ? [String(sourceId)] : [],
        createdAt: now,
      });
      if (this.state.sharedTerms.length > 100) this.state.sharedTerms.shift();
    }
    return true;
  }

  /** 显式登记一组双人共享简称/黑话（双向查询扩展，零向量接住暗语）。 */
  async addSharedTerm({ term, aliases, sourceId = null }) {
    return this.#mutate(() => {
      const ok = this.#upsertSharedTerm(term, aliases, sourceId, Date.now());
      if (ok) this.#event('shared-term.upsert', { term, count: Array.isArray(aliases) ? aliases.length : 0 });
      return { ok, sharedTerms: this.sharedTerms() };
    });
  }

  /**
   * 隔夜消化只读提案（Sleep-time Digest）：绝不自动修改或删除库，只识别值得模型或人拍板收口的候选：
   * ① 已过期的带保质期前瞻记忆（validUntil < 今天）
   * ② 长期未更新（≥14 天）的陈旧状态槽位
   */
  sleepDigest(now = Date.now()) {
    const today = isoDay(now);
    const expiredForesights = this.active()
      .filter((row) => typeof row.validUntil === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.validUntil) && row.validUntil < today)
      .map((row) => ({ id: row.id, kind: row.kind, text: row.text, validUntil: row.validUntil }));
    const staleSlots = (this.state.slots ?? [])
      .filter((slot) => now - Number(slot.updatedAt ?? slot.createdAt ?? now) >= 14 * 86_400_000)
      .map((slot) => ({
        id: slot.id,
        entity: slot.entity,
        attr: slot.attr,
        value: slot.value,
        ageDays: Math.floor((now - Number(slot.updatedAt ?? slot.createdAt ?? now)) / 86_400_000),
      }));
    return { expiredForesights, staleSlots };
  }

  /** 内核：三观与底线。只有人经面板写，工具侧没有写入口（规格 D3）。 */
  selfCore() {
    return this.state.self?.core ?? null;
  }

  /** 原理（含已退役的，按诞生时间排序）。 */
  selfPrinciples() {
    return [...(this.state.self?.principles ?? [])].sort((left, right) => left.born - right.born);
  }

  /** 还在生效的原理。 */
  livePrinciples() {
    return this.selfPrinciples().filter((row) => row.status === 'live');
  }

  /** 操作日志，最新在前。 */
  selfOplog(limit = 20) {
    const list = [...(this.state.self?.oplog ?? [])].reverse();
    return Number.isFinite(limit) && limit > 0 ? list.slice(0, limit) : list;
  }

  /** 当前的自我叙事（合成视图；内核与原理都空就是 null）。 */
  selfNarrative() {
    return this.state.selfNarrative?.current ?? null;
  }

  /** 合成视图的历史，最新在前（不含当前版）。 */
  selfNarrativeHistory() {
    return [...(this.state.selfNarrative?.versions ?? [])].reverse();
  }

  /**
   * 取舍账本：按两难聚一次，给「性格」看的是分布，不是条目数。
   *
   * 为什么按原样的 (a, b) 分组、不把 A/B 排序合并：排序会让"选了 a"和"选了 b"
   * 在两条方向相反的记录之间错位。宁可留下两个组（A vs B、B vs A），也不悄悄并错。
   *
   * @returns {Array<{a: string, b: string, aCount: number, bCount: number, total: number, lastAt: number}>}
   */
  /**
   * 找一条与新写入记忆在关键词上显著呼应的在岗原理（用于提示模型事后记 proven / broken）。
   * 门槛要求至少命中 3 个非停用二元组且覆盖度 ≥ 0.28，避免泛词乱报。
   */
  #resonantPrinciple(row) {
    const live = this.livePrinciples();
    if (live.length === 0) return null;
    const corpus = this.#corpusOf(false);
    const fullText =
      row.kind === 'choice' && row.choice !== null
        ? `${row.text} ${row.choice.a ?? ''} ${row.choice.b ?? ''}`
        : String(row.text ?? '');
    const rowTokens = new Set(tokenize(fullText).filter((t) => !isStopToken(t) && [...t].length >= 2));
    if (rowTokens.size < 3) return null;
    let best = null;
    for (const principle of live) {
      if ((principle.bornFrom ?? []).includes(row.id)) continue;
      const pTokens = [...new Set(tokenize(principle.text).filter((t) => !isStopToken(t) && [...t].length >= 2))];
      if (pTokens.length === 0) continue;
      let shared = 0;
      for (const token of pTokens) if (rowTokens.has(token)) shared += 1;
      if (shared < 3) continue;
      const score = coverageScore(pTokens, [...rowTokens], corpus);
      if (score < 0.28) continue;
      if (best === null || score > best.score) best = { principle, score };
    }
    return best === null ? null : best.principle;
  }

  choiceSummary() {
    return groupChoiceRows(this.active());
  }

  /** 开着的线索，先开的在前（老的更容易被忘掉）。 */
  openLoops() {
    return [...(this.state.loops ?? [])]
      .filter((row) => row.closedAt == null)
      .sort((left, right) => (left.openedAt ?? 0) - (right.openedAt ?? 0));
  }

  /**
   * 取一条摘要的"重写材料"：它盖住的那几条原文 + 主题。
   *
   * 为什么要有这个：模型路由修好之前，库里攒下的摘要是**抽取式**的（关键词拼接）。
   * 路由通了之后得能把旧的补写一遍 —— 但成员文本只在库里，得从这里取，
   * 不能拿摘要自己的文字去重写自己（那就成了传话游戏的第一环）。
   */
  summaryPayload(id) {
    const summary = (this.state.summaries ?? []).find((row) => row.id === id);
    if (summary === undefined) return null;
    const KIND_TAG = { fact: '事实', world: '设定', episode: '共同经历', self: '自省', constraint: '约定' };
    const members = (summary.memberIds ?? [])
      .map((memberId) => this.byId(memberId))
      .filter((row) => row !== undefined && String(row.text ?? '').trim().length > 0)
      .sort((left, right) => (left.createdAt ?? 0) - (right.createdAt ?? 0))
      .map((row) => {
        const day = row.eventDate ?? (Number.isFinite(row.createdAt) ? isoDay(row.createdAt) : '');
        const tag = KIND_TAG[row.kind] ?? '';
        const prefix = [day, tag].filter(Boolean).join(' ');
        const scene = row.scene ? `（${row.scene}）` : '';
        return prefix.length > 0 ? `[${prefix}] ${row.text}${scene}` : `${row.text}${scene}`;
      });
    return {
      id: summary.id,
      topic: summary.topic,
      points: members.slice(0, 40),
      memberCount: members.length,
      generator: summary.generator ?? 'extractive',
    };
  }

  /** 「人格」页要的：开着的 + 最近关掉的（关掉的要能看到理由，不然分不清"做完了"和"不想了"）。 */
  loopsView() {
    const closed = [...(this.state.loops ?? [])]
      .filter((row) => row.closedAt != null)
      .sort((left, right) => (right.closedAt ?? 0) - (left.closedAt ?? 0))
      .slice(0, 10);
    return { open: this.openLoops(), closed, block: loopsBlockOf(this.state.loops, this.cfg, Date.now()) };
  }

  /**
   * 记一条"还没说完"。双方都能记：我在对话里发现，用户也可以手动补。
   *
   * 为什么不复用记忆：记忆是"发生过什么"，按需检索；线索是"还没结束"，每轮必须被看见。
   * 放错层的结果是它永远想不起来 —— 而要想起的恰恰是这种没完的东西。
   *
   * @param {{text: string, openedBy?: 'model'|'user'}} input
   */
  async openLoopEntry(input = {}) {
    const text = String(input.text ?? '').trim();
    if (text.length === 0) throw new Error('memory-loom: 线索不能是空的');
    if ([...text].length > this.cfg.maxLoopLength) {
      throw new Error(
        `memory-loom: 线索 ${[...text].length} 字，超过单条上限 ${this.cfg.maxLoopLength} 字 —— 它是一句提醒，不是一段日记`,
      );
    }
    const openedBy = input.openedBy === 'user' ? 'user' : 'model';
    return this.#mutate(() => {
      const now = Date.now();
      const row = { id: randomUUID(), text, openedAt: now, openedBy, closedAt: null, closeReason: null };
      this.state.loops.push(row);
      this.#event('loop.open', { id: row.id, by: openedBy });
      return { ok: true, loop: row, view: this.loopsView() };
    });
  }

  /**
   * 关掉一条。理由必填 —— 和流水一个纪律：只写"关了"，分不清是解决了还是不想了。
   */
  async closeLoopEntry(input = {}) {
    const id = String(input.id ?? '');
    const reason = String(input.reason ?? '').trim();
    if (reason.length === 0) throw new Error('memory-loom: 关掉线索要写一句为什么');
    return this.#mutate(() => {
      const row = (this.state.loops ?? []).find((item) => item.id === id);
      if (row === undefined) throw new Error(`memory-loom: 找不到这条线索（${id}）`);
      if (row.closedAt != null) throw new Error('memory-loom: 这条已经关了');
      const now = Date.now();
      row.closedAt = now;
      row.closeReason = reason;
      this.#event('loop.close', { id });
      return { ok: true, loop: row, view: this.loopsView() };
    });
  }

  /**
   * 引用链：一个节点，以及它的出边（我长自什么）和入边（谁引用了我）。
   *
   * 纯读：不写盘、不记 hits、不碰 lastHitAt。打开面板不该改变任何东西 ——
   * 这是「看」和「用」必须分开的那条线（used 那个信号就是在这一步被弄脏的）。
   *
   * @param {{kind?: 'memory'|'principle'|'core', id?: string}} input
   */
  traceOf(input = {}) {
    const kind = String(input.kind ?? 'memory');
    const id = String(input.id ?? '');

    const memoryRef = (memoryId) => {
      const row = this.byId(memoryId);
      if (row === undefined) {
        return { kind: 'memory', id: memoryId, title: '（已不在库里）', state: 'missing', at: null };
      }
      return {
        kind: row.kind === 'choice' ? 'choice' : 'memory',
        id: row.id,
        title: row.text,
        state: row.status === 'archived' ? 'archived' : 'active',
        archivedReason: row.archivedReason ?? null,
        at: row.createdAt ?? null,
        choice: row.choice ?? null,
      };
    };

    if (kind === 'principle') {
      const row = (this.state.self?.principles ?? []).find((item) => item.id === id);
      if (row === undefined) return null;
      return {
        node: {
          kind: 'principle',
          id: row.id,
          title: row.text,
          state: row.status === 'retired' ? 'retired' : 'live',
          at: row.born ?? null,
          proven: row.evidence?.proven ?? 0,
          broken: row.evidence?.broken ?? 0,
        },
        /** 出边：它长自哪几条记忆。归档的、丢了的都如实标出来，不许装成正常。 */
        out: (row.bornFrom ?? []).map(memoryRef),
        in: [],
      };
    }

    if (kind === 'core') {
      const core = this.selfCore();
      if (core === null) return null;
      const history = (this.state.self?.oplog ?? []).filter((row) => row.op === 'core');
      return {
        node: { kind: 'core', id: 'core', title: core.text, state: 'locked', at: core.updatedAt ?? null },
        out: history.map((row) => ({
          kind: 'core',
          id: row.id,
          title: row.after ?? '',
          state: row.undoneAt != null ? 'undone' : 'active',
          at: row.ts ?? null,
          before: row.before ?? null,
          reason: row.reason ?? '',
        })),
        in: [],
      };
    }

    // kind === 'memory'
    const memo = memoryRef(id);
    const origin = this.byId(id);
    /** 出边：这条记忆自己是从哪几条长出来的（写入时用 `sources` 指认的）。 */
    const out = (origin?.sources ?? []).map(memoryRef);
    const referrers = [];
    for (const row of this.state.self?.principles ?? []) {
      if (!(row.bornFrom ?? []).includes(id)) continue;
      referrers.push({
        kind: 'principle',
        id: row.id,
        title: row.text,
        state: row.status === 'retired' ? 'retired' : 'live',
        at: row.born ?? null,
        edge: 'principle',
      });
    }
    /**
     * 入边第二类：**用途**。后写的某条记忆把这条列进了自己的 `sources`，
     * 那就是"这条被拿去用了一次" —— 不是被展示了，是真的进了另一条结论里。
     * 这条边是「出处→用途」里唯一可查证的那一段，别再让它在面板上缺席。
     */
    for (const row of this.state.memories) {
      if (row.id === id) continue;
      if (!(row.sources ?? []).includes(id)) continue;
      referrers.push({ ...memoryRef(row.id), edge: 'derived' });
    }
    return { node: memo, out, in: referrers };
  }

  /**
   * 时间轴：把"记忆 / 取舍 / 人格改动"排成一条线。
   *
   * 人格事件**只从 oplog 取一份**：原理的诞生、合并、退役、内核改写，
   * 全在流水里记过了。若再从 principles.born / core.updatedAt 算一遍，
   * 同一件事会在同一天出现两次，线就变成噪音。
   *
   * @param {{days?: number}} [input]
   * @returns {Array<{day: string, events: Array<{ts: number, kind: string, id: string, title: string}>}>}
   */
  timeline(input = {}) {
    const days = Math.max(1, Math.min(365, Number(input.days) || 14));
    const since = Date.now() - days * 86_400_000;
    const events = [];

    for (const row of this.state.memories) {
      if ((row.createdAt ?? 0) < since) continue;
      if (row.kind === 'slot') continue; // 槽位是覆盖式的当下状态，没有"那一刻"可讲
      if (row.kind === 'choice') {
        const pair = row.choice === null || row.choice === undefined ? '' : `${row.choice.a} ／ ${row.choice.b}`;
        events.push({ ts: row.createdAt, kind: 'choice', id: row.id, title: pair });
        continue;
      }
      events.push({ ts: row.createdAt, kind: 'memory', id: row.id, title: row.text });
    }

    for (const row of this.state.self?.oplog ?? []) {
      if ((row.ts ?? 0) < since) continue;
      const title =
        row.op === 'core'
          ? '改写内核'
          : row.op === 'add'
            ? `加一条原理：${row.after ?? ''}`
            : row.op === 'merge'
              ? `合两条：${row.after ?? ''}`
              : row.op === 'retire'
                ? `退一条：${row.before ?? ''}`
                : row.op === 'evidence'
                  ? `记了一次${row.after === 'broken' ? '推翻' : '验证'}`
                  : row.op === 'dismiss'
                    ? `搁置提案：${row.after ?? ''}`
                    : row.op === 'restore'
                      ? `回退：${row.after ?? ''}`
                      : row.op;
      events.push({ ts: row.ts, kind: row.op === 'core' ? 'core' : 'principle', id: row.id, title, undone: row.undoneAt != null });
    }

    const buckets = new Map();
    for (const event of events) {
      const day = localDay(event.ts);
      if (!buckets.has(day)) buckets.set(day, []);
      buckets.get(day).push(event);
    }
    return [...buckets.entries()]
      .map(([day, list]) => ({ day, events: list.sort((left, right) => right.ts - left.ts) }))
      .sort((left, right) => (left.day < right.day ? 1 : -1));
  }

  /** 「人格」页要的一整页：内核 + 原理 + 流水 + 合成结果 + 预算用量。 */
  selfView(now = Date.now()) {
    const core = this.selfCore();
    const principles = this.selfPrinciples().map((row) => ({
      ...row,
      dormant: isDormantPrinciple(row, now),
    }));
    const live = principles.filter((row) => row.status === 'live');
    const text = String(this.selfNarrative()?.text ?? '');
    const chars = [...text].length;
    const injectedRaw = renderSelfForContract(this.state);
    const injectedText = String(injectedRaw ?? text);
    const injectedChars = [...injectedText].length;
    return {
      core,
      principles,
      oplog: this.selfOplog(50).map((row) => ({
        ...row,
        undone: row.undoneAt != null,
        /** 能不能"回到这一步之前"：迁移那步不行，已经撤掉的也不行。 */
        undoable: row.undoneAt == null && row.source !== 'migrate',
      })),
      composed: { text, chars },
      /** 真正注入进【我是谁】契约块的原文（含反例谦逊后缀与证据变动提醒），与 buildContractBlocks 完全同源 */
      injected: { text: injectedText, chars: injectedChars },
      /** 还没说完的事：开着的、关掉的（带理由）。 */
      loops: this.loopsView(),
      /** 取舍账本（性格的原料）：不注入、不进契约块，只给面板和原理当证据。 */
      choices: this.choiceSummary(),
      budget: {
        coreChars: core === null ? 0 : core.chars,
        coreMax: this.cfg.maxSelfCoreLength,
        principleCount: live.length,
        principleLimit: this.cfg.principleLimit,
        principleMax: this.cfg.maxPrincipleLength,
        totalChars: injectedChars,
        totalMax: this.cfg.selfContractBudget,
      },
      counts: {
        live: live.length,
        retired: principles.length - live.length,
        adds: (this.state.self?.oplog ?? []).filter((row) => row.op === 'add' && row.undoneAt == null).length,
        merges: (this.state.self?.oplog ?? []).filter((row) => row.op === 'merge' && row.undoneAt == null).length,
        retires: (this.state.self?.oplog ?? []).filter((row) => row.op === 'retire' && row.undoneAt == null).length,
        restores: (this.state.self?.oplog ?? []).filter((row) => row.op === 'restore' && row.undoneAt == null).length,
        undone: (this.state.self?.oplog ?? []).filter((row) => row.undoneAt != null).length,
      },
    };
  }

  /**
   * 写内核。
   *
   * `source` 必须是 `'panel'`：这不是风格检查，是**D3 的执行点**。
   * 工具没有"写内核"这个 action，这里再拒一次非面板来源 —— 两道锁都在同一件事上：
   * 一个会自己改三观的东西不可信，因为它判断"该不该改"时用的已经是改完的它。
   *
   * @param {{text: string, reason: string, source?: string}} input
   */
  async setCore(input = {}) {
    if (String(input.source ?? '') !== 'panel') {
      throw new Error('memory-loom: 内核只能由人经面板写入（模型侧没有入口）');
    }
    const text = String(input.text ?? '').trim();
    const reason = this.#assertReason(input.reason, '写内核');
    const chars = [...text].length;
    if (chars === 0) throw new Error('memory-loom: 内核不能为空 —— 不想写就留空，空表示"未定"');
    if (chars > this.cfg.maxSelfCoreLength) {
      throw new Error(`memory-loom: 内核 ${chars} 字，超过上限 ${this.cfg.maxSelfCoreLength} 字 —— 每轮都付钱的东西不能长`);
    }

    return this.#mutate(() => {
      const beforeSelfChars = [...String(renderSelfForContract(this.state) ?? '')].length;
      const afterSelfText = renderSelfForContract({ self: { core: { text }, principles: this.selfPrinciples() } }) ?? '';
      this.#assertSelfBudget(afterSelfText, beforeSelfChars);

      const now = Date.now();
      const self = this.#selfState();
      const before = self.core?.text ?? null;
      self.core = { text, chars, lockedAt: self.core?.lockedAt ?? now, updatedAt: now, by: 'user' };
      this.#pushOplog(now, { op: 'core', before, after: text, reason, source: 'panel' });
      this.#recompose(now);
      this.#event('self.core', { chars, previousChars: before === null ? 0 : [...before].length });
      return { ok: true, chars, previousChars: before === null ? 0 : [...before].length, budget: this.selfView().budget };
    });
  }

  /**
   * 加一条原理。
   *
   * 必须挂证据（`evidence` = 让它成立的那几条记忆 id）：没有证据的不叫原理，叫许愿。
   * 这条约束是"反证刹车"的正向一半 —— 正向要求给得出出处，反向要求退得掉（见 retirePrinciple）。
   *
   * @param {{text: string, reason: string, evidence: string[], source?: string}} input
   */
  async addPrinciple(input = {}) {
    const text = String(input.text ?? '').trim();
    const reason = this.#assertReason(input.reason, '加一条原理');
    const chars = [...text].length;
    if (chars === 0) throw new Error('memory-loom: 原理不能为空');
    if (chars > this.cfg.maxPrincipleLength) {
      throw new Error(`memory-loom: 原理 ${chars} 字，超过单条上限 ${this.cfg.maxPrincipleLength} 字 —— 原理是判断，不是叙述`);
    }
    const evidence = (Array.isArray(input.evidence) ? input.evidence : []).map((id) => String(id)).filter((id) => id.length > 0);
    if (evidence.length === 0) throw new Error('memory-loom: 加原理必须挂证据（哪条记忆让它成立）—— 没有证据的不叫原理');

    return this.#mutate(() => {
      const missing = evidence.filter((id) => this.byId(id) === undefined);
      if (missing.length > 0) throw new Error(`memory-loom: 找不到证据记忆 ${missing.join(', ')}`);
      const live = this.livePrinciples();
      if (live.length >= this.cfg.principleLimit) {
        throw new Error(`memory-loom: 已有 ${live.length} 条原理，到上限 ${this.cfg.principleLimit} —— 请先合并或退役一条`);
      }
      const beforeSelfChars = [...String(renderSelfForContract(this.state) ?? '')].length;
      const afterSelfText =
        renderSelfForContract({
          self: { core: this.selfCore(), principles: [...this.selfPrinciples(), { text, status: 'live', evidence: { broken: 0 } }] },
        }) ?? '';
      this.#assertSelfBudget(afterSelfText, beforeSelfChars);

      const now = Date.now();
      const self = this.#selfState();
      const row = {
        id: randomUUID(),
        text,
        born: now,
        bornFrom: evidence,
        // 出生挂的 bornFrom 是立论依据，proven 只计事后经 recordPrincipleEvidence 验证的次数
        evidence: { proven: 0, broken: 0, lastAt: now, lastPointer: evidence[evidence.length - 1] },
        status: 'live',
        retiredAt: null,
        retiredReason: null,
      };
      self.principles.push(row);
      this.#pushOplog(now, { op: 'add', target: row.id, after: text, reason, evidence, source: input.source });
      this.#recompose(now);
      this.#event('self.add', { id: row.id, chars });
      return { ok: true, id: row.id, chars, live: this.livePrinciples().length, budget: this.selfView().budget };
    });
  }

  /**
   * 合并两条以上原理成一条。
   *
   * 合并后**字数不得增加**：合并的意义是把话说短。允许越合越长的话，
   * 合并就变成"换个地方继续膨胀"。
   *
   * @param {{ids: string[], text: string, reason: string, source?: string}} input
   */
  async mergePrinciples(input = {}) {
    const ids = (Array.isArray(input.ids) ? input.ids : []).map((id) => String(id)).filter((id) => id.length > 0);
    const text = String(input.text ?? '').trim();
    const reason = this.#assertReason(input.reason, '合并原理');
    if (ids.length < 2) throw new Error('memory-loom: 合并至少要两条原理');
    if (new Set(ids).size !== ids.length) throw new Error('memory-loom: 合并的 id 有重复');
    const chars = [...text].length;
    if (chars === 0) throw new Error('memory-loom: 合并后的原理不能为空');
    if (chars > this.cfg.maxPrincipleLength) {
      throw new Error(`memory-loom: 合并后 ${chars} 字，超过单条上限 ${this.cfg.maxPrincipleLength} 字`);
    }

    return this.#mutate(() => {
      const self = this.#selfState();
      const rows = ids.map((id) => self.principles.find((row) => row.id === id));
      const missing = ids.filter((id, index) => rows[index] === undefined);
      if (missing.length > 0) throw new Error(`memory-loom: 找不到原理 ${missing.join(', ')}`);
      if (rows.some((row) => row.status !== 'live')) throw new Error('memory-loom: 已退役的原理不参与合并');
      const beforeChars = rows.reduce((sum, row) => sum + [...row.text].length, 0);
      if (chars > beforeChars) {
        throw new Error(`memory-loom: 合并后（${chars} 字）比原来的 ${beforeChars} 字还长 —— 合并不是换个地方继续膨胀`);
      }
      const beforeSelfChars = [...String(renderSelfForContract(this.state) ?? '')].length;
      const mergedBroken = rows.reduce((sum, row) => sum + (row.evidence?.broken ?? 0), 0);
      const nextPrinciples = [
        ...this.selfPrinciples().filter((row) => !ids.includes(row.id)),
        { text, status: 'live', evidence: { broken: mergedBroken } },
      ];
      const afterSelfText = renderSelfForContract({ self: { core: this.selfCore(), principles: nextPrinciples } }) ?? '';
      this.#assertSelfBudget(afterSelfText, beforeSelfChars);

      const now = Date.now();
      const kept = self.principles.filter((row) => ids.includes(row.id));
      const evidence = [...new Set(kept.flatMap((row) => row.bornFrom))];
      const proven = kept.reduce((sum, row) => sum + row.evidence.proven, 0);
      const broken = kept.reduce((sum, row) => sum + row.evidence.broken, 0);
      for (const row of kept) {
        row.status = 'retired';
        row.retiredAt = now;
        row.retiredReason = `合并进新条目：${reason}`;
      }
      const merged = {
        id: randomUUID(),
        text,
        born: now,
        bornFrom: evidence,
        evidence: { proven, broken, lastAt: now, lastPointer: evidence[evidence.length - 1] ?? null },
        status: 'live',
        retiredAt: null,
        retiredReason: null,
      };
      self.principles.push(merged);
      this.#pushOplog(now, {
        op: 'merge',
        target: merged.id,
        targets: ids,
        before: kept.map((row) => row.text).join(' ｜ '),
        after: text,
        reason,
        evidence,
        source: input.source,
      });
      this.#recompose(now);
      this.#event('self.merge', { id: merged.id, from: kept.length, chars });
      return { ok: true, id: merged.id, merged: kept.length, chars, budget: this.selfView().budget };
    });
  }

  /**
   * 退役一条原理。
   *
   * 门槛：要么它被推翻过（`evidence.broken` ≥ 1），要么显式承认"被更好的那条取代了"。
   * 为什么卡这一道：只加不减的自我不是成长，是僵化 —— 而且它会越来越自信，
   * 因为它记得自己每次都对，因为没人记它错在哪。
   *
   * @param {{id: string, reason: string, superseded?: boolean, source?: string}} input
   */
  async retirePrinciple(input = {}) {
    const id = String(input.id ?? '');
    const reason = this.#assertReason(input.reason, '退役一条原理');

    return this.#mutate(() => {
      const now = Number.isFinite(input.now) ? Number(input.now) : Date.now();
      const self = this.#selfState();
      const target = self.principles.find((item) => item.id === id);
      if (target === undefined) throw new Error(`memory-loom: 找不到这条原理（${id}）`);
      if (target.status === 'retired') throw new Error('memory-loom: 这条原理已经退役了');
      if (
        this.cfg.flexiblePrincipleRetire !== true &&
        target.evidence.broken === 0 &&
        input.superseded !== true &&
        !isDormantPrinciple(target, now)
      ) {
        throw new Error(
          'memory-loom: 这条原理还没有被推翻过（broken 0）且未满 21 天休眠期 —— 要么先记一次反证、显式标 superseded，或满 21 天仍零验破再按休眠退役',
        );
      }
      target.status = 'retired';
      target.retiredAt = now;
      target.retiredReason = reason;
      delete target.staleEvidence;
      this.#pushOplog(now, { op: 'retire', target: id, before: target.text, reason, source: input.source });
      this.#recompose(now);
      this.#event('self.retire', { id, chars: [...target.text].length });
      return { ok: true, id, budget: this.selfView().budget };
    });
  }

  /**
   * 给一条原理记一次证据。
   *
   * `note` 必填：光有计数没有缘由，"被验证三次"和"被记了三次"就分不开。
   *
   * @param {{id: string, result: 'proven'|'broken', note: string, memoryId?: string|null, source?: string}} input
   */
  async recordPrincipleEvidence(input = {}) {
    const id = String(input.id ?? '');
    const result = String(input.result ?? '');
    const note = String(input.note ?? '').trim();
    if (result !== 'proven' && result !== 'broken') throw new Error('memory-loom: result 只能是 proven 或 broken');
    if (note.length === 0) throw new Error('memory-loom: 记证据必须写一句 note（凭什么算验证或推翻）');
    const memoryId = input.memoryId == null ? null : String(input.memoryId);

    return this.#mutate(() => {
      const self = this.#selfState();
      const target = self.principles.find((item) => item.id === id);
      if (target === undefined) throw new Error(`memory-loom: 找不到这条原理（${id}）`);
      if (target.status === 'retired') throw new Error('memory-loom: 已退役的原理不再记证据');
      if (memoryId !== null && this.byId(memoryId) === undefined) throw new Error(`memory-loom: 找不到证据记忆 ${memoryId}`);

      const now = Date.now();
      target.evidence[result] += 1;
      target.evidence.lastAt = now;
      if (memoryId !== null) target.evidence.lastPointer = memoryId;
      delete target.staleEvidence;
      this.#pushOplog(now, {
        op: 'evidence',
        target: id,
        after: result,
        reason: note,
        evidence: memoryId === null ? [] : [memoryId],
        source: input.source,
      });
      this.#recompose(now);
      this.#event('self.evidence', { id, result });
      return { ok: true, id, evidence: { ...target.evidence } };
    });
  }

  /**
   * 搁置一条内化提案：审视过但判断暂不升格占原理位，记入流水；除非该轴样本再涨至少 3 条，否则不再重复催收。
   *
   * @param {{key: string, count?: number, label?: string, reason: string, source?: string}} input
   */
  async dismissProposal(input = {}) {
    const key = String(input.key ?? '').trim();
    if (key.length === 0) throw new Error('memory-loom: 搁置提案必须指定目标 proposal');
    const reason = this.#assertReason(input.reason, '搁置一条内化提案');
    const count = Math.max(1, Math.floor(Number(input.count) || 1));
    const label = String(input.label ?? key).trim();

    return this.#mutate(() => {
      const now = Date.now();
      const self = this.#selfState();
      if (self.dismissedProposals === null || typeof self.dismissedProposals !== 'object') {
        self.dismissedProposals = {};
      }
      const prev = self.dismissedProposals[key] ?? null;
      self.dismissedProposals[key] = { dismissedAtCount: count, label, reason, at: now };
      this.#pushOplog(now, {
        op: 'dismiss',
        target: key,
        before: prev === null ? null : String(prev.dismissedAtCount),
        after: `${label}（样本=${count}）`,
        reason,
        source: input.source,
      });
      this.#event('self.dismiss', { key, count });
      return { ok: true, key, count, label };
    });
  }

  /**
   * 持久化记录最近一次已提醒的人格张力签名，保证跨会话、跨重启不拿同一批旧账反复刷屏。
   */
  async markPersonaNudged(sig) {
    const next = String(sig ?? '');
    if ((this.state.self?.lastNudgedSig ?? '') === next) return false;
    return this.#mutate(() => {
      const self = this.#selfState();
      self.lastNudgedSig = next;
      return true;
    });
  }

  /**
   * 按流水回退：退回到某次操作**之前**。
   *
   * 从最新一条往回逐条撤销，直到目标那条（含）。三条规矩：
   * ① 被撤销的流水**不删**，只打 `undoneAt` —— 历史记的是"我改过什么"，
   *    删掉就再也归不了因；
   * ② 回退本身也记一条流水：这样分得清"我又想回去了"和"那次根本没发生"；
   * ③ 迁移那一步不可回退（它之前还没有"人格"这个结构）；回退会动到内核时，
   *    只有面板能发（模型侧一律拒）—— 三观的每一次变动都必须是人的手。
   *
   * @param {{id: string, reason: string, source?: string}} input 目标流水的 id
   */
  async restoreSelf(input = {}) {
    const id = String(input.id ?? '');
    const reason = this.#assertReason(input.reason, '回退');

    return this.#mutate(() => {
      const self = this.#selfState();
      const oplog = self.oplog ?? [];
      const target = oplog.find((row) => row.id === id);
      if (target === undefined) throw new Error(`memory-loom: 找不到这条流水（${id}）`);
      if (target.undoneAt != null) throw new Error('memory-loom: 这条流水已经被回退过了');
      const index = oplog.indexOf(target);
      const pending = oplog.slice(index).filter((row) => row.undoneAt == null);
      if (pending.some((row) => row.source === 'migrate')) {
        throw new Error('memory-loom: 迁移那一步不可回退 —— 它之前还没有"人格"这个结构');
      }
      if (pending.some((row) => row.op === 'merge' && row.targets.length === 0)) {
        throw new Error('memory-loom: 这条合并流水是旧版本写的，缺被合并的 id，无法精确回退');
      }
      if (String(input.source ?? 'tool') !== 'panel' && pending.some((row) => row.op === 'core')) {
        throw new Error('memory-loom: 回退会动到内核 —— 内核只能由人经面板改（模型侧没有入口）');
      }

      const now = Date.now();
      // 从最新往回撤：后面的操作依赖前面的状态，倒着撤才不会撤出矛盾
      const undone = [];
      for (let cursor = self.oplog.length - 1; cursor >= 0; cursor -= 1) {
        const row = self.oplog[cursor];
        if (row.undoneAt != null) continue;
        this.#undoSelfOp(self, row, now);
        row.undoneAt = now;
        undone.push(row.op);
        if (row.id === id) break;
      }
      this.#pushOplog(now, {
        op: 'restore',
        target: id,
        before: `${undone.length} 步`,
        after: '已回到这一步之前',
        reason,
        source: input.source,
      });
      this.#recompose(now);
      this.#event('self.restore', { steps: undone.length, target: id });
      return { ok: true, steps: undone.length, undone, budget: this.selfView().budget, live: this.livePrinciples().length };
    });
  }

  /**
   * 撤掉一条流水。每种操作都有自己的反演，不猜、不重放。
   *
   * `restore` 自己不需要反演：它撤掉的那些流水已经被标了 `undoneAt`，
   * 再往前回退时它们本来就不会被重放 —— 所以它只要被标掉就行。
   */
  #undoSelfOp(self, entry, now) {
    if (entry.op === 'core') {
      self.core =
        entry.before === null
          ? null
          : {
              text: entry.before,
              chars: [...entry.before].length,
              lockedAt: self.core?.lockedAt ?? now,
              updatedAt: now,
              by: 'user',
            };
      return;
    }
    if (entry.op === 'add') {
      self.principles = self.principles.filter((row) => row.id !== entry.target);
      return;
    }
    if (entry.op === 'retire') {
      const row = self.principles.find((item) => item.id === entry.target);
      if (row !== undefined) {
        row.status = 'live';
        row.retiredAt = null;
        row.retiredReason = null;
      }
      return;
    }
    if (entry.op === 'merge') {
      // 合并后的那条撤掉，被合进来的原文复职
      self.principles = self.principles.filter((row) => row.id !== entry.target);
      for (const originalId of entry.targets) {
        const row = self.principles.find((item) => item.id === originalId);
        if (row !== undefined) {
          row.status = 'live';
          row.retiredAt = null;
          row.retiredReason = null;
        }
      }
      return;
    }
    if (entry.op === 'evidence') {
      const row = self.principles.find((item) => item.id === entry.target);
      const which = String(entry.after ?? '');
      if (row !== undefined && (which === 'proven' || which === 'broken')) {
        row.evidence[which] = Math.max(0, row.evidence[which] - 1);
      }
      return;
    }
    if (entry.op === 'dismiss') {
      if (self.dismissedProposals && typeof self.dismissedProposals === 'object' && entry.target) {
        if (entry.before == null) {
          delete self.dismissedProposals[entry.target];
        } else {
          self.dismissedProposals[entry.target] = {
            dismissedAtCount: Math.max(1, Number(entry.before) || 1),
            label: String(entry.target),
            reason: 'restored',
            at: now,
          };
        }
      }
      return;
    }
    // restore / 未知种类：没有状态可反演
  }

  /** 取（必要时建）自我状态容器。调用方必须在 `#mutate` 里。 */
  #selfState() {
    if (this.state.self === null || typeof this.state.self !== 'object') this.state.self = emptySelf();
    return this.state.self;
  }

  #assertReason(reason, what) {
    const text = String(reason ?? '').trim();
    if (text.length === 0) throw new Error(`memory-loom: ${what}必须写明理由（那句理由就是成长的证据）`);
    return text;
  }

  /**
   * 契约预算闸门。
   *
   * 超了直接拒绝，**不做自动截断**：截断等于静默丢掉人格片段，
   * 正是这套东西存在的理由。
   */
  #assertSelfBudget(text, beforeChars = 0) {
    const chars = [...String(text ?? '')].length;
    // 支持棘轮：若存量因事后反例后缀已超上限，不增长的改写/合并允许放行，防止锁死收敛路径
    if (chars > this.cfg.selfContractBudget && chars > beforeChars) {
      throw new Error(
        `memory-loom: 自我块 ${chars} 字，超过契约预算 ${this.cfg.selfContractBudget} 字 —— 请先合并或退役一条原理（不做自动截断）`,
      );
    }
  }

  /** 追加一条操作流水；退役与内核的流水永不丢（那是不可回放的决策）。 */
  #pushOplog(now, entry) {
    const self = this.#selfState();
    const record = {
      id: randomUUID(),
      ts: now,
      op: String(entry.op),
      target: entry.target == null ? null : String(entry.target),
      before: entry.before == null ? null : String(entry.before),
      after: entry.after == null ? null : String(entry.after),
      reason: String(entry.reason ?? ''),
      evidence: (Array.isArray(entry.evidence) ? entry.evidence : []).map((id) => String(id)),
      source: String(entry.source ?? 'tool'),
      targets: (Array.isArray(entry.targets) ? entry.targets : []).map((id) => String(id)),
      undoneAt: null,
    };
    self.oplog.push(record);
    const overflow = self.oplog.length - this.cfg.selfOplogLimit;
    if (overflow > 0) {
      let removed = 0;
      for (let index = 0; index < self.oplog.length && removed < overflow; ) {
        const op = self.oplog[index].op;
        if (op === 'retire' || op === 'core' || op === 'restore') {
          index += 1;
          continue;
        }
        self.oplog.splice(index, 1);
        removed += 1;
      }
      if (removed > 0) this.#event('self.oplog.trim', { removed });
    }
    return record;
  }

  /**
   * 重算合成视图：`state.selfNarrative` 是 `state.self` 的投影。
   *
   * 变了的旧文本才进历史 —— 一字未改的"版本"只会把漂移读数稀释成噪音。
   */
  #recompose(now = Date.now()) {
    const self = this.#selfState();
    const text = composeSelfText(self.core?.text ?? '', self.principles);
    const previous = this.state.selfNarrative?.current ?? null;
    if (previous !== null && previous.text !== text) {
      self.versions.push(previous);
      const dropped = self.versions.length - this.cfg.selfNarrativeVersions;
      if (dropped > 0) {
        self.versions.splice(0, dropped);
        this.#event('self.trim', { dropped });
      }
    }
    const last = self.oplog[self.oplog.length - 1] ?? null;
    this.state.selfNarrative = {
      current:
        text.length === 0
          ? null
          : {
              id: last?.id ?? `composed-${now}`,
              text,
              at: last?.ts ?? now,
              reason: last?.reason ?? '合成：内核 + 原理',
              source: last?.source ?? 'compose',
              sessionId: null,
              chars: [...text].length,
            },
      versions: self.versions,
    };
  }

  /**
   * 老库迁移：把"一整段自我叙事"拆成「内核空缺 + 若干条原理」。
   *
   * 拆分只有一条规则：按行拆。不猜语义、不改措辞 ——
   * 合出来的文本必须和老叙事一字不差（`composeSelfText` 用换行连接，不加项目符号），
   * 否则迁移本身就成了"静默改字节"。
   *
   * @returns {boolean} 是否有改动（要落盘）
   */
  #migrateSelf() {
    const self = this.#selfState();
    const narrative = this.state.selfNarrative?.current ?? null;
    const fresh = self.core === null && self.principles.length === 0 && self.oplog.length === 0;
    const reSplit = !fresh && this.#needsResplit(self);
    if (!fresh && !reSplit) return false;
    if (narrative === null) {
      this.state.selfNarrative = { current: null, versions: [] };
      return false;
    }
    const lines = splitNarrative(narrative.text, this.cfg.maxPrincipleLength);
    const now = Date.now();
    const born = Number(narrative.at) || now;
    if (reSplit) {
      // 0.51.0 那版只按行拆，真实库里那段是一整行 → 拆出一条 130 字的"原理"。
      // 这里补拆一次：原 id 与诞生时间留着，只把这一条换成几句。
      const only = self.principles[0];
      self.principles = lines.map((text) => ({
        id: randomUUID(),
        text,
        born: only.born,
        bornFrom: only.bornFrom,
        evidence: { ...only.evidence },
        status: 'live',
        retiredAt: null,
        retiredReason: null,
      }));
    } else {
      self.principles = lines.map((text) => ({
        id: randomUUID(),
        text,
        born,
        bornFrom: [],
        evidence: { proven: 0, broken: 0, lastAt: null, lastPointer: null },
        status: 'live',
        retiredAt: null,
        retiredReason: null,
      }));
    }
    self.versions = (Array.isArray(this.state.selfNarrative?.versions) ? this.state.selfNarrative.versions : []).map((row) => ({ ...row }));
    self.oplog.push({
      id: randomUUID(),
      ts: now,
      op: 'restore',
      target: null,
      before: null,
      after: String(narrative.text),
      reason: reSplit
        ? `迁移补拆：原来那条 ${[...String(self.oplog[0]?.after ?? '')].length} 字整段太长，按句拆成 ${lines.length} 条`
        : `迁移：把自我叙事拆成 ${lines.length} 条原理（原版理由：${narrative.reason || '没写'}）`,
      evidence: [],
      source: 'migrate',
    });
    this.#recompose(now);
    this.#event('self.migrate', { principles: lines.length, resplit: reSplit });
    return true;
  }

  /**
   * 认出 0.51.0 的迁移残留：**迁移来的唯一一条、且超过单条上限**。
   *
   * 只认这一种形状：拆完条数必然 > 1，于是不会再次触发（天然幂等）。
   * 不碰用户自己写的原理，也不碰有任何破/验账的那种。
   */
  #needsResplit(self) {
    if (self.core !== null) return false;
    if (self.principles.length !== 1) return false;
    const only = self.principles[0];
    if (only.status !== 'live' || [...only.text].length <= this.cfg.maxPrincipleLength) return false;
    if (only.evidence.proven !== 0 || only.evidence.broken !== 0) return false;
    return self.oplog.length === 1 && self.oplog[0].source === 'migrate';
  }

  /**
   * 取一批记忆的锚词（指纹词），供"下一轮再判定有没有被用上"。
   *
   * 为什么现在就算、而不是判定时算：判定发生在下一轮，那时语料可能已经变了
   * （新写入会改 df），锚词跟着漂就再也对不上了。要在注入的当口把指纹定下来。
   *
   * @param {string[]} ids
   * @returns {Map<string, string[]>}
   */
  anchorsFor(ids) {
    const out = new Map();
    const list = Array.isArray(ids) ? ids : [];
    if (list.length === 0) return out;
    const corpus = this.#corpusOf(false);
    for (const id of list) {
      const row = this.byId(String(id));
      if (row === undefined) continue;
      out.set(String(id), anchorsOf(row.text, corpus, { limit: this.cfg.usedAnchorCount }));
    }
    return out;
  }

  /**
   * 读闸门：这条查询该**注入几条**。
   *
   * 不是开关，是预算。为什么：
   * - 零个内容词（"继续"/"你好"/"现在几点了"）→ 0 条：库里没有可想起的东西；
   * - 一个内容词（"咖啡"/"面板"）→ 1 条：单词查询是**指路牌**，往往恰好指向一条具体记忆，
   *   掐掉就等于"用户说咖啡，想不起他爱喝手冲"；但也不该灌满 topK；
   * - 两个以上 → 正常 topK。
   *
   * 这里曾经有一版"单个稀有词放行"的例外（df ≤ 2 就按有内容算），实测直接失效：
   * 80 条的库里 df ≤ 2 的词一大片，任何两字短语都可能"稀有"，闸门只在 0 词时才生效。
   * 拿绝对计数当阈值，库一小就全部命中 —— 换成预算之后这个不可靠的中间概念整块删掉了。
   *
   * 返回 `{budget, tokens, need}`。`need` 是"给足预算所需的内容词数"（`recallMinContentTokens`）。
   *
   * @param {string} query
   * @returns {{budget: number, tokens: number, need: number}}
   */
  /** 公开查询闸门快照，供宿主在召回前判断是否切换了话题。 */
  recallGateOf(query) {
    return this.#recallGate(query);
  }

  #recallGate(query) {
    const need = Math.max(0, Number(this.cfg.recallMinContentTokens ?? 0));
    const topK = Math.max(1, Number(this.cfg.recallTopK ?? 3));
    // 0 = 不设闸门：老行为，低内容查询也照样按 topK 检索
    if (need === 0) {
      // 不设闸门也要算一份词表：迁移统计要用它当"这一次是在什么语境里想起的"
      const corpus = this.#corpusOf(false);
      const list = contentTokens(expandQueryTokens(tokenize(query), corpus, this.state.sharedTerms), corpus);
      return { budget: topK, tokens: 0, need: 0, list };
    }
    const corpus = this.#corpusOf(false);
    const tokens = contentTokens(expandQueryTokens(tokenize(query), corpus, this.state.sharedTerms), corpus);
    const budget = tokens.length === 0 ? 0 : tokens.length < need ? 1 : topK;
    return { budget, tokens: tokens.length, need, list: tokens };
  }

  /**
   * 召回打分：只比文本相似度，阈值由 config 决定。
   * @param {string} query
   * @param {{kinds?: string[], limit?: number, threshold?: number}} [options]
   */
  search(query, options = {}) {
    const threshold = options.threshold ?? this.cfg.searchThreshold ?? 0.34;
    const limit = options.limit ?? 8;
    const kinds = options.kinds === undefined ? null : new Set(options.kinds);
    const since = Number.isFinite(options.since) ? options.since : null;
    const until = Number.isFinite(options.until) ? options.until : null;
    // 空查询 + 时间窗口 = 按时间线列出来（"今天下午做了什么"这类问题）
    const isEmptyQuery = String(query ?? '').trim().length === 0;
    const byTime = isEmptyQuery && (since !== null || until !== null);
    // 传 kinds=['constraint'] 且空 query 时列出全部在岗（未松绑）约束，供查 id 调 forget 或 supersedes 退租
    const listAllConstraints = isEmptyQuery && !byTime && kinds !== null && kinds.has('constraint');
    const now = options.now ?? Date.now();
    const primingSet = new Set(
      (Array.isArray(options.primingTokens) ? options.primingTokens : [])
        .map((t) => String(t ?? '').trim())
        .filter((t) => t.length >= 2),
    );
    const scored = [];
    const activeRows = this.active().filter((row) => !(row.kind === 'constraint' && row.relaxedAt != null));
    const includeArchived = options.includeArchived === true;
    // 归档条目默认不参与：优先给"现在有效"的结论。
    // 但允许显式打开 —— 压缩之后细节藏在归档里，找不到就等于丢了。
    // 被取代的普通记忆（archivedReason === 'superseded'）与已松绑的旧约束（relaxedAt != null）均不再当有效结论返回。
    const candidateRows = includeArchived
      ? this.state.memories.filter(
          (row) =>
            !(row.kind === 'constraint' && row.relaxedAt != null) &&
            (row.archivedReason !== 'superseded' || row.status === 'active'),
        )
      : activeRows;
    // 语料统计按"这次要搜的候选集"算，IDF 才反映真实稀有度
    // 缓存按 revision + 是否含归档做键，2000 条时省掉每次 20ms 的重建
    const corpus = this.#corpusOf(includeArchived);
    const citations = this.#citationCounts();
    // 查询侧补领域别名与双人共享黑话（搜索→search、专属简称→实体…），文档侧不动
    const queryTokens = expandQueryTokens(tokenize(query), corpus, this.state.sharedTerms);
    // 倒排预筛：与查询共享 0 个词时覆盖度必然是 0，直接跳过（2000 条时省掉整轮打分）
    const matchedIds = new Set();
    for (const token of queryTokens) {
      const bucket = corpus.postings?.get(token);
      if (bucket === undefined) continue;
      for (const id of bucket) matchedIds.add(id);
    }
    const queryLower = String(query ?? '').toLowerCase();
    const matchedSubjects = new Set();
    if (!isEmptyQuery) {
      for (const r of candidateRows) {
        if (typeof r.subject !== 'string') continue;
        const subj = r.subject.trim();
        if ([...subj].length < 2) continue;
        const subjLower = subj.toLowerCase();
        if (queryLower.includes(subjLower)) matchedSubjects.add(subjLower);
      }
    }
    const useBm25 = options.useBm25 ?? this.cfg.bm25Recall === true;
    const activeScope = typeof options.scope === 'string' && options.scope.trim().length > 0 ? options.scope.trim().toLowerCase() : null;
    const enforceScope = activeScope !== null && options.scopeIsolation === true;
    const scanRows = byTime
      ? candidateRows
      : listAllConstraints
        ? activeRows.filter((row) => row.kind === 'constraint')
        : candidateRows.filter((row) => matchedIds.has(row.id));
    for (const row of scanRows) {
      if (kinds !== null && !kinds.has(row.kind)) continue;
      if (enforceScope && row.kind === 'world') {
        const rowScope = typeof row.scope === 'string' && row.scope.trim().length > 0 ? row.scope.trim().toLowerCase() : null;
        const rowSubjLower = typeof row.subject === 'string' ? row.subject.trim().toLowerCase() : '';
        const textLower = String(row.text ?? '').toLowerCase();
        const explicitlyMentionedOther =
          (rowScope !== null && rowScope !== 'global' && rowScope !== activeScope && queryLower.includes(rowScope)) ||
          (rowSubjLower.length >= 2 && matchedSubjects.has(rowSubjLower));
        if (!explicitlyMentionedOther) {
          const belongsHere =
            rowScope === activeScope ||
            rowScope === 'global' ||
            (rowScope === null && (rowSubjLower.includes(activeScope) || textLower.includes(activeScope)));
          if (!belongsHere) continue;
        }
      }
      if (since !== null || until !== null) {
        const at = row.eventDate !== undefined && row.eventDate !== null ? Date.parse(row.eventDate) : row.createdAt ?? 0;
        const stamp = Number.isFinite(at) ? at : row.createdAt ?? 0;
        if (since !== null && stamp < since) continue;
        if (until !== null && stamp > until) continue;
      }
      const rowWeight = Number(weightOf(row, now, this.cfg.halfLifeDays, citations.get(row.id) ?? 0).toFixed(3));
      if (byTime || listAllConstraints) {
        scored.push({
          id: row.id,
          kind: row.kind,
          text: row.text,
          score: listAllConstraints ? 1 : 0,
          archived: row.status !== 'active',
          hits: row.hits ?? 0,
          eventDate: row.eventDate,
          weak: false,
          createdAt: row.createdAt ?? 0,
          weight: rowWeight,
        });
        continue;
      }

      const expired = isExpiredValidUntil(row.validUntil, now);
      if (useBm25) {
        // ── v0.90 范式 B：规模无关标准 Okapi BM25F + 温和时效破平局，零双轨魔数与停用词补丁 ──
        const bm = bm25Score(queryTokens, row.id, corpus);
        if (bm.matched === 0) continue;
        let ratio = bm.ratio;
        // 显式点名了某已有 subject 时，其他非空 subject 温和降权
        if (matchedSubjects.size > 0 && typeof row.subject === 'string' && row.subject.trim().length > 0) {
          const rowSubjLower = row.subject.trim().toLowerCase();
          if (!matchedSubjects.has(rowSubjLower)) {
            const textLower = String(row.text ?? '').toLowerCase();
            let mentionsTarget = false;
            for (const targetSubj of matchedSubjects) {
              if (textLower.includes(targetSubj)) {
                mentionsTarget = true;
                break;
              }
            }
            if (!mentionsTarget) ratio *= 0.65;
          }
        }
        const normScore = ratio / (ratio + 0.55);
        if (normScore < threshold) continue;
        const effectiveScore = Number((normScore * (includeArchived && row.status !== 'active' ? 0.97 : 1)).toFixed(3));
        const ageDays = Math.max(0, (now - (row.updatedAt ?? row.createdAt ?? now)) / 86_400_000);
        const recencyTie = 0.04 * (1 + ageDays / 14) ** -0.5;
        const rankScore = Number(((effectiveScore + recencyTie) * (expired ? 0.72 : 1)).toFixed(4));
        scored.push({
          id: row.id,
          kind: row.kind,
          text: row.text,
          score: effectiveScore,
          bm25Raw: Number(bm.raw.toFixed(3)),
          rankScore,
          archived: row.status !== 'active',
          hits: row.hits ?? 0,
          eventDate: row.eventDate,
          validUntil: row.validUntil ?? null,
          expired,
          weak: false,
          weight: rowWeight,
          createdAt: row.createdAt ?? 0,
        });
        continue;
      }

      // 兼容旧单测（profile='default'）的极简覆盖率路径
      const docTokens = corpus.tokensById.get(row.id) ?? [];
      let score = coverageScore(queryTokens, docTokens, corpus);
      if (matchedSubjects.size > 0 && typeof row.subject === 'string' && row.subject.trim().length > 0) {
        const rowSubjLower = row.subject.trim().toLowerCase();
        if (!matchedSubjects.has(rowSubjLower)) {
          const textLower = String(row.text ?? '').toLowerCase();
          let mentionsTarget = false;
          for (const targetSubj of matchedSubjects) {
            if (textLower.includes(targetSubj)) {
              mentionsTarget = true;
              break;
            }
          }
          if (!mentionsTarget) score *= 0.65;
        }
      }
      if (score < threshold) continue;
      const effectiveScore = Number((score * (includeArchived && row.status !== 'active' ? 0.97 : 1)).toFixed(3));
      const ageDays = Math.max(0, (now - (row.updatedAt ?? row.createdAt ?? now)) / 86_400_000);
      const recencyTie = 0.035 * (1 + ageDays / 14) ** -0.5;
      const rankScore = Number(((0.95 * effectiveScore + recencyTie) * (expired ? 0.72 : 1)).toFixed(4));
      scored.push({
        id: row.id,
        kind: row.kind,
        text: row.text,
        score: effectiveScore,
        rankScore,
        archived: row.status !== 'active',
        hits: row.hits ?? 0,
        eventDate: row.eventDate,
        validUntil: row.validUntil ?? null,
        expired,
        weak: score < threshold * this.cfg.weakMargin,
        weight: rowWeight,
        createdAt: row.createdAt ?? 0,
      });
    }
    // 状态槽位也进检索：传 kinds=['slot'] 且空 query 时直接列出全部在岗槽位（供查 id 归档或 supersedes 降级）
    if (kinds === null || kinds.has('slot')) {
      const listAllSlots = String(query ?? '').trim().length === 0 && kinds !== null && kinds.has('slot');
      for (const slot of this.state.slots) {
        const stamp = slot.updatedAt ?? slot.createdAt ?? 0;
        if (since !== null && stamp < since) continue;
        if (until !== null && stamp > until) continue;
        const slotText = `${slot.entity}·${slot.attr}：${slot.value}`;
        if (byTime || listAllSlots) {
          scored.push({
            id: slot.id,
            kind: 'slot',
            text: slotText,
            score: listAllSlots ? 1 : 0,
            archived: false,
            hits: 0,
            eventDate: null,
            weak: false,
            weight: 1,
            createdAt: stamp,
          });
          continue;
        }
        const score = coverageScore(queryTokens, tokenize(slotText), corpus);
        if (score < threshold) continue;
        scored.push({
          id: slot.id,
          kind: 'slot',
          text: slotText,
          score: Number(score.toFixed(3)),
          archived: false,
          hits: 0,
          eventDate: null,
          weak: score < threshold * this.cfg.weakMargin,
          weight: 1,
          createdAt: stamp,
        });
      }
    }
    // 摘要也进检索：它是归纳后的结论，只靠注入碰运气等于半个能力。
    // 显式按 kinds 过滤时不带摘要（summary 不是记忆种类，硬塞会让过滤语义变味）。
    if (kinds === null) {
      for (const row of this.state.summaries) {
        // 成员已被回考或单条恢复全部踢回的 0 成员空壳摘要不再参与检索
        if (row.source === 'compact' && (row.memberCount ?? row.memberIds?.length ?? 0) <= 0) continue;
        if (since !== null || until !== null) {
          const stamp = row.createdAt ?? 0;
          if (since !== null && stamp < since) continue;
          if (until !== null && stamp > until) continue;
        }
        if (byTime) {
          scored.push({
            id: row.id,
            kind: 'summary',
            text: row.text,
            score: 0,
            hits: 0,
            eventDate: null,
            weak: false,
            createdAt: row.createdAt ?? 0,
            topic: row.topic ?? '',
            members: row.memberCount ?? (Array.isArray(row.memberIds) ? row.memberIds.length : 0),
          });
          continue;
        }
        const score = coverageScore(queryTokens, corpus.tokensById.get(row.id) ?? [], corpus);
        // 摘要正文可能没写全主题词，主题单独再算一次覆盖度，取高的
        const topicScore =
          row.topic === undefined ? 0 : coverageScore(queryTokens, tokenize(String(row.topic)), corpus);
        const best = Math.max(score, topicScore);
        if (best < threshold) continue;
        scored.push({
          id: row.id,
          kind: 'summary',
          text: row.text,
          // 摘要覆盖 N 条成员，同样覆盖率下比任何单条更值得先给出来
          score: Number(Math.min(1, best * 1.05).toFixed(3)),
          hits: 0,
          eventDate: null,
          weak: best < threshold * this.cfg.weakMargin,
          createdAt: row.createdAt ?? 0,
          topic: row.topic ?? '',
          members: row.memberCount ?? (Array.isArray(row.memberIds) ? row.memberIds.length : 0),
        });
      }
    }

    if (byTime) scored.sort((left, right) => right.createdAt - left.createdAt);
    else
      scored.sort(
        (left, right) =>
          (right.rankScore ?? right.score) - (left.rankScore ?? left.score) ||
          right.score - left.score ||
          // 覆盖率并列时摘要优先：它是 N 条记忆压出来的结论，同样的相关性下先给压缩版
          Number(right.kind === 'summary') - Number(left.kind === 'summary') ||
          // 再并列时看权重：反复被用到/被确认的结论，比"刚写进去的过程记录"更该排在前面
          (right.weight ?? 0) - (left.weight ?? 0) ||
          (right.createdAt ?? 0) - (left.createdAt ?? 0) ||
          String(left.id).localeCompare(String(right.id)),
      );
    return scored.slice(0, limit);
  }

  /** 活跃约束（含已解除，由调用方过滤）。 */
  constraints() {
    return this.active()
      .filter((row) => row.kind === 'constraint')
      .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
  }

  /** 状态槽位（覆盖式，全量注入）。 */
  slots() {
    return [...this.state.slots].sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
  }

  /** 按重要度取共同经历 top-N。 */
  episodes(limit = this.cfg.episodeTop) {
    return this.active()
      .filter((row) => row.kind === 'episode')
      .sort((left, right) => (right.significance ?? 0) - (left.significance ?? 0) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
      .slice(0, limit);
  }

  /** 最近写入的活跃条目。 */
  recent(limit = 5) {
    return this.active()
      .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))
      .slice(0, limit);
  }

  /**
   * 改口留痕：当一条新近（30 天内）成立的记忆显式推翻了某条旧条目时，
   * 在召回行尾顺手带半句「早先曾以为…，后改判」，让模型知道这是修正过的认知，而不是打娘胎里就有的铁律。
   */
  #revisionTrailOf(rowId, now) {
    const full = this.byId(rowId);
    if (full === undefined || !Array.isArray(full.supersedes) || full.supersedes.length === 0) return '';
    if (now - (full.createdAt ?? now) > 30 * 86_400_000) return '';
    for (const prevId of full.supersedes) {
      const prev = this.byId(prevId);
      if (prev === undefined || typeof prev.text !== 'string' || prev.text.trim().length === 0) continue;
      const raw = prev.text.trim();
      const snippet = [...raw].length > 22 ? `${[...raw].slice(0, 22).join('')}…` : raw;
      return `；早先曾以为「${snippet}」，后改判`;
    }
    return '';
  }

  /**
   * 顺藤摸瓜（1–2 跳轻量图扩散 / Mini-HippoRAG）：
   * 沿强共激活边（`strength >= 1.5`）或因果引用链（`sources`）从种子节点向外扩散最多 2 跳（2 跳衰减 0.45×，防雪崩），
   * 允许跨 `fact` / `self` / `world` / `episode` 捞起最具联想价值的一条邻居。
   * 带出的条目打 `associative: true`，不反向增强共激活图，防止自激闭环。
   */
  #findAssociativeNeighbor(seedHits, excludedIds, now) {
    const seeds = seedHits.filter((hit) => !hit.weak && typeof hit.score === 'number' && hit.score > 0);
    if (seeds.length === 0) return null;
    const allowedKinds = new Set(['fact', 'self', 'world', 'episode']);

    // 构轻量无向邻接表（仅强共激活边 + 因果出处边，2000 节点内 <1ms）
    const adj = new Map();
    const link = (a, b, w, via) => {
      if (a === b) return;
      let listA = adj.get(a);
      if (listA === undefined) {
        listA = [];
        adj.set(a, listA);
      }
      listA.push({ to: b, w, via });
      let listB = adj.get(b);
      if (listB === undefined) {
        listB = [];
        adj.set(b, listB);
      }
      listB.push({ to: a, w, via });
    };

    const isCrossSubject = (idA, idB) => {
      const rowA = this.byId(idA);
      const rowB = this.byId(idB);
      const sA = typeof rowA?.subject === 'string' ? rowA.subject.trim().toLowerCase() : '';
      const sB = typeof rowB?.subject === 'string' ? rowB.subject.trim().toLowerCase() : '';
      return sA.length > 0 && sB.length > 0 && sA !== sB;
    };

    // 0.84：兑现「coActivate 只观测不参与注入」承诺——默认撤回共激活边参与联想，精准保留显式 source 因果边与跨层 episode 联想
    if (this.cfg.coActivateInject === true && this.cfg.coActivate !== false) {
      for (const edge of this.state.edges ?? []) {
        const strength = strengthOf(edge, now, this.cfg.halfLifeDays);
        if (strength < 1.5) continue;
        if (isCrossSubject(edge.a, edge.b)) continue;
        link(edge.a, edge.b, strength, 'coactivate');
      }
    }
    for (const row of this.active()) {
      for (const srcId of row.sources ?? []) {
        link(row.id, String(srcId), 1.6, 'source');
      }
    }

    const candidates = new Map();
    const recordCandidate = (id, rank, seedHit, hop, via) => {
      if (excludedIds.has(id)) return;
      const row = this.byId(id);
      if (row === undefined || row.status !== 'active' || !allowedKinds.has(row.kind)) return;
      const prev = candidates.get(id);
      if (prev === undefined || rank > prev.rank) {
        candidates.set(id, { row, seedHit, rank, hop, via });
      }
    };

    for (const seedHit of seeds) {
      const hop1 = adj.get(seedHit.id) ?? [];
      for (const e1 of hop1) {
        const r1 = e1.w * seedHit.score;
        recordCandidate(e1.to, r1, seedHit, 1, e1.via);
        // 2 跳仅沿显式因果边（source → source）衰减扩散并乘以 e2.w；冻结共激活 2 跳扩散防止跨项目雪崩
        if (e1.via === 'source' && e1.w >= 1.6) {
          const hop2 = adj.get(e1.to) ?? [];
          for (const e2 of hop2) {
            if (e2.to === seedHit.id || e2.via !== 'source' || e2.w < 1.6) continue;
            recordCandidate(e2.to, r1 * e2.w * 0.35, seedHit, 2, 'source');
          }
        }
      }
    }

    let best = null;
    for (const item of candidates.values()) {
      if (best === null || item.rank > best.rank) best = item;
    }
    if (best === null) return null;
    return {
      id: best.row.id,
      kind: best.row.kind,
      text: best.row.text,
      score: Number(Math.max(0.05, best.seedHit.score * (best.hop === 2 ? 0.45 : 0.6)).toFixed(3)),
      assocRank: best.rank,
      assocHop: best.hop,
      assocVia: best.via,
      assocSeedScore: best.seedHit.score,
      hits: best.row.hits ?? 0,
      eventDate: best.row.eventDate,
      validUntil: best.row.validUntil ?? null,
      expired: isExpiredValidUntil(best.row.validUntil, now),
      weak: false,
      associative: true,
      createdAt: best.row.createdAt ?? 0,
    };
  }

  /**
   * 元记忆模糊判据：看最后一次真实确认/使用的时刻（被动曝光 recallHits 不再一刷就摘帽），
   * 被活跃记忆 sources 引用的底层基石豁免误标模糊（刻意不读 state.self.bornFrom，见 activeCitedIds 处的三道锁）。
   */
  #isHazyMemory(full, now, citedIds) {
    if (full === undefined || full === null) return false;
    if (full.explicit === true) return false;
    if (citedIds.has(full.id)) return false;
    // 正文在 yu 里不可就地改写（改口走 supersedes 新建），因此事后真实确认只看 lastUsedAt 与 createdAt
    const lastConfirmedAt = Math.max(Number(full.lastUsedAt ?? 0) || 0, Number(full.createdAt ?? 0) || 0);
    return (now - lastConfirmedAt) / 86_400_000 >= 60 && (full.usedCount ?? 0) === 0;
  }

  /**
   * 极简常驻记忆目录（v0.90 范式 B 核心：≤350 字 O(N) 纯内存地图，零 LLM 调用）。
   * - 有 subject 归一化主语；无 subject（覆盖老库 315 条）取句首冒号/括号前标题段或最高 IDF 锚词；
   * - workspace 模式只高亮本工作区与全局主题，绝不泄露异项目目录；
   * - 告诉模型「库里有哪些抽屉」，按需调 memory_search 拉细节，彻底告别盲猜与打地鼠。
   */
  buildMemoryIndex(options = {}) {
    const activeScope = typeof options.scope === 'string' && options.scope.trim().length > 0 ? options.scope.trim().toLowerCase() : null;
    const isolate = activeScope !== null && (options.scopeIsolation ?? this.cfg.scopeIsolation === true);
    const active = this.active().filter((r) => !(r.kind === 'constraint' && r.relaxedAt != null));
    if (active.length === 0) return null;

    const corpus = this.#corpusOf(false);
    const drawers = new Map();
    let factCount = 0;
    let selfCount = 0;
    let epCount = 0;
    let worldCount = 0;

    const inferTopic = (row) => {
      if (typeof row.subject === 'string' && row.subject.trim().length >= 2) {
        // 合并长尾子主语（如 "dsh-memory-loom 事件日期" → "dsh-memory-loom"）
        const raw = row.subject.trim();
        const head = raw.split(/[\s（(·/]/)[0].trim();
        return { label: head.length >= 2 ? head.slice(0, 18) : raw.slice(0, 18), explicit: true };
      }
      const text = String(row.text ?? '').trim();
      // 仅认全角冒号「：」、英文冒号后跟空格「: 」或左括弧，绝不把 Windows 盘符 C:\ 或时间 15:24 切进标题
      const lead = /^([^：:（(，,。\n]{2,12})(?:：|:\s|（)/.exec(text);
      if (
        lead &&
        lead[1] &&
        !/^\d{4}-\d{2}-\d{2}/.test(lead[1]) &&
        !/^(?:当前|目前|昨天|今天|关于|如果|因为|这台|这个|那个)/.test(lead[1])
      ) {
        return { label: lead[1].trim(), explicit: false };
      }
      // 兜底：只挑 ASCII 标识符或完整实词（严禁跨词虚字二元组如「的移」「在有」）
      const toks = corpus.tokensById.get(row.id) ?? [];
      let bestTok = '';
      let bestIdf = -1;
      for (const t of new Set(toks)) {
        if ([...t].length < 2 || isStopToken(t) || isFunctionEdgeBigram(t) || /^\d+$/.test(t)) continue;
        const isAsciiWord = /^[a-z][a-z0-9._-]{1,}$/i.test(t);
        const sc = idfOf(corpus, t) + (isAsciiWord ? 1.5 : 0);
        if (sc > bestIdf) {
          bestIdf = sc;
          bestTok = t;
        }
      }
      return { label: bestTok || '其他', explicit: false };
    };

    for (const row of active) {
      if (row.kind === 'fact') factCount += 1;
      else if (row.kind === 'self') selfCount += 1;
      else if (row.kind === 'episode') epCount += 1;
      else if (row.kind === 'world') {
        if (isolate) {
          const sc = typeof row.scope === 'string' ? row.scope.trim().toLowerCase() : '';
          const subj = typeof row.subject === 'string' ? row.subject.trim().toLowerCase() : '';
          const ok = sc === activeScope || sc === 'global' || (sc.length === 0 && (subj.includes(activeScope) || String(row.text ?? '').toLowerCase().includes(activeScope)));
          if (!ok) continue;
        }
        worldCount += 1;
        const { label: topic, explicit: isExplicit } = inferTopic(row);
        const key = topic.toLowerCase();
        const bucket = drawers.get(key) ?? { label: topic, count: 0, latest: 0, explicit: false };
        bucket.count += 1;
        if (isExplicit) bucket.explicit = true;
        bucket.latest = Math.max(bucket.latest, row.updatedAt ?? row.createdAt ?? 0);
        drawers.set(key, bucket);
      }
    }

    // 抽屉防碎：只展示 ≥2 条成簇的主题，或显式标过 subject 的主语，杜绝孤立单词碎片污染目录
    const sortedDrawers = [...drawers.values()]
      .filter((b) => b.label !== '其他' && (b.count >= 2 || b.explicit))
      .sort((a, b) => b.count - a.count || Number(b.explicit) - Number(a.explicit) || b.latest - a.latest)
      .slice(0, 10);

    const parts = [];
    if (sortedDrawers.length > 0) {
      parts.push(`主题抽屉：${sortedDrawers.map((d) => `${d.label}(${d.count})`).join(' · ')}`);
    }
    const metaCounts = [
      worldCount > 0 ? `世界 ${worldCount}` : '',
      factCount + selfCount > 0 ? `事实/经验 ${factCount + selfCount}` : '',
      epCount > 0 ? `共同经历 ${epCount}` : '',
      (this.state.summaries?.length ?? 0) > 0 ? `摘要 ${this.state.summaries.length}` : '',
    ].filter(Boolean);
    if (metaCounts.length > 0) {
      parts.push(`库藏（${metaCounts.join(' / ')}）— 需细节随时调 memory_search`);
    }
    const text = parts.join('\n');
    return text.length > 0 ? { name: 'memory-index', title: '【记忆目录】', text, ids: [] } : null;
  }

  /**
   * 组装本轮召回：
   * - 范式 B（bm25Recall=true，companion/workspace 默认）：常驻底色（含 companion 2 条生活近况）→ 极薄 BM25 强相关直觉层（Top-2）→ 【记忆目录】；
   * - 兼容模式（profile='default'）：保留旧覆盖率路径供老单测稳定运行。
   */
  buildRecall(query, options = {}) {
    const now = options.now ?? Date.now();
    const threshold = options.threshold ?? this.cfg.recallThreshold;
    const exclude = new Set((Array.isArray(options.excludeIds) ? options.excludeIds : []).map((id) => String(id)));
    const gate = this.#recallGate(query);
    const activeScope = typeof options.scope === 'string' && options.scope.trim().length > 0 ? options.scope.trim().toLowerCase() : null;
    const skipStaticBlocks = options.skipStaticBlocks === true;
    const dropWeak = options.dropWeakRecall ?? this.cfg.dropWeakRecall === true;
    const showShortId = options.showShortId ?? this.cfg.showShortId === true;
    const shortIdTag = (id) => (showShortId && id ? ` [#${String(id).slice(0, 6)}]` : '');

    const contract = skipStaticBlocks
      ? { blocks: [], constraints: [], slots: [], episodes: [], staleConstraints: 0 }
      : buildContractBlocks(this.state, this.cfg, { now, excludeIds: [...exclude] });
    const blocks = contract.blocks.map((block) => ({ ...block }));
    const hits = [];
    const dropped = { staleConstraints: contract.staleConstraints };

    if (contract.constraints.length > 0) {
      hits.push(...contract.constraints.map((row) => ({ id: row.id, kind: row.kind, text: row.text, score: null, block: 'constraints' })));
    }
    if (contract.episodes.length > 0) {
      hits.push(...contract.episodes.map((row) => ({ id: row.id, kind: row.kind, text: row.text, score: null, block: 'episodes' })));
    }

    // ── v0.90 范式 B 极简主路径（companion & workspace）：规模无关 BM25F 单公式直觉层 + 常驻生活近况 + 【记忆目录】 ──
    if (this.cfg.bm25Recall === true) {
      const staticEpisodeIds = new Set(contract.episodes.map((row) => row.id));
      const reflexCap = Math.min(3, Math.max(1, gate.budget));

      // 1) 极薄 BM25F 直觉层：跨层统一打分，0 往返直出 Top-2/3 高置信强命中（零双轨魔数、零弱相关噪音）
      const rawReflex =
        gate.budget > 0
          ? this.search(query, {
              kinds: ['world', 'fact', 'self', 'episode'],
              limit: reflexCap + staticEpisodeIds.size + exclude.size + 2,
              threshold: 0.615,
              useBm25: true,
              now,
              scope: activeScope,
              scopeIsolation: this.cfg.scopeIsolation === true,
            })
              .filter((row) => !exclude.has(row.id) && !staticEpisodeIds.has(row.id))
              .slice(0, reflexCap)
          : [];
      // 相对落差剪枝：当榜首明显强命中（≥0.72）时，裁掉单弱词搭便车的低分尾部（< 榜首 0.76×）
      const topReflexScore = rawReflex[0]?.score ?? 0;
      const reflexHits =
        topReflexScore >= 0.72 ? rawReflex.filter((row) => row.score >= topReflexScore * 0.76) : rawReflex;

      const extraEpisodeRows = [];
      const extraEpisodeHits = [];
      const world = [];
      const facts = [];
      for (const h of reflexHits) {
        if (h.kind === 'episode') {
          const full = this.byId(h.id);
          if (full) {
            extraEpisodeRows.push(full);
            extraEpisodeHits.push(h);
          }
        } else if (h.kind === 'world') {
          if (world.length < (this.cfg.worldTopK ?? 2)) world.push(h);
        } else {
          if (facts.length < (this.cfg.recallTopK ?? 3)) facts.push(h);
        }
      }

      // IDE 工作区代词句兜底：在具体项目目录里问泛指代词且 0 命中时，轻带出当前 scope 最新 1 条概览
      if (
        gate.budget > 0 &&
        world.length === 0 &&
        facts.length === 0 &&
        activeScope !== null &&
        this.cfg.scopeIsolation === true &&
        String(query ?? '').trim().length >= 4
      ) {
        const scopedFallback = this.active()
          .filter((row) => {
            if (row.kind !== 'world' || exclude.has(row.id)) return false;
            const sc = typeof row.scope === 'string' ? row.scope.trim().toLowerCase() : '';
            const subj = typeof row.subject === 'string' ? row.subject.trim().toLowerCase() : '';
            return sc === activeScope || (sc.length === 0 && (subj.includes(activeScope) || String(row.text ?? '').toLowerCase().includes(activeScope)));
          })
          .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
          .slice(0, 1);
        for (const row of scopedFallback) {
          world.push({
            id: row.id,
            kind: row.kind,
            text: row.text,
            score: 0.5,
            rankScore: 0.5,
            archived: false,
            hits: row.hits ?? 0,
            eventDate: row.eventDate,
            validUntil: row.validUntil ?? null,
            expired: isExpiredValidUntil(row.validUntil, now),
            weak: false,
            createdAt: row.createdAt ?? 0,
          });
        }
      }

      // 显式 source 因果边 1 跳联想（保留小鱼聊着聊着顺带想起一段共同经历的灵气，彻底不用 coactivate）
      if (reflexHits.length > 0) {
        const already = new Set([
          ...exclude,
          ...contract.constraints.map((r) => r.id),
          ...contract.episodes.map((r) => r.id),
          ...extraEpisodeRows.map((r) => r.id),
          ...world.map((r) => r.id),
          ...facts.map((r) => r.id),
        ]);
        const neighbor = this.#findAssociativeNeighbor([...world, ...facts, ...extraEpisodeHits], already, now);
        if (neighbor !== null && neighbor.assocVia === 'source') {
          if (neighbor.kind === 'episode') {
            const fullEp = this.byId(neighbor.id);
            if (fullEp) {
              extraEpisodeRows.push(fullEp);
              extraEpisodeHits.push(neighbor);
            }
          } else if (neighbor.kind === 'world' && world.length < (this.cfg.worldTopK ?? 2)) {
            world.push(neighbor);
          } else if ((neighbor.kind === 'fact' || neighbor.kind === 'self') && facts.length < (this.cfg.recallTopK ?? 3)) {
            facts.push(neighbor);
          }
        }
      }

      if (extraEpisodeRows.length > 0) {
        blocks.push({
          name: 'episodes-recall',
          title: '【触景想起的事】',
          text: extraEpisodeRows
            .map((row) => {
              const meta = [row.scene, row.tone, row.eventDate].filter((x) => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim());
              return `- ${row.text}${meta.length > 0 ? `（${meta.join(' · ')}）` : ''}${shortIdTag(row.id)}`;
            })
            .join('\n'),
          ids: extraEpisodeRows.map((row) => row.id),
        });
        hits.push(...extraEpisodeHits.map((hit) => ({ ...hit, block: 'episodes-recall' })));
      }
      if (world.length > 0) {
        blocks.push({
          name: 'world',
          title: '【共同生活的世界】',
          text: world
            .map((row) => {
              const expiredTag = row.expired ? `（原定 ${row.validUntil}，已过期限待确认）` : '';
              return `- ${row.text}${expiredTag}${shortIdTag(row.id)}`;
            })
            .join('\n'),
          ids: world.map((row) => row.id),
        });
        hits.push(...world.map((row) => ({ ...row, block: 'world' })));
      }
      if (facts.length > 0) {
        blocks.push({
          name: 'facts',
          title: '【想起来的事】',
          text: facts
            .map((row) => {
              const full = this.byId(row.id);
              const when = row.eventDate ? `事件日期 ${row.eventDate}` : `记于 ${describeAge(full?.createdAt ?? now, now)}`;
              const expiredTag = row.expired ? `，原定 ${row.validUntil} 待确认` : '';
              return `- ${row.text}（${when}${expiredTag}）${shortIdTag(row.id)}`;
            })
            .join('\n'),
          ids: facts.map((row) => row.id),
        });
        hits.push(...facts.map((row) => ({ ...row, block: 'facts' })));
      }

      // 2) companion 专属：常驻 2 条最新非工程生活近况（彻底替代 40 词情绪正则，零正则、接住一切自然情绪！）
      if (this.cfg.showRecentLife === true && !skipStaticBlocks) {
        const shownIds = new Set([...exclude, ...blocks.flatMap((block) => block.ids ?? [])]);
        const recentPool = this.active().filter(
          (row) =>
            !shownIds.has(row.id) &&
            (row.kind === 'episode' || row.kind === 'fact' || row.kind === 'self') &&
            !looksLikeProcessLog(row.text) &&
            !looksLikeTechWorkItem(row.text),
        );
        const pickedLife = [];
        const latestEp = recentPool
          .filter((r) => r.kind === 'episode')
          .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))[0];
        const latestFact = recentPool
          .filter((r) => r.kind !== 'episode')
          .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))[0];
        if (latestEp) pickedLife.push(latestEp);
        if (latestFact) pickedLife.push(latestFact);
        if (pickedLife.length > 0) {
          blocks.push({
            name: 'warmth',
            title: '【近况与余温】',
            text: pickedLife.map((row) => `- ${row.text}（${describeAge(row.createdAt ?? now, now)}）`).join('\n'),
            ids: pickedLife.map((row) => row.id),
          });
        }
      }

      // 3) 【记忆目录】全局地图（仅在首轮或未退潮时输出，≤350 字）
      if (this.cfg.showMemoryIndex === true && !skipStaticBlocks) {
        const idxBlock = this.buildMemoryIndex({ scope: activeScope, scopeIsolation: this.cfg.scopeIsolation === true });
        if (idxBlock !== null) blocks.push(idxBlock);
      }

      return {
        at: now,
        query: String(query ?? ''),
        threshold,
        gate,
        size: {
          chars: blocks.reduce((sum, block) => sum + `${block.title}\n${block.text}`.length + 2, 0),
          blocks: blocks.length,
          entries: hits.filter((hit) => typeof hit.score === 'number').length,
        },
        blocks: blocks.map((block) => ({
          name: block.name,
          title: block.title,
          text: block.text,
          ids: Array.isArray(block.ids) ? block.ids : [],
        })),
        hits,
        dropped,
      };
    }

    // ── 兼容旧单测（profile='default'）的极简覆盖率路径 ──
    const factLimit = Math.min(this.cfg.recallTopK, gate.budget);
    const facts =
      gate.budget > 0
        ? this.search(query, { kinds: ['fact', 'self'], limit: factLimit, threshold, now }).filter((row) => !exclude.has(row.id) && (!dropWeak || !row.weak))
        : [];
    const staticEpisodeIds = new Set(contract.episodes.map((row) => row.id));
    const extraEpisodeRows = [];
    const extraEpisodeHits = [];
    if (gate.budget >= 1) {
      const matchedEpisodes = this.search(query, {
        kinds: ['episode'],
        limit: gate.budget === 1 ? 1 : 2,
        threshold,
        now,
      }).filter((hit) => !exclude.has(hit.id) && !staticEpisodeIds.has(hit.id) && (!dropWeak || !hit.weak));
      for (const hit of matchedEpisodes) {
        const full = this.byId(hit.id);
        if (full !== undefined) {
          extraEpisodeRows.push(full);
          extraEpisodeHits.push(hit);
        }
      }
    }
    const worldLimit = Math.min(this.cfg.worldTopK, gate.budget);
    const world =
      gate.budget > 0 && worldLimit > 0
        ? this.search(query, { kinds: ['world'], limit: worldLimit, threshold, now }).filter((row) => !exclude.has(row.id) && (!dropWeak || !row.weak))
        : [];

    // 顺藤摸瓜：多词预算下沿 1-2 跳强图边顺带捞起最多 1 条邻居；
    // 不再被 topK 填满时白白丢弃：有空位直接进，满仓时替换弱相关项或为高置信邻居保留 +1 独立联想位。
    if (gate.budget >= 2 && world.length + facts.length + extraEpisodeHits.length > 0) {
      const already = new Set([
        ...exclude,
        ...contract.constraints.map((row) => row.id),
        ...contract.episodes.map((row) => row.id),
        ...extraEpisodeRows.map((row) => row.id),
        ...world.map((row) => row.id),
        ...facts.map((row) => row.id),
      ]);
      const neighbor = this.#findAssociativeNeighbor([...world, ...facts, ...extraEpisodeHits], already, now);
      if (neighbor !== null) {
        // 满仓走 +1 独立联想位仅限显式 1 跳因果边（sources，权重固定 1.6）：种子侧命中分 ≥ 0.35 即放行；
        // 共激活边满仓时不再额外破限加塞（仅在有空位或替换弱相关项时补位），防止跨项目串台放大。
        const strongEnoughForExtraSlot =
          neighbor.assocVia === 'source' && neighbor.assocHop === 1 && (neighbor.assocSeedScore ?? 0) >= 0.35;
        const insertAssoc = (list, limit) => {
          if (list.length < limit) {
            list.push(neighbor);
          } else if (list.length > 0 && list[list.length - 1].weak) {
            list[list.length - 1] = neighbor;
          } else if (strongEnoughForExtraSlot) {
            list.push(neighbor);
          }
        };
        if (neighbor.kind === 'world') {
          insertAssoc(world, worldLimit);
        } else if (neighbor.kind === 'fact' || neighbor.kind === 'self') {
          insertAssoc(facts, factLimit);
        } else if (neighbor.kind === 'episode') {
          const fullEp = this.byId(neighbor.id);
          if (fullEp !== undefined) {
            extraEpisodeRows.push(fullEp);
            extraEpisodeHits.push(neighbor);
          }
        }
      }
    }

    if (extraEpisodeRows.length > 0) {
      const extraLines = extraEpisodeRows.map((row, idx) => {
        const isAssoc = extraEpisodeHits[idx]?.associative === true;
        const meta = [
          row.scene ? String(row.scene).trim() : '',
          row.tone ? String(row.tone).trim() : '',
          row.eventDate ? String(row.eventDate).trim() : '',
          isAssoc ? '顺带想起' : '触景想起',
        ].filter(Boolean);
        return `- ${row.text}（${meta.join(' · ')}）${shortIdTag(row.id)}`;
      });
      /**
       * 单独成块，不往【一起经历过的事】里追加，保证静态常驻契约块读数与注入逐字对齐。
       */
      blocks.push({
        name: 'episodes-recall',
        title: '【触景想起的事】',
        text: extraLines.join('\n'),
        ids: extraEpisodeRows.map((row) => row.id),
      });
      hits.push(...extraEpisodeHits.map((hit) => ({ ...hit, block: 'episodes-recall' })));
    }

    // 潜意识归档残影：多词预算下活跃世界/事实均 0 命中，但用户精准说出高稀有度专有名词命中归档时，捞出最多 1 条残影
    if (gate.budget >= 2 && world.length === 0 && facts.length === 0) {
      const archivedEcho = this.search(query, {
        kinds: ['fact', 'world', 'self'],
        limit: 2,
        threshold: Math.max(0.55, threshold),
        includeArchived: true,
        now,
      }).find((hit) => hit.archived === true && !exclude.has(hit.id));
      if (archivedEcho !== undefined) {
        facts.push({ ...archivedEcho, archivedEcho: true, associative: true });
      }
    }

    // 因果引用基石集合（仅看活跃记忆的 sources —— 绝不读 state.self，守住「人格不影响读」三道锁）
    const activeCitedIds = new Set();
    for (const row of this.active()) {
      for (const srcId of row.sources ?? []) activeCitedIds.add(String(srcId));
    }

    if (world.length > 0) {
      blocks.push({
        name: 'world',
        title: '【共同生活的世界】',
        text: world
          .map((row) => {
            const full = this.byId(row.id);
            const hazy = this.#isHazyMemory(full, now, activeCitedIds);
            const trail = this.#revisionTrailOf(row.id, now);
            const expiredTag = row.expired ? `原定 ${row.validUntil}，已过期限待确认` : '';
            const tags = [
              expiredTag,
              row.associative ? '顺带想起' : '',
              row.weak ? '弱相关' : '',
              hazy ? '久远印象未必仍准' : '',
            ]
              .filter((part) => part.length > 0)
              .slice(0, 2)
              .join('，');
            const suffix =
              tags.length > 0 || trail.length > 0
                ? `（${tags}${trail.length > 0 && tags.length === 0 ? trail.slice(1) : trail}）`
                : '';
            return `- ${row.text}${suffix}${shortIdTag(row.id)}`;
          })
          .join('\n'),
        ids: world.map((row) => row.id),
      });
      hits.push(...world.map((row) => ({ ...row, block: 'world' })));
    }

    if (facts.length > 0) {
      blocks.push({
        name: 'facts',
        title: '【想起来的事】',
        text: facts
          .map((row) => {
            const full = this.byId(row.id);
            const createdAt = full?.createdAt ?? now;
            const when = row.eventDate ? `事件日期 ${row.eventDate}` : `记于 ${describeAge(createdAt, now)}`;
            const hazy = !row.archivedEcho && this.#isHazyMemory(full, now, activeCitedIds);
            const trail = this.#revisionTrailOf(row.id, now);
            const expiredTag = row.expired ? `原定 ${row.validUntil}，已过期限待确认` : '';
            const toneTag = full?.tone ? String(full.tone).trim() : '';
            const flags = [
              row.archivedEcho ? '尘封旧印象，拿不准可再核实' : '',
              expiredTag,
              toneTag,
              row.associative && !row.archivedEcho ? '顺带想起' : '',
              hazy ? '久远印象未必仍准' : '',
              row.weak && !hazy ? '弱相关' : '',
            ]
              .filter((part) => part.length > 0)
              .slice(0, 2);
            const tags = [when, ...flags].join('，');
            return `- ${row.text}（${tags}${trail}）${shortIdTag(row.id)}`;
          })
          .join('\n'),
        ids: facts.map((row) => row.id),
      });
      hits.push(...facts.map((row) => ({ ...row, block: 'facts' })));
    }

    // 摘要可能有多条（每簇一条）：直接对摘要集合打分（不被前 6 条普通记忆挤出），只注入真命中的相关摘要，跳过 0 成员空壳。
    const summaries =
      gate.budget > 0
        ? this.state.summaries.filter((row) => row.source !== 'compact' || (row.memberCount ?? row.memberIds?.length ?? 0) > 0)
        : [];
    if (summaries.length > 0) {
      const corpus = this.#corpusOf(false);
      const qTokens = expandQueryTokens(tokenize(query), corpus, this.state.sharedTerms);
      const rankedSummaries = [];
      for (const row of summaries) {
        if (exclude.has(row.id)) continue;
        const bodyScore = coverageScore(qTokens, corpus.tokensById.get(row.id) ?? tokenize(String(row.text ?? '')), corpus);
        const topicScore = row.topic === undefined ? 0 : coverageScore(qTokens, tokenize(String(row.topic)), corpus);
        const best = Math.max(bodyScore, topicScore);
        if (best < threshold) continue;
        rankedSummaries.push({ row, score: best });
      }
      rankedSummaries.sort((a, b) => b.score - a.score || (b.row.createdAt ?? 0) - (a.row.createdAt ?? 0));
      const chosen = rankedSummaries.slice(0, Math.min(2, Math.max(1, gate.budget))).map((item) => item.row);
      if (chosen.length > 0) {
        blocks.push({
          name: 'summary',
          title: '【更早之前】',
          text: chosen.map((row) => row.text).join('\n'),
          ids: chosen.map((row) => row.id),
        });
      }
    }

    // 首轮余温：新会话刚碰面时，把最近 48 小时留下的 1-2 条新鲜余音轻轻托住；
    // - companion 模式下优先 episode/fact/self，排除纯工程 world；
    // - workspace 模式下仅允许当前 scope 或 global 项，杜绝把别的项目散场余温串进新工作区。
    if (options.sessionOpening === true) {
      const shownIds = new Set([...exclude, ...blocks.flatMap((block) => block.ids ?? [])]);
      const warmthCutoff = now - 48 * 3_600_000;
      const warmthPriority = { episode: 3, fact: 2, self: 2, world: 1 };
      const isCompanion = this.cfg.profile === 'companion';
      const isWorkspace = this.cfg.profile === 'workspace' && activeScope !== null;
      const warmth = this.active()
        .filter((row) => {
          if (row.kind !== 'fact' && row.kind !== 'world' && row.kind !== 'self' && row.kind !== 'episode') return false;
          if (shownIds.has(row.id) || (row.createdAt ?? 0) < warmthCutoff) return false;
          if (isCompanion && row.kind === 'world') return false;
          if (isWorkspace) {
            const sc = typeof row.scope === 'string' ? row.scope.trim().toLowerCase() : '';
            const subj = typeof row.subject === 'string' ? row.subject.trim().toLowerCase() : '';
            if (sc.length > 0 && sc !== activeScope && sc !== 'global') return false;
            if (sc.length === 0 && row.kind === 'world' && !subj.includes(activeScope) && !String(row.text ?? '').toLowerCase().includes(activeScope)) {
              return false;
            }
          }
          return true;
        })
        .sort(
          (left, right) =>
            (warmthPriority[right.kind] ?? 0) - (warmthPriority[left.kind] ?? 0) ||
            (right.createdAt ?? 0) - (left.createdAt ?? 0),
        )
        .slice(0, 2);
      if (warmth.length > 0) {
        blocks.push({
          name: 'warmth',
          title: '【上次散场前留下的余温】',
          text: warmth.map((row) => `- ${row.text}（${describeAge(row.createdAt ?? now, now)}）`).join('\n'),
          ids: warmth.map((row) => row.id),
        });
      }
    }

    const snapshot = {
      at: now,
      query: String(query ?? ''),
      threshold,
      /** 读闸门的结果：面板据此说出"这一轮为什么没注入记忆" */
      gate,
      size: {
        chars: blocks.reduce((sum, block) => sum + `${block.title}\n${block.text}`.length + 2, 0),
        blocks: blocks.length,
        entries: hits.filter((hit) => typeof hit.score === 'number').length,
      },
      blocks: blocks.map((block) => ({
        name: block.name,
        title: block.title,
        text: block.text,
        ids: Array.isArray(block.ids) ? block.ids : [],
      })),
      hits,
      dropped,
    };
    return snapshot;
  }

  /** 面板用的整库快照（一次取全，客户端只做渲染）。 */
  snapshot(options = {}) {
    const now = Date.now();
    /**
     * 面板窗口。原来是写死的 400 —— 而 2026-12-01 全库已经 653 行（641 记忆 + 11 槽位 + 摘要），
     * 于是面板只拿到最新 400 行，列表底下那句「共 400」被人当成"库就 400 条"。
     * 截断本身不假，**不说是截断**才是假的。
     *
     * 现在默认给到活跃上限（2000）这个量级：够装下活跃 + 大部分归档。
     * 渲染那边本来就有 LIST_LIMIT 兜底（只画 120 行），行数涨不会把页面拖死；
     * 真截断了也不再是静默的 —— 下面 `totals.truncated` 会把它说出来，面板照着写。
     */
    const memoryLimit = options.memoryLimit ?? 2000;
    // 状态（slot）本来单独存在 state.slots 里，面板只渲染 memories ——
    // 结果「状态」分类永远是 0 条，数据在但看不见。这里把它们并进列表。
    /**
     * 反查一次的出处索引：谁把这条列进了 `sources`，就说明这条被拿去用了一次。
     * 面板要为每条行写出这个数（「被用上」的可查证版本），逐行扫全库是 O(n²)。
     */
    const allMemoryIds = new Set(this.state.memories.map((row) => row.id));
    const derivedIndex = new Map();
    for (const row of this.state.memories) {
      for (const sourceId of row.sources ?? []) derivedIndex.set(sourceId, (derivedIndex.get(sourceId) ?? 0) + 1);
    }
    const citations = this.#citationCounts();
    const slotRows = this.state.slots.map((row) => ({
      id: row.id,
      kind: 'slot',
      kindLabel: '状态',
      text: row.value,
      value: row.value,
      entity: row.entity,
      attr: row.attr,
      actor: row.actor ?? null,
      scene: null,
      significance: null,
      eventDate: null,
      hits: row.hits ?? 0,
      usedCount: row.usedCount ?? 0,
      revisedCount: 0,
      explicit: row.explicit === true,
      status: 'active',
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastHitAt: row.lastHitAt ?? null,
      lastRevisedAt: null,
      archivedAt: null,
      archivedReason: null,
      relaxedAt: null,
      supersedes: [],
      sources: [],
      derivedBy: 0,
      supersededBy: null,
      summarizedBy: null,
      sessionId: row.sessionId ?? null,
      source: row.source,
      slot: true,
      weight: 1,
    }));
    const allRows = [...slotRows, ...this.state.memories].sort(
      (left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0),
    );
    const rows = allRows
      .slice(0, memoryLimit)
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        kindLabel: kindLabel(row.kind),
        text: row.text,
        /** 这条在讲谁；null = 老条目没写主体（不猜补） */
        subject: row.subject ?? null,
        actor: row.actor,
        scene: row.scene,
        significance: row.significance,
        eventDate: row.eventDate,
        /** 仅 kind=choice：两难三键，面板要照它排"选了什么 / 多少次" */
        choice: row.choice ?? null,
        hits: row.hits ?? 0,
        /** 真被召回的次数（hits 兼收查重/恢复加成）：权重与面板衰减曲线都看它，漏了面板就退化成按 hits 画 */
        recallHits: row.recallHits ?? 0,
        /** 情绪/质感注脚（仅 episode / self）：面板衰减曲线的情感护盾看它 */
        tone: row.tone ?? null,
        /** 被用上的次数（与 hits 分开：hits 是"被注入"，这才是"有用"） */
        usedCount: row.usedCount ?? 0,
        lastUsedAt: row.lastUsedAt ?? null,
        /** 被改写的次数（被取代 / 被近似新条目撞上）：这是"这条不够用"的证据 */
        revisedCount: row.revisedCount ?? 0,
        lastRevisedAt: row.lastRevisedAt ?? null,
        explicit: row.explicit === true,
        status: row.status,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        lastHitAt: row.lastHitAt ?? null,
        archivedAt: row.archivedAt ?? null,
        archivedReason: row.archivedReason ?? null,
        /** 被哪条摘要归纳过：面板「查看原文」按它过滤，漏了就会是空列表 */
        summarizedBy: row.summarizedBy ?? null,
        /** 状态类专有：快照按固定字段重建，这里漏了面板就读不到实体/属性 */
        slot: row.slot === true,
        entity: row.entity ?? null,
        attr: row.attr ?? null,
        value: row.value ?? null,
        relaxedAt: row.relaxedAt ?? null,
        supersedes: row.supersedes ?? [],
        supersedeMissingCount: (row.supersedes ?? []).filter((id) => !allMemoryIds.has(id)).length,
        /** 出处：这条是从哪几条长出来的（写入时指向的 id） */
        sources: row.sources ?? [],
        /** 用途：有哪几条记忆把这条列进了自己的出处 —— 这才是"被用上"的可查证版本 */
        derivedBy: derivedIndex.get(row.id) ?? 0,
        supersededBy: row.supersededBy ?? null,
        sessionId: row.sessionId,
        source: row.source,
        weight: Number(weightOf(row, now, this.cfg.halfLifeDays, citations.get(row.id) ?? 0).toFixed(3)),
        age: describeAge(row.createdAt, now),
      }));
    return {
      file: this.file,
      loadError: this.loadError,
      cfg: {
        maxActiveMemories: this.cfg.maxActiveMemories,
        maxArchive: this.cfg.maxArchive,
        dedupeThreshold: this.cfg.dedupeThreshold,
        recallThreshold: this.cfg.recallThreshold,
        halfLifeDays: this.cfg.halfLifeDays,
      },
      counts: this.counts(),
      /**
       * 窗口口径：`memories` 不是全库，是「最新 N 行」。三个数一起给，
       * 面板才能写出"显示最新 X / 全库 Y"，而不是让人从 X 去猜 Y。
       */
      totals: {
        memories: this.state.memories.length,
        slots: slotRows.length,
        all: allRows.length,
        shown: rows.length,
        limit: memoryLimit,
        truncated: allRows.length > rows.length,
      },
      memories: rows,
      slots: this.slots().map((row) => ({ ...row, age: describeAge(row.updatedAt ?? row.createdAt, now) })),
      /**
       * 自我叙事：面板要和其它几层一样能看见 —— 一段看不见的自我描述，
       * 等于它只在注入里起作用，人能感觉到的只有"字变多了"。
       * 历史版本一起给出去，`reason` 就是那条版本轨迹的注释。
       */
      selfNarrative: {
        current: this.selfNarrative(),
        versions: this.selfNarrativeHistory(),
      },
      /**
       * 摘要**全部**给出去，不再只给最近 5 条。
       *
       * 只给 5 条的时候，老摘要从面板上消失了 —— 看不见也就撤不了，
       * 而"能落回原文"是摘要唯一的可信度来源。条数本来就有 maxSummaries 卡着，不会无限长。
       */
      summaries: [...this.state.summaries]
        .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))
        .map((summary) => ({
          ...summary,
          missingCount: (Array.isArray(summary.memberIds) ? summary.memberIds : []).filter((id) => !allMemoryIds.has(id)).length,
        })),
      events: (() => {
        const all = this.state.events;
        const picked = [];
        let gov = 0;
        let rec = 0;
        for (let i = all.length - 1; i >= 0 && (gov < 100 || rec < 40); i -= 1) {
          const item = all[i];
          const isRec = item?.kind === 'recall' || item?.kind === 'recall.entries';
          if (isRec) {
            if (rec < 40) {
              picked.push(item);
              rec += 1;
            }
          } else if (gov < 100) {
            picked.push(item);
            gov += 1;
          }
        }
        return picked;
      })(),
      recall: this.state.recall?.last ?? null,
      recallCount: this.state.recall?.count ?? 0,
      /**
       * 共激活图。**只给面板画线用，不参与注入决策**（这一版刻意只观测）。
       * 面板拿到的是衰减后强度达标的边，`graph` 里是整体形状统计。
       */
      edges: visibleEdges(this.state.edges, {
        now,
        halfLifeDays: this.cfg.halfLifeDays,
        minWeight: this.cfg.edgeMinWeight,
      }),
      graph: graphStats(this.state.edges, { now, halfLifeDays: this.cfg.halfLifeDays, minWeight: this.cfg.edgeMinWeight }),
      meta: this.state.meta,
      generatedAt: now,
      today: isoDay(now),
    };
  }

  /** 各层计数（健康灯与顶部卡片共用）。 */
  counts() {
    const active = this.active();
    const byKind = Object.fromEntries(KINDS.map((kind) => [kind, 0]));
    for (const row of active) byKind[row.kind] = (byKind[row.kind] ?? 0) + 1;
    return {
      active: active.length,
      archived: this.archived().length,
      /**
       * 归档拆两半，因为它们的下场完全不同：
       * - `archivedProtected`：被摘要盖住的，是摘要的原文，**永不物理删除**（删了指针就断了）；
       * - `archivedTrimmable`：能删的，`maxArchive` 只管这一半。
       *
       * 原来只给一个 `archived`，于是"归档 319"看起来像离 500 很近了，
       * 实际可删的只有 102 —— 危险的远近全靠猜。这两条数是给人判断用的，不是装饰。
       */
      archivedProtected: this.archived().filter((row) => row.summarizedBy != null).length,
      archivedTrimmable: this.archived().filter((row) => row.summarizedBy == null).length,
      archiveCap: this.cfg.maxArchive,
      /**
       * 带主体的活跃条目数。这是个**欠账读数**，不是成绩：
       * 老条目没写主体（实测 325 条里只有 20% 在文本里点过项目名），
       * 而没有主体就没法做冲突检测 —— 两个不同项目的版本号会被当成"同一个值"。
       */
      subjected: active.filter((row) => typeof row.subject === 'string' && row.subject.length > 0).length,
      slots: this.state.slots.length,
      summaries: this.state.summaries.length,
      events: this.state.events.length,
      byKind,
      constraintsActive: this.constraints().filter((row) => row.relaxedAt == null).length,
      constraintsRelaxed: this.constraints().filter((row) => row.relaxedAt != null).length,
      explicit: active.filter((row) => row.explicit === true).length,
      capacity: this.cfg.maxActiveMemories,
      recallCount: this.state.recall?.count ?? 0,
      /** 共激活边总数（含未达展示阈值的弱边）。观测用，不参与注入。 */
      edges: this.state.edges.length,
      /** 累计"被用上"的次数（与 hits 的"被注入"分开统计） */
      usedTotal: active.reduce((sum, row) => sum + (row.usedCount ?? 0), 0),
      /** 因果引用：被活跃结论（sources）或生效原理（bornFrom）作为依据引用的条目数与总边数 */
      citedRows: [...this.#citationCounts().values()].filter((count) => count > 0).length,
      citationsTotal: [...this.#citationCounts().values()].reduce((sum, count) => sum + count, 0),
      /**
       * 累计"被改写"的次数。**故意数全库（含归档）**：
       * 被取代的那条通常已经归档或已解除，只数活跃集会把它整类漏掉 ——
       * `usedCount` 就是栽在"口径把自己算死"上（锚词要用户在下一句复述，永远命中不了）。
       */
      revisedTotal: this.state.memories.reduce((sum, row) => sum + (row.revisedCount ?? 0), 0),
      /** 自我叙事：有没有写过、写了多少字、留了几版历史 */
      narrativeChars: [...String(this.selfNarrative()?.text ?? '')].length,
      narrativeVersions: (this.state.selfNarrative?.versions ?? []).length,
    };
  }
}
