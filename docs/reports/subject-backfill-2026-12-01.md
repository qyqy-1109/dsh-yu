# 补主体：候选清单（2026-12-01）

**为什么只有这一批。** 主体是写入时给的。事后从自由文本推，实测 325 条活跃记忆里只有 20%
能推出项目名，猜错会造出假冲突 —— 假主体比没主体更坏。所以这里只列**值会变**的那类
（版本号 / 提交号），其余 300+ 条不带值的不补，它们本来也没有"过期"这回事。

共 17 条待补，1 条建议跳过。

| # | 建议主体 | 值 | 记忆 |
|-|-|-|-|
| 1 | ⏭ 跳过 | version=0.30 | 版本号只是判据里的例子：过程记录判据（looksLikeProcessLog）：必须带 v0.30 / 0.30 这… |
| 2 | dsh-memory-loom | commit=5e37ed0 | 0.48.0（5e37ed0）已 push：自我叙事层 state.selfNarrativ… |
| 3 | dsh-memory-loom | commit=ea84f5a | 0.49.0（ea84f5a）已 push：面板加「成长」页签 + GET /api/gro… |
| 4 | dsh-memory-loom | commit=5ccb5eb | 0.51.0 已实现并本地提交（5ccb5eb，未 push）：新增「人格」页（与记忆海在侧… |
| 5 | dsh-memory-loom | commit=ab033e7 | 0.57.0（ab033e7）已 push：引用链（GET /api/trace，原理↔记忆… |
| 6 | dsh-memory-loom | commit=0e33c87 | 0.64.0（0e33c87）已 push：压缩空转修好。真因是离群闸两层错：拿 plan.… |
| 7 | dsh-memory-loom | commit=b074486 | 0.65.0（b074486）已 push：新增 GET /api/llm 诊断口（只读）。… |
| 8 | dsh-memory-loom | commit=1976dda | 0.65.1（1976dda）已 push：模型路由被负缓存永久毒死。诊断口看到 hasSe… |
| 9 | dsh-memory-loom | commit=78a1dbf | 0.65.2（78a1dbf）已 push：出处面板在纸色页的小黑框修好（TracePane… |
| 10 | dsh-memory-loom | commit=acf5ba2 | 0.66.0（acf5ba2）已 push：POST /api/summaries/rewr… |
| 11 | dsh-memory-loom | commit=32b7037 | 0.67.0（32b7037）已 push：摘要回考。模型写完摘要后拿它回头考成员——只共享… |
| 12 | dsh-memory-loom | version=0.69.0 | 评估线已整体搬到 dsh-memory-loom（0.69.0，已 push 到 qyqy-… |
| 13 | dsh-memory-loom | commit=88a01af | yu 0.70.0（88a01af，已 push）：注入现场 id 级埋点 ctx-ids-… |
| 14 | yu-migration-pack | commit=b1d0360 | 换电脑的迁移包已打好：D:\插件\yu-migration-pack（+ 同名 zip，5.… |
| 15 | shuttle | commit=a045120 | shuttle 仓库没有 remote，只有 main 一个 worktree（本机路径）；… |
| 16 | shuttle | commit=71e205c | shuttle 一致性表 #5 已改成双证判据：最近一次 wake 的 sessionId … |
| 17 | shuttle | commit=5059edb | shuttle 一致性表 2026-12-01 全绿：adapter-conformance… |
| 18 | dsh-memory-loom | version=0.71.0 | 契约块尺寸闸的形态（0.71.0 落地）：超限拒写、不截断（截断=静默丢，先例是 maxSe… |

## 怎么应用

```bash
node scripts/annotate-subjects.mjs docs/reports/subject-backfill-2026-12-01.json --dry-run
node scripts/annotate-subjects.mjs docs/reports/subject-backfill-2026-12-01.json --apply
```

只改 `subject` 这一个字段，不动文本、不动权重、不重置任何计数，每改一条落一个 `memory.annotate` 事件。

补完之后这些条目才会参与冲突检测（同一个主体、同一个字段、两个不同的值）。
