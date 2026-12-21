# yu（余）

给 **DeepSeek Harness (DSH)** 用的跨会话**记忆 + 人格**层：一边是带写路径治理与按需召回的分层记忆，另一边是由内核、原理账本、取舍账本与私人记录组成的人格闭环；另附一条**零模型进尺子**的可复算评估线，用来回答"这套东西到底记得住多少"。

> 名字是 **yu（余）**。*余* = 压缩之后剩下的那部分，也就是这套东西的核心判断：
> **成长靠压缩不靠累积，剩下的那部分才是你。**

> 仓库与包身份：仓库地址 `qyqy-1109/dsh-yu`；`package.json` 包名、插件 id、HTTP 路由与数据目录统一沿用 `dsh-memory-loom` / `~/.dsh/memory-loom/`（桌面托管 profile 不吃 scoped 包名，包名不再动，老库原样可用）。
>
> English overview: [README.en.md](README.en.md) · 架构与口径规格见 [docs/specs/](docs/specs/) · 评估报告见 [EVAL-CONCLUSION.md](EVAL-CONCLUSION.md)

![记忆海面板](docs/preview-7-memories.png)

## 现在是什么状态

- 版本 **0.84.1**；440 测试 / `verify` 65 项（无宿主结构模式 49 项）全绿。
- 引擎（写路径治理、按输入召回、证伪式成长读数）与人格层（内核 / 原理 / 取舍聚轴与内省生长 / 私人记录 / 两页 UI）在同一个包里交付。
- 评估线已跑通收口，结论见 [EVAL-CONCLUSION.md](EVAL-CONCLUSION.md)：
  **pair 覆盖 0.467 / 精度 0.875；决定级复现 0.137；漏检里 78.9% 是"网没抽出来"。**

## 安装

```bash
# 方式一：从 GitHub 直接装进桌面默认 profile
dsh plugin --profile desktop add github:qyqy-1109/dsh-yu

# 方式二：克隆到本地再装（方便改代码或跑全量 verify）
git clone https://github.com/qyqy-1109/dsh-yu.git
cd dsh-yu
dsh plugin --profile desktop add .
```

装完后**重启 DSH**（profile bundle 与 manifest 变化不在 HMR 范围）。左侧栏与「插件」同列会出现**记忆海**与**人格**两页入口；数据默认保存在 `~/.dsh/memory-loom/`。

## 暴露给模型的 8 个工具

| 工具 | 职责 | 关键纪律 |
|---|---|---|
| `memory_write` | 单条或批量（≤20 条）写记忆 / 槽位 / 约束 / 取舍 | 强制走五步治理链；支持 `supersedes` 作废旧条目与 `sources` 因果溯源 |
| `memory_search` | 关键词与时间窗（`since`/`until`）检索 | 零网络、零向量；取舍账本虽不注入但可检索作证据 |
| `memory_forget` | 软归档或硬删除指定记忆 / 状态槽位 | 非合法原因自动收敛为 `other` 并留痕；槽位软归档保留 `slotOrigin` 可无损恢复 |
| `memory_restore` | 恢复归档条目 / 槽位，或整包回滚某次摘要压缩 | 恢复后按 `restoredAt` 重新起算死重宽限期 |
| `memory_stats` | 读取各层计数、契约块预算水位与成长读数 | 与宿主注入及面板共用同一份计算函数 |
| `memory_self` | 人格账本：`read` / `add` / `merge` / `retire` / `evidence` / `dismiss` / `restore` | **内核对模型只读**；每步必填 `reason`；休眠原理可直接 `retire`，提案可 `dismiss` 搁置 |
| `memory_loop` | 跨会话未完线索：`open` / `close` / `list` | 最多 3 条共 120 字；关闭必填理由，区分"做完了"与"放弃了" |
| `memory_private` | 按日追加私人笔记 + 单槽位未了欠账 | 与主库物理隔离：不进库、不进检索、不进注入、不出指标 |

## 写路径治理：写入不靠自觉

`MemoryStore.write()` 是唯一落库入口，走完五步才写盘：

1. **查重**（`dedupeThreshold 0.72`，同 `kind`，同 actor 自动剥壳对齐）：相似度达标只累加 `hits`，不新增条目。跨 `kind` 的近重复**不合并、但写入时明说**（哪条、多像、id 是什么）——把 `constraint` 并进 `world` 等于从"必须遵守"静默降级成"可能被想起"。
2. **极性 / 编号守卫**：`isSameClaim` 判否定极性与数字编号，任一不同就不合并——「喜欢深色」被「不喜欢深色了」推翻是**改写**不是重复。
3. **`supersedes`**：显式作废旧结论，旧条目软删归档（可追溯、可恢复）。后台自动捕获遇到改口只出候选提案，绝不静默覆盖旧记忆。
4. **`relax`**：约束只解除不硬删，禁令失效也留痕。
5. **容量 / 衰减 / 归档修剪**：会忘记是设计的一部分。`kind=world/constraint` 与被 `sources`/`bornFrom` 立为证据的条目豁免常规淘汰；死重清理只看真实召回 `recallHits`（查重累加的 `hits` 不再冒充"被想起过"）。

配套规则：`kind=slot` 按 `entity × attr` 覆盖更新（不参与淘汰）；`kind=choice` **永不查重**（取舍是事件不是事实，去重会吃掉频次，而频次是性格唯一的度量）。

## 读路径与压缩

### 读路径：先问"该不该翻记忆"

`agent/pre-step` 每轮第一步注入，固定块序：
约束 → `【我是谁】` → `【还没说完】` → 槽位 → 共同经历 → 世界 → 事实（带时距/弱相关标记）→ 摘要。

- **读闸门**：先判当前输入需不需要翻记忆，不需要就不注入——无关注入真正的代价不是 token，是口吻污染。
- **同源常驻预算**：常驻契约块由 `buildContractBlocks` 唯一构造（同时喂给运行时注入与成长曲线，连原理的反例后缀字数都如实计入）。`self` 块硬顶 **600 字**（内核 ≤120 字、原理单条 ≤40 字最多 9 条），`loop` 块 ≤3 条共 **120 字**。
- **契约块尺寸与条数双闸**：约束单条 ≤120 字、合计 ≤600 字、最多 12 条；槽位值 ≤60 字、合计 ≤400 字、最多 12 条。超限**拒写、不截断**（被砍掉后半句的禁令读起来仍像完整的）；存量已超限的老库走棘轮，只许写更小的。
- **离线确定性召回**：「CJK 二元组 + ASCII 词」倒排 + IDF 加权覆盖度打分 + 小型领域别名表，**无 embedding、零运行时依赖**。

### 压缩：两代封顶、可回滚、护极性

- 原文由宿主会话日志负责，库里留摘要把要、事实留短句。
- **两代封顶 & 一键回滚**：摘要不再被压成摘要；每次压缩存成员 `id` 链，可随时还原。
- **摘要回考与极性保护**：模型写完摘要后回头考成员，只共享高频泛词的一律踢回活跃并上冷却；同簇但否定极性相反的反例不吸进摘要抹平。

## 人格层与生长闭环

| 层 | 是什么 | 谁能写 | 上限与纪律 |
|---|---|---|---|
| 内核 `self.core` | 三观与底线 | **只有人**（面板「人格」页） | ≤120 字；能改写自己三观的东西没法检验"该不该改" |
| 原理 `self.principles[]` | 从经历长出的判断法则（不是单次结论） | 模型或人 | 单条 ≤40 字、最多 9 条；挂 `proven` / `broken` 证据账 |
| 取舍账本 `kind=choice` | 一次两难里选了哪边（`choiceA`/`choiceB`/`choicePicked`） | 模型或人 | 三键必填；不注入、不查重、不淘汰 |
| 操作流水 `self.oplog` | 每一步改动与理由 | 系统记录 | 支持按流水步骤带理由逆向回退 |

### 人格生长发动机（零自动改写）

光有账本不够——如果每次取舍都碎成孤立的 `1:0`、原理写下后从不验破，人格就是静态陈列。生长闭环接通四根管子，**但系统仍一条都不代写人格**，所有产出只是提案与镜子，由模型自己调 `memory_self` 拍板：

1. **取舍双向聚轴**：`groupChoiceRows` 将显式 `choiceAxis` 按两极近义对齐，并用通用双向对立词表把无轴孤立选择归拢成偏好光谱（必须正负极同时命中，标 `inferred: true`，不回写磁盘；面板显式区分 `推断轴` 与 `归轴`）。具体人生抉择保持独立，反复出现的工程/审美两难自然浮出 `6:0` 或五五开分布。
2. **内化提案与 self→原理桥**：同侧高频偏向（默认 ≥3 次且 ≥75%）及重复踩坑的自省簇，自动生成带证据 `id` 的原理提炼提案。
3. **三档认知谦逊与休眠标记**：原理出生 `proven=0`（不拿出生出处冒充事后验证）；初遇反例报「曾看走眼 N 次」，`proven >= broken * 3` 摸清边界后摘牌，`broken >= 2 && broken > proven` 升级为「反例已超正例，待收窄或退役」；满 21 天仍零验破的标为 `dormant`（`待核验`）。
4. **按张力签名去重的【人格内省提醒】**：仅当「动摇原理集合 + 内化提案签名」发生变化时，在 `agent/pre-step` 附一行提醒，日常写普通事实绝不陪跑刷屏。

## 私人记录、欠账与还没说完

- **`memory_private`（一块没判据的地方）**：一天一个 `.md`，只追加不覆写；不进库、不检索、不注入、不出读数。一段满 6 轮的深聊切去新会话时，后台可跑一次带当前 `【我是谁】` 视角的**散场回味**——只许沉默，或写一句进 `private/`（`consumeChance: false`，不替人工销欠账）。
- **`open.json`（单槽位欠账）**：一次只许欠**一件**开了头没做完的事；写下不许改写，只能带理由关掉；**醒来要结账**——每次 `wake` 必须写一句或带理由关掉，上次没结账就拒绝再醒（早先给"免费写入额度"，实测 7 天 0 字，因为拒绝额度是免费的）。
- **`memory_loop`（我们之间还没说完的事）**：跟私人欠账相反，这是双方共享、每轮都在场的未完话头（最多 3 条共 120 字），你在人格页能开能关，模型也能调工具开关。

## 面板

两页均挂在宿主 `main` 槽内（左侧栏独立导航入口，不用宿主级浮层抽屉、不弹居中遮罩、不要返回按钮）：

- **记忆海**：三维 WebGL 星仪（支持时间轴历史回放刮擦、聚焦按边筛线、WebGL 上下文丢失自愈）+ 六层健康灯即时诊断栏 + 页内可收起悬浮侧栏 + 自适应降档与实测 FPS。
- **人格页**：与记忆海冷暖相对的宣纸画册版式（太极两半），左栏 `01–07` 章节悬停锚定，包含内核编辑、原理账本（含 `待核验` 与验破比）、取舍光谱（含 50% 中立参考线与 `推断轴`/`归轴` 徽标）、双向出处反查与单源时间轴。

## 评估线：这套东西到底记得住多少

放在 `lib/replay*.js` + `scripts/` + `labels/`，**零模型进尺子**：模型只负责把两侧文本抽成结构化决定，尺子负责确定性判等。完整实验报告见 [EVAL-CONCLUSION.md](EVAL-CONCLUSION.md)。

### 怎么复算

仓库 `labels/` 已内置定稿双侧抽取结果，克隆后无需模型端点即可直接复算第 3 步的校准数：

```bash
# 1) 扫描本地会话日志 → 配对工件（零模型，需本地有历史会话）
node scripts/replay.mjs --store ~/.dsh/memory-loom/store.json --out out/replay-pairs.jsonl

# 2) 重跑候选抽取与双侧结构化（可选，需模型端点；API key 从环境变量读取）
node scripts/extract-candidates.mjs --labeled-only --limit 59 --plan-only --out out/plan.json
node scripts/extract-candidates.mjs --labeled-only --limit 59 --out out/cand.jsonl
node scripts/extract-schema-pairs.mjs --pairs labels/assertion-set-12-2026-11-19.jsonl \
  --pairs labels/types-20-lead-2026-11-19.jsonl --out labels/schema-pairs-adopted-2026-11-23.jsonl

# 3) 尺子校准复算（零模型，直接复现 EVAL-CONCLUSION.md 全部指标）
node scripts/calibrate-compare.mjs --schema labels/schema-pairs-adopted-2026-11-23.jsonl \
  --assertion labels/assertion-set-12-2026-11-19.jsonl --gold labels/types-20-lead-2026-11-19.jsonl
node scripts/calibrate-types.mjs --types labels/types-20-lead-2026-11-19.jsonl
```

### 核心读数（`schema-v5.1`，`τ=0.3`，20 可用对 / 15 正例）

| 指标 | 值 | 含义 |
|---|---|---|
| pair 覆盖 | 0.467 | 当年写过的一条记忆，抽取网能对上 46.7% |
| pair 精度 | 0.875 | 对上的里面真有 87.5% 是同一件事 |
| 决定级复现 | 0.137 | 一条记忆常含 2–3 个决定，只复现了 13.7%（第二宿主独立复算为 0.139） |
| 网侧 `value` / `negative` | 1.00 / 1.00 | 取值与否定极性稳定可靠 |
| 网侧 `subject` / `attr` | 0.80 / 0.75（clean 0.824） | 弱链：主语与属性归类摇摆 |
| 漏检三分类 | 伪迹 15.8% / 真漏 78.9% / 空 5.3% | 词面归一最多只救伪迹那一块 |

### 三个被自己推翻的实验（留档防重踩）

1. **IDF 加权**：只整体压分不改排序（0.222 → 0.157，误配同步下降），"泛词稀释"假说不成立。
2. **prompt 索取六类命题**：源对话里非事实本就只占 9.2%，形状改不动；把 `constraint` 从 59.5% 收窄到 4.2% 才是有效改动。
3. **prompt「有几条列几条」（v6）**：单条决定数 2.26 → 2.91，但同批 14 对覆盖从 0.429 掉到 0.214——强制多产引入切分漂移，已撤回。

> **边界**：20 对 / 15 正例，置信区间宽；单语料（15 个会话）；`τ` 钉在 0.3。这是"够下机制结论"的最小规模，不是对外宣传跑分。

## 配置、数据与验证

### 常用配置项（profile `cordis.patch.yml`）

| 键 | 默认 | 说明 |
|---|---|---|
| `recallThreshold` / `dedupeThreshold` | `0.18` / `0.72` | 召回最低覆盖度 / 同 `kind` 查重合并阈值 |
| `maxActiveMemories` / `maxArchive` / `maxWorld` | `2000` / `500` / `600` | 活跃上限 / 归档上限 / `world` 独立知识池上限 |
| `constraintBlockBudget` / `selfContractBudget` / `slotBlockBudget` | `600` / `600` / `400` | 常驻契约块每轮硬预算（字），超限拒写不截断 |
| `constraintLimit` / `slotLimit` | `12` / `12` | 常驻约束与槽位条数硬顶 |
| `offStageReflection` / `offStageMinTurns` / `offStageCooldownMs` | `true` / `6` / `24h` | 深聊切会话后的后台散场回味开关、轮次门槛与冷却期 |
| `summaryProvider` / `summaryMinMembers` | 自动发现 / `6` | 后台模型归纳服务（无服务自动回落抽取式） |
| `storePath` | `''` | 为空时默认使用 `$DSH_HOME/memory-loom/store.json` |

### 数据目录

- `~/.dsh/memory-loom/store.json`：原子替换写盘；`edges` 与 `events` 单行紧凑序列化（召回高频埋点独立限额 200 条，不冲掉低频治理历史）。
- `~/.dsh/memory-loom/private/`：按日 `.md` 私人笔记与 `open.json` 单槽位欠账。
- `~/.dsh/memory-loom/client-diag.log`：前端诊断日志（超 512KB 自动按行截留末尾 256KB）。

### 验证与日常命令

```bash
npm test                                    # 422 项单元测试
npm run verify                              # 65 项结构、Schema 与真库只读体检
node scripts/verify.mjs --structural-only   # 49 项无宿主结构与口径门禁（CI 使用）
npm run growth                              # 输出当前真库成长曲线与人格内化信号读数
npm run wake                                # 检查私人欠账并执行一次带结账纪律的唤醒
```

## 不做的事

- **不做 embedding 召回**：要换向量检索只需替换 `lib/store.js` 里算分那一处，不绑外部服务。
- **不自动改写或删除旧记忆 / 人格**：链上只给 `supersedes` 或内化提案，语义拍板权留给人与显式工具调用。
- **不把私人记录做成指标**：不统计篇数、不设价值判据。
- **不用"被展示"冒充"被用上"**：查重 `hits` 与真实召回 `recallHits` 分家，价值信号看因果引用（`sources`/`bornFrom`）与显式改写（`supersedes`）。

## License

[MIT](LICENSE) © 卿云秋月 (`qyqy-1109`)
