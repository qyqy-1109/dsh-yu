# yu（余）

给 AI 伙伴与编程 Agent 用的跨会话**记忆 + 人格**层：一边是带写路径治理与确定性 BM25F 召回的分层记忆引擎，另一边是由人类内核、原理账本、取舍光谱与物理隔离私人记录组成的人格闭环；**零运行时依赖、零 embedding、单引擎驱动双宿主**（原生 **DeepSeek Harness (DSH)** 插件 + **MCP / Antigravity IDE** 无头桥接）。

> 名字是 **yu（余）**。*余* = 压缩之后剩下的那部分，也就是这套系统的核心判断：
> **成长靠压缩不靠累积，剩下的那部分才是你。**

> 仓库与包身份：仓库地址 `qyqy-1109/dsh-yu`；`package.json` 包名、插件 id、HTTP 路由与 DSH 数据目录沿用 `dsh-memory-loom` / `~/.dsh/memory-loom/`（桌面托管 profile 不吃 scoped 包名，老库原样可用）。
>
> English: [README.en.md](README.en.md) · 规格文档：[docs/specs/](docs/specs/) · 评估报告：[EVAL-CONCLUSION.md](EVAL-CONCLUSION.md) · 更新日志：[CHANGELOG.md](CHANGELOG.md)

![记忆海面板](docs/preview-7-memories.png)

## 当前状态

- 版本 **0.90.1**；**444** 项单元测试、`verify` **65** 项（CI 无宿主结构模式 49 项）全绿。
- 引擎采用 **v0.90 范式 B**：规模无关标准 Okapi BM25F 直觉层 + O(N) 极薄 `【记忆目录】` + `companion` 常驻生活近况，彻底取代堆叠式停用词表、情绪正则与双轨魔数。
- 评估线已收口（零模型进尺子，见 [EVAL-CONCLUSION.md](EVAL-CONCLUSION.md)）：
  **pair 覆盖 0.467 / 精度 0.875；决定级复现 0.137（第二宿主 0.139）；漏检里 78.9% 是"网没抽出来"。**

## 架构一览

```text
  DSH 桌面宿主 (companion)                 Antigravity / MCP 宿主 (workspace)
  └─ lib/index.js + lib/client.js          └─ adapters/mcp-stdio.mjs + adapters/antigravity-hook.mjs
                 \                                        /
                  └──────────────► lib/store.js ◄────────┘   (单一真源 · 零外部依赖)
                                   lib/rank.js  (BM25F)
                                   lib/text.js  (CJK二元组 + 完整版本号/IP)
                                   lib/private.js (物理隔离私记)
                                        │
                  ~/.dsh/memory-loom/ ◄─┴─► ~/.gemini/memory-loom/  (双库物理隔离)
```

- **单引擎双宿主**：DSH 原生插件与无头 MCP/Hook 适配器共用 `lib/` 同一份代码，数据目录物理隔离，互不串库。
- **双宿主预设（`PROFILES`）**：陪伴场景和 IDE 工程场景目标截然不同，统一收口在两套显式预设中：

| 维度 | `companion`（DSH 陪伴默认） | `workspace`（IDE / Antigravity 默认） |
|---|---|---|
| 核心取向 | 护住关系温度、旧经历与长人格成长 | 护住项目隔离、低 Token 与干活专注度 |
| 人格预算 | 原理最多 **15** 条（单条 ≤64 字），`self` 块 **900 字** | 原理最多 **9** 条（单条 ≤40 字），`self` 块 **600 字** |
| 共同经历保护 | `episode` 永久移出淘汰池与自动压缩池 | 同左 |
| 常驻底色 | 常驻 2 条最新非工程生活近况 `【近况与余温】`（零情绪正则） | 关闭生活近况，聚焦当前工程 |
| 跨项目隔离 | 关闭（生活与多线对话自由联通） | `scopeIsolation: true`：`world` 召回与 `【记忆目录】` 按工作区硬隔离 |
| 静态块节流 | 每轮完整常驻 | 首轮满血，次轮无新写入时静态契约块退潮 |
| 查重与短 ID | 附短 ID `[#abcdef]`；IDF 近重复仅 `shadow` 观察提醒 | 附短 ID；同主语近重复 `enforce` 合并 |

## 安装与接入

### 1. DeepSeek Harness (DSH) 桌面插件

```bash
# 方式一：直接从 GitHub 安装进桌面默认 profile
dsh plugin --profile desktop add github:qyqy-1109/dsh-yu

# 方式二：克隆到本地安装（方便二次开发或跑完整 verify）
git clone https://github.com/qyqy-1109/dsh-yu.git
cd dsh-yu
dsh plugin --profile desktop add .
```

安装后**重启 DSH**（profile bundle 与 manifest 变更不在 HMR 范围）。左侧栏会出现**记忆海**与**人格**两页入口，默认数据目录为 `~/.dsh/memory-loom/`。

### 2. Antigravity / 通用 MCP 宿主（无头桥接）

无需拷贝引擎，直接以 stdio MCP + 生命周期 Hook 挂载本仓适配器：

```bash
# MCP 工具服务（自动兼容行分隔 JSON-RPC 与 Content-Length 帧头）
node adapters/mcp-stdio.mjs --store ~/.gemini/memory-loom/store.json --no-instructions

# Antigravity PreInvocation Hook（stdin 读事件 JSON，stdout 输出 injectSteps，失败自动放行）
node adapters/antigravity-hook.mjs --store ~/.gemini/memory-loom/store.json
```

也可用环境变量 `MEMORY_LOOM_DATA_DIR` / `MEMORY_LOOM_STORE` 指定独立数据目录。Hook 侧自带无锁 `(conversationId, promptHash)` 防唤醒风暴去重与跨轮短追问指代拼接。

## 读路径：BM25F 直觉层 + 【记忆目录】

每轮对话先经 `stripHostBoilerplate` 剥离宿主样板（包括 `<system-reminder>` / `<available_skills>` 等），再走读闸门，按固定顺序拼装上下文：

`约束` → `【我是谁】` → `【还没说完】` → `槽位` → `共同经历` → `BM25F 直觉命中（触景想起 / 世界 / 事实）` → `【近况与余温】（仅 companion）` → `【记忆目录】`

- **规模无关标准 Okapi BM25F（`lib/rank.js`）**：
  - 短记忆场景采用 `k1=1.2, b=0.35`，对显式 `subject` 与「标题：」首段加标题域权重；
  - `lib/text.js` 保留 3–4 段点分版本号 / IP（如 `0.84.4`、`127.0.0.1`）为整体词元，不拆成裸数字误撞；人称代词与高频虚词自动过滤跨词伪二元组；
  - 按当前库单稀有词单位 `unitIdf = ln(1 + (effN - 0.5) / 1.5)`（小库先验 `effN = max(100, N)`）无量纲归一，在 `N=1` 到 `N=5000` 保持同一刻度；
  - 自动注入直觉层仅放行高置信强命中（门槛 `0.615` + 榜首 ≥`0.72` 时的 `0.76×` 相对落差剪枝）与显式 `source` 因果边 1 跳联想；共激活边只观测不参与注入，根治跨项目串台。
- **O(N) 极薄【记忆目录】（`buildMemoryIndex`）**：
  - 纯内存生成 ≤350 字的主题抽屉地图（只展示 `≥2` 条成簇主题或显式 `subject`，兼容无 `subject` 老条目且防碎词/防 Windows 盘符截断），告诉模型库里有什么、需要细节时主动调 `memory_search`（阈值 `0.34` 高召回 + 0 命中 7 天时间线兜底）。
- **常驻生活近况取代情绪正则**：
  - `companion` 模式常驻 2 条最新非工程生活近况（自动过滤版本号、排错与 bug 单），不依赖词表正则即可自然接住日常倾诉。

## 写路径治理与数据安全

`MemoryStore.write()` 是唯一落库入口，每条写入必过五步治理链：

1. **查重**：同 `kind` 相似度达 `0.72`（同 actor 自动剥壳对齐）仅累加 `hits`，不产生重复条目；跨 `kind` 近重复绝不静默合并，而是明示冲突候选与 id。
2. **极性 / 编号守卫**：`isSameClaim` 校验否定极性与数字编号，推翻旧偏好属于改写而不是重复。
3. **显式 `supersedes` 与 `sources`**：改口须显式作废旧条目（软归档、可追溯、可恢复）；归纳自旧记忆时挂 `sources` 建立真实因果用途链。后台自动捕获遇到疑似改口只出提案，绝不静默覆盖。
4. **`relax` 与契约块硬预算**：约束只解除不硬删；常驻块由 `buildContractBlocks` 唯一构造并同时喂给注入与成长曲线，超预算**拒写不截断**（存量超限老库走只减不增棘轮）。
5. **衰减、两代压缩与数据安全**：
   - `world` / `constraint` / `episode` 与被引用的证据条目免受常规容量淘汰；死重清理只看真实召回 `recallHits`（不拿查重 `hits` 冒充）；
   - 摘要两代封顶、保留成员 `id` 链可一键整包回滚；异步模型重写后执行稀有词回考，剔除串味成员并保护反例极性；
   - **损坏库只读保护**：`open()` 遇损坏 JSON 立即锁死只读，绝不拿空状态覆写磁盘；所有写盘走临时文件 `fsync` → 原子重命名（含 Windows `EPERM/EBUSY/EACCES` 重试）、跨进程验权文件锁与稀疏紧凑序列化。

## 人格层与私人记录（零自动改写）

| 层 | 职责 | 写入权限 | 纪律 |
|---|---|---|---|
| 内核 `self.core` | 三观与底线 | **仅人类**（面板「人格」页） | ≤120 字；能改自己三观的东西没法检验"该不该改" |
| 原理 `self.principles[]` | 从经历提炼的判断法则 | 模型或人 | 必挂 `evidence`；记录 `proven` / `broken` 验破账；满 21 天零验破标 `dormant` |
| 取舍账本 `kind=choice` | 真实两难里的选择分布 | 模型或人 | `choiceA`/`choiceB`/`choicePicked` 三键必填；不注入、不查重、不淘汰 |
| 操作流水 `self.oplog` | 每步变动的完整理由 | 系统记录 | 支持按步骤逆向回退 |

- **人格生长闭环**：`groupChoiceRows` 聚合同义显式轴与通用双向张力轴（不改写磁盘）；同侧偏向达标（≥3 次且 ≥75%）或重复踩坑时输出带证据 id 的内化提案；原理带三档认知谦逊与按签名去重的 `【人格内省提醒】`——**系统永不代改人格**，所有修改必须由模型显式调 `memory_self` 拍板。
- **私人记录（`memory_private`）**：按日追加的 `.md` 笔记 + 单槽位未了欠账 `open.json`，与主库完全物理隔离（不进库、不检索、不注入、不出指标）；满 6 轮深聊切换会话时可触发一次静默**散场回味**；`wake` 支持 `gentle: true` 温柔唤醒。
- **共享未完话头（`memory_loop`）**：与私人欠账相对，是双方共享、每轮在场的未完线索（≤3 条共 120 字），关闭必填理由。

## 暴露给模型的 8 个工具

| 工具 | 职责 | 关键纪律 |
|---|---|---|
| `memory_write` | 单条或批量（≤20 条）写记忆 / 槽位 / 约束 / 取舍 | 强制走五步治理链；支持 `supersedes`、`sources`、`subject`、`scope`、`aliases`、`validUntil` |
| `memory_search` | 关键词与时间窗（`since`/`until`）检索 | 零网络、零向量；0 命中自动附 7 天时间线兜底（含 `summary` 的统一输出 schema） |
| `memory_forget` | 软归档或硬删除指定记忆 / 状态槽位 | 槽位软归档保留 `slotOrigin` 可无损还原 |
| `memory_restore` | 恢复归档条目 / 槽位，或整包回滚摘要压缩 | 恢复后按 `restoredAt` 重算死重宽限期 |
| `memory_stats` | 读取各层计数、契约块预算水位与成长读数 | 与运行时注入、面板共用同一计算源 |
| `memory_self` | 人格账本 `read` / `add` / `merge` / `retire` / `evidence` / `dismiss` / `restore` | 内核只读；每步必填 `reason`；休眠原理可直接 `retire` |
| `memory_loop` | 共享未完线索 `open` / `close` / `list` | ≤3 条共 120 字；关闭必填理由 |
| `memory_private` | 按日追加私人日记 + 单槽位未了欠账 | 物理隔离：不进库、不检索、不注入、不出指标 |

## 面板（DSH 双页 UI）

两页直接挂在宿主 `main` 槽内（左侧栏独立入口，不用浮层抽屉）：

- **记忆海**：三维 WebGL 星仪（时间轴刮擦回放、聚焦按边筛线、WebGL 上下文丢失自愈）+ 六层健康灯即时诊断（历史 `world` 占比只作温和附注，橙灯仅留给真实运行故障）+ 可收起悬浮侧栏。
- **人格页**：与记忆海冷暖相对的宣纸画册版式，含内核编辑、原理账本（验破比与休眠态）、取舍光谱（50% 中立线 + `归轴`/`推断轴` 区分）、双向出处反查与单源时间轴。

## 评估线：零模型进尺子

`lib/replay*.js` + `scripts/` + `labels/` 负责历史会话可复算评估：模型只把两侧文本抽成结构化决定，尺子负责确定性判等。仓库 `labels/` 已内置定稿抽取结果，无需 API key 即可离线复现 [EVAL-CONCLUSION.md](EVAL-CONCLUSION.md) 全部读数：

```bash
# 离线复现尺子校准读数（pair 覆盖 0.467 / 精度 0.875 / 决定级复现 0.137）
node scripts/calibrate-compare.mjs --schema labels/schema-pairs-adopted-2026-11-23.jsonl \
  --assertion labels/assertion-set-12-2026-11-19.jsonl --gold labels/types-20-lead-2026-11-19.jsonl
node scripts/calibrate-types.mjs --types labels/types-20-lead-2026-11-19.jsonl
```

详细指标、跨宿主复算（`0.137` vs `0.139`）与三个被自己推翻的负实验记录见 [EVAL-CONCLUSION.md](EVAL-CONCLUSION.md)。

## 配置、数据与常用命令

### 常用配置项（`cordis.patch.yml`）

| 键 | 默认 | 说明 |
|---|---|---|
| `profile` | `'companion'`（DSH） / `'workspace'`（桥接） | 宿主预设：`'companion'` \| `'workspace'` \| `'default'` |
| `dedupeThreshold` | `0.72` | 同 `kind` 查重合并阈值 |
| `maxActiveMemories` / `maxArchive` / `maxWorld` | `2000` / `500` / `600` | 活跃上限 / 归档上限 / `world` 知识池上限 |
| `constraintBlockBudget` / `selfContractBudget` / `slotBlockBudget` | `600` / `600`（`companion` `900`） / `400` | 常驻契约块硬预算（字），超限拒写不截断 |
| `offStageReflection` / `offStageMinTurns` / `offStageCooldownMs` | `true` / `6` / `24h` | 深聊切会话后的后台散场回味开关、轮次门槛与冷却期 |
| `summaryProvider` / `summaryMinMembers` | 自动发现 / `6` | 异步模型归纳服务（无服务自动回落抽取式） |
| `storePath` | `''` | 为空时默认使用 `$DSH_HOME/memory-loom/store.json` |

### 数据目录

- `~/.dsh/memory-loom/store.json`（或 `~/.gemini/memory-loom/store.json`）：原子替换落盘，稀疏紧凑序列化；高频召回事件独立限额 200 条。
- `private/`：按日 `.md` 私人记录与 `open.json` 单槽位欠账。
- `client-diag.log` / `hook.log`：前端与 Hook 诊断日志（自动截断防无限增长）。

### 验证与维护命令

```bash
npm test                                    # 444 项单元测试
npm run verify                              # 65 项结构、Schema 与真库只读体检
node scripts/verify.mjs --structural-only   # 49 项无宿主结构与口径门禁（CI 使用）
npm run growth                              # 输出当前库成长曲线与人格内化信号
npm run wake                                # 检查私人欠账并执行一次唤醒
```

## 不做的事

- **不绑定向量 / embedding 服务**：单文件零外部依赖即可跑满词法 BM25F + 记忆目录；未来若换语义后端只需替换算分入口。
- **不静默改写旧记忆或人格**：链上只出 `supersedes` 提示与内化提案，语义拍板权留给人与显式工具调用。
- **不把私人记录变成 KPI**：不统计篇数、不进检索、不设价值判据。
- **不用"被动曝光"冒充"真正有用"**：查重 `hits` 与真实召回 `recallHits` 分家，价值信号只认因果引用（`sources`/`bornFrom`）与显式改写（`supersedes`）。

## License

[MIT](LICENSE) © 卿云秋月 (`qyqy-1109`)
