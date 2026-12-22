# yu (余)

Cross-session **memory + persona** engine for AI companions and coding agents: a write-governed, multi-layer memory engine with deterministic Okapi BM25F recall on one side, and an evolving persona loop (human-locked core, evidence-backed principles, trade-off spectrum, and physically isolated private notes) on the other. **Zero runtime dependencies, no embeddings, single source of truth across two host archetypes** — native **DeepSeek Harness (DSH)** desktop plugin and headless **MCP / Antigravity IDE** adapters.

> *yu* (余) means the remainder after compression — the core thesis of this project:
> **growth comes from compression rather than accumulation; what remains is who you are.**

> **Repository & package identity**: hosted at `qyqy-1109/dsh-yu`. The `package.json` name, plugin id, HTTP routes, and DSH data directory remain `dsh-memory-loom` / `~/.dsh/memory-loom/` so Electron-managed desktop profiles load cleanly without migrating existing stores.
>
> 中文完整说明：[README.md](README.md) · Design specs: [docs/specs/](docs/specs/) · Evaluation report: [EVAL-CONCLUSION.md](EVAL-CONCLUSION.md) · Changelog: [CHANGELOG.md](CHANGELOG.md)

![Memory map panel](docs/preview-7-memories.png)

## Current Status

- **Version 0.90.1** — **444** unit tests and **65** `verify` checks (49 host-free structural checks in CI) passing.
- **v0.90 Paradigm B retrieval**: scale-invariant Okapi BM25F reflex layer + O(N) compact `【记忆目录】` (Memory Index ≤350 chars) + always-on non-technical life context for companions — replacing stacked heuristic patches, emotion regexes, and dual-track magic weights.
- Panel UI chrome is bilingual (`zh`/`en`); stored memories remain untouched in their original language.

## Dual-Host Presets (`PROFILES`)

One engine (`lib/`) powers both companion chat and IDE engineering workflows with physically separated stores (`~/.dsh/memory-loom/` vs `~/.gemini/memory-loom/`):

| Dimension | `companion` (DSH default) | `workspace` (IDE / Antigravity default) |
|---|---|---|
| Focus | Conversational warmth, shared episodes, long-term persona | Project isolation, low token footprint, focused coding |
| Persona budget | Up to **15** principles (≤64 chars each), **900-char** `self` block | Up to **9** principles (≤40 chars each), **600-char** `self` block |
| Episode safety | `episode` permanently excluded from eviction & auto-compaction | Same |
| Life warmth | Always-on 2 recent non-engineering life items (zero emotion regex) | Disabled |
| Scope isolation | Off (free cross-topic recall) | `scopeIsolation: true` (cwd workspace hard isolation for `world` & Memory Index) |
| Static throttling | Full contract blocks every turn | Full on turn 1; static blocks step back on follow-up turns unless store changes |
| Short IDs & dedupe | `[#abcdef]` tags; IDF near-dup `shadow` notes | `[#abcdef]` tags; same-subject IDF near-dup `enforce` |

## Install & Connect

### 1. DeepSeek Harness (DSH) Desktop Plugin

```sh
# Option 1: install directly from GitHub into the default desktop profile
dsh plugin --profile desktop add github:qyqy-1109/dsh-yu

# Option 2: clone locally first (recommended for development & running verify)
git clone https://github.com/qyqy-1109/dsh-yu.git
cd dsh-yu
dsh plugin --profile desktop add .
```

Restart DSH afterwards (profile bundle and manifest changes are outside HMR). Two full-slot entries appear in the left sidebar: **Memory Sea** and **Persona**.

### 2. Antigravity / Generic MCP Host (Headless Bridge)

```sh
# Stdio MCP server (auto-detects newline JSON-RPC & Content-Length framing)
node adapters/mcp-stdio.mjs --store ~/.gemini/memory-loom/store.json --no-instructions

# Antigravity PreInvocation hook (fail-open, lock-free repeat-wakeup dedupe, follow-up stitching)
node adapters/antigravity-hook.mjs --store ~/.gemini/memory-loom/store.json
```

Use `MEMORY_LOOM_DATA_DIR` or `MEMORY_LOOM_STORE` to point any MCP host at an isolated store directory.

## Retrieval Path (v0.90 Paradigm B)

Each turn strips host boilerplate (including `<system-reminder>` / `<available_skills>`), runs a read gate, and assembles context in a fixed order:

`constraints` → `【我是谁】` → `【还没说完】` → `slots` → `episodes` → `BM25F reflex hits` → `【近况与余温】 (companion)` → `【记忆目录】`

- **Scale-invariant Okapi BM25F (`lib/rank.js` + `lib/text.js`)**:
  - Tuned for short memories (`k1=1.2, b=0.35`) with BM25F title/subject field weighting.
  - Intact tokenization for dotted versions and IPs (`0.84.4`, `127.0.0.1`) plus CJK bigrams with function-character & pronoun edge filtering.
  - Normalized by the corpus's single-rare-term IDF unit (`effN = max(100, N)`) so scores stay calibrated from `N=1` to `N=5000`.
  - Reflex auto-injection accepts high-confidence hits (`≥0.615` + top-score drop-off pruning `0.76×` when top hit `≥0.72`) plus 1-hop explicit `source` causal edges. Co-activation edges are observed only and never inject cross-project noise.
- **O(N) Memory Index (`buildMemoryIndex`)**:
  - Pure in-memory drawer map (≤350 chars) clustering both `subject`-tagged and legacy untagged memories without singleton shards or path truncation, guiding the model to call `memory_search` (`0.34` threshold + 7-day timeline fallback) whenever it needs full details.

## Write Governance & Data Safety

`MemoryStore.write()` enforces a five-step pipeline on every mutation:

1. **Deduplication**: same-kind similarity (`0.72`, actor-stripped) increments `hits` instead of duplicating; cross-kind near-duplicates are surfaced explicitly rather than silently merged.
2. **Polarity & number guards**: `isSameClaim` distinguishes reversals (`likes X` vs `no longer likes X`) and numeric revisions from duplicates.
3. **Explicit `supersedes` & causal `sources`**: revisions soft-archive superseded rows (traceable and reversible); derived conclusions link back to source IDs.
4. **Hard contract budgets**: `buildContractBlocks` is the single source of truth for per-turn blocks (`constraints`, `self`, `slots`, `loops`); over-budget writes are rejected rather than truncated.
5. **Compaction & persistence safety**:
   - Two-generation capped summaries with member-ID rollback, polarity protection, and post-rewrite rare-term back-testing.
   - **Corrupt-store read-only lock**: failed `open()` locks the store read-only so empty state can never overwrite disk; atomic temp-file `fsync` + Windows `EPERM/EBUSY/EACCES` retry rename, token-verified cross-process file lock, and sparse compact JSON serialization.

## Persona Growth Loop & Private Notes

- **Human-only `core` + evidence-backed `principles` + `choice` spectrum + reversible `oplog`**: `groupChoiceRows` clusters explicit axes and dual-pole tensions without mutating disk; recurring skews (≥3 picks, ≥75%) surface traceable principle proposals; principles track `proven`/`broken` counts, 3-tier epistemic humility, and 21-day `dormant` status. The engine **never auto-edits persona**.
- **`memory_private` & `memory_loop`**: append-only daily `.md` notes and single-slot open debt (`open.json`, supports `gentle: true` wake) stay physically isolated from `store.js`, search, injection, and metrics; `memory_loop` tracks up to 3 shared unfinished threads (≤120 chars, close requires a reason).

## Tools Exposed to the Model (8)

- `memory_write` — single or batch (≤20) governed writes with `supersedes`, `sources`, `subject`, `scope`, `aliases`, and `validUntil`.
- `memory_search` — offline keyword + `since`/`until` search with a 7-day timeline fallback (unified schema including `summary`).
- `memory_forget` / `memory_restore` — soft archive / hard delete, lossless slot/item restore, or full summary rollback.
- `memory_stats` — layer counts, contract block budgets, and falsifiable growth readings.
- `memory_self` — persona ledger (`read` / `add` / `merge` / `retire` / `evidence` / `dismiss` / `restore`); `core` is read-only to the model.
- `memory_loop` — shared unfinished threads (`open` / `close` / `list`).
- `memory_private` — isolated daily `.md` notes + single-slot open debt.

## Evaluation & Verification

`lib/replay*.js` + `scripts/` + `labels/` evaluate real session windows offline with **zero model in the ruler** (adopted structured pairs live in `labels/`):

```sh
npm test                                    # 444 unit tests
npm run verify                              # 65 checks (runtime + structural + read-only real-store audit)
node scripts/verify.mjs --structural-only   # 49 host-free structural checks (CI)
npm run growth                              # print growth curve & internalization signals
npm run wake                                # check private debt and run wake discipline

# Reproduce EVAL-CONCLUSION.md metrics (pairCoverage 0.467, pairPrecision 0.875, decisionCoverageMean 0.137)
node scripts/calibrate-compare.mjs --schema labels/schema-pairs-adopted-2026-11-23.jsonl \
  --assertion labels/assertion-set-12-2026-11-19.jsonl --gold labels/types-20-lead-2026-11-19.jsonl
```

Full methodology, cross-host replication (`0.137` vs `0.139`), and negative experiments are documented in [EVAL-CONCLUSION.md](EVAL-CONCLUSION.md).

## License

[MIT](LICENSE) © qyqy-1109
