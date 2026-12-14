import { tokenize } from './text.js';

/**
 * 领域别名表：中文提问 ↔ 代码里的英文标识。
 *
 * 检索是字面的，而记忆里写的是 `memory_search`、`restore`、`config` 这类英文标识，
 * 用户问的却是「搜索」「恢复」「参数」——不打通这层，问句再好也搜不到。
 *
 * 只做**查询侧扩展**：文档侧不动，避免影响查重语义。
 */
const ALIASES = {
  搜索: ['search'],
  检索: ['search'],
  查询: ['search'],
  恢复: ['restore', 'recover'],
  撤销: ['restore', 'undo'],
  归档: ['archive', 'archived'],
  摘要: ['summary', 'summarize'],
  归纳: ['summary', 'summarize'],
  参数: ['config', 'tunable'],
  配置: ['config'],
  冷却: ['cooldown'],
  模型: ['model', 'llm'],
  记忆: ['memory'],
  帧率: ['fps'],
  面板: ['panel'],
  入口: ['entry'],
  窗口: ['window'],
  时间: ['since', 'until'],
  查重: ['dedupe', 'duplicate'],
  容量: ['capacity'],
  槽位: ['slot'],
  约束: ['constraint'],
  经历: ['episode'],
  权重: ['weight'],
  批量: ['batch', 'entries'],
  流式: ['stream'],
  超时: ['timeout'],
  备份: ['backup'],
  压缩: ['compact'],
};

/**
 * 双向对称展开表：既能从「帧率」找到 `fps`，也能在问「fps 掉帧」时接上中文记忆里的「帧率」。
 * 依然只作用于查询侧，文档侧分词与 0.72 查重尺子一个字不动。
 */
const BIDIRECTIONAL_ALIASES = (() => {
  const map = new Map();
  const link = (from, to) => {
    const bucket = map.get(from) ?? new Set();
    bucket.add(to);
    map.set(from, bucket);
  };
  for (const [zh, list] of Object.entries(ALIASES)) {
    for (const en of list) {
      link(zh, en);
      link(en, zh);
    }
  }
  return map;
})();

/**
 * 给查询词补上领域别名与双人共享黑话/默契词（只补语料里真实存在的，避免污染分母）。
 *
 * @param {string[]} queryTokens
 * @param {{df: Map<string, number>}} corpus
 * @param {Array<{term: string, aliases?: string[]}>} [sharedTerms]
 * @returns {string[]}
 */
export function expandQueryTokens(queryTokens, corpus, sharedTerms = []) {
  const out = new Set(queryTokens);
  for (const token of queryTokens) {
    const aliases = BIDIRECTIONAL_ALIASES.get(token);
    if (aliases === undefined) continue;
    for (const alias of aliases) {
      if ((corpus.df.get(alias) ?? 0) > 0) out.add(alias);
    }
  }

  // 双人共享黑话 / 专属简称（Shared Common Ground）：双向按词元集合互通，只展开语料里真实存在的词元
  if (Array.isArray(sharedTerms) && sharedTerms.length > 0) {
    const qSet = new Set(queryTokens);
    for (const entry of sharedTerms) {
      if (entry === null || typeof entry !== 'object') continue;
      const phrases = [entry.term, ...(Array.isArray(entry.aliases) ? entry.aliases : [])]
        .map((item) => String(item ?? '').trim())
        .filter((item) => item.length > 0);
      if (phrases.length < 2) continue;
      const phraseTokenSets = phrases.map((phrase) => tokenize(phrase).filter((tok) => [...tok].length >= 2));
      const matched = phraseTokenSets.some((toks) => toks.length > 0 && toks.every((tok) => qSet.has(tok)));
      if (!matched) continue;
      for (const toks of phraseTokenSets) {
        for (const tok of toks) {
          if ((corpus.df.get(tok) ?? 0) > 0) out.add(tok);
        }
      }
    }
  }

  return [...out];
}
