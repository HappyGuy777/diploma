# Evaluation plan

> How the research question is answered. Results must come from the student's own runs; never estimate or invent numbers.
> Strategies: `docs/memory-strategies.md`. Terms: `docs/glossary.md`.

## 1. What is measured

Research question (see root `README.md`): which memory strategy best preserves facts, including facts that change, when the model is switched mid-conversation under a fixed token budget, and at what cost.

Working hypotheses (to be tested, not claimed):

- **H1.** Under tight budgets, retrieval strategies (S3-S5) recall more early facts than last-N (S1).
- **H2.** For updated facts, graph strategies (S4, S5) give the current value more often than vector retrieval (S3).
- **H3.** VEGM (S5) recovers facts that EGM (S4) misses because of extraction errors.
- **H4.** Retrieval and graph strategies use fewer prompt tokens per answer but add maintenance cost; total cost per conversation may be higher or lower depending on conversation length.
- **H5.** The model switch itself causes measurable loss only for strategies that store model-written memory (summaries, extracted events), not for raw-message strategies.
- **H6.** In multi-speaker conversations, entity links (`said_by`, `about`) in S4/S5 answer "who said / what about X" questions correctly more often than S3. (Added 2026-12-13 with the event-entity graph; tested only if multi-speaker scenarios are built.)

## 2. Scenarios

- Synthetic conversations of different lengths (for example 30 / 80 / 150 messages).
- Planted facts at known positions: early, middle, late.
- Fact types: static facts (name, number, date), preferences, decisions, **updated facts** ("changed my mind"), facts spread across two messages, distractors (similar but irrelevant).
- Some scenarios with several topics (for EGM/VEGM topic links) and pauses (for session boundaries).
- Some **multi-speaker** scenarios (two or more simulated users, several projects) with questions such as "what did X say about project Y?" (for H6). The ledger records who stated each fact and which entity it is about.
- Languages: English first; Armenian scenarios if time allows (also used for the token-overhead study).
- Every scenario has a **ground-truth ledger**: fact id, planted message, current value, superseded values.
- Scenarios are saved as files and versioned; a separate **dev set** is used for tuning (k, hops, gap), the **test set** only for final runs.

## 3. Conditions

For each scenario:

| Factor | Levels |
|---|---|
| Strategy | S0, S1, S2, S3, S4, S5 |
| Model switch | none / switch at a fixed point (e.g. 2/3 of the conversation) |
| Token budget for memory | 2-3 levels, e.g. 1k / 2k / 4k (fixed, smaller than any model's window) |
| Model pair | 1-3 pairs (A→B), always cheap or local for bulk runs |

The **switch / no switch** factor at the same budget separates switch loss from truncation loss (2x2 design for every strategy).

The fixed memory budget is essential: if the whole history fits, every strategy trivially scores ~100% and nothing is learned.

## 4. Procedure

1. Simulated user (model X) turns the scenario script into natural messages containing the planted facts.
2. The harness feeds the messages to the orchestrator with strategy S and model A (no Mattermost; same code path as the bot).
3. At the switch point the active model becomes B (or stays A in the no-switch condition).
4. Quiz questions about the ledger facts are asked at the end.
5. A judge (model Z, different from X, A, B) compares each answer with the ledger: correct current / stale / wrong / no answer.
6. A random sample of judge decisions is checked by hand; agreement is reported.

Reproducibility: temperature 0, seed where supported, fixed model versions recorded, saved scenarios, saved raw outputs, config snapshot per run.

## 5. Metrics

| Metric | Definition |
|---|---|
| Fact recall | Correct answers / questions |
| Current-fact accuracy | For updated facts: newest value / questions |
| Stale-fact rate | For updated facts: old value / questions |
| Wrong / hallucination rate | Answers contradicting the ledger and not a stale value |
| Prompt tokens per answer | From provider usage |
| Maintenance tokens | Extraction, embedding, summarising (runs with kind = `index`) |
| Cost | Tokens × prices from config, per answer and per conversation |
| Latency | Per answer; indexing time reported separately |
| Extraction precision / recall (S4, S5) | Correct extracted events / all extracted; ledger facts extracted / all ledger facts |
| Entity error rate (S4, S5) | Entities wrongly split or merged / all entities in the ledger |
| Token estimate error | Heuristic estimate vs provider usage (calibration, Armenian study) |

## 6. Results format and analysis command

The harness writes one JSON object per quiz question into a `.jsonl` file (JSON Lines). Fields (checked by `bot/src/analysis/evalAnalysis.ts`):

| Field | Meaning |
|---|---|
| `scenarioId`, `repetition` | Which scenario, which repeated run |
| `strategy` | `none`, `last-n`, `summary`, `vector`, `egm`, `vegm` |
| `switchCondition`, `modelBefore`, `modelAfter` | `none` or `switch`, and the models |
| `budgetTokens` | Fixed memory budget |
| `factId`, `factType`, `factPosition` | Ledger fact; `updated` marks changed facts; `early` / `middle` / `late` |
| `verdict` | `correct`, `stale`, `wrong`, `no_answer` (judge, spot-checked) |
| `promptTokens`, `maintenanceTokens`, `costUsd`, `latencyMs` | Measurements for this question |

Analysis: `npm run analyze:eval -- --results results.jsonl [--baseline last-n]` writes `report.md` and CSV files with: recall by strategy (with 95% Wilson intervals, current-fact accuracy, stale rate), switch loss, recall by fact position, and a paired comparison with the baseline (only runs under identical conditions are paired; 95% cluster-bootstrap interval over scenarios). Live-bot data (`npm run analyze`) adds token-estimate calibration and behaviour around real model switches.

## 7. Statistics

- Repeat each condition several times (different simulated phrasings) and report mean with confidence intervals. Repetitions of one scenario are correlated, so intervals resample whole scenarios (cluster bootstrap); more scenarios matter more than more repetitions.
- Compare strategies on the same scenarios (paired comparison).
- Report negative and null results honestly; say "measurably reduces information loss", never "no loss".

## 8. Cost control

- Bulk runs with cheap or local models only; a stronger model only for a small final round.
- Hard spending cap in config; the harness stops when it is reached.
- Estimate the cost of a full run on 2-3 scenarios before launching everything.

## 9. Human pilot

About 15-20 participants (including test accounts) of a made-up organization, with consent and a short privacy notice (what is stored, where it is sent). Purpose: usability and qualitative feedback, not the main numbers. Short questionnaire after use.

## 10. Thesis mapping

- Chapter 2: strategy design, harness design, metrics.
- Chapter 3 (techno-economic part): measured token costs and maintenance costs; cost of running the system; local vs hosted models (energy and data-control aspects can support the environmental section).
- Appendices: scenario examples, configuration, raw result tables.
