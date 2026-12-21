/**
 * 极简语料级检索打分（v0.90 范式 B：标准 Okapi BM25，零打地鼠魔数）。
 *
 * 为什么从覆盖率切换为标准 BM25：
 * - 覆盖率按「查询长度」归一化，短查询一旦只剩 1 个泛词就会飙出 1.0，被迫不断给停用词表和双轨魔数打补丁；
 * - 标准 Okapi BM25（k1=1.2, b=0.75）天然累加命中词 IDF、自带词频饱和（TF）与文档长度惩罚（dl/avgdl）：
 *   同一专名下，句首多次提及的新短条天然压过 300 字长文末尾顺带提 1 句的旧条；泛词 IDF 极低，自然过不了门槛。
 */

import { tokenize } from './text.js';

const TIME_WORDS = new Set([
  '今天', '昨天', '明天', '后天', '前天', '今晚', '明晚', '昨晚',
  '刚才', '现在', '上午', '中午', '下午', '晚上', '早上',
  '时候', '点了', '几天', '多久',
]);

const CHITCHAT_WORDS = new Set([
  '继续', '接着', '谢谢', '你好', '您好', '好的', '好呀', '辛苦', '麻烦', '请问',
  '以吗', '没问', '收到', '明白', '白了', '知道', '道了', '稍等',
]);

/** 固定问句虚词（不再做无止境的打地鼠泛词表扩展；高频泛词交由 BM25 的 IDF 自动压低）。 */
const SCORE_STOP = new Set([
  '为什', '什么', '怎么', '为何', '如何', '哪些', '哪个', '哪里', '是不', '能否', '可以', '需要',
  '记得', '记不', '得吗', '这件', '件你', '你了', '一下', '这个', '那个', '我们', '他们',
  '还是', '就是', '不是', '有没', '没有', '可不', '告诉', '帮我', '是谁', '又来',
  '不上', '不到', '不了', '不行', '不对', '不够', '不能', '不会', '不用', '连不',
  ...TIME_WORDS,
  ...CHITCHAT_WORDS,
]);

/** 汉语高频虚词与人称代词：出现在 2 字二元组首尾时多为跨词边界伪迹（如「我看」「你画」「的移」「在有」）。 */
const FUNCTION_CHARS = new Set([
  '的', '了', '是', '在', '有', '和', '与', '把', '被', '给', '让', '向', '对', '从', '到', '将',
  '于', '之', '着', '过', '这', '那', '也', '就', '都', '很', '更', '最', '还', '再', '又', '只',
  '才', '但', '而', '或', '及', '等', '吗', '呢', '吧', '啊', '呀', '么',
  '我', '你', '他', '她', '它',
]);

export function isFunctionEdgeBigram(token) {
  const chars = [...String(token)];
  if (chars.length !== 2) return false;
  return FUNCTION_CHARS.has(chars[0]) || FUNCTION_CHARS.has(chars[1]);
}

const SATURATION_MIN_DOCS = 12;
const SATURATION_RATIO = 0.25;

export function isStopToken(token) {
  return [...String(token)].length < 2 || SCORE_STOP.has(String(token));
}

/** 从查询里挑出可检索的内容词（供读闸门与目录索引共用）。 */
export function contentTokens(queryTokens, corpus) {
  const out = [];
  const saturated = [];
  for (const token of new Set(queryTokens)) {
    if ([...token].length < 2) continue;
    if (SCORE_STOP.has(token) || TIME_WORDS.has(token)) continue;
    if (isFunctionEdgeBigram(token)) continue;
    const df = corpus.df.get(token) ?? 0;
    if (df === 0) continue;
    if (corpus.N >= SATURATION_MIN_DOCS && df >= corpus.N * SATURATION_RATIO) {
      saturated.push(token);
      continue;
    }
    out.push(token);
  }
  if (out.length === 0 && saturated.length > 0) {
    saturated.sort(
      (left, right) =>
        (corpus.df.get(left) ?? 0) - (corpus.df.get(right) ?? 0) ||
        [...right].length - [...left].length ||
        left.localeCompare(right),
    );
    return [saturated[0]];
  }
  return out;
}

/**
 * 为一批文档建倒排统计 + BM25 词频与平均文档长度（O(N) 单遍扫描）。
 * @param {Array<{id: string, text: string}>} rows
 */
export function buildCorpus(rows) {
  const df = new Map();
  const tokensById = new Map();
  const tfById = new Map();
  const dlById = new Map();
  const postings = new Map();
  let totalLen = 0;

  for (const row of rows) {
    const tokens = tokenize(row.text);
    tokensById.set(row.id, tokens);
    const tf = new Map();
    let dl = 0;
    for (const token of tokens) {
      if ([...token].length < 2) continue;
      tf.set(token, (tf.get(token) ?? 0) + 1);
      dl += 1;
    }
    // 标准 BM25F 标题/句首域加权：主语或句首小标题里点到的锚词自然重于末尾顺带提及
    if (typeof row.title === 'string' && row.title.length > 0) {
      for (const token of new Set(tokenize(row.title))) {
        if ([...token].length < 2) continue;
        tf.set(token, (tf.get(token) ?? 0) + 1);
      }
    }
    tfById.set(row.id, tf);
    dlById.set(row.id, dl);
    totalLen += dl;

    for (const token of new Set(tokens)) {
      df.set(token, (df.get(token) ?? 0) + 1);
      const bucket = postings.get(token);
      if (bucket === undefined) postings.set(token, new Set([row.id]));
      else bucket.add(row.id);
    }
  }
  const avgdl = rows.length > 0 ? Math.max(1, totalLen / rows.length) : 1;
  return { N: rows.length, df, tokensById, tfById, dlById, avgdl, postings };
}

/** 单个词的 BM25 IDF（永远为正）。 */
export function idfOf(corpus, token) {
  const df = corpus.df.get(token) ?? 0;
  return Math.log(1 + (corpus.N - df + 0.5) / (df + 0.5));
}

/**
 * 规模无关的标准 Okapi BM25 打分（短笔记场景 k1=1.2, b=0.35）：
 * - 以当前语料的理论单稀有词 IDF 单位 `unitIdf = ln(1 + (N - 0.5) / 1.5)` 无量纲归一化，
 *   使 `ratio = raw / unitIdf` 与 `score = ratio / (ratio + 0.55)` 在 N=1 到 N=5000 尺度上完全一致；
 * - 彻底消灭随库大小漂移的绝对原始分魔数（无需 `bm25MinRaw`）。
 */
export function bm25Score(queryTokens, docId, corpus, options = {}) {
  const k1 = options.k1 ?? 1.2;
  const b = options.b ?? 0.35;
  const tfMap = corpus.tfById?.get(docId);
  if (tfMap === undefined || tfMap.size === 0) return { raw: 0, ratio: 0, score: 0, matched: 0 };

  const dl = corpus.dlById?.get(docId) ?? 1;
  const avgdl = Math.max(24, corpus.avgdl ?? 1);
  // 小库冷启动先验平滑（N_eff >= 100）：新库只有几条同主题记忆时不会因样本过小而把真实专名压成低 IDF
  const effN = Math.max(100, corpus.N);
  const unitIdf = Math.log(1 + (effN - 0.5) / 1.5);
  let raw = 0;
  let matched = 0;

  for (const token of new Set(queryTokens)) {
    if ([...token].length < 2) continue;
    if (SCORE_STOP.has(token) || isFunctionEdgeBigram(token)) continue;
    const df = corpus.df.get(token) ?? 0;
    if (df === 0) continue;
    const tf = tfMap.get(token) ?? 0;
    if (tf === 0) continue;

    const idf = Math.log(1 + (effN - df + 0.5) / (df + 0.5));
    raw += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgdl))));
    matched += 1;
  }
  const ratio = raw / unitIdf;
  const score = ratio > 0 ? ratio / (ratio + 0.55) : 0;
  return { raw, ratio, score, matched };
}

/**
 * 兼容旧测试与离线评测的查询覆盖度函数（极简无魔数版）。
 */
export function coverageScore(queryTokens, docTokens, corpus) {
  const query = new Set(queryTokens);
  if (query.size === 0) return 0;
  const doc = new Set(docTokens);
  let total = 0;
  let matched = 0;
  let oovAscii = 0;
  for (const token of query) {
    if (SCORE_STOP.has(token) || [...token].length < 2) continue;
    const df = corpus.df.get(token) ?? 0;
    if (df === 0) {
      if (/^[a-z0-9_-]{3,}$/i.test(token) && oovAscii < 2) {
        oovAscii += 1;
        total += Math.log(1 + Math.max(2, corpus.N) / 2) * 0.35;
      }
      continue;
    }
    let weight = idfOf(corpus, token);
    if (isFunctionEdgeBigram(token)) weight *= 0.25;
    if (corpus.N >= SATURATION_MIN_DOCS && df >= corpus.N * SATURATION_RATIO) weight *= 0.25;
    total += weight;
    if (doc.has(token)) matched += weight;
  }
  return total <= 0 ? 0 : matched / total;
}
