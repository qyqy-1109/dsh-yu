/**
 * 实体解析 v0：把"0.70.1 已 push"拆成「哪个主体 · 哪个字段 · 什么值」。
 *
 * ---
 * **状态：冻结（2026-12-01，0.75.3）。不进注入、不进面板、不进健康读数。**
 *
 * 为什么冻：把所有判据都修对之后（主体放写入侧、状态与事件分开、提交号不比），
 * 在真库上跑出来是 **0 组冲突** —— 不是坏了，是库里没有它的猎物。
 * 状态类事实本来就住在槽位里（覆盖写、有 entity/attr），记忆层大半是"某版本已 push"这种
 * 历史事件；而事件永远为真，报它过期是把历史当错误。
 * 一个没有猎物的机制接进界面，只会制造噪声 —— 空列表比没有更糟。
 *
 * 解冻条件（满足任一条再谈，别拍脑袋）：
 * ① 库里出现成规模的「状态断言」型记忆（"现在/当前/最新"这类句子），
 *    而这个状态没有进槽位 —— 那时它才有活可干；
 * ② 主体覆盖率高到能支撑统计（现在 17/324），否则报出来的东西只能代表 5% 的库。
 *
 * `verify.mjs` 有一条结构检查盯着这件事：`lib/index.js` 与 `lib/client.js` 里
 * **不许出现** `findConflicts` —— 冻结不是一句注释，是一条会红的断言。
 * ---
 *
 * 它治的病（当初为什么做）：判"版本号不一样就算过期"实测 13 条命中 13 条噪声
 * （`10.0.19045` 是系统 build、`127.0.0.1` 是 IP）。根因不是判据，是**没有主体**：
 * 分不清 `0.73.1` 是哪个项目的版本，任何两个数字都能凑成冲突。
 *
 * 三条纪律：
 * - **零模型**：形状 + 邻近词，不调模型（模型是被测对象，不能是尺子）。
 * - **主体词表由调用方给**：模块不硬编码项目名，也不猜"看起来像个项目名的词"。
 * - **只报材料，不改库**：产出是 `{subject, field, older, newer, stale}`，动不动由人定。
 */

/** 值的形状 */
/**
 * 版本号：**必须三段**（`0.73.1`），或者带 `v` 前缀（`v0.30`）。
 *
 * 为什么不肯收两段裸小数：真数据上 `0.137`（复现率）、`0.47`（覆盖率）、`10.0`（从系统 build
 * `10.0.19045` 里截出来的）全被当成版本过，凑出一堆假冲突。版本的形状比"带小数点"窄得多。
 */
const VERSION_RE = /\b(?:v(\d{1,3}\.\d{1,3}(?:\.\d{1,3})?)|(\d{1,3}\.\d{1,3}\.\d{1,3}))\b/g;
/**
 * 提交号：至少含一个字母。
 *
 * 上一版 `[0-9a-f]{7,12}` 把手机号 `15273589815` 吃成了提交号 —— 纯数字的全不要。
 */
const COMMIT_RE = /\b((?=[0-9a-f]*[a-f])[0-9a-f]{7,12})\b/;
/** 计数必须带单位：没有单位的数字分不清"381 条测试"还是"381 行日志" */
const COUNT_RE = /(\d{2,6})\s*(条|个|张|通道|卡)/g;

/** 哪些邻近词说明这个数是个版本号 */
const VERSION_HINTS = ['版本', 'version', '已 push', '已push', '已提交', '已发布', '落地', '升到', '当前', '现在'];
/**
 * 状态断言 vs 事件记录 —— 这个区分决定了"冲突"有没有意义。
 *
 * 「当前版本 0.70.1」是**状态**：它会被后来的值推翻，所以值得报冲突。
 * 「0.48.0（5e37ed0）已 push」是**事件**：那天确实发布了那个版本，永远为真，报它"过期"是错的。
 * 实测库里 17 条带主体的旧记忆里 16 条是事件、1 条是状态 —— 不区分就会把历史当成过期。
 */
const STATE_HINTS = ['当前', '现在', '最新', '正在用', '升到', '版本是', 'version:', 'version：'];
/** 哪些邻近词说明后面这段 hex 是提交号 */
const COMMIT_HINTS = ['提交', 'commit', '已 push', '已pull', 'HEAD'];

/** 邻近窗口：值前面找主体的范围（字） */
const SUBJECT_WINDOW = 24;
/**
 * 邻近窗口：值后面找提示词的范围（字）。
 * 12 太窄 —— 「0.48.0（5e37ed0）已 push」里"已 push"在第 14 个字上，于是 13 条版本记录
 * 全被漏掉（只剩两条两段式的被认出来）。宽到 20 才收得住这个最常见的写法。
 */
const HINT_WINDOW = 20;

const chars = (value) => [...String(value ?? '')];

/**
 * 在一个值的邻近范围内找主体。
 *
 * 只认调用方给的词表：宁可承认"不知道这是谁"，也不要造一个主体出来。
 *
 * @param {string[]} before 值之前的一段字（按字符数组切好）
 * @param {string[]} subjects 已知主体（长的优先，避免 "yu" 抢走 "dsh-memory-loom"）
 * @returns {string|null}
 */
function subjectNear(before, subjects) {
  const window = before.join('');
  const ordered = [...subjects].sort((left, right) => chars(right).length - chars(left).length);
  let best = null;
  for (const subject of ordered) {
    const at = window.lastIndexOf(subject);
    if (at === -1) continue;
    // 取最靠右的那个：越近越可能是它的
    if (best === null || at > best.at) best = { subject, at };
  }
  return best === null ? null : best.subject;
}

/**
 * 从一段文本里抽「主体·字段·值」。
 *
 * @param {string} text
 * @param {{subjects?: string[]}} [options]
 * @returns {Array<{subject: string|null, field: string, value: string, unit: string|null, at: number}>}
 */
export function extractClaims(text, options = {}) {
  const subjects = Array.isArray(options.subjects) ? options.subjects.filter((item) => String(item).length > 0) : [];
  const raw = String(text ?? '');
  const flat = chars(raw);
  const claims = [];
  const push = (claim) => {
    // 同一个主体同一个字段同一个值只记一次
    if (claims.some((row) => row.subject === claim.subject && row.field === claim.field && row.value === claim.value)) return;
    claims.push(claim);
  };

  for (const match of raw.matchAll(VERSION_RE)) {
    const at = match.index ?? 0;
    const value = match[1] ?? match[2];
    const before = flat.slice(Math.max(0, at - SUBJECT_WINDOW), at);
    const after = flat.slice(at + match[0].length, at + match[0].length + HINT_WINDOW).join('');
    const near = `${before.join('')}${after}`;
    const hinted = VERSION_HINTS.some((hint) => near.includes(hint));
    if (!hinted) continue;
    // 状态断言（能被后来的值推翻）还是事件记录（那天确实发布了，永远为真）
    const mode = STATE_HINTS.some((hint) => near.includes(hint)) && !/已 push|已push|已提交|已发布/.test(near) ? 'state' : 'event';
    push({ subject: subjectNear(before, subjects), field: 'version', value, unit: null, at, mode });
  }

  for (const match of raw.matchAll(COUNT_RE)) {
    const at = match.index ?? 0;
    const before = flat.slice(Math.max(0, at - SUBJECT_WINDOW), at);
    // 单位是字段的一部分：「381 条测试」和「561 条记忆」不是同一个槽；
    // 限定词可能在数字前面（"测试 381 条"），也可能在后面（"381 条测试"），两边都看
    const tail = flat.slice(at + match[0].length, at + match[0].length + 6).join('');
    const qualifier = `${before.slice(-6).join('')}${tail}`;
    const what = /测试|用例/.test(qualifier) ? '测试' : /记忆/.test(qualifier) ? '记忆' : match[2];
    // 计数同样分状态与事件：「现在 324 条」是状态，「那天写了 561 条」是事件
    const mode = STATE_HINTS.some((hint) => qualifier.includes(hint)) ? 'state' : 'event';
    push({ subject: subjectNear(before, subjects), field: `count:${what}`, value: match[1], unit: match[2], at, mode });
  }

  const commit = COMMIT_RE.exec(raw);
  if (commit !== null) {
    const at = commit.index;
    const before = flat.slice(Math.max(0, at - SUBJECT_WINDOW), at);
    const after = flat.slice(at + commit[0].length, at + commit[0].length + HINT_WINDOW).join('');
    const nearby = before.join('');
    if (COMMIT_HINTS.some((hint) => after.includes(hint) || nearby.includes(hint)) || /\($/.test(nearby)) {
      // 提交号是**身份**不是值：两个不同的 hash 不是"同一个字段的两个版本"，所以 mode 恒为 event
      push({ subject: subjectNear(before, subjects), field: 'commit', value: commit[1], unit: null, at, mode: 'event' });
    }
  }

  return claims;
}

/**
 * 在记忆之间找「同一主体同一字段、值却不同」的对。
 *
 * **冻结状态（见文件头）**：只给 `scripts/entity-conflicts.mjs` 和测试用，不进注入、不进面板。
 * 在真库上当前产出 0 组 —— 因为状态住在槽位里，记忆层大半是永远为真的历史事件。
 *
 * 主体优先取行上的 `subject`（写入时给的），**只有它缺席时**才从文本里猜 ——
 * 而文本推断实测只有 11% 命中（9 条版本型 claim 里 1 条能在值附近找到项目名），
 * 所以老条目基本进不了比较：这是欠账，不是沉默。
 *
 * 谁更新：`createdAt` 更晚的那条视为**更新的说法**；更早的进 `stale[]`。
 * 时间相同（同一个批量写入）时不判先后 —— 并列就是并列，不猜。
 *
 * @param {Array<{id: string, text: string, subject?: string|null, createdAt?: number, kind?: string}>} rows
 * @param {{subjects?: string[]}} [options]
 * @returns {Array<object>}
 */
export function findConflicts(rows, options = {}) {
  const claims = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const declared = typeof row?.subject === 'string' && row.subject.trim().length > 0 ? row.subject.trim() : null;
    for (const claim of extractClaims(row?.text, options)) {
      claims.push({
        ...claim,
        // 行上声明的主体优先；文本推测只在该行没写主体时兜底
        subject: declared ?? claim.subject,
        memoryId: row.id,
        createdAt: Number(row?.createdAt ?? 0) || 0,
        kind: row?.kind ?? null,
        text: String(row?.text ?? ''),
      });
    }
  }
  const bySlot = new Map();
  for (const claim of claims) {
    // 没有主体的一律不比较：不知道这两句话在说谁，凑出来的"冲突"就是噪声
    if (claim.subject === null) continue;
    /**
     * 只比**状态断言**。事件记录（"0.48.0 已 push""那天 561 条"）永远为真，
     * 报它过期是把历史当错误 —— 实测 17 条带主体的旧记忆里 16 条是事件。
     * 提交号也不比：hash 是身份不是值，两个不同的 hash 不是同一个字段的两个版本。
     */
    if (claim.mode !== 'state') continue;
    if (claim.field === 'commit') continue;
    const key = `${claim.subject}\u0000${claim.field}`;
    if (!bySlot.has(key)) bySlot.set(key, []);
    bySlot.get(key).push(claim);
  }

  const conflicts = [];
  for (const [key, list] of bySlot) {
    const values = new Set(list.map((claim) => claim.value));
    if (values.size < 2) continue;
    // 按时间排：最新的是"现在的说法"，比它早的都算"被盖过的"
    const sorted = [...list].sort((left, right) => left.createdAt - right.createdAt);
    const newest = sorted[sorted.length - 1];
    const older = sorted.filter((claim) => claim.createdAt < newest.createdAt);
    if (older.length === 0) continue; // 并列不判
    const [subject, field] = key.split('\u0000');
    /**
     * 整条序列一起给，不只给"最早 vs 最新"：
     * 版本线这种记忆是一串（0.48 → 0.71），人要看的是**哪些已经被盖过**，
     * 只看一头一尾会把中间那十条漏掉。
     */
    const stale = [];
    const seen = new Set();
    for (const claim of older) {
      if (claim.value === newest.value) continue;
      if (seen.has(claim.memoryId)) continue;
      seen.add(claim.memoryId);
      stale.push({ memoryId: claim.memoryId, kind: claim.kind, value: claim.value, at: claim.createdAt });
    }
    conflicts.push({
      subject,
      field,
      older: { memoryId: older[0].memoryId, kind: older[0].kind, value: older[0].value, at: older[0].createdAt, text: older[0].text },
      newer: { memoryId: newest.memoryId, kind: newest.kind, value: newest.value, at: newest.createdAt, text: newest.text },
      stale,
      values: [...values],
    });
  }
  return conflicts.sort((left, right) => left.newer.at - right.newer.at);
}

/**
 * 从库里猜出「主体词表」。
 *
 * 不靠事后的模型：只用库里已有的结构 —— 槽位的 `entity`、以及记忆里出现的仓库/目录名
 * （`dsh-memory-loom`、`shuttle` 这种带连字符的 ASCII 名，或路径最后一段）。
 * 这份表是**可审计的**：面板上要能把"我认这几个主体"列出来，否则实体解析就是个黑箱。
 *
 * @param {{slots?: Array<object>, memories?: Array<object>}} state
 * @returns {string[]}
 */
export function subjectVocabulary(state) {
  const found = new Map();
  const bump = (name) => {
    const clean = String(name ?? '').trim();
    if (clean.length < 2 || clean.length > 32) return;
    found.set(clean, (found.get(clean) ?? 0) + 1);
  };
  for (const slot of state?.slots ?? []) bump(slot?.entity);
  for (const row of state?.memories ?? []) {
    const text = String(row?.text ?? '');
    /**
     * 只收三种能当主体的名字，不收"任何带连字符的 ASCII 词"：
     * 上一版那样收，词表里混进了 `z-index`、`dry-run`、`fail-open` 这类开关和 CSS 属性，
     * 于是「z-index 0.5 已 push」会被算成 z-index 主体的版本 —— **假主体比没主体更坏**，
     * 它会凭空造出一对冲突。
     */
    // ① 路径的最后一段（仓库/目录名）
    for (const match of text.matchAll(/([A-Za-z]:\\[^\s，。；、）)"']+|~\/[\w./-]+)/g)) {
      const tail = match[0].split(/[\\/]/).filter((part) => part.length > 1).at(-1);
      if (tail !== undefined) bump(tail);
    }
    // ② 紧跟在「项目 / 仓库 / 包名 / 工作区 / 目录」后面的名字
    for (const match of text.matchAll(/(?:项目|仓库|包名|工作区|目录|插件)[：: ]?([\w.-]{2,32})/g)) bump(match[1]);
    // ③ 明确以「XX 版本」出现的名字
    for (const match of text.matchAll(/([\w.-]{2,32})\s*(?:的)?\s*版本/g)) bump(match[1]);
  }
  // 只留出现过两次以上的：一次性的名字多半是噪声
  const subjects = [...found.entries()].filter(([, count]) => count >= 2).map(([name]) => name);
  // 去掉互为子串的短的（"loom" 抢走 "dsh-memory-loom"）
  const kept = subjects.filter(
    (name) => !subjects.some((other) => other !== name && other.includes(name)),
  );
  return kept.sort();
}
