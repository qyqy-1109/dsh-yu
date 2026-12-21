# yu (余)

Cross-session **memory + persona** layer for **DeepSeek Harness (DSH)**: governed multi-layer memory and deterministic per-turn recall on one side, and an evolving persona (human-locked core, principles ledger, choices spectrum, and isolated private notes) on the other — backed by a reproducible, zero-model-in-the-ruler evaluation suite.

> *yu* (余) means the remainder after compression — the core thesis of this project:
> **growth comes from compression rather than accumulation; what remains is who you are.**

> **Repository & package identity**: hosted at `qyqy-1109/dsh-yu`. The `package.json` name, plugin id, HTTP routes, and data directory remain `dsh-memory-loom` / `~/.dsh/memory-loom/` so Electron-managed desktop profiles load cleanly without migrating existing stores.
>
> 中文完整说明见 [README.md](README.md) · Design specs: [docs/specs/](docs/specs/) · Evaluation report: [EVAL-CONCLUSION.md](EVAL-CONCLUSION.md)

![Memory map panel](docs/preview-7-memories.png)

## Current Status

- **Version 0.90.1** — 444 unit tests and 65 `verify` checks (49 host-free structural checks in CI) passing.
- Panel UI chrome is bilingual (`zh`/`en`); stored memories stay in whatever language they were written in.

## Install

```sh
# Option 1: install directly from GitHub into the default desktop profile
dsh plugin --profile desktop add github:qyqy-1109/dsh-yu

# Option 2: clone locally first (recommended for development & running verify)
git clone https://github.com/qyqy-1109/dsh-yu.git
cd dsh-yu
dsh plugin --profile desktop add .
```

Restart DSH afterwards (profile bundle and manifest changes are outside HMR). Two entries appear in the left sidebar next to Plugins: **Memory Sea** (what happened) and **Persona** (who I am).

## Architecture Overview

| Area | How it works |
|---|---|
| Write governance | Single `MemoryStore.write()` pipeline: actor-normalized dedupe (`0.72`) → polarity & number guards → explicit `supersedes` / `relax` → capacity eviction & soft archive |
| Memory layers | `memories` (facts, episodes, world, constraints, choices) · `summaries` (2-generation capped, verifiable, reversible) · `slots` (`entity × attr` state) · `events` (audit trail) |
| Per-turn recall | Read gate first, then ordered injection: constraints → `【我是谁】` → `【还没说完】` → slots → episodes → world → facts (with age/weak flags) → summaries |
| Persona growth | Human-only `core` + evidence-backed `principles` + `choice` fork clustering (`groupChoiceRows`), internalization proposals, 3-tier epistemic humility, and deduplicated introspection nudges |
| Panel | Two full-slot `main` pages: a 3D WebGL star globe (historical time-scrubbing, focus edge filtering, instant 6-layer health diagnostics) and an editorial Persona page |

## Key Design Decisions

- **Zero runtime dependencies, no embeddings, no model call on the write path.** Tokenization uses CJK bigrams + ASCII words with IDF-weighted coverage (`lib/rank.js`) and domain aliases (`lib/aliases.js`). Summaries start extractive and may optionally be rewritten asynchronously via `ctx.llm` with polarity preservation and member back-testing.
- **Single source of truth for contract budgets.** Unconditional per-turn blocks (`constraintBlockBudget: 600`, `selfContractBudget: 600`, `slotBlockBudget: 400`, `loopBlockBudget: 120`; item caps `12` each for constraints/slots) are built exclusively by `buildContractBlocks` — shared by runtime injection and growth curves (including principle counter-evidence suffixes). Over-budget writes are rejected rather than silently truncated; legacy over-budget stores follow a shrink-only ratchet.
- **Exposure (`recallHits`) is separated from write-dedupe (`hits`).** Repeating a fact twice no longer disguises it as "recalled"; dead-weight cleanup and staleness checks inspect `recallHits` and exempt entries cited in `sources` / `bornFrom`.
- **Compact atomic persistence.** Single JSON store published via temp-file → fsync → rename, with compact single-line serialization for `edges` and `events` and a dedicated `200`-entry rolling quota for high-frequency recall telemetry.

## Tools Exposed to the Model

- `memory_write` — single or batch (≤20) governed writes with `supersedes` and causal `sources`.
- `memory_search` — keyword + `since`/`until` timeline search.
- `memory_forget` / `memory_restore` — soft archive / hard delete, single-item restore, or full summary rollback.
- `memory_stats` — layer counts, contract block budgets, and falsifiable growth metrics.
- `memory_self` — persona ledger (`read` / `add` / `merge` / `retire` / `evidence` / `dismiss` / `restore`); `core` is strictly read-only to the model and every mutation requires a `reason`.
- `memory_loop` — shared unfinished threads between user and agent (`open` / `close` / `list`, ≤3 items / 120 chars, closing requires a reason).
- `memory_private` — append-only daily `.md` notes + single-slot open debt (`open.json`), structurally isolated from `store.js`, search, injection, and metrics.

## Persona Growth Loop (Zero Auto-Rewrite)

A static ledger stalls if every `kind='choice'` stays an isolated `1:0` singleton and principles never accumulate `proven`/`broken` evidence. Version `0.80` connects the feedback loop **without ever auto-editing persona**:

1. **Bidirectional choice clustering (`groupChoiceRows`)**: aligns synonymous explicit `choiceAxis` poles and groups unlabelled trade-offs via dual-pole tension lexicons (marked `inferred: true` without mutating disk; explicitly badged `推断轴` vs `归轴` in the UI). Concrete life forks stay separate while recurring engineering/style trade-offs surface clear `6:0` vs `50/50` distributions.
2. **Internalization candidates**: consistent choice axes (≥3 picks, ≥75% directional skew) and recurring self-reflection clusters surface as principle candidates with traceable `evidenceIds`.
3. **Three-tier epistemic humility & `dormant` detection**: new principles start at `proven: 0` (birth citations are not post-hoc validation). Counter-examples append calibrated caveats until `proven >= broken * 3` clears them or `broken > proven` flags retirement; principles untouched for 21+ days are marked `dormant`.
4. **Signature-deduplicated introspection mirror**: `agent/pre-step` surfaces a one-line `【人格内省提醒】` only when the set of shaken principles or internalization candidates actually changes, leaving all `memory_self` edits to the model's explicit judgment.
5. **Persona-aware off-stage reflection**: switching away from a 6+ turn conversation triggers a quiet reflection informed by `【我是谁】`, allowed only to stay silent or append a note to `private/` without consuming `wake` debt.

## Configuration (`cordis.patch.yml`)

```yaml
- id: memory-loom
  name: dsh-memory-loom
  config:
    recallThreshold: 0.18
    dedupeThreshold: 0.72
    maxActiveMemories: 2000
    maxArchive: 500
    maxWorld: 600
    halfLifeDays: 30
    injectRecall: true
    autoCapture: true
    offStageReflection: true
    storePath: ''            # empty = $DSH_HOME/memory-loom/store.json
```

## Evaluation & Verification

`lib/replay*.js` + `scripts/` + `labels/` evaluate historical session windows against real `memory_write` ground truth. Adopted structured pairs are checked into `labels/`, so ruler calibration reproduces offline without an LLM endpoint:

```sh
npm test                                    # 422 unit tests
npm run verify                              # 65 checks against a local DSH runtime
node scripts/verify.mjs --structural-only   # 49 host-free structural checks (CI)

# Reproduce EVAL-CONCLUSION.md metrics (pairCoverage 0.467, pairPrecision 0.875, decisionCoverageMean 0.137)
node scripts/calibrate-compare.mjs --schema labels/schema-pairs-adopted-2026-11-23.jsonl \
  --assertion labels/assertion-set-12-2026-11-19.jsonl --gold labels/types-20-lead-2026-11-19.jsonl
```

Full methodology, cross-host replication (`0.137` vs `0.139`), and negative experiments are documented in [EVAL-CONCLUSION.md](EVAL-CONCLUSION.md).

## License

[MIT](LICENSE) © qyqy-1109
