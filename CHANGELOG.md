# Changelog

All changes to the project, newest first. Each entry: what changed, why, and which files.
From v1.1.0 on, every entry heading names the bot version (`"version"` in `bot/package.json`), which `!start` / `!help` show; `npm run check:docs` fails if the newest entry and `bot/package.json` disagree. New feature: raise the middle number (1.1.0 -> 1.2.0); fix only: raise the last number (1.1.0 -> 1.1.1).

## 2026-12-15 - v1.7.0 - S2 rolling summary, `!summary`, migration 9

**Why:** the student asked for the automatic summary now (it was planned for M4c "if time allows"): it is cheap to build and gives the experiments a classic comparison. Design by the student (2026-12-15): a rolling summary combined with S1 (previous summary + new messages), written by `groq-gpt-oss-20b` by default and changeable per chat, updated every ~2000 tokens with a summary of at most ~600, kept only for chats that use it, and usable as an add-on to any strategy.

**Added**
- S2 `summary` - `bot/src/core/memory/summary.ts`: the summary, then every message after it that fits (like S1 until a first summary exists). `!strategy summary` / `!strategy S2`.
- `bot/src/core/summaries/`: `SqliteSummaryStore` and `Summarizer`. After an answer, in the background, when about `summaryChunkTokens` of messages outside the recency window are not covered: new version = model(previous version + next chunk); a backlog takes several calls. Temperature 0, the model's own reply limit. Every call is a run (`kind = index`, `strategy = summary:update`); a failed or empty reply keeps the previous version and is retried after the next answer. One job per conversation at a time.
- Migration 9: `summaries` table (every version, the message range it covers, the model that wrote it); a trigger deletes the versions that cover a deleted message; `conversation_settings.summary_enabled` and `summary_model_id`.
- The summary is sent as a labelled **user** message right after the system prompt, never as a system message (it is written from user text).
- Add-on: `!summary on` sends the summary with the current strategy too; runs are named `<strategy>+summary` (e.g. `vector+summary`, `last-n+summary`).
- `!summary` (status: state, writer, version, covered messages, the text in a code block), `on` / `off` / `default`, `model <name>` / `model default`, `-h`; changes are recorded as `summary_change` events. Switching to S2 or turning the summary on starts a catch-up. `!memory` shows the summary that would be sent; `!settings` shows the summary line.
- `memory.summaryModel` (default `groq-gpt-oss-20b`), `memory.summaryChunkTokens` (default 2000, 100-20000), `memory.summaryMaxTokens` (default 600, 50-4000) in `models.json`; the summary model must be in the models list and a summary call must fit into its context.
- A single message longer than a chunk is cut in the summary prompt (`[...cut]`; the stored message is unchanged), so one huge paste cannot block all later updates.
- `Summarizer.whenIdle()` (waits for the background work of a chat; used by tests).
- 35 tests (`summaries.test.ts` new: chunk threshold, window never summarized, rolling update, backlog in chunks, provider error and retry, empty reply, unknown model, shared jobs, huge message, code-point-safe cut, versions before `!new`, S2 selection, packer order/role/dedupe/budget, S2 end to end, add-on with run names and events, `!summary` on/off with S2, `!summary model`, status, `!memory` line and catch-up on switch, no summarizer, two security tests (injected instructions stay user data; ``` cannot break the status code block), config validation, upgrade to migration 9 with trigger, settings; plus 9 regression tests for the review fixes below). Total 227.
- `docs/decisions.md`: the S2 decisions; the student's idea of user-correctable summaries ("pinned notes") under "Proposed" (not built: human corrections would mix into S2's results).

**Changed (student to confirm):** per-model daily quotas (`requestsPerDay`, `tokensPerDay`) and `!requests` now count **every** call to the model, including summary calls (`kind = index`), because a provider's free quota counts every request. Per-chat limits and `!usage` / `!tokens` / `!money` per chat still count answers only (v1.4.0 decision).

**Fixed (independent review, before commit):**
- `!new` (especially in delete mode) while a summary was being written could save a summary of the deleted messages and keep sending further chunks of them to the model. Now a version is saved only if its first and last messages are still active (one SQL statement), and the history is read again before every call.
- Summary calls could use up a model's daily quota (they count toward it since this version) and then block every answer on that model. Now they stop at `limits.warnAtFraction` (0.8) of `requestsPerDay` / `tokensPerDay`, and one update makes at most 2 calls (a backlog is worked off over several answers).
- A model that ignores the target length could grow the summary until it no longer fit into the summary call or the answer's budget. The summary (and the previous one in the next prompt) is now cut at twice the target (`[...cut]`); the models.json check is now chunk + 2 x length + 500, and `!summary model` refuses a model that is too small.
- The label said the covered messages are "not shown below", which is wrong for add-ons (S1 + summary, S3 + summary can repeat them); now neutral.
- A per-chat summary model removed from `models.json` now falls back to the default instead of failing after every answer; an unknown model name is cut by code point.
- The e2e test's config (4000-token fake models) gets a smaller summary chunk, because of the stricter check.

**Fixed (tests):** the v7 database fixture in the migration-8 test lacked `conversation_settings`, which every real version-7 database has.

**Not verified:** S2 and `!summary` in the live bot with Groq (summary quality, gpt-oss reasoning tokens with the 2048 reply limit, latency); summary drift over many updates (research question, M5); a summary as a user message followed by another user message with models whose chat template requires strict user/assistant alternation (e.g. Gemma through OpenRouter; the same already happens after a failed answer).

**Known limits (not changed):** a summary call already sent when `!new` deletes the messages cannot be recalled (at most one call); per-chat token/USD limits do not count summary calls (free models now; see `docs/decisions.md`); with S1 + summary the covered messages may be sent twice when the budget is large (S0 + summary or S3 + summary are the meaningful add-ons).

**Security checklist:** new model-written text (the summary) goes into prompts only as a labelled user message; the summarizer is told that message text is data; `!summary` shows the text inside a code block with ``` neutralized; a model name typed by the user is echoed only after removing backticks and cutting to 40 characters. New stored data: summary versions (derived from messages, deleted with them). Summary calls go to a free-tier provider like answers do: test data only. No new dependencies or secrets.

**The student must:** confirm the quota-counting change; test live (see the reply in the chat); commit.

## 2026-12-15 - v1.6.0 - Session builder (for S5), migration 8

**Why:** completes M4a. S5 (VEGM) uses sessions - runs of consecutive messages - as nodes. Approved by the student (2026-12-15): inactivity gap 30 minutes, size cap 2000 tokens, migration 8. Session vectors and their use in a strategy come with S5.

**Added**
- Migration 8: `sessions` table (message id range, message count, estimated tokens, start, end, closed at, close reason `gap` / `size` / `new`); triggers: deleting a message deletes its session, deleting a session deletes its vector. The session text is not copied (it is read from the messages; messages stay the source of truth).
- `bot/src/core/sessions/`: `SqliteSessionStore` (`store.ts`), `SessionBuilder` (`builder.ts`). One build is one transaction; catch-up like the indexer; boundaries use the messages' own times, so rebuilding gives the same sessions. A gap-closed session counts as closed when the gap ran out.
- Sessions are built after every answer (quick database work, no model call, no run) and when `!new` restarts a chat (the open session closes as `new`); a backfill at start groups old messages and closes sessions that became idle while the bot was off.
- `memory.sessionGapMinutes` (default 30, 1-1440) and `memory.sessionMaxTokens` (default 2000, 100-100000) in `models.json`.
- `!memory` shows one line about the sessions of the current conversation.
- `docs/thesis/project-overview-hy.md`: Armenian summary of the README for the supervisor (original idea from the pitch, what changed since and why, strategies, scope, architecture, status).
- 19 tests (`sessions.test.ts` new: gap, exact gap, size cap, single big message, catch-up, idle close, `!new`, two `!new` in a row, rebuild from scratch gives the same sessions, other chats' ids in between, delete triggers, backfill, rollback, savepoint inside a caller's transaction, config, upgrade from version 7; `orchestrator.test.ts`: sessions after answers, `!new` in both modes, `!memory`, a failing builder does not cost the reply, failed answer before `!new`; `models.test.ts`). Total 192.

**Fixed**
- `SqliteConversationStore.addMessage` ignored the injected clock (`new Date()`), while `archive()` used it; now both use the same clock (needed for session times in tests; no change for the running bot).

**Fixed (independent review, before commit):**
- Messages not grouped yet when `!new` archived them (e.g. after a failed answer) were left outside every session for good. The builder now walks archived messages too and puts a `new` boundary where the archive time changes; as a result, sessions can be rebuilt from scratch (delete the rows, build again) with the same result.
- A failing session backfill at start would have stopped the bot; now it is logged.
- Builds use a savepoint, so they also work inside a caller's transaction.
- One rule for closing times (`gap`: last message + gap; `size`: last message; `new`: archive time); session ranges are documented as per conversation (ids of other chats may lie in between).
- Tests that checked too little (the `!memory` session line after `!new`, upgrade objects, config bounds).

**Not verified:** sessions in the live bot (check with `!memory` after a few messages, and after a pause longer than the gap).

**Security checklist:** new derived data: message id ranges and token counts per session (no copied text); deleted with their messages by a trigger. No new user input, secrets or dependencies.

## 2026-12-15 - v1.5.1 - Thesis outline and supervisor summary (Armenian drafts)

**Why:** meeting with the supervisor on 2026-12-16; the thesis skeleton is created together (CLAUDE.md rule 12) and must follow the university requirements (README section 9, checked against the photo).

**Added**
- `docs/thesis/outline-hy.md`: proposed thesis structure in Armenian (introduction, chapters 1-3, conclusion, references, appendices), page estimates (about 40-48), who writes each part (student / technical draft), what can be written now, sources in the repository, proposed Armenian terms to confirm.
- `docs/thesis/supervisor-2026-12-16-hy.md`: one-page summary for the supervisor (done, refined focus and relation to Zep / Graphiti, remaining plan, questions).

**Terminology (decided by the student):** «համատեքստ» for context (English in brackets at the first mention), added to `docs/glossary.md`.

**The student must:** read and correct both files before the meeting; confirm or change the proposed Armenian terms (then they go into `docs/glossary.md`).

No code change.

## 2026-12-13 - v1.5.0 - S3 vector retrieval, `!memory` with a question and Linux-style options

**Why:** M4a core: the vectors from v1.4.0 are now used. S3 finds older messages by meaning, so a fact far outside the recency window can still reach the model. Decided by the student (2026-12-13): single messages, top k = 8 in `models.json`, fallback with a marked run, `!memory -a` lists every ranked candidate.

**Added**
- S3 `vector` - `bot/src/core/memory/vector.ts`: embeds the question (one call, recorded as a run `kind = index`, `strategy = query:vector`), compares it with the stored vectors of the chat's messages outside the recency window (cosine), most similar first (tie: newer first), offers the top k to the shared packer. The question's vector is kept as its message's vector (the indexer does not embed it again).
- Available only when embeddings are enabled; `!strategy S3` without them says why. A `vector` default without an enabled `embedding` block is rejected at start.
- `memory.topK` in `models.json` (default 8, 1-50).
- `!memory <question>`: previews the real call for that question (the question is not stored, no chat model is called). `!memory -a <question>` (`--all`): also every ranked candidate with its score and what happened to it (sent / no room / not in top k). `!memory -h` (`--help`). `--` ends the options; a phone keyboard dash counts as `--`.
- `!memory` shows why each older message was picked (`· similar 0.82`).
- The bot prints the available strategies at start.
- 20 tests (`vectorStrategy.test.ts` new; `orchestrator.test.ts`: S3 end to end, fallback, the preview equals the real call, options, `!strategy S3`, real bugs are not hidden; `models.test.ts`; `security.test.ts`: question, ranking and error text cannot mention or break out). Total 173.

**Changed**
- `SelectInput` has `conversationId`, `recentWindow`, `question`, `questionMessageId`; `MemoryItem` has an optional `score`; strategies may have `needsQuestion` and `rank()` - `bot/src/core/memory/types.ts`.
- `buildMemoryContext(deps, strategy, conversationId, history, model, query)`: if a strategy's embedding call fails, only the recency window is sent and the answer's run is recorded as `vector:fallback` (logged), so experiments can leave it out. Other errors are not hidden.
- `STRATEGY_IDS` is a fixed list; `createStrategies(config, services)` builds S3 only with embedding services - `registry.ts`, `index.ts`.

**Fixed (independent review, before commit):**
- An embedder returning no vector threw a plain error, so the user got "something went wrong" instead of the fallback; now an `EmbeddingError` (`invalid_response`).
- `!memory <question>` squeezed spaces and line breaks, so a multi-line question was embedded differently than the real message; the question is now kept exactly as typed (`rawArgument`).
- The fallback reason (an error text from the embedding server) was shown in normal chat text: now one line, no backticks, `@` cannot start a mention.
- Preview embeddings were recorded like real ones; now `preview:vector`, so retrieval statistics count real answers only.
- Vectors of another size (embedding model changed) were skipped silently; now a warning in the log, once per start.
- Long model ids are cut in `!memory` lines (post size limit); `!strategy S3` names derived from the strategy itself; option echo cut by whole characters; a dash glued to a word starts the question instead of being an unknown option.

**Known limitation (from the review):** the question's embedding and background indexing call Ollama at the same time; on a slow CPU the question can wait behind a batch and, after `timeoutMs`, fall back. Watch for `vector:fallback` runs in the live test.

**Not verified:** S3 live in Mattermost with the real Ollama (tests use a fake embedder with made-up vectors).

**Security checklist:** new user input: the `!memory` question and options. The question is shown only inside the code block (backtick runs replaced, so no @mentions or Markdown); an unknown option is echoed cut to 20 characters with backticks replaced. The preview question is embedded locally (Ollama), never stored, never sent to a chat model. No new secrets, dependencies or schema changes.

## 2026-12-13 - v1.4.0 - Local embeddings (Ollama, bge-m3) and background indexing of messages

**Why:** M4a: S3 (vector retrieval) needs a vector for every stored message. Decided: local Ollama with bge-m3, fixed for the whole study.

**Added**
- `bot/src/core/embeddings/`: `Embedder` interface and `cosineSimilarity` (`types.ts`); `OllamaEmbedder` (`ollama.ts`); `SqliteEmbeddingStore` (`store.ts`); `MessageIndexer` (`indexer.ts`).
- Migration 7: `embeddings` table (32-bit float vectors; `dims = 0` = too long, skipped) and a trigger that deletes a message's vector with the message.
- After every answer, the conversation's messages without a vector are embedded in the background (the reply never waits); each call is recorded as a run with `kind = index`, `strategy = index:message-embeddings`, cost 0.
- Optional `embedding` block in `models.json` (`enabled`, `baseUrl`, `model`, `contextTokens`, `timeoutMs`); the bot prints at start whether embeddings work.
- Backfill at start: conversations with messages that have no vector yet (old databases, idle chats) are embedded in the background.
- 19 tests (`embeddings.test.ts`, `models.test.ts`, `orchestrator.test.ts`, `storage.test.ts`). Total 153.

**Fixed (independent review):**
- Embedding runs were counted as replies in `!usage` and toward the per-chat daily token limit; a long chat's backlog could have blocked the user. Limits and usage commands now count answers only (`kind = 'answer'`); maintenance runs stay in the `runs` table for the analysis.
- A batch that timed out or failed oddly was retried whole on every message, so one problem message could block a chat's indexing; such batches are now split into single messages (Ollama unreachable still stops at once).
- Calls while a job is waiting now share it (no pile-up of slow retries while Ollama hangs).
- Old and idle chats were never embedded: backfill at start.
- Upgrade test for migration 7 (version-6 database, delete trigger); a damaged vector row is ignored; the startup check no longer delays the bot's start; a warning if the embedding server is not on this machine.

**Checked live against the local Ollama (2026-12-13, 0.40.22, bge-m3):** 1024 dimensions, vectors of length 1; by default Ollama cuts input silently to 2048 tokens; `num_ctx` alone does not lift that, `num_ctx` + `num_batch` = 8192 does (4002 tokens embedded); with `truncate: false` a 9000-word text gives an error (`too_long`). Similarity of "What is my budget?" to "My budget is 500" 0.815, to "Name one color." 0.435. First call about 1.7 s (model loading), then about 0.1 s.

**Not verified:** the bot with indexing running live in Mattermost.

**Security checklist:** new stored data: vectors of active messages (derived; computed locally; deleted with the message by a trigger; archived messages not embedded). No user text reaches a URL or SQL outside prepared statements. No new secrets or npm dependencies; new local service: Ollama.

## 2026-12-13 - v1.3.0 - `!strategy` command, S0 (no memory), memory settings in models.json

**Why:** M4a decision (2026-12-13): each chat can choose its memory strategy, for live demos and so the evaluation harness can set it per run. S0 (no memory) is the lower baseline of the study and gives `!strategy` a second choice until S3 exists.

**Added**
- `!strategy` (alias `!strategies`): lists strategies (active, default, description); `!strategy <id or S-number>` switches this chat, `!strategy default` resets. A switch is recorded as a `strategy_change` event with the message count - `commands.ts`, `commandHandlers.ts`, `events.ts`.
- S0 `none` - `bot/src/core/memory/none.ts`; strategy list and lookup - `bot/src/core/memory/registry.ts`.
- Migration 6: `conversation_settings.strategy_id` (NULL = default) - `sqlite.ts`, `settings.ts`.
- Optional `memory` block in `models.json`: `defaultStrategy`, `recentWindow` (validated) - `modelsConfig.ts`, `models.json`.
- 10 tests (orchestrator: list, switch by id/S-number with events and run records, S0 sends only the recency window, unknown names shown safely, fallback for a removed strategy with the run's strategy, `!memory` previews exactly the S0 window, `!strategy default` reply, S0 always sends the question; models: memory block validation; packer: window 0). Total 134.

**Changed**
- The strategy is resolved per chat (`resolveStrategy` in `deps.ts`); the answer, the run record and `!memory` use the same one. The recency window comes from `models.json` (was a constant).
- `!settings` shows the strategy as `` `last-n` (S1) (default) `` (and says so when a saved strategy no longer exists).
- Test fixtures: settings objects have `strategyId`; the version-4 upgrade test now builds a complete version-4 schema (it lacked `conversation_settings`, which migration 6 changes).
- Version 1.2.1 -> 1.3.0. Docs: setup guide, developer guide, architecture, decisions, security, README.

**Fixed (independent review):**
- `recentWindow: 0` took the whole history as the window (`slice(-0)` is `slice(0)`), so S0 would silently behave like S1 while runs said `none`. The packer now treats 0 as "no window" (regression test).
- With a window of 0, S0 would send no user message at all. `recentWindow` must now be 1-50 in `models.json`, and the core never uses less than 1 (regression test).
- `!settings` says when a saved strategy no longer exists; `!strategy default` says the chat now follows the default even when the strategy stays the same.
- Stronger tests (see above); stale rows in `docs/developer-guide.md`.

**Verified:** `npm run check` (typecheck, 134 tests, docs and secret checks); independent review (review agent) of the whole change.

**Verified live by the student (2026-12-13, Mattermost + Groq `groq-gpt-oss-20b`):** after `!new`, under S0 the fact message ("var v = 500") fell out of the 4-message window and the model said it did not know `v` (no invented value); after `!strategy s1` all 9 messages were sent and it answered 500. The database showed the runs recorded `none` / `last-n` as used, `strategy_change` events at messages 0 and 8, and the author on every user message. An engineering test, not research data.

**Not verified:** whether `@channel` inside inline code in a bot post is ignored (not visible in the database).

**Observed:** for short prompts the token estimate is about 60-75 tokens below Groq's count (e.g. 97 vs 171), likely a fixed per-request overhead; to calibrate before M5 (see `docs/decisions.md`).

**Security checklist:** new user input: the `!strategy` argument; only known names are accepted, unknown ones are echoed inside a code span with backticks replaced and cut to 40 characters (test). New stored data: the chosen strategy per chat. No new secrets or dependencies.

## 2026-12-13 - v1.2.1 - `MemoryStrategy` interface and shared packer (S1 moved behind it, no behaviour change)

**Why:** M4a decision (2026-12-13): strategies only select memory items; one shared packer builds every prompt, so packing is never a hidden difference between strategies in the experiments. S3-S5 plug in here.

**Added**
- `bot/src/core/memory/types.ts`: `MemoryStrategy` (`id`, `label`, async `select()`), `MemoryItem` (message, source message ids, reason).
- `bot/src/core/memory/lastN.ts`: S1 as a strategy (every message, newest first).
- `bot/src/core/memory/packer.ts`: `packContext()`: system prompt, recency window (4), then the strategy's items, until the next one does not fit; no duplicates; chronological order; returns which items were included.
- 6 tests (`memoryPacker.test.ts`). Total 124.

**Changed**
- `buildMemoryContext()` and `!memory` use the strategy + packer and are async; `CommandHandlers.run` is async. The run's `strategy` comes from `ACTIVE_STRATEGY.id`; `MEMORY_STRATEGY` in `deps.ts` removed.
- `buildContext()` (`core/context/builder.ts`) is now a thin wrapper over the packer; its old tests pass unchanged.
- `!memory` numbers messages by their position in the history (prepares for S3, where sent messages are not one unbroken run). Output unchanged for S1.
- Version 1.2.0 -> 1.2.1 (internal change, nothing new for users). Docs: developer guide, architecture, decisions, README.

**Verified:** `npm run check`: all 118 earlier tests pass unchanged (S1 behaves as before) plus 6 new ones.

**Not verified:** live in Mattermost (expected: answers and `!memory` look exactly as before).

**Security checklist:** no new data, inputs, secrets or dependencies.

## 2026-12-13 - v1.2.0 - Message authors stored (start of M4a)

**Why:** the event-entity graph (S4, decided 2026-12-13) needs `said_by`: who wrote the message a fact came from. Until now the core stored only the role (`user` / `assistant`), not which user. The student approved adding the author now, so data collected from here on already carries it.

**Added**
- Migration 5: `messages.author_ref` and `messages.author_name` - `bot/src/core/storage/sqlite.ts`. Older rows stay NULL (author unknown).
- Neutral `MessageAuthor { ref, name? }` on `NewMessage` / `Message` - `bot/src/core/conversation/types.ts`; saved and loaded by `sqliteStore.ts`.
- `Orchestrator.handleMessage(conversationId, text, author?)`: the optional author is stored on the user message.
- Mattermost adapter: `toMessageAuthor` (`bot/src/adapters/mattermost/author.ts`) builds `mattermost:<user_id>` + username; `MattermostClient.getUsername` looks a username up once per user and caches it while the bot runs; a failed lookup stores the id only and never blocks the reply - `client.ts`, `index.ts`.
- 6 tests: version-4 database upgrade, author save/load, orchestrator stores the author and does not send it to the model, adapter conversion (`storage.test.ts`, `sqliteStore.test.ts`, `orchestrator.test.ts`, new `mattermostAuthor.test.ts`). Total 118.

**Changed**
- Answers are unchanged: the author is not sent to the model yet.
- Bot version 1.1.1 -> 1.2.0. Docs: `docs/security.md` (what is stored, pilot notice), `docs/developer-guide.md`, `docs/architecture.md`, `docs/decisions.md`, `README.md`.

**Verified:** `npm run check` (typecheck, 118 tests, docs and secret checks).

**Not verified:** the username lookup against a real Mattermost (`GET /api/v4/users/{id}`); it has no automated test because it needs a server. To check live: restart the bot, send a DM, then look at the newest row: `sqlite3 bot/data/app.db "SELECT role, author_ref, author_name FROM messages ORDER BY id DESC LIMIT 2"`.

**Security checklist:** new stored data: Mattermost user id and username per user message (section 4 and the pilot notice updated). The username comes from the Mattermost server, not from message text, and is not sent to any model yet; when the extractor uses it (M4b), it is model input and needs a security test. No new secrets or dependencies.

## 2026-12-13 - v1.1.1 - Event-entity graph design for EGM, Zep / Graphiti positioning (docs only)

**Why:** the student asked whether Zep / Graphiti, a temporal knowledge-graph memory for agents, makes the planned event graph (S4 EGM) redundant. After comparing the two, the student decided to keep EGM, adopt Graphiti's validity intervals, and extend EGM with entity nodes (the student's idea), so the design is recorded before M4b.

**Changed (documentation only, no code)**
- `docs/memory-strategies.md` §5: EGM is now an **event-entity graph**: entity nodes (`person`, `project`, `other`), edges `about` and `said_by`, validity intervals `valid_from` / `valid_to`, `supersedes` matched on entity + attribute, entity resolution rules (chat users through platform ids, other names by the extractor), retrieval through entities named in the question, new risks. §7: open choices for entity types, resolution and keyword search (FTS5).
- `docs/related-work.md`: Zep / Graphiti described as the closest related system, with a similar / different table and why it is not used as S4 (marked unverified until the student reads the sources).
- `docs/decisions.md`: 2026-12-13 decisions; Proposed: message author field (migration), Graphiti as an optional external reference, FTS5 keyword search, multi-speaker scenarios.
- `docs/architecture.md`: indexing and retrieval pipelines; planned tables `entities`, `entity_aliases`, new `events` columns, planned `messages.author_ref`.
- `docs/evaluation.md`: hypothesis H6 (entity links help "who said / what about X" questions), multi-speaker scenarios, entity error rate.
- `docs/glossary.md`: Entity, Event-entity graph, Entity resolution, Author reference, Validity interval, Entity error rate; edge types `about`, `said_by`. Armenian terms are proposals for the student to confirm.
- `docs/future-work.md`: Telegram adapter note, cross-platform person linking.
- `README.md`: contribution wording (event-centred member of the temporal graph-memory family; the contribution is the controlled comparison), M4b row, supervisor note.
- Bot version 1.1.0 -> 1.1.1 (`bot/package.json`, `bot/package-lock.json`).

**Not verified:** the Zep / Graphiti comparison comes from the assistant's knowledge, not from the paper or the repository; the student must check it before citing. Nothing about entities is implemented or tested yet.

**What the student must do:** confirm the proposed Armenian terms in the glossary; read the Zep paper and the Graphiti README; decide when to add the message author field (M4a or M4b).

**Security checklist:** no code, data, secrets or dependencies changed. Future note: storing message authors means storing user ids, which must go into `docs/security.md` (privacy) when the migration is built.

## 2026-12-12 - v1.1.0 - `!start` with the bot version, read-only `!memory` preview, version log

**Why:** in the first live test the bot repeated the user's messages. The cause was old echo-bot replies still in the history, which S1 (last-N) kept sending to the model; a way to see what the bot actually sends would have shown this at once. The student also asked for `!start` (alias of `!help`) showing the bot version, and for every change to be logged with a version.

**Added**
- `!memory` - read-only preview of what the active memory strategy (S1, `last-n`) sends with the next message: the selected stored messages (numbered, shortened to 200 characters without cutting an emoji, newest 40 shown), estimated tokens against the budget, how many older messages no longer fit, and how many are archived. Stored text is shown inside a code block, so `@channel` or Markdown in old messages has no effect - `bot/src/core/orchestrator/memory.ts`, `commands.ts`, `commandHandlers.ts`.
- `!start` - alias of `!commands` / `!help`; the list now starts with `Bot version X.Y.Z`. The version is read from `bot/package.json` in `bot/src/index.ts` and passed in as `botVersion` (the core does not read files).
- Version check in `npm run check:docs`: the newest CHANGELOG heading must contain `v<version>` - `bot/src/tools/checkDocs.ts`.
- 8 tests (`orchestrator.test.ts`: `!start`, `!memory` empty / listing / dropped messages match the real call / archived / long messages / no model; `security.test.ts`: no mention or fence break-out, version check). Total 112.

**Changed**
- The orchestrator builds the context through `buildMemoryContext()` (new, in `memory.ts`), the same function `!memory` uses, so the preview shows the same selection (only the user's next message, which also needs room, is not in it yet). Behaviour unchanged.
- Bot version 1.0.0 -> 1.1.0 (`bot/package.json`, `bot/package-lock.json`).
- `CLAUDE.md` rule 9: bump the version with every CHANGELOG entry.

**Scope note:** `!memory` here is only a read-only preview. Viewing derived memory (events, summaries), pinning and `!forget` are still a stretch goal (README section 3) and come after S3-S5 exist.

**Verified:** `npm run check` (typecheck, 112 tests, docs and secret checks).

**Verified live by the student (2026-12-12, Mattermost + Groq):** `!start` and `!memory`; `!new` archived the 14 old messages (echo replies no longer sent); `!model` switch to `groq-qwen3.8-27b` recorded; S1 answered fact questions correctly from the history (ages given 2 to 20 messages earlier, first and 4th user message, "I don't know" for a fact never given). No message had to be dropped yet (largest prompt about 3475 of 4976 tokens), so dropping old messages is still only tested with fakes. Token estimate vs Groq's count in these runs: 3475 vs 3515, 3055 vs 3060, 103 vs 123 (English only; the gap is larger for short prompts).

**Not verified:** dropping messages when the budget is full, in a live chat; the version reading in `index.ts` has no automated test (it runs only at bot start).

**Security checklist:** no new data stored or sent to a provider; `!memory` shows only this conversation's own active messages back into the same chat (archived messages are counted, not shown); stored text cannot trigger mentions or break out of the code block (test). No new secrets, dependencies or tools.

**What the student must do:** restart the bot (`npm run dev` restarts on file changes by itself); in Mattermost try `!start`, then `!memory` before and after `!new`; review the diff and commit.


## 2026-12-08 - Repository brought up to date (M2/M3 code, CI, docs)

**Why:** a review found that the WSL git repository had only the early M1 code (17 tests), while the docs described M2/M3 (104 tests). The code had stayed in the Desktop copy. The student allowed bringing the project up to date once.

**Changed**
- Code from the Desktop copy synced into `bot/` (orchestrator, model registry, `!model`, usage limits and commands, storage migrations, analysis, project checks, 10 new test files, `bot/models.json`, `bot/.env.example`). `bot/.env` and `CLAUDE.md` were not touched (the WSL `CLAUDE.md` is newer).
- `github-ci/` renamed to `.github/` (CI and Dependabot are now active after push); `github-ci/README.md` removed.
- `ws` updated to 8.23.1 (security advisory GHSA-37g9-w4hg-h9qr, high; within the existing `^8.22.0` range) - `bot/package-lock.json`.
- Windows `*:Zone.Identifier` files deleted; pattern added to `.gitignore`.
- `README.md`: status and next steps, coverage, thesis language decided, section 14 replaced by a pointer to `CLAUDE.md`, `CLAUDE.md` in the documentation map. `docs/setup-guide.md`: CI folder note. `docs/HANDOFF.md`, `docs/decisions.md` (sync record, research-design proposals), `docs/ai-usage-log.md`.

**Verified (in the WSL repository, 2026-12-08):** `npm ci`; `npm run check` (typecheck, 104 tests, docs and secret checks) passes; coverage about 86% of lines; `npm audit` finds 0 vulnerabilities; the existing `bot/data/app.db` (schema version 0, 12 messages) upgrades to version 4 with all messages kept (tested on a copy).

**Not verified:** real providers and real Mattermost; CI on GitHub (runs after push); gitleaks and actionlint were not run locally.

**Security checklist:** no new data stored or sent; no new input paths; no new secrets; one dependency update (security fix). Known gaps unchanged.

**What the student must do:** review the diff; commit and merge the branch `sync-desktop-m2-m3`; push and check CI; delete the `bot/.env` copy in the Desktop folder (keys belong only in the WSL `bot/.env`); add any new variable names from `bot/.env.example` to the WSL `bot/.env` (for example `OPENROUTER_API_KEY`); then the live test.

## 2026-10-17 (5) - Working rules for AI assistants updated

**Why:** the student asked to add the policies agreed in this session to the assistant instructions.

**Changed**
- `README.md` section 14 rewritten and grouped: role (co-worker developer and mentor), how to work, approval and change control, quality gate (full checks, tests with every change, independent review, state what was not verified, green CI), documentation, security and privacy, honesty, engineering rules (migrations, runs), delivery workflow (Desktop copy, `.github` workaround, next steps), and a definition of done.
- `README.md` section 15: new rules go into section 14 and the changelog.
- `docs/HANDOFF.md` section 7 points to the rules.

## 2026-10-17 (4) - `!new` keeps messages by default; `!deletemode`

**Why:** the student decided that `!new` should keep the old messages by default (useful for research) and that each chat can choose with a new command.

**Added**
- `!deletemode` (show), `!deletemode keep`, `!deletemode delete`, `!deletemode default` - per chat - `src/core/orchestrator/commandHandlers.ts`, `commands.ts`.
- Migration 4: `messages.archived_at` (archived messages are kept but never sent to a model) and `conversation_settings.delete_mode`.
- `ConversationStore.archive()` and `countArchived()`; `clear()` now deletes only the active history and returns the count - `src/core/conversation/store.ts`, `sqliteStore.ts`.
- `defaultDeleteMode` in `bot/models.json` (optional, default `"keep"`).
- Tests for archiving, delete mode, per-chat setting and config. Total 104.

**Changed**
- `!new` archives (mode `keep`, default) or deletes (mode `delete`) the active history and says how many messages were affected; the reset event records the mode.
- `!settings` shows the delete mode and the number of archived messages.
- Docs: README, setup guide, developer guide, security (privacy section), architecture, glossary, decisions, HANDOFF, ai-usage-log.

**Note:** changing the mode does not delete messages archived earlier. A command to delete archived messages (`!forget`) is still a stretch goal.

## 2026-10-17 (3) - M2 model switching, M3 usage limits, analysis scripts, CI and security

**Why:** the student chose M2, all three kinds of usage limits with specific commands, research analysis scripts, CI/CD, a self-check of the code and security checks (for defense questions about security and privacy).

**Added**
- `!model` (list / switch / `default`), switches recorded with the switch point - `src/core/orchestrator/commandHandlers.ts`, `src/core/conversation/events.ts`.
- Daily quotas and limits: requests and tokens per model (shared), tokens and USD per chat; checked before and after each call - `src/core/usage/limits.ts`; values in `bot/models.json` (`requestsPerDay`, `tokensPerDay`, `limits`).
- Commands `!commands` (alias `!help`), `!usage`, `!tokens`, `!requests`, `!money` (aliases `!models`, `!cost`) - `src/core/usage/report.ts`.
- Migration 3: table `conversation_events`; run columns `prompt_chars`, `prompt_non_ascii_share`, `context_messages`, `dropped_messages`; indexes for daily queries.
- Research analysis: `npm run analyze` and `npm run analyze:eval` - `src/analysis/*` (statistics without external libraries).
- Project checks: `npm run check:docs`, `npm run check:secrets`, `npm run check`, `npm run test:coverage` - `src/tools/*`.
- CI: `.github/workflows/ci.yml` (validated with actionlint), `.github/dependabot.yml`.
- `docs/security.md` (threat model, privacy, known gaps, checklist).
- Tests: `limits`, `security`, `analysis`, `cli`, `e2e` (real bot process with fake Mattermost and fake provider), more storage/model/orchestrator/provider tests. Total 99 (was 45).

**Changed**
- Orchestrator split: `deps.ts` (shared rules) and `commandHandlers.ts`; `!settings` no longer shows usage (see `!usage`).
- Provider adapter: timeout covers the whole response; non-JSON, empty and "reply limit reached" answers become clear errors; API key redacted from error bodies.
- `models.json`: limits and quotas added; gpt-oss-20b reply limit 2048 (reasoning model).
- `modelsConfig.ts`: checks `defaultModel`, `defaultTemperature` (0-2), `warnAtFraction` (above 0, at most 1).
- Mattermost client: 30-second heartbeat; `index.ts` ignores system posts.
- `.gitignore`: `reports`. `package.json`: new scripts, `engines.node >= 22.5`.
- Docs: README, developer guide (full file map), setup guide, architecture, decisions, glossary, evaluation (results format), HANDOFF, ai-usage-log.

**Fixed (found by an independent review agent)**
- A failure after a successful model call was recorded as a failed model call.
- Empty model answers were stored as assistant messages and sent back to the model later.
- Some provider failures (non-JSON body, slow body, empty content) gave a generic or misleading message.
- Paired comparison could pair runs on different models; intervals treated repeated runs of one scenario as independent.
- `!temperature 0x1` was accepted; CSV quoting missed `\r`; a failed migration rollback could hide the original error.

**Not changed (on purpose)**
- `!new` still deleted messages at that point (changed in entry (4)).
- No retry on rate limits; messages sent during a WebSocket reconnect are not caught up.

**Needs the student:** copy files; rename the folder `github-ci` to `.github` (the remote tools may not write `.github` directly; see `github-ci/README.md`); `npm install`, `npm run check`, live test, push and check CI.

## 2026-10-17 (2) - M1: bot answers with real models

**Why:** finish M1 (bot answers through a real model) with the items chosen by the student: orchestrator, per-conversation queue, temperature setting, runs table; plus `!settings`, `!temperature`, `!help`. Free-tier hosted providers first (Groq, OpenRouter).

**Added**
- `bot/models.json` - models, providers, budgets, prices, default temperature, system prompt (Groq gpt-oss-20b default, Groq qwen3.8-27b, OpenRouter gemma-4-31b free; Gemini and Ollama entries disabled).
- `bot/src/modelsConfig.ts` - loads and validates `models.json`.
- `bot/src/core/storage/sqlite.ts` - shared database opening with numbered migrations (`PRAGMA user_version`); new tables `conversation_settings` and `runs`.
- `bot/src/core/conversation/settings.ts` - per-conversation model and temperature.
- `bot/src/core/usage/runs.ts` - one row per model call (tokens, cost, latency, status); summary; cost formula.
- `bot/src/core/models/registry.ts` - which models are usable (enabled + key set), default model, reasons for unavailable ones.
- `bot/src/core/orchestrator/orchestrator.ts` - the pipeline (moved out of `index.ts`), friendly error messages.
- `bot/src/core/orchestrator/commands.ts` - `!help`, `!new`, `!settings`, `!temperature`.
- `bot/src/core/orchestrator/queue.ts` - one message at a time per conversation.
- Tests: `queue`, `storage`, `models`, `orchestrator`; more provider tests. Total 45 (was 17).
- Docs: `docs/developer-guide.md` (file map, conventions), `docs/setup-guide.md` (install, keys, run, troubleshooting), this changelog.

**Changed**
- `providers/types.ts` - `GenerateOptions` (temperature, maxTokens, seed); `ProviderError` with HTTP status.
- `providers/openaiCompatible.ts` - sends optional settings only when set; timeouts and network failures become `ProviderError`.
- `conversation/sqliteStore.ts` - schema moved to `storage/sqlite.ts`; accepts a shared database.
- `config.ts` - adds `MODELS_CONFIG` (default `./models.json`).
- `index.ts` - only wiring; replies come from the orchestrator; tells the user when something fails.
- `.env.example` - provider key variables.
- Docs: README (status, docs map, setup now in setup-guide), decisions, architecture, glossary, HANDOFF, ai-usage-log.

**Not changed (on purpose)**
- `!model` switching stays in M2 (the registry and settings already support it).
- `!new` still deletes the conversation's messages (runs and settings are kept).
- No automatic retry on rate limits yet.

**Needs the student:** provider keys in `bot/.env`; a real test in Mattermost; confirm the free model names still work.

## 2026-10-17 (1) - Documentation restructure

**Why:** align the project description with the refined research focus (EGM/VEGM) and make the docs easier to navigate.

- Main README moved to the repository root; `docs/README.md` became a pointer.
- Added `docs/glossary.md`, `docs/architecture.md`, `docs/memory-strategies.md`, `docs/evaluation.md`, `docs/related-work.md` (unverified draft), `docs/future-work.md`.
- Updated `docs/architecture.mermaid`, `docs/decisions.md`, `docs/HANDOFF.md`, `docs/ai-usage-log.md`.

## 2026-10-04 - M0 and first M1 steps

- Echo bot, Mattermost adapter, SQLite conversation store, `!new`, context builder, OpenAI-compatible provider adapter, 17 tests. (Summarised afterwards from `docs/ai-usage-log.md`.)
