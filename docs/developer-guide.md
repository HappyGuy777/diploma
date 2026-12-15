# Developer guide

> For people who read or change the code. How to install and run: `docs/setup-guide.md`. Design and reasons: `docs/architecture.md`, `docs/decisions.md`. Security: `docs/security.md`. Terms: `docs/glossary.md`.
> Keep the file map (section 2) up to date whenever a file is added, moved or removed.

## 1. The code in one picture

```
Mattermost ──WebSocket──► adapters/mattermost/client.ts
                               │  (index.ts: DMs only, no own/system/empty posts,
                               │   conversationId = "mattermost:<channel>")
                               ▼
                         core/orchestrator/orchestrator.ts   ← one entry point: handleMessage(conversationId, text)
                               │  queue.ts: one message at a time per conversation
                               ├─ commands.ts + commandHandlers.ts   "!commands", "!model", "!usage", "!memory", ...
                               ├─ memory.ts             what the memory strategy sends (answers and !memory)
                               ├─ conversation/*        messages, per-chat settings, events (model switches)
                               ├─ models/registry.ts    which models are usable (models.json + .env keys)
                               ├─ usage/limits.ts       daily quotas and limits (checked before and after a call)
                               ├─ context/*             choose history that fits the token budget (last-n)
                               ├─ providers/*           call the model over HTTP
                               └─ usage/runs.ts         record tokens, cost, latency of every call
                               ▼
                         storage/sqlite.ts → data/app.db ──read-only──► analysis/* (research reports)
```

Rule: only `src/adapters/mattermost/` and `src/index.ts` know about Mattermost. Everything in `src/core/` works with plain ids and text, so the evaluation harness (M5) can call the orchestrator directly.

## 2. File map

### Repository root

| File | What it does |
|---|---|
| `README.md` | Project overview, research question, status, rules for AI assistants |
| `CHANGELOG.md` | Every change, newest first |
| `.github/workflows/ci.yml` | CI: typecheck, tests with coverage, docs check; security job (gitleaks, secret check, npm audit) |
| `.github/dependabot.yml` | Weekly dependency update pull requests (each runs CI) |
| `docs/` | All documentation (see the map in `README.md`) |

### `bot/` project files

| File | What it does |
|---|---|
| `package.json` | Dependencies and scripts (section 4) |
| `tsconfig.json` | TypeScript settings (strict mode, `exactOptionalPropertyTypes`) |
| `models.json` | Models, providers, context budgets, prices, daily quotas, conversation limits, default temperature, default delete mode, **system prompt**. No secrets. |
| `.env.example` | Template for `.env` (Mattermost token, provider keys). The real `.env` is never committed. |
| `data/app.db` | SQLite database, created on first start (ignored by git) |
| `reports/` | Output of the analysis commands (ignored by git; copy the reports you want to keep) |

### `src/` - wiring and configuration

| File | What it does |
|---|---|
| `index.ts` | Entry point. Creates the database, stores, model registry and orchestrator; listens to Mattermost and posts replies. No business logic. |
| `config.ts` | Reads `.env`: Mattermost URL and token, database path, models file path. Fails early with a clear message if something required is missing. |
| `modelsConfig.ts` | Reads and validates `models.json` (also checks that `defaultModel` exists, temperature is 0-2, limits are sensible). |

### `src/adapters/mattermost/`

| File | What it does |
|---|---|
| `author.ts` | `toMessageAuthor`: a Mattermost user id (+ username) becomes the core's neutral author `mattermost:<user_id>`. |
| `client.ts` | Mattermost REST calls (`getMe`, `getUsername` with an in-memory cache, `createPost`) and the WebSocket listener with automatic reconnect and a 30-second heartbeat. The only Mattermost-specific code. |

### `src/core/orchestrator/` - the pipeline

| File | What it does |
|---|---|
| `orchestrator.ts` | Handles one message: command or normal message. Normal message: store → active model and temperature → daily limits → build context → call model → store reply → record run → warnings. Turns errors into friendly replies. |
| `commandHandlers.ts` | Executes the `!` commands: `!commands` (shows the bot version), `!memory`, `!new`, `!deletemode`, `!settings`, `!temperature`, `!model`, `!strategy`, `!usage`, `!tokens`, `!requests`, `!money`; `!summary` is passed on to `summaryCommand.ts`. Records model switches, strategy changes and temperature changes as events; a switch to S2 starts a summary catch-up. |
| `commands.ts` | Parses `!command argument`, aliases (`!help`, `!start`, `!models`, `!cost`, `!strategies`) and the command list text. |
| `memory.ts` | `buildMemoryContext()`: the chat's strategy selects items, the shared packer fits them into the budget; the running summary is offered first when active (S2 or `!summary on`); if the strategy's embedding call fails, only the recency window (`fallbackReason`); used by the orchestrator; `runStrategyLabel()` (run names such as `summary`, `vector+summary`, `vector:fallback`); `startSummaryUpdate()` (background); `memoryPreviewText()`: the read-only `!memory` preview built with the same function (optional question, `-a` ranking); `MEMORY_HELP_TEXT`. |
| `summaryCommand.ts` | `!summary`: status (version, covered messages, current text in a code block), `on` / `off` / `default` (the summary add-on for non-S2 strategies), `model <name>` / `model default`, help; records `summary_change` events. |
| `deps.ts` | `OrchestratorDeps` (everything passed in from outside, including `botVersion`, `memory`, `strategies`, `summarizer`) and the rules for the active model, strategy (`resolveStrategy`, `availableStrategies`, `memoryConfig`), running summary (`summaryActive`, `summaryModelId`), temperature and delete mode. |
| `queue.ts` | `KeyedQueue`: runs tasks one at a time per conversation, in parallel across conversations. |

### `src/core/conversation/` - stored data per conversation

| File | What it does |
|---|---|
| `types.ts` | Neutral message format (`Message`, `NewMessage`, `Role`). |
| `store.ts` | `ConversationStore` interface: add, get the active history, clear (delete active), archive (keep but hide), count archived. |
| `sqliteStore.ts` | SQLite implementation of `ConversationStore`; archived messages have `archived_at` set; user messages carry an optional author (`author_ref`, `author_name`, migration 5). Accepts a path or a shared database. |
| `settings.ts` | `SettingsStore`: per-conversation model, temperature, delete mode, strategy, summary add-on and summary model (null = default); `DeleteMode` type. |
| `events.ts` | `EventStore`: model switches, temperature changes, resets, strategy and summary changes, with the message count at that moment (research data). |

### `src/core/models/`

| File | What it does |
|---|---|
| `registry.ts` | Types of `models.json`; `ModelRegistry` creates a provider for every enabled model whose API key is set, picks the default, and explains why other models are unavailable. |

### `src/core/providers/` - talking to AI models

| File | What it does |
|---|---|
| `types.ts` | `ModelProvider` interface, `ChatMessage`, `GenerateOptions` (temperature, maxTokens, seed), `Usage`, `ProviderError` with HTTP status and a reason (`http`, `timeout`, `network`, `invalid_response`, `empty_response`, `reply_limit`). |
| `openaiCompatible.ts` | Adapter for any OpenAI-compatible API (Groq, OpenRouter, Gemini's compatibility endpoint, Ollama). Plain `fetch`; the timeout covers the whole response; the API key is redacted from all error texts. |

### `src/core/sessions/` - sessions for S5

| File | What it does |
|---|---|
| `store.ts` | `SqliteSessionStore`: open session, messages not in a session yet, create / extend / close, list, conversations to build, transactions. `Session`, `CloseReason`. |
| `builder.ts` | `SessionBuilder`: groups messages into sessions (gap, size cap, `!new`), one transaction per build, catch-up, backfill at start. `SessionConfig` and its defaults. |

### `src/core/summaries/` - running summaries (S2 and the add-on)

| File | What it does |
|---|---|
| `store.ts` | `SqliteSummaryStore`: every version of a conversation's summary (migration 9), saved only while its first and last messages are active; the newest one of the current conversation (versions from before `!new` are kept, never used), count. |
| `summarizer.ts` | `Summarizer`: rolling update in the background (previous version + the next ~`chunkTokens` of older messages outside the recency window), one job per conversation, the history read again before every call, at most `maxCallsPerUpdate` calls, stops at `quotaFraction` of the model's daily quota, every call recorded as a run (`kind = index`, `summary:update`); `summarySystemPrompt()`; `summaryCallTokens()` (size check); `clipToTokens()` (a huge message is cut in the summary prompt only); `whenIdle()`. |

### `src/core/embeddings/` - vectors for S3-S5

| File | What it does |
|---|---|
| `types.ts` | `Embedder` interface, `EmbeddingError` (reasons: too_long, unavailable, timeout, http, invalid_response), `cosineSimilarity()`. |
| `ollama.ts` | `OllamaEmbedder`: `POST /api/embed` with `truncate: false` (too-long text is an error, never cut) and `num_ctx` + `num_batch` = `contextTokens` (both needed for bge-m3's 8192 tokens; Ollama's default is 2048). Checks the answer. |
| `store.ts` | `SqliteEmbeddingStore`: messages still without a vector, save (skipped if the message was deleted meanwhile), mark too-long texts (`dims = 0`), load the vectors of a conversation's active messages. |
| `indexer.ts` | `MessageIndexer`: catch-up indexing after each answer (background, one job per conversation): batches of 16, a too-long text is found and marked, every call recorded as a run (`kind = index`). |

### `src/core/memory/` - memory strategies and the shared packer

| File | What it does |
|---|---|
| `types.ts` | The `MemoryStrategy` interface (`select()` returns `MemoryItem`s, most important first; search strategies also `rank()` and `needsQuestion`), `SelectInput` (conversation, history, recency window, question, last message covered by the summary) and `MemoryItem` = `MessageItem` (message, source message ids, reason, score) or `SummaryItem` (a summary version and the range it covers). |
| `none.ts` | S0 (`none`): selects nothing; the model gets only the recency window (lower baseline). |
| `lastN.ts` | S1 (`last-n`): offers every stored message, newest first. |
| `summary.ts` | S2 (`summary`): offers the messages the running summary does not cover yet, newest first (the summary itself is added by `buildMemoryContext`); like S1 until a first summary exists. |
| `vector.ts` | S3 (`vector`): embeds the question (recorded as a run), ranks the messages outside the recency window by cosine similarity, offers the top k; an `EmbeddingError` is passed on (the caller falls back to the window). |
| `registry.ts` | `createStrategies(config, services)` (strategies available in this setup, thesis order; S3 only with embedding services), `STRATEGY_IDS`, `findStrategy()` (by id or S-label), `MemoryConfig` and its defaults (`last-n`, recent window 4, top k 8, summary chunk 2000, summary length 600). |
| `packer.ts` | `packContext()`: the only place a prompt is built, for every strategy: system prompt, then the recency window, then the strategy's items, until the next one does not fit; the running summary as a labelled user message right after the system prompt, then the messages in chronological order. `ContextTooLargeError`, `BuiltContext`, `PackedContext`. |

### `src/core/context/` - what goes into the prompt

| File | What it does |
|---|---|
| `builder.ts` | `buildContext()`: the original S1 function, now a thin wrapper over `packContext()` (kept so its tests prove the packer behaves like S1 always did). |
| `tokenCounter.ts` | Rough token estimate (placeholder; calibrate with `npm run analyze`, table "Token estimate calibration"). |

### `src/core/usage/` - measuring and limiting

| File | What it does |
|---|---|
| `runs.ts` | `RunStore`: one row per model call (model, strategy, temperature, estimated and real tokens, cost, latency, status, prompt size and script share, dropped messages); totals per conversation, per model, per day; `computeCost`, `nonAsciiShare`. |
| `limits.ts` | `checkLimits`: decides from today's totals whether a call may run and which limits are close (pure function); `startOfUtcDay`. |
| `report.ts` | Texts for `!tokens`, `!requests`, `!money`, `!usage`. |

### `src/core/storage/`

| File | What it does |
|---|---|
| `sqlite.ts` | Opens the database (WAL, busy timeout) and applies numbered schema migrations (`PRAGMA user_version`). Add new tables or columns as a new step; never edit old steps. |

### `src/analysis/` - research reports (not used by the running bot)

| File | What it does |
|---|---|
| `analyzeRuns.ts` | Command `npm run analyze`: reads the bot database read-only and writes a report. |
| `runsAnalysis.ts` | Tables from live data: runs by model, token-estimate calibration (by script, for the Armenian study), model switches, daily usage. |
| `analyzeEval.ts` | Command `npm run analyze:eval`: reads evaluation results (JSON Lines) and writes a report. |
| `evalAnalysis.ts` | The results format (`EvalResult`) and the research tables: recall by strategy (Wilson 95% CI), switch loss, recall by fact position, paired comparison with a baseline (cluster bootstrap 95% CI). |
| `statistics.ts` | Mean, median, percentile, standard deviation, Wilson interval, seeded random numbers, bootstrap and cluster bootstrap. No external libraries. |
| `table.ts` | Table type with Markdown and CSV output. |
| `writeReport.ts` | Writes `report.md` + one CSV per table into `reports/<name>-<time>/`; reads `--option value` arguments. |

### `src/tools/` - project checks

| File | What it does |
|---|---|
| `checkDocs.ts` | `npm run check:docs`: every file mentioned in the Markdown docs must exist (lines containing "planned" or "(proposed)" are skipped), and the newest `CHANGELOG.md` entry must name the version from `bot/package.json`. |
| `checkSecrets.ts` | `npm run check:secrets`: scans project files for API keys and tokens (`.env` is skipped). |

### `tests/`

| File | What it covers |
|---|---|
| `sqliteStore.test.ts` | Saving, ordering, separation and clearing of messages; Armenian text; role check; message authors |
| `mattermostAuthor.test.ts` | Mattermost user → neutral author (prefix, missing or long username) |
| `storage.test.ts` | Settings, events and run stores, daily totals, cost formula, shared database, upgrades from old database versions |
| `contextBuilder.test.ts` | Last-n selection, budget, errors, token estimate |
| `sessions.test.ts` | Session builder: gap, size cap, catch-up, idle close, `!new`, delete triggers, separate chats, backfill, rollback, upgrade from version 7 |
| `embeddings.test.ts` | Ollama embedder against a fake server (request settings, error reasons), cosine similarity, vector storage and deletion, indexer (batches, too-long texts, Ollama down and catch-up, no double work) |
| `vectorStrategy.test.ts` | S3 with a fake embedder: ranking, recency window left out, top k, ties, vectors still missing, the question's vector kept, runs, errors; strategy registry; `!memory` option parsing |
| `memoryPacker.test.ts` | S1 selection; packer: recency window first, no duplicates, chronological order, stop at the first item that does not fit |
| `openaiCompatible.test.ts` | Requests and responses against a fake server; optional settings; every error reason |
| `queue.test.ts` | Order within a conversation, parallelism across conversations, errors |
| `models.test.ts` | `models.json` validation (including the shipped file), registry availability rules, limits |
| `limits.test.ts` | Quotas and limits, warnings, UTC day boundary |
| `orchestrator.test.ts` | Full pipeline with fake models: replies, history, runs, all commands, model switching, limits, errors, concurrency, review regressions |
| `security.test.ts` | Key redaction, prompt-injection roles, SQL injection, conversation isolation, secret scanner, docs checker |
| `analysis.test.ts` | Statistics formulas against known values, tables, all report tables (with made-up test data) |
| `cli.test.ts` | `analyze` and `analyze:eval` run as real processes |
| `e2e.test.ts` | The real bot process against a fake Mattermost (HTTP + WebSocket) and a fake provider |
| `helpers.ts` | Starting scripts as processes; waiting for conditions (not a test file) |

## 3. Conventions

- **TypeScript strict.** With `exactOptionalPropertyTypes`, leave optional properties out instead of setting them to `undefined`.
- **Names describe meaning**: `conversationId`, `activeModel`, `replyText`, not `id`, `m`, `r`.
- **Comments explain why**, not what the line obviously does. Every file has a short note on its role.
- **Interfaces at boundaries** (`ConversationStore`, `SettingsStore`, `RunStore`, `EventStore`, `ModelProvider`), so tests use fakes.
- **Config over constants**: models, prices, quotas, limits, prompt in `models.json`; secrets only in `.env`.
- **Every model call is recorded** as a run (also failures). Only the provider call itself is inside the error handler, so our own bugs are not counted as provider failures.
- **Tests**: every new module gets tests; no real API calls in tests; test data is made up and labelled as such.
- **Imports** use the `.js` extension (Node ESM rule), even for `.ts` files.
- **Before committing:** `npm run check` (typecheck, tests, docs check, secret check).

## 4. Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the bot; restart on file changes |
| `npm test` | All tests (about 5 seconds) |
| `npm run test:coverage` | Tests with a coverage table |
| `npm run typecheck` | TypeScript check without building |
| `npm run check` | typecheck + tests + docs check + secret check (run before every commit) |
| `npm run check:docs` / `npm run check:secrets` | The two project checks separately |
| `npm run analyze -- [--db ./data/app.db] [--out ./reports]` | Report from the live bot's database |
| `npm run analyze:eval -- --results <file.jsonl> [--baseline last-n]` | Report from evaluation results |

## 5. Common tasks

**Add a model:** add an entry to `models.json` (`id`, `provider`, `model`, `contextTokens`, `maxOutputTokens`, prices, optional `enabled`, `requestsPerDay`, `tokensPerDay`, `notes`). For a new provider, add it with `baseUrl` and `apiKeyEnv`, and the key name to `.env.example`. Restart; check the start log or `!model`.

**Add a command:** add the name to `CommandName`, `KNOWN_COMMANDS` and `COMMANDS_TEXT` in `commands.ts`, a `case` in `CommandHandlers.run`, and tests in `orchestrator.test.ts`.

**Change the database:** add a new step at the end of `MIGRATIONS` in `storage/sqlite.ts`, then a store class that receives the shared `DatabaseSync`. Test the upgrade like in `storage.test.ts`.

**Add a memory strategy (M4):** implement `MemoryStrategy` (`core/memory/types.ts`): `select()` returns items, most important first, with a reason; never build the prompt yourself, the packer does that. See `lastN.ts` for the smallest example. Add it to `createStrategies()` in `core/memory/registry.ts`; then `!strategy` lists it, `resolveStrategy()` (`orchestrator/deps.ts`) picks it per chat, and its `id` is written into every run.

## 6. Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request (no API keys needed). A red CI means: do not merge. Locally, `npm run check` runs the same checks except gitleaks and `npm audit`. There is no deployment (CD) step yet, because the bot runs on the developer's machine; a Docker image could be added later.

## 7. Change log

Every change is listed in `CHANGELOG.md` at the repository root. Add an entry with each change, and raise `"version"` in `bot/package.json` (feature: 1.1.0 -> 1.2.0; fix: 1.1.0 -> 1.1.1); the entry heading names the new version (`## <date> - v<version> - <title>`). `npm run check:docs` fails if they disagree.
