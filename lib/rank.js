/**
 * 语料级检索打分：IDF 加权的"查询覆盖度"。
 *
 * 为什么不用原来的 Jaccard：
 * 问句里天然带「为什么 / 怎么 / 是不是」这类高频词，它们在任何文档里都有，
 * 对区分毫无帮助却会稀释分母 —— 短查询打不过长文档，最后一条都搜不到。
 *
 * 覆盖度的思路：分母只算**查询**里的词权重和，分子只算**文档命中的**那部分。
 * 高频词 IDF 接近 0，几乎不影响；「批量」「恢复」这种稀有词 IDF 高，命中就拉满。
 */

import { tokenize } from './text.js';

/**
 * 时间词：它们是「时间线查询」的信号，不是内容词。
 *
 * 「现在几点了」「今天做了什么」这类问题拿时间词去撞文本，永远都能撞上
 * （库里到处是"今天/现在"），撞上了却什么信息也没有。时间问题该走
 * `memory_search` 的 since/until 时间线，不是关键词检索。
 *
 * 实测教训：「现在几点了」的峰值覆盖率是 1.000 —— 因为"点了"命中了
 * 「面板开关的教训……用户直接判为"没动静"」里那两个字。它不是内容词，不该计分。
 */
const TIME_WORDS = new Set([
  '今天', '昨天', '明天', '后天', '前天', '今晚', '明晚', '昨晚',
  '刚才', '现在', '上午', '中午', '下午', '晚上', '早上',
  '时候', '点了', '几天', '多久',
]);

/**
 * 应答 / 寒暄词：它们不代表任何话题，撞上了说明不了"库里有相关内容"。
 *
 * 注意：`tokenize()` 对中文只产出 1 字和 2 字词元，这里只放真正可能被切出的 2 字词元，
 * 避免 3 字死词永远无法命中。
 */
const CHITCHAT_WORDS = new Set([
  '继续', '接着', '谢谢', '你好', '您好', '好的', '好呀', '辛苦', '麻烦', '请问',
  '以吗', '没问', '收到', '明白', '白了', '知道', '道了', '稍等',
]);

/**
 * 打分用的停用词（只影响检索排序，不影响查重）。
 *
 * 中文问句里的"为什么/怎么/记得吗"在语料里出现次数少 → IDF 不低 →
 * 一条恰好写了这些字样的记忆会抢走所有问句的排名。这类词必须直接不计分。
 */
const SCORE_STOP = new Set([
  '为什', '什么', '怎么', '为何', '如何', '哪些', '哪个', '哪里', '是不', '能否', '可以', '需要',
  '记得', '记不', '得吗', '这件', '件你', '你了', '一下', '这个', '那个', '我们', '他们', '时候',
  '现在', '还是', '就是', '不是', '有没', '没有', '可不', '告诉', '帮我', '请问',
  '但是', '不过', '而且', '或者', '因为', '所以', '如果', '然后', '其实', '应该', '已经',
  '这样', '那样', '直接', '系统', '限制', '感觉', '好用', '不太', '样子', '觉得', '讨论',
  '问题', '情况', '原因', '方式', '方法', '东西', '地方', '有点', '又是', '是谁', '又来',
  '出来', '过来', '起来', '进去', '回来', '开始',
  '不上', '不到', '不了', '不行', '不对', '不够', '不能', '不会', '不用', '不必', '不算', '连不', '打不', '进不', '出不',
  ...TIME_WORDS,
  ...CHITCHAT_WORDS,
]);

/** 常见泛英文词：不算高辨识度技术专名/故障码，防止单命中它们就放行噪音。 */
const COMMON_ASCII_STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'not', 'are', 'was', 'has', 'have',
  'bug', 'api', 'log', 'url', 'err', 'src', 'lib', 'app', 'json', 'test', 'fix', 'add',
  'new', 'old', 'set', 'get', 'run', 'use', 'file', 'code', 'data', 'list', 'item', 'text',
  'is', 'in', 'on', 'to', 'of', 'at', 'by', 'or', 'as', 'an', 'be', 'do', 'go', 'if', 'it',
  'my', 'no', 'so', 'up', 'us', 'we', 'ok', 'vs', 'id', 'js', 'ts', 'md', 'v1', 'v2', 'v3',
]);

/** 汉语高频虚词：出现在 2 字二元组首尾时（如「的面」「了这」）多为跨词边界伪迹，在线打分降权。 */
const FUNCTION_CHARS = new Set([
  '的', '了', '是', '在', '有', '和', '与', '把', '被', '给', '让', '向', '对', '从', '到', '将',
  '于', '之', '着', '过', '这', '那', '也', '就', '都', '很', '更', '最', '还', '再', '又', '只',
  '才', '但', '而', '或', '及', '等', '吗', '呢', '吧', '啊', '呀', '么',
]);

function isFunctionEdgeBigram(token) {
  const chars = [...String(token)];
  if (chars.length !== 2) return false;
  return FUNCTION_CHARS.has(chars[0]) || FUNCTION_CHARS.has(chars[1]);
}

/** 语料少于这个条数时不判饱和词：小库里每个词都"饱和"，一判就全清空了。 */
const SATURATION_MIN_DOCS = 12;
/** 覆盖超过这个比例的算饱和词（与 summary.js 里成簇的判据同一个量级）。 */
const SATURATION_RATIO = 0.25;

/**
 * 这个词算不算「不携带话题」的词（单字 / 问句填词 / 时间词 / 寒暄词）。
 *
 * 打分和「使用信号」都要用同一套口径：一条记忆的指纹词不能是"记忆""面板"这种
 * 全库都有的词，也不能是"什么""现在"这种不含话题的词。
 *
 * @param {string} token
 * @returns {boolean}
 */
export function isStopToken(token) {
  return [...String(token)].length < 2 || SCORE_STOP.has(String(token));
}

/**
 * 从查询里挑出「可检索的内容词」。
 *
 * 用途是**读闸门**：一条查询的内容词少于两条时，不注入世界/事实/摘要块
 * —— 那几块是"想起点什么"，而这条查询没有可想起的东西，注进去只有噪音。
 *
 * 为什么不能用覆盖率当判据（实测过，行不通）：覆盖率的分母只有查询词，
 * 短查询撞上一个二元组就是 1.0。真实库上「继续」「现在几点了」的峰值覆盖率是 1.000，
 * 比一半真相关查询还高。换成"命中的内容词个数"才分得开：12 条无关查询里 9 条不足两条。
 *
 * 排掉的四类：
 * - 单字（跨句撞车概率太高，和打分同一条规矩）；
 * - 问句填词（`SCORE_STOP`：什么/怎么/记得…）；
 * - 时间词（见 `TIME_WORDS`）；
 * - 语料里没有的词（检索也检索不到，进不了候选），以及饱和词（全库都在讲它，没有区分度）。
 *
 * @param {string[]} queryTokens 已经过别名词展开的查询词
 * @param {{N: number, df: Map<string, number>}} corpus
 * @returns {string[]}
 */
export function contentTokens(queryTokens, corpus) {
  const out = [];
  const saturated = [];
  for (const token of new Set(queryTokens)) {
    if ([...token].length < 2) continue;
    if (SCORE_STOP.has(token)) continue;
    if (TIME_WORDS.has(token)) continue;
    if (isFunctionEdgeBigram(token)) continue;
    const df = corpus.df.get(token) ?? 0;
    if (df === 0) continue;
    if (corpus.N >= SATURATION_MIN_DOCS && df >= corpus.N * SATURATION_RATIO) {
      saturated.push(token);
      continue;
    }
    out.push(token);
  }
  // 整库围绕同一项目时，核心实词（如「记忆」「面板」）可能全部超过 25% 饱和线。
  // 如果问句真带了实词、只是全撞上饱和线，保底留最稀有的一枚作指路牌（budget=1），不让读闸门误判成寒暄。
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
 * 为一批文档建倒排统计。
 * @param {Array<{id: string, text: string}>} rows
 * @returns {{N: number, df: Map<string, number>, tokensById: Map<string, string[]>}}
 */
export function buildCorpus(rows) {
  const df = new Map();
  const tokensById = new Map();
  const postings = new Map();
  for (const row of rows) {
    const tokens = tokenize(row.text);
    tokensById.set(row.id, tokens);
    for (const token of new Set(tokens)) {
      df.set(token, (df.get(token) ?? 0) + 1);
      const bucket = postings.get(token);
      if (bucket === undefined) postings.set(token, new Set([row.id]));
      else bucket.add(row.id);
    }
  }
  return { N: rows.length, df, tokensById, postings };
}

/**
 * 单个词的 IDF（BM25 常用形式，永远为正）。
 * @param {{N: number, df: Map<string, number>}} corpus
 * @param {string} token
 * @returns {number}
 */
export function idfOf(corpus, token) {
  const df = corpus.df.get(token) ?? 0;
  return Math.log(1 + (corpus.N - df + 0.5) / (df + 0.5));
}

/**
 * 查询覆盖度：文档命中的词权重 / 查询全部词权重。
 * 返回 0–1，1 表示查询里每个词都在这条记忆里出现过。
 *
 * @param {string[]} queryTokens
 * @param {string[]} docTokens
 * @param {{N: number, df: Map<string, number>}} corpus
 * @returns {number}
 */
export function countMatchedContentTokens(queryTokens, docTokens, corpus) {
  const query = new Set(queryTokens);
  const doc = new Set(docTokens);
  const exactDfCap = Math.max(15, Math.floor(corpus.N * 0.06));
  const rareCjkDfCap = Math.max(3, Math.floor(corpus.N * 0.015));
  let matchedCount = 0;
  let hasRareExact = false;
  let queryHasExactId = false;
  let matchedExactId = false;
  let maxMatchedDf = 0;
  const matchedExactTokens = [];
  for (const token of query) {
    if ([...token].length < 2) continue;
    if (SCORE_STOP.has(token) || TIME_WORDS.has(token)) continue;
    if (isFunctionEdgeBigram(token)) continue;
    const df = corpus.df.get(token) ?? 0;
    if (df === 0) continue;
    const isAsciiShape = /^[a-z0-9_.-]{2,}$/i.test(token) && !COMMON_ASCII_STOP.has(token.toLowerCase());
    if (corpus.N >= SATURATION_MIN_DOCS && df >= corpus.N * SATURATION_RATIO && !(isAsciiShape && df <= 6)) continue;
    const isAsciiId = isAsciiShape && df <= exactDfCap;
    if (isAsciiId) queryHasExactId = true;
    if (!doc.has(token)) continue;
    matchedCount += 1;
    if (df > maxMatchedDf) maxMatchedDf = df;
    if (isAsciiId) {
      hasRareExact = true;
      matchedExactId = true;
      matchedExactTokens.push(token.toLowerCase());
    } else if (df <= rareCjkDfCap) {
      hasRareExact = true;
    }
  }
  return { matchedCount, hasRareExact, queryHasExactId, matchedExactId, matchedExactTokens, maxMatchedDf };
}

export function coverageScore(queryTokens, docTokens, corpus, options = {}) {
  const query = new Set(queryTokens);
  if (query.size === 0) return 0;
  const doc = new Set(docTokens);
  const dampingMode = options?.dampingMode ?? 'ascii';
  let total = 0;
  let matched = 0;
  let oovAscii = 0;
  let oovCjk = 0;
  const defaultOovWeight = Math.log(1 + Math.max(2, corpus.N) / 2);
  for (const token of query) {
    if (SCORE_STOP.has(token)) continue;
    // 单字词一律不计：中文单字跨句撞车的概率太高（"量子色动力学"里的"学"
    // 能撞上"学吉他"），一个偶然的单字就能把无关查询顶到 1.0。
    if ([...token].length < 2) continue;
    const df = corpus.df.get(token) ?? 0;
    if (df === 0) {
      // 未登录的 ASCII 标识符（长度 ≥3，如新项目名）是整词切分而非跨词碎片：
      // 最多计 2 个做温和分母阻尼，防止分母塌缩到只剩跨项目高频中文词（如「插件/方案」）。
      if (/^[a-z0-9_-]{3,}$/i.test(token) && oovAscii < 2) {
        oovAscii += 1;
        total += defaultOovWeight * 0.35;
      } else if (dampingMode === 'strict' && !isFunctionEdgeBigram(token) && oovCjk < 4) {
        // 百科轨（world）启用温和中文 OOV 阻尼：防止长问句 18/20 词蒸发导致单撞中 1 个词就飙 0.80 虚高分；
        // 陪伴轨保持 ascii 模式，不误伤日常口语与新梗。
        oovCjk += 1;
        total += defaultOovWeight * 0.4;
      }
      continue;
    }
    const rawWeight = idfOf(corpus, token);
    const isAsciiExactSmall = /^[a-z0-9_.-]{2,}$/i.test(token) && !COMMON_ASCII_STOP.has(token.toLowerCase()) && df <= 6;
    const isSaturated = corpus.N >= SATURATION_MIN_DOCS && df >= corpus.N * SATURATION_RATIO && !isAsciiExactSmall;
    let weight = rawWeight;
    if (isFunctionEdgeBigram(token)) weight *= 0.25;
    if (isSaturated) weight *= 0.25;
    total += weight;
    if (doc.has(token)) matched += weight;
  }
  if (total <= 0) return 0;
  return matched / total;
}
