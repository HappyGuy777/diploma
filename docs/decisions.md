# Decision log

Format: date, decision, why, alternatives considered.

## Made before M1
- Mattermost is the UI, no custom chat system (saves time; focus on memory and model layer).
- Bot is a separate service, not a Mattermost plugin (core stays independent; no Go; no plugin license limits).
- Core (src/core) must not depend on Mattermost or on any AI provider.
- TypeScript on Node.js, strict mode (matches existing JavaScript and React skills).
- Conversations are stored in a provider-neutral message format.

## Decided in M1
- SQLite via Node's built-in node:sqlite (Node v22 supports it, no extra package). It is experimental, so it is hidden behind the ConversationStore interface; fallback is better-sqlite3.
- One Mattermost DM channel = one conversation (id is "mattermost:<channel_id>"); the core only sees an opaque conversation id. Can be changed later (for example per thread).
- Bot text commands use a "!" prefix (for example !new), because Mattermost intercepts messages starting with "/" as slash commands.
- Plain fetch for OpenAI-compatible APIs, no SDK (fewer dependencies, easier to explain).

## 2026-10-17 - research focus and architecture review
- **Research refined around five memory strategies:** S1 last-N, S2 rolling summary, S3 vector retrieval, S4 EGM (Event Graph Memory), S5 VEGM (Vector Event Graph Memory), plus S0 no-memory baseline. Why: a stronger, more specific contribution than comparing only standard strategies. EGM and the session-node idea of VEGM were proposed by the student.
- **One research question, five strategies** (not several research themes). Why: keeps the thesis focused.
- **S3/S4/S5 form an ablation** (vectors only / graph / both). Why: shows which component causes a gain.
- **Retrieval is over the conversation itself, not over external files.** File RAG is future work. Why: file RAG answers a different research question and widens scope.
- **Messages are the source of truth;** sessions, embeddings, events and edges are derived indexes that can be rebuilt. Why: avoids two competing copies of the truth; simplifies deletion.
- **Sessions are closed by an inactivity gap plus a size cap**, not by fixed clock windows. Values are configuration and may be an experiment parameter. Alternatives: fixed 5-minute windows (cut topics arbitrarily), topic-shift detection (needs an LLM; future work).
- **Sessions, events, edges and embeddings are stored in SQLite rows**, not in separate files. Vector similarity is computed in TypeScript at diploma scale. Alternatives: vector database, SQLite vector extension (later only if measured need and compatible with node:sqlite).
- **Fixed embedding model and fixed extractor model** across all experiments. Why: removes a confounder; derived memory does not depend on the chat model.
- **Every strategy also gets a recency window** (last 2-4 messages). Why: fair comparison of long-term memory only.
- **Experiments use a fixed memory token budget** smaller than any model's window, and a switch / no-switch condition. Why: otherwise all strategies trivially score ~100%; separates switch loss from truncation loss.
- **Rejected: storing model internal state (KV cache).** It cannot move between models, which contradicts model switching.
- **Not adopted: Matrix protocol** as the platform. It is an alternative to Mattermost, not a memory method; possible future adapter.
- **Enterprise "SimpleChat" direction is future work**, documented in docs/future-work.md, separate from the diploma.
- **Documentation restructured:** main README moved to the repository root; new glossary, architecture, memory-strategies, evaluation, related-work and future-work files.

## 2026-10-17 - M1 implementation (chosen by the student)
- **First models: free hosted tiers**, configured in `bot/models.json`: Groq `openai/gpt-oss-20b` (default) and `qwen/qwen3.8-27b`, OpenRouter `google/gemma-4-31b-it:free`. Gemini and Ollama prepared but disabled. Why: no cost, two keys give three model families. Risks: free models change or disappear (record exact model names and dates for experiments); free providers may log prompts (test data only); OpenRouter's router `openrouter/free` is avoided because the model behind it changes (confounder).
- **Orchestrator module** in the core (`core/orchestrator/`), used by the Mattermost adapter now and the eval harness later.
- **Per-conversation queue** (`KeyedQueue`).
- **Temperature, max tokens and seed** as optional provider settings; temperature per conversation via `!temperature` (0-2), default in `models.json`.
- **`runs` table** for every model call (answer now, indexing later) with estimated and real tokens, cost, latency, status.
- **`conversation_settings` table** (model, temperature per conversation; null = default).
- **Schema migrations** with `PRAGMA user_version` in `core/storage/sqlite.ts`; one database shared by all stores.
- **Commands are handled in the core** (platform-neutral text), not in the Mattermost adapter, so the eval harness can use them. New: `!help`, `!settings`, `!temperature`.
- **Model registry**: a model is usable only if enabled and its API key is set; default falls back to the first usable model; reasons for unavailable models are shown in the log and `!settings`.
- **Documentation rule:** every change goes into `CHANGELOG.md`; code files are described in `docs/developer-guide.md`; installation in `docs/setup-guide.md`. Big changes need the student's approval first.

## 2026-10-17 - M2, M3, analysis, CI and security (chosen by the student)
- **`!model`** lists and switches models per conversation (`default` follows the configured default). History is kept; the new model's context budget applies from the next message. Switches are recorded in `conversation_events` with the message count (switch point) for research.
- **Usage limits, all three kinds:** requests per model per day and tokens per model per day (free-tier quotas, shared by all chats), tokens and USD per conversation per day. Checked before each call (block) and after it (warning at `warnAtFraction`, or "limit reached"). Days are UTC days. Values in `models.json`; `null` = no limit.
- **Usage commands as the student specified:** `!commands` (alias `!help`), `!tokens`, `!requests`, `!money`, `!usage` (all), aliases `!models`, `!cost`.
- **Runs record prompt details** (characters, non-ASCII share, context and dropped messages) for token calibration and the Armenian study.
- **Analysis scripts in TypeScript** (no new language, no new dependency): `npm run analyze` (live data) and `npm run analyze:eval` (evaluation JSON Lines). Statistics: Wilson intervals for recall; cluster bootstrap (resampling scenarios) for paired differences, because repetitions are correlated; fixed seed for repeatable reports. Reports go to `bot/reports/` (ignored by git).
- **CI with GitHub Actions** (typecheck, tests with coverage, docs check; security job with gitleaks, project secret check, npm audit failing on high/critical runtime vulnerabilities) and **Dependabot**. No CD yet (nothing to deploy). CodeQL was not added: it needs GitHub Advanced Security for private repositories.
- **Security documented** in `docs/security.md` (threat model, privacy, known gaps, checklist after every milestone) and protected by `security.test.ts`.
- **Fixes from an independent code review:** only the provider call is inside the error handler; all provider failures are mapped to reasons (including reasoning models running out of reply tokens); empty answers are not stored; API keys are redacted from provider error bodies; paired comparisons only pair identical conditions (including models); stricter config and temperature validation; WebSocket heartbeat; system posts ignored.
- **gpt-oss-20b reply limit raised to 2048 tokens**, because it is a reasoning model.

## 2026-10-17 - `!new` behaviour (decided by the student)
- **`!new` keeps the old messages by default** (archived: `messages.archived_at` is set; they are never sent to a model again). Why: keeps research data.
- **`!deletemode` per chat:** `keep` (archive), `delete` (remove for good), `default`. Default from `defaultDeleteMode` in `models.json` (`keep`). Changing the mode does not touch earlier archives.
- **Archiving with a column instead of a `conversations` table.** Why: smallest change; messages archived together share the same `archived_at` value, which is enough to tell old conversations apart in analysis. A table can still be added if the eval harness needs named conversations.

## 2026-12-08 - repository sync (allowed once by the student)
- The M2/M3 code was brought from the Desktop copy into the WSL repository on branch `sync-desktop-m2-m3`; the student's newer `CLAUDE.md` was kept. `github-ci/` became `.github/`. Windows `*:Zone.Identifier` files deleted and ignored.
- `ws` updated 8.22.x -> 8.23.1 (within the existing `^8.22.0` range) for advisory GHSA-37g9-w4hg-h9qr (high), so the CI audit passes.
- README section 14 replaced by a pointer to `CLAUDE.md`, as `CLAUDE.md` itself states.

## 2026-12-12 - `!start`, read-only `!memory`, versioning (decided by the student)
- **`!start` is an alias of `!help`** (no separate intro text), and the list shows the bot version. Why: one place for the command list; the version tells which build a user or tester talked to.
- **`!memory` now as a read-only preview** of what the active strategy sends next, pulled forward from the stretch goals. Why: the first live test showed old echo replies being sent by S1, and a preview makes such problems visible; it also helps explain strategies in the demo. Pin/forget and viewing derived memory stay stretch goals. The preview uses the same selection function as real answers; the only difference is that the user's next message is not in it yet and also needs room, so the oldest shown message may drop out (the reply says so).
- **Every CHANGELOG entry names a version**, and `bot/package.json` is bumped with it (feature: middle number, fix: last number); enforced by `npm run check:docs`. Started at v1.1.0.
- Work stays on branch `sync-desktop-m2-m3` (student's choice).

## Proposed, waiting for the student's decision
- **Research design (from the 2026-12-08 review):** add a no-switch condition with the second model (A->A, B->B, A->B), so switch loss is not confused with model B being weaker.
- **Research design:** automatically check that every planted fact appears in the simulated user's messages before a scenario is used.
- **Research design:** calculate the number of model calls of the full experiment (including extraction) against free-tier daily quotas before M5.
- **Research design:** the harness forces temperature 0 (the chat default in `models.json` is 0.7) and records it.
- `MemoryStrategy`, `Embedder` and `EventExtractor` interfaces (draft in docs/architecture.md).
- Retry with backoff on rate limits (429), honouring `Retry-After`.
- Catch up on messages missed during a WebSocket reconnect.
- An ESLint setup with security rules (adds dev dependencies).
- Typing indicator in Mattermost while the model is working.
- **Say when an answer was cut at the reply limit** (seen live 2026-12-12: a `groq-qwen3.8-27b` answer stopped mid-sentence at exactly 1024 output tokens and was shown as if complete). Options: add a note such as "_answer cut at reply limit_" when the provider reports `finish_reason: length`, and/or raise `maxOutputTokens` (which shrinks the history budget).

## Pending
- "Special system prompts" idea (student to describe); currently one system prompt in `models.json`.
- Embedding model and extractor model.
- Extraction timing (per message / per session close / batch).
- Inactivity gap and size cap values.
- Final edge types for the event graph (draft in docs/memory-strategies.md).
