/**
 * 校验通道 v0：把一条记忆的**具体证据串**拿回它出生的会话里找出处（零模型、只读、只出材料）。
 *
 * 为什么是这个形状 —— 两次试错换来的：
 *
 * ① 第一版拿"记忆的内容词在**用户原话**里出现了多少"当判据。真数据上崩了：
 *    328 条活跃记忆里 anchored 只有 1 条、weak 64 条，而抽样一看，那些 weak/unfounded
 *    全是**对的**记忆 —— 它们不是从用户嘴里复述来的，是我读了文件、跑了命令之后写下的结论。
 *    拿用户原话当锚，等于又栽在「这个信号发生的物理条件成不成立」上。
 * ② 第二版改成"具体串在**整个会话日志**里有没有出现"，结果 76 条里 73 条全中、0 条落空 ——
 *    这不叫通过，这叫自我验证：一条写错的笔记，它自己当初那句话就在日志里。
 *
 * 所以 v0 的定位降到它真能担保的那件事：**取证，不判真伪**。
 * 它回答"这条记忆里的路径/版本号/数字/标识符，在它出生那个会话的**人和工具**说过的话里
 * 找不找得到原文"，把找到的那几句摆出来给人看。找不到不等于错（可能只是换了个说法），
 * 找得到也不等于对（自己写的错话也在日志里 —— 除非排除掉模型自己说的话，这里已经排除了）。
 *
 * 三条纪律：
 * - **模型自己说的话不算真相**：日志里那部分全排除（`readSession()` 只收 user + tool/result）。
 * - **零模型**：模型可以是被测对象，不能是尺子（`engine-split-v0.md` 红线）。
 * - **缺证据 ≠ 证伪**：读不到日志、或这条记忆里没有具体串，都判 `no-evidence`，绝不判错。
 *
 * 还没做的（也别假装做了）：矛盾检测（"原文说 A、记忆说非 A"）。那需要蕴含判断，
 * 零模型给不出来；真要做，得先定"同一个实体的两次取值"这种机器可判的形状。
 */
import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';

import { decodeSessionLog, listSessionLogs } from './replay.js';

export const VERIFY_VERSION = 'v0-footprint';

/**
 * 四种结局。名字故意不带"对/错"：
 * - `footprinted`：具体串在原文里都找得到
 * - `partial`：找到一部分
 * - `no-footprint`：一个都没找到（**不是**判它错）
 * - `no-evidence`：读不到日志，或这条记忆没有可核的具体串
 */
export const VERDICTS = ['footprinted', 'partial', 'no-footprint', 'no-evidence'];

/**
 * 从记忆里抽「具体证据串」：路径、版本号/小数、反引号里的原文、ASCII 标识符、三位以上的数字。
 *
 * 为什么只认这些：它们是**世界上唯一的字符串**，物理上必须有出处。而"归档""面板""收敛"
 * 这类抽象词到处都是，拿它们比对等于用噪声证明一切。
 *
 * @param {string} text
 * @returns {string[]}
 */
export function literalsOf(text) {
  const raw = String(text ?? '');
  const out = new Set();
  for (const match of raw.matchAll(/[A-Za-z]:\\[^\s，。；、）)"']+/g)) out.add(match[0].replace(/\\+$/, ''));
  for (const match of raw.matchAll(/~?\/[\w./-]{3,}/g)) out.add(match[0]);
  for (const match of raw.matchAll(/\d+(?:\.\d+)+/g)) out.add(match[0]);
  for (const match of raw.matchAll(/`([^`]{2,40})`/g)) out.add(match[1].trim());
  for (const match of raw.matchAll(/\b[A-Za-z][A-Za-z0-9_.-]{3,}\b/g)) out.add(match[0]);
  for (const match of raw.matchAll(/(?<![\d.])\d{3,}(?![\d.])/g)) out.add(match[0]);
  return [...out].filter((item) => item.length >= 3);
}

/**
 * 从会话日志里抽「不是我自己写的」那部分文本。
 *
 * - `user/message` 且 `source.kind === 'user'`：人说的话（注入块也是 user/message，必须挡掉）；
 * - `tool/result`：机器回给我的东西。
 *
 * 明确排除 assistant 文本与 tool/call 参数 —— 那些是我自己打的字。
 * 不排除的话，一条写错的笔记会拿它自己当初那句话给自己作证（`usage.js` 记过同一个坑）。
 *
 * @param {Array<object>} rows
 * @returns {{text: string, snippets: Array<{at:number,text:string}>, toolResults: number}}
 */
export function evidenceOf(rows) {
  const snippets = [];
  const toolParts = [];
  let toolResults = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const at = Number(row?.time ?? 0) || 0;
    if (row?.type === 'user/message') {
      if (row?.data?.source?.kind !== 'user') continue;
      const text = (row.data?.content ?? [])
        .filter((part) => part?.type === 'text')
        .map((part) => String(part.text ?? ''))
        .join('')
        .trim();
      if (text.length === 0) continue;
      snippets.push({ at, text });
      continue;
    }
    if (row?.type === 'tool/result') {
      toolResults += 1;
      for (const part of row?.data?.message?.content ?? []) {
        if (typeof part?.text === 'string' && part.text.length > 0) toolParts.push(part.text);
      }
    }
  }
  return { text: [...snippets.map((item) => item.text), ...toolParts].join('\n'), snippets, toolResults };
}

/**
 * 判一条记忆：它的具体串在原文里找不找得到出处。
 *
 * @param {{memory: object, evidence: string, snippets?: Array<{at:number,text:string}>}} input
 * @returns {{verdict: string, literals: {found: string[], missing: string[]}, quotes: string[], reasons: string[]}}
 */
export function judgeMemory({ memory, evidence, snippets = [] }) {
  const literals = literalsOf(memory?.text);
  const quotes = (Array.isArray(snippets) ? snippets : [])
    .map((item) => ({ ...item, score: literals.filter((value) => item.text.includes(value)).length }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 2)
    .map((item) => item.text.slice(0, 80));

  if (String(evidence ?? '').trim().length === 0) {
    return {
      verdict: 'no-evidence',
      literals: { found: [], missing: literals },
      quotes: [],
      reasons: ['这个会话读不到原文（日志已不在，或整段都是注入/模型自己的话）'],
    };
  }
  if (literals.length === 0) {
    return {
      verdict: 'no-evidence',
      literals: { found: [], missing: [] },
      quotes: [],
      reasons: ['这条记忆里没有具体串（路径／版本号／数字／标识符），字面核不了 —— 不是它错'],
    };
  }
  const found = literals.filter((value) => evidence.includes(value));
  const missing = literals.filter((value) => !evidence.includes(value));
  const verdict = found.length === 0 ? 'no-footprint' : found.length === literals.length ? 'footprinted' : 'partial';
  const reasons = [`具体串 ${found.length}/${literals.length} 在原文里找得到`];
  if (missing.length > 0) reasons.push(`找不到的：${missing.slice(0, 5).join('、')}`);
  reasons.push('找不到不等于错：可能换了说法，也可能原文只被摘要过');
  return { verdict, literals: { found, missing }, quotes, reasons };
}

/**
 * 把宿主会话 id 归一：`session-<uuid>` 与裸 `<uuid>` 是同一件事。
 *
 * 踩过一次：正则只认自己宿主的 id 形状，漏抓另一个宿主（Qoder）的裸 id。
 */
export function normalizeSessionId(raw) {
  return String(raw ?? '').trim().replace(/^session-/, '').toLowerCase();
}

/**
 * 读一个会话的「人和工具说过的话」。
 *
 * @param {{root: string, sessionId: string}} input
 * @returns {{found: boolean, file: string|null, rows: number, evidence: string, snippets: Array<object>, toolResults: number, error: string|null}}
 */
export function readSession({ root, sessionId }) {
  const wanted = normalizeSessionId(sessionId);
  const empty = { found: false, file: null, rows: 0, evidence: '', snippets: [], toolResults: 0, error: null };
  if (wanted.length === 0) return { ...empty, error: '没有 sessionId' };
  let listing;
  try {
    listing = listSessionLogs(root);
  } catch (error) {
    return { ...empty, error: error instanceof Error ? error.message : String(error) };
  }
  const log = listing.logs.find((item) => normalizeSessionId(item.sessionId) === wanted);
  if (log === undefined) return empty;
  try {
    const decoded = decodeSessionLog(readFileSync(log.file));
    const evidence = evidenceOf(decoded.rows);
    return {
      found: true,
      file: `${basename(dirname(log.file))}/${basename(log.file)}`,
      rows: decoded.rows.length,
      evidence: evidence.text,
      snippets: evidence.snippets,
      toolResults: evidence.toolResults,
      error: null,
    };
  } catch (error) {
    return { ...empty, found: true, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 核一个会话里写下的所有记忆。
 *
 * @param {{memories: Array<object>, root: string, sessionId: string}} input
 */
export function verifySession({ memories, root, sessionId }) {
  const source = readSession({ root, sessionId });
  const targets = (Array.isArray(memories) ? memories : []).filter(
    (row) => normalizeSessionId(row?.sessionId) === normalizeSessionId(sessionId),
  );
  const rows = targets.map((row) => {
    const judged = judgeMemory({ memory: row, evidence: source.evidence, snippets: source.snippets });
    return { memoryId: row.id, kind: row.kind, text: String(row.text ?? ''), ...judged, sourceFile: source.file };
  });
  return { sessionId, source: { found: source.found, rows: source.rows, snippets: source.snippets.length, toolResults: source.toolResults, error: source.error, file: source.file }, checked: targets.length, rows };
}

/**
 * 全库核一遍（按会话分组，一个会话只读一次日志）。
 *
 * @param {{memories: Array<object>, root: string}} input
 */
export function verifyAll({ memories, root }) {
  const bySession = new Map();
  for (const row of Array.isArray(memories) ? memories : []) {
    const key = normalizeSessionId(row?.sessionId);
    if (key.length === 0) continue;
    if (!bySession.has(key)) bySession.set(key, []);
    bySession.get(key).push(row);
  }
  const sessions = [];
  const proposals = [];
  for (const [key, rows] of bySession) {
    const result = verifySession({ memories: rows, root, sessionId: key });
    sessions.push({ sessionId: key, ...result.source, checked: result.checked });
    proposals.push(...result.rows);
  }
  const counts = Object.fromEntries(VERDICTS.map((verdict) => [verdict, proposals.filter((row) => row.verdict === verdict).length]));
  return { sessions, proposals, counts, total: proposals.length };
}
