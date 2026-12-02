# 口径清查报告（2026-12-02）

**口径问题** = 同一个概念在不同位置用不同规则计算 / 排序 / 截断 / 展示，导致人看到的数与事实不一致。

起因是一个具体症状：用户问「为什么摘要层停在 11 月 10 多号」。查下去发现摘要层好好的（39 条，
最新一条就在前一天），是面板把列表**倒序**显示了——服务端已按 `createdAt` 倒序，客户端又
`.reverse()` 一次。这类错很难靠肉眼发现，所以做了一次全面清查。

## 方法

1. 机械扫描：`sort` / `slice` / `reverse` / `limit` 在各文件的分布（store.js 有 22 sort、
   42 slice；client.js 10 sort、14 slice）。
2. 分区并行审计：store / client / growth+health+summary / host+verify+entities 四块，
   每条要求给「文件 + 行号 + 逐字代码 + 为什么不一致 + 严重度」。
3. **逐条机器复核**：断言报上来的行号处真有那段代码（21/21 命中，无编造）。
4. 人工判断：代码存在 ≠ 口径真冲突，每条都自己读上下文确认。

## 已修（本轮）

| # | 位置 | 问题 | 严重度 |
|-|-|-|-|
| 1 | `lib/index.js` `/api/search` | 用 `searchThreshold`(0.34) 过滤，却回报 `recallThreshold`(0.18)；面板照这个数写「阈值 0.18」，0.18–0.34 之间的条目看着像"库里没有"。改为先取阈值、传进去、原样报出。 | high |
| 2 | `lib/health.js:155` 归档压力 | 分子用归档总数（含 217 条摘要原文，永不物理删除），而真删除闸只数 `archivedTrimmable`。可删才 102/500 时就会把写层灯打成 degraded + 谎报"将物理删除"。改用可删数，并在文案里点明另一半。 | high |
| 3 | `lib/store.js` 摘要文本 | `summary.js` 生成「共 N 条」时按**剔除离群前**的整簇，而存的是剔除后的 `memberCount`。同一张卡「共 12 条」与「覆盖 8 条」并排，点"查看原文"只剩 8 条。改为按真正归档数重写文本头（给模型重写的材料也用重写版）。 | high |
| 4 | `lib/client.js:3885` 摘要列表 | `.reverse()` 与服务端倒序打架 → 面板第一屏永远最旧。已去掉，并加 verify 断言。 | high |

## 待办（已确认，未修）

按"会不会让人对事实判断错"排序。

| # | 位置 | 问题 | 严重度 |
|-|-|-|-|
| 5 | `store.js:3100` | 原理 `evidence.proven` 出生时被填成"挂了几条出处"，之后 `recordPrincipleEvidence` 按"验证一次 +1"累计；面板统一渲染成「验N 破M」，一条刚写、一次没验过的原理直接显示「验3」。 | medium |
| 6 | `store.js:1466` | `hits` 对外定义是"被召回"，但查重命中、restore、restoreSummary 也各 +1。于是 `unusedCandidates`（`hits===0`）把"只是被重写/恢复过、从没被召回"的条目永久排除，`weightOf` 也当它们被想起过。 | medium |
| 7 | `store.js:3792` | 契约闸 `#contractGate` 把**全部**活跃约束算进合计并据此拒写，但真正注入的只有前 `constraintLimit`(12) 条。超 12 条时，拒写理由里报的字数来自永远不会进上下文的那几行。 | medium |
| 8 | `client.js:5222` | 「活跃」chip 拿窗口 `memories` 重数（里面已并入 slotRows，status 都是 active），头部「颗在册」用的是 `counts.active`（不含槽位）——同一个"活跃条数"两个数，差一整套槽位。 | medium |
| 9 | `client.js:5246` | kind chip 的数不过滤当前 status/文本筛选，点进去剩的行数比 chip 少，看着像条目丢了。 | medium |
| 10 | `client.js:3874`、`:3160` | 用面板窗口（最新 2000 行）判"原文还在不在库"，窗口一截断就把归档的老成员判成"已不在库"，旁边 title 还写着"不是 0 就说明指针断了"。 | medium |
| 11 | `growth.js:134/137` | 契约块字数只累加块正文，`buildRecall` 的注入体积含 `标题\n`+2；且 `total` 不含【我是谁】【还没说完】而 `chars` 含。面板「契约块 X 字 / Y 条」分子分母不是同一批块。 | medium |
| 12 | `growth.js:405` | 历史桶里 `active` 按"当时活跃"算（用 `archivedAt` 时间旅行），但 `contractCost` 内部又按"今天 active"再筛一遍 → 趋势线的契约字数系统性偏低。 | medium |
| 13 | `client.js:4598` | 取舍比例固定写「多:少」（`max:min`），正文却是「A ／ B」顺序，页脚还明说"先后由代码定序"。b 赢时比例会被读成偏 a。 | medium |
| 14 | `health.js:88` | 空态文案「到 `compactAt` 条开始归纳」——0.62.0 起 compactAt 只是兜底上限，真触发靠冷却/增量。这句话把人指向错的排查方向。 | medium |
| 15 | `store.js:1961` | `#trimArchive` 两条早退返回数字 `0`，正常路径返回数组；调用方用 `trimmed.length`（`(0).length` 是 undefined，只是碰巧不炸）。 | low |
| 16 | `store.js:1710` | `#evictWorld` 的 overflow 按全部活跃 world 算，但实际只归档 `explicit !== true` 的；explicit 一多就永远补不齐，而 `#evict` 在同样情形会发 `evict-shortfall`，这里什么都不报。 | low |
| 17 | `client.js:3392` | 历史页「全部 N 颗」与时间滑杆的上下界都取自窗口，窗口截断后"全部"比头部少一截，滑杆回不到未载入的老条目。 | low |
| 18 | `health.js:110`、`growth.js:70` | 弱相关线 `*1.3` 硬编码（store 用的是 `cfg.weakMargin`）；`contractCost` 的 `12/12/2` 与 DEFAULTS 是两份字面量，`scripts/growth.mjs` 调它时不传 cfg → 命令行与面板在非默认上限下算出两个数。 | low |

## 一条规律

已修的四条 + 待办里的大半，都长成同一个形状：**一个概念有两个来源**——
服务端算一遍、前端又算一遍；或者一个字段存了两种含义（`hits` 既是召回又是重复；
`proven` 既是出处又是验证次数）。

修法不是"改那个数"，是**定一个唯一来源**，另一处只读不重算。

## 本轮没做的

- 18 条只修了 4 条 high。剩下的每条都要单独判断 + 单独测试，一次改完风险大于收益。
- 没改 `hits` 语义（第 6 条）：动它会改权重和淘汰行为，得先量影响面，不能顺手改。
