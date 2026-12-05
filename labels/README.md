# labels/

标注与判据是**证据**，不是产物，所以进版本控制（生成的临时 jsonl 工件留在 `out/`，已 gitignore）。中间试跑轮次已清理，这里只留支撑 `EVAL-CONCLUSION.md` 复算与现行回放尺子（`lib/replay-*.js`）的定稿集与判据。

| 文件 | 说明 |
|---|---|
| `assertion-set-12-2026-11-19.jsonl` | 12 条正例双标校准集（`EVAL-CONCLUSION.md` 复算输入之一） |
| `types-20-lead-2026-11-19.jsonl` | 20 条类型/同命题金标集（`calibrate-types.mjs` 与 `EVAL-CONCLUSION.md` 复算输入） |
| `schema-pairs-adopted-2026-11-23.jsonl` | 定稿 `schema-v5.1` 双侧结构化抽取结果（供 `calibrate-compare.mjs` 零模型复算） |
| `labeling-criterion-v1.2.md` | 命题级同一判据（主语 + 类型 + 断言，对应 `lib/replay-proposition.js`） |
| `labeling-criterion-v1.3-draft.md` | 措辞归一判据（同一决定的断言抽取，对应 `lib/replay-assertion.js`） |
| `labeling-criterion-v1.4-schema-draft.md` | 结构化决定 schema 判据（模型理解 + 尺子判等分工，对应 `lib/replay-compare.js`） |
| `attr-definitions-v1.md` | 结构化决定 12 类 `attr` 正反例边界定义（与抽取提示词同源） |

金标 = 双方独立标注 + 用户裁决分歧后的结果。模型互相同意不算金标。
