# Portable Conversation Memory for Multi-Model AI in Team Chat (working title)

> Diploma project. This file is the main source of context for the project.
> **AI assistants: read this file completely, then `docs/HANDOFF.md` (conversation context), before helping.**
> Keep it up to date. If a decision changes, change it here and in `docs/decisions.md`.
>
> **Last updated:** 2026-12-12 (bot v1.1.0) · **Current milestone:** M1-M3 code in the repository, live test pending; next M4a · **Deadline:** spring 2027 (exact date TBD)

## Documentation map

| File | Contents |
|---|---|
| `README.md` (this file) | Idea, research question, scope, status, rules |
| `CHANGELOG.md` | Every change, newest first |
| `docs/setup-guide.md` | Install, provider keys, run, troubleshooting (for users and installers) |
| `docs/developer-guide.md` | What each code file does, conventions, how to add models/commands/tables (for developers) |
| `docs/security.md` | Threat model, data privacy, known gaps, security checklist after every change |
| `docs/glossary.md` | Definitions of all terms (LLM, token, embedding, EGM, VEGM, ...) |
| `docs/architecture.md` | Layers, components, pipelines, data model, code layout |
| `docs/architecture.mermaid` | Architecture diagram source |
| `docs/memory-strategies.md` | The five memory strategies (S1-S5), including EGM and VEGM |
| `docs/evaluation.md` | Experiment design, metrics, hypotheses |
| `docs/related-work.md` | Draft list of related work (to verify before citing) |
| `docs/decisions.md` | Decision log |
| `docs/future-work.md` | Enterprise team product direction (outside the diploma scope) |
| `docs/ai-usage-log.md` | Where AI assistance was used |
| `CLAUDE.md` | Working rules for AI assistants (read automatically by Claude Code) |
| `docs/HANDOFF.md` | Conversation context for a new assistant session (private) |
| `docs/5339133911235239419.jpg` | University requirements for the bachelor thesis (Armenian) |
| `docs/thesis/outline-hy.md` | Proposed thesis structure (Armenian draft, to be agreed with the supervisor) |
| `docs/thesis/project-overview-hy.md` | Armenian summary of this README: original idea (pitch), what changed and why, current state (for the supervisor) |
| `docs/thesis/supervisor-2026-12-16-hy.md` | Summary for the supervisor meeting on 2026-12-16 (Armenian) |

## 1. General idea

People use several AI chatbots (GPT-like, Claude, local models) because each has different strengths and costs. Switching between them loses context: at best you copy a summary by hand, which is slow and drops details. Users also have little visibility into token use, cost, and where their data is stored.

This project is a **bot service connected to a self-hosted Mattermost** that sits between users and AI models and provides:

- **Model-independent conversation memory.** History is stored in a neutral format, so the model can be switched mid-conversation with minimal information loss.
- **Comparable memory strategies**, from simple baselines to an **event graph memory** proposed in this project: last-N, rolling summary, vector retrieval, EGM (Event Graph Memory) and VEGM (Vector Event Graph Memory). See `docs/memory-strategies.md`.
- **Token and cost tracking** per user or team, with budget limits and notifications. It is also the measuring instrument of the research.
- **Data control:** self-hosted, with a local-model option.

It is **not** a new chat application (Mattermost is the user interface) and **not** a document-search (file RAG) system; retrieval is over the conversation itself.

The original idea was **accepted** by the supervisor (pitch in `docs/diploma_pitch_hy.docx`). The research focus was refined on 2026-10-17 (event-graph strategies); tell the supervisor about the refinement.

### Research question

> Which memory strategy - last-N, rolling summary, vector retrieval, event graph memory (EGM) or vector event graph memory (VEGM) - best preserves facts, including facts that change during the conversation, when the language model is switched mid-conversation under a fixed token budget, and what does each strategy cost in tokens, money and latency?

Working hypotheses are listed in `docs/evaluation.md`. Be careful with wording: say "measurably reduces information loss", never "no loss".

### Contribution (planned)

1. A platform- and provider-independent memory core with five interchangeable strategies.
2. **EGM / VEGM**: an event-entity graph memory over the conversation (events linked to the people and projects they are about, typed links such as `supersedes`, validity intervals, provenance to source messages), plus a variant with raw session nodes. It is a lightweight, event-centred member of the temporal graph-memory family (closest related system: Zep / Graphiti, see `docs/related-work.md`); the contribution is the controlled comparison, not graph memory as such.
3. A reproducible evaluation harness (planted facts, model switch, fixed budgets, ablation vectors / graph / both) and measured results.

## 2. Positioning and related work

### Product value (beyond the diploma)

Model-independent memory, cost transparency and limits, independence from a single provider, data control (self-hosted and local models), AI inside team chat. Similar tools exist; the differentiator is **measured memory portability across models, with event-graph memory, and cost control inside team chat**. The enterprise direction is described in `docs/future-work.md`.

### Mattermost Agents plugin (the obvious comparison)

What it already does (from its docs and README, checked October 2026): multi-provider LLM integration including OpenAI-compatible endpoints such as Ollama, thread and channel summaries, semantic search, MCP tools, token usage logging. Some capabilities depend on the license tier.

Not found in the docs checked (verify again before the defense): portable memory across model switches, selectable memory strategies, event-graph memory, measured information loss, per-user budgets.

Suggested answer if the committee asks: the Agents plugin is a general-purpose assistant for enterprise workspaces; this project is a research prototype about preserving context when switching models, with a measured comparison of memory strategies including an event-graph memory. Mattermost is only the interface and the core is platform-independent. The claim is **not** that it replaces Agents; the contribution is the memory layer and its evaluation.

If asked "why not extend the Agents plugin?": it is written in Go and lives inside Mattermost; the core here is separate and reusable; research needs a controllable harness where strategies can be swapped and benchmarks run automatically.

Do not say: "mine is better", "nothing similar exists", "mine has more features". Draft related work: `docs/related-work.md`.

## 3. Scope

### MVP (must have)

1. Bot in Mattermost working with **3 cheap OpenAI-compatible models** plus **1 local model** (Ollama). Claude adapter optional.
2. Provider-neutral conversation storage and **model switching** (`!model`).
3. **Token and cost tracking** (answers and memory maintenance), budget limits, notifications through Mattermost.
4. **Memory strategies:** baselines S0 (none) and S1 (last-N), plus S3 (vector retrieval), S4 (EGM) and S5 (VEGM). S2 (summary) if time allows.
5. **Evaluation harness** with simulated users, ground-truth ledger, model switch, fixed budgets; plus a **small human pilot** for usability.

### Stretch goals (only after M5 produces first real results)

1. Stronger evaluation: more scenarios, repeated runs with confidence intervals, several switch points.
2. S2 rolling summary (if not done in M4); extraction timing comparison (per message vs per session).
3. Armenian token-overhead study (measure before claiming).
4. `!memory` and `!forget` commands (view, pin, delete memory). **State 2026-12-13:** a read-only `!memory` preview exists (what the chat's strategy sends next; `!memory <question>` and `-a` for S3 with similarity scores); viewing derived memory (events), pinning and `!forget` are still open.
5. Second platform adapter (Telegram).
6. Docker Compose one-command setup and CI.

Rule: before starting any extra, ask "does it strengthen the research question or the demo?". If not, move it to `docs/future-work.md`.

### Out of scope (future work)

File/document RAG, channel-wide indexing with permissions, agents and tools, enterprise deployment, public release, university SSO. See `docs/future-work.md`.

## 4. Architecture (summary)

```
EXTERNAL     Mattermost (chat UI)                         AI models (hosted + Ollama)
               │                                              ▲
OUR SERVICE  Platform adapter ─► ORCHESTRATOR ─► Provider adapters
             + commands             ├─ Model router          (switching)
                                    ├─ Memory strategies ◄── RESEARCH (S1-S5)
                                    ├─ Memory indexer        (sessions, embeddings, event graph)
                                    ├─ Context builder       (token budget, packing)
                                    └─ Usage & cost tracker  (measurement)
DATA         SQLite: messages · conversations · runs · sessions · events · edges · embeddings
SEPARATE     Evaluation harness → drives the orchestrator directly
```

Full description with pipelines, data model and code layout: `docs/architecture.md`. Diagram: `docs/architecture.mermaid`.

### Components and status

| Component | Status |
|---|---|
| Mattermost adapter (REST + WebSocket) | Done |
| Orchestrator + per-conversation queue | Done |
| Text commands | `!commands`, `!new`, `!deletemode`, `!settings`, `!temperature`, `!model`, `!strategy`, `!usage`, `!tokens`, `!requests`, `!money`, `!start` (bot version) done; `!memory` read-only preview done (pin/forget later); `!forget` later |
| Conversation store, settings store (SQLite, migrations) | Done |
| Model registry and switching (`models.json` + keys in `.env`, `!model`) | Done; switches recorded as events for research |
| Context builder (S1 last-N within a token budget) | Done |
| Token counter | Placeholder heuristic, to be calibrated against recorded usage |
| Provider adapter (OpenAI-compatible) with temperature, max tokens, seed | Done, wired |
| Runs table, daily quotas and limits (requests, tokens, USD), warnings | Done |
| Research analysis (`npm run analyze`, `npm run analyze:eval`) | Done (live data and the evaluation-results format) |
| CI and security checks (GitHub Actions, gitleaks, npm audit, Dependabot) | Done; see `docs/security.md` |
| Memory indexer, strategies S2-S5 | Not started |
| Evaluation harness | Not started |

**Tests:** 104 passing (unit, security, analysis, command-line and an end-to-end test with fake Mattermost and a fake provider), typecheck clean, line coverage about 86% (run in the WSL repository on 2026-12-08). Not yet tested against real providers.

## 5. Tech stack and development environment

- **Language:** TypeScript on Node.js (v22.x), strict options (including `exactOptionalPropertyTypes`). Avoid adding Python or Go without a strong reason.
- **Chat platform:** Mattermost self-hosted in Docker; the bot is a **separate service** with a bot account, not a plugin.
- **Storage:** SQLite via `node:sqlite` (experimental) behind interfaces; fallback `better-sqlite3`. Vectors stored in SQLite; similarity computed in TypeScript at diploma scale.
- **Models:** OpenAI-compatible HTTP endpoints via plain `fetch`, configured in `bot/models.json`. Start with free tiers: Groq (gpt-oss-20b, qwen3.8-27b) and OpenRouter (gemma-4-31b free); Gemini and Ollama prepared but disabled. Local embedding model to be chosen; optional Claude adapter.
- **Tests:** Node's built-in test runner via `tsx --test`; fake local HTTP server for providers.
- **Developer machine:** Windows + WSL2 (Ubuntu), Docker Desktop, VS Code connected to WSL. Keep the project inside the WSL filesystem.

## 6. Repository layout

```
diploma/
├─ README.md                  # this file
├─ .gitignore                 # .env, node_modules, dist, data
├─ docs/                      # see the documentation map above
├─ CHANGELOG.md
├─ .github/                   # CI workflow and Dependabot
└─ bot/
   ├─ package.json            # scripts: dev, test, typecheck
   ├─ tsconfig.json
   ├─ models.json             # models, providers, budgets, prices, quotas, limits, system prompt (no secrets)
   ├─ .env.example
   ├─ src/
   │  ├─ index.ts             # wiring only
   │  ├─ config.ts            # .env values
   │  ├─ modelsConfig.ts      # loads and validates models.json
   │  ├─ adapters/mattermost/client.ts
   │  └─ core/
   │     ├─ orchestrator/     # orchestrator.ts, commandHandlers.ts, commands.ts, deps.ts, queue.ts
   │     ├─ conversation/     # types.ts, store.ts, sqliteStore.ts, settings.ts, events.ts
   │     ├─ models/           # registry.ts
   │     ├─ context/          # tokenCounter.ts, builder.ts
   │     ├─ providers/        # types.ts, openaiCompatible.ts
   │     ├─ usage/            # runs.ts, limits.ts, report.ts
   │     ├─ memory/           # strategies (S0-S3), shared packer, registry
   │     ├─ embeddings/       # embedder, indexer, vector store
   │     ├─ sessions/         # session builder (for S5)
   │     ├─ summaries/        # running summary store and writer (S2)
   │     └─ storage/          # sqlite.ts (database + migrations)
   │  ├─ analysis/            # research reports (analyzeRuns, analyzeEval, statistics)
   │  └─ tools/               # checkDocs, checkSecrets
   └─ tests/                  # 18 test files, 227 tests
```

What each file does: `docs/developer-guide.md`. Planned additions (`memory/`, `eval/`): `docs/architecture.md` section 8.

## 7. Milestones and status

| # | Milestone | Status |
|---|---|---|
| M0 | Setup: Mattermost in Docker, bot account, echo bot | **Done** |
| M1 | First model: neutral store, OpenAI-compatible adapter, bot answers with a real model | **Done, tested live with Groq (2026-12-12).** Orchestrator, queue, runs, settings, `!settings`/`!temperature` (45 tests). Needs provider keys and a real test in Mattermost |
| M2 | Multiple models (3 hosted + local), `!model` switching | **Code done.** `!model` with switch events; 3 hosted models configured; Ollama entry prepared (disabled). Needs a live test |
| M3 | Cost: token and cost tracking, budgets, notifications | **Code done.** Daily request/token quotas per model, token/USD limits per chat, warnings, `!usage` `!tokens` `!requests` `!money` |
| M4a | Embeddings + S3 vector retrieval; session builder | **Started 2026-12-13:** message authors stored (migration 5); `MemoryStrategy` interface + shared packer, S1 moved behind it; `!strategy` with S0 and S1 (migration 6), **tested live 2026-12-13** (S0 forgets outside the window, S1 recalls). Ollama embedder (bge-m3) and background indexing of messages (migration 7), **tested live**. **S3 vector retrieval** (v1.5.0, top 8, `!memory -a <question>` shows scores; tested live). **Session builder** (v1.6.0, migration 8: gap 30 min, cap 2000 tokens). **M4a done in code.** **S2 rolling summary** (v1.7.0, migration 9; also as an add-on with `!summary on`; moved forward from M4c; not yet tested live). Next: M4b (event and entity extraction, S4) |
| M4b | Event and entity extraction + S4 EGM (event-entity graph, design in `docs/memory-strategies.md` §5) | Not started |
| M4c | S5 VEGM + packing rules | Not started (S2 summary done early, v1.7.0) |
| M5 | Evaluation harness, experiments, human pilot | Not started |
| M6 | Feature freeze, thesis writing, demo rehearsal | Not started |

**What works now (in tests):** the bot answers direct messages with the active model (default `groq-gpt-oss-20b`), sends the newest history that fits the budget, stores replies, records tokens/cost/latency for every call, explains errors (rate limit, bad key, timeout) in plain words; `!help`/`!start` (with bot version), `!memory` (preview of what is sent), `!new`, `!settings`, `!temperature`. **Live (2026-12-12, student):** Groq connected; both Groq models answer in Mattermost; `!new`, `!model`, `!start`, `!memory` work; S1 recalls facts that are still inside the budget. Not yet seen live: S1 dropping old messages when the budget is full.

**Next steps** (2026-12-08; the M2/M3 code and CI are now in the WSL repository on branch `sync-desktop-m2-m3`):
1. Student: review and commit the branch, merge it, push and check that CI is green.
2. Live test, remaining: fill the S1 budget with long answers and watch `!memory` drop the oldest messages, then ask for a dropped fact; `!usage`; OpenRouter and Ollama models.
3. Decide the `MemoryStrategy` / `Embedder` / `EventExtractor` interfaces (Proposed in `docs/decisions.md`), then M4a: embeddings, S3 vector retrieval, session builder.
4. Supervisor: tell them about the event-graph focus (now an event-entity graph, with Zep / Graphiti as the closest related system), ask about the AI-assistance policy and the hand-in/defense dates. Before that, read the Zep paper and the Graphiti README and correct the comparison in `docs/related-work.md` before citing it.
5. Describe the "special system prompts" idea.

**Schedule note (2026-12-08):** the plan in section 8 has M4a in December; the research core (S3-S5, harness) has not started yet, so M4a is now the priority.

## 8. Timeline (proposed, deadline spring 2027)

Exact dates TBD. Feature freeze at least 3 weeks before the defense; complete thesis draft about 2 weeks before. Write each thesis section right after its milestone.

- **Oct-Nov:** finish M1, M2, M3 (models, switching, costs)
- **Dec:** M4a (embeddings, vector retrieval, sessions); start thesis chapter 1
- **Jan:** M4b-M4c (EGM, VEGM)
- **Feb:** M5 harness and first experiments
- **Mar:** full experiments, human pilot, 1-2 stretch goals
- **Apr:** freeze, finish thesis, prepare the defense

The event-graph strategies add about 3-5 weeks compared with the original plan. If behind schedule, cut in this order: Claude adapter, S2 summary, number of hosted models, pilot size. S3, S4 and S5 stay: they are the core contribution.

## 9. Thesis requirements (from the university, see the photo in `docs/`)

- **Explanatory note**, at least 40 pages without appendices; font Sylfaen; headings 14 pt; text 12 pt, line spacing 1.5; in Armenian, English or Russian.
- Structure: introduction (topic justification, general description, short summary); **Chapter 1** problem domain, analysis of algorithms and methods; **Chapter 2** application of the methods in the developed system, justification of the chosen method, functional and algorithmic description of the software; **Chapter 3** techno-economic justification (development cost calculation), environmental issues, main directions for deploying the system; conclusion (2 pages); references; appendices (program code). Some sections may be omitted depending on the topic.
- Electronic version: PDF of the note and slides on a disk. Presentation: 6-10 slides.
- For the defense: bound thesis, supervisor's review, reviewer's conclusion.

Useful mapping: `docs/related-work.md` → Chapter 1; `docs/architecture.md`, `docs/memory-strategies.md`, `docs/decisions.md` → Chapter 2; measured costs from the cost tracker and `docs/evaluation.md` → Chapter 3.

## 10. Open questions

- Which free models stay in the study (first choice: Groq gpt-oss-20b and qwen3.8-27b, OpenRouter gemma-4-31b); embedding model; extractor model.
- "Special system prompts" idea (to be described by the student).
- Exact hand-in and defense date, exam periods, feature-freeze date.
- University rules on AI assistance (ask the supervisor).
- Thesis title and application name (working title above; see options in `docs/HANDOFF.md`).
- Values for session inactivity gap and size cap; extraction timing.
- ~~Thesis language and repository documentation language.~~ Decided 2026-12-05: thesis in Armenian, code and repository docs in English (see `CLAUDE.md`).
- Open-source license for own code.

## 11. Facts to verify before relying on them

- Mattermost free tiers and user limits for the exact build in use (sources conflicted).
- Mattermost Agents plugin license and capabilities (re-check before the defense).
- Mattermost mobile push for self-hosted setups (web and desktop notifications are enough for the demo).
- Provider prices and rate limits: only from official pages; keep prices in config.
- Armenian token overhead: measure before claiming.
- Availability and quality of local embedding models in Ollama.
- Every entry in `docs/related-work.md`.

## 12. Setup and run

Full instructions (Mattermost, bot account, free provider keys, run, troubleshooting): **`docs/setup-guide.md`**.

Short version, from the `bot/` folder:
```
npm install
cp .env.example .env        # add the Mattermost bot token and at least one provider key (GROQ_API_KEY)
npm run typecheck
npm run check               # typecheck + about 227 tests + docs and secret checks
npm run dev
```

## 13. Known gotchas

- **Only one bot instance at a time.** Two instances on the same SQLite file caused `database is locked` and duplicate replies. Check with `pgrep -af "src/index.ts"`, stop extras with `pkill -f "src/index.ts"`.
- **Check `pwd` before `npm init` or `rm`.**
- **VS Code and WSL:** connect to the **Ubuntu** distro, not `docker-desktop`.
- **Never paste tokens or API keys into chats, commits, or screenshots.** If one leaks, revoke it and create a new one.
- **Strict TypeScript:** `exactOptionalPropertyTypes` rejects `undefined` for optional properties; add properties only when defined.
- **`sed` replacements can silently fail.** Overwrite whole files and verify with `grep`.
- **Count the tests.** A lower total than expected means a file is missing.
- **Mattermost slash commands:** messages starting with `/` do not reach the bot; use `!`.

## 14. Instructions for AI assistants

Moved to **`CLAUDE.md`** in the repository root (decided 2026-12-05; Claude Code reads it automatically). `CLAUDE.md` is the only source of the working rules; do not add rules here.

## 15. Updating this file

After each milestone: update the status table, decisions, open questions, verified facts and gotchas. Keep `docs/HANDOFF.md` in sync when the project state changes a lot. When the student sets a new working rule, add it to `CLAUDE.md` and note it in `CHANGELOG.md`.
