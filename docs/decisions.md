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

## 2026-12-13 - Zep / Graphiti and the event-entity graph (decided by the student)
- **Keep our own EGM / VEGM; do not replace S4 with Zep / Graphiti.** Why: Graphiti's own search and fact formatting would add a hidden difference to the S3/S4/S5 ablation (same reason as one shared packer); it needs Python and a graph database; it makes several LLM calls per message, which hits free-tier rate limits; and the contribution would shrink to "ran an existing system". It is cited as the closest related system (`docs/related-work.md`). Alternative considered: Graphiti as S4.
- **Validity intervals on events** (`valid_from` / `valid_to`), taken from Graphiti. "Current / superseded" is derived from `valid_to`. Why: the graph can also answer what a value was before.
- **Event-entity graph (idea by the student):** events stay the main nodes; entity nodes `person` / `project` / `other`; edges `about` (extractor) and `said_by` (platform author); `supersedes` matches on entity + attribute. Why: "who said / what about X" questions for team chat; fewer wrong supersedes; a clearer difference from Graphiti's entity-centred design.
- **Chat users are resolved through the platform:** the adapter gives a neutral author reference (`mattermost:<user_id>`, later `telegram:<id>`); the core keeps person entities with aliases and never sees platform ids. Other names and projects are resolved by the extractor, which must reuse existing entity ids. Cross-platform linking of one person is future work.
- **Built in M4b**; M4a (embeddings, S3, session builder, interfaces) is unchanged. These are design decisions only; no code or schema change yet.

## 2026-12-13 - message authors (approved by the student, start of M4a)
- **Every user message stores its author** (migration 5: `messages.author_ref`, `messages.author_name`). Done now, before M4b, so new data already carries authors. The ref is `mattermost:<user_id>` (stable; usernames can change); the name is the username at that time, looked up once per user and cached while the bot runs. If the lookup fails, only the ref is stored and the reply is not blocked. Older rows stay NULL (author unknown; not back-filled). The author is **not sent to the model** yet, so answers are unchanged.
- `handleMessage(conversationId, text, author?)`: the author is optional, so the eval harness can leave it out (or set simulated users later).

## 2026-12-13 - M4a design (decided by the student)
- **Memory interface: strategies select, one shared packer builds the prompt.** Each strategy returns memory items (messages, later events and sessions) with their source message ids and the reason they were picked; one packer adds the system prompt and the recency window and fits everything into the budget. Why: packing must not become a hidden difference between strategies; `!memory` can show why each item was chosen. Alternative: each strategy builds its own prompt (simpler, less fair).
- **Embedding model: local, through Ollama**, fixed for the whole study (exact model chosen after checking current multilingual candidates). Why: free, no rate limits, data stays local, reproducible. Alternative: hosted free embedding API.
- **Strategy per chat: default in `models.json` + `!strategy` command** (settings column, migration). Built in v1.3.0 with S0 (`none`, already part of the study as the lower baseline) and S1; a switch is recorded as a `strategy_change` event with the message count, like a model switch; a saved strategy that no longer exists falls back to the default. Names accepted: the id or the S-number, any case.
- **Packer rules (implemented in v1.2.1):** candidates in order: recency window (newest first), then the strategy's items; a message already in is skipped; the packer **stops at the first item that does not fit** (keeps S1 identical to before); chosen messages are sent in chronological order. Recency window = 4 messages (`memory.recentWindow` in `models.json` since v1.3.0). Open question for S3: whether a large retrieved item should block smaller ones after it (stop) or be skipped (skip-and-continue); to decide before S3 experiments, the same rule for all strategies.
- **Mattermost settings UI (buttons/menus instead of `!` commands, idea by the student): not in the MVP**, a polish item if time allows (`docs/future-work.md`). The commands stay either way; the harness uses text. Note: buttons/menus need Mattermost to call the bot back over HTTP, so the bot would need a small web endpoint.
- **Roles for people (teacher, student, rector, ..., idea by the student):** taken from the Mattermost profile **Position** field, stored on the `person` entity with a validity interval (M4b), shown to the model only as a label ("ashot (student)"). Not stored per message now: the lookup can read it when M4b is built. Rules about whose statement wins by role are not part of the research question.

## 2026-12-13 - embeddings (M4a, approved by the student)
- **Embedding model: `bge-m3` through local Ollama** (1024 dimensions, input up to 8192 tokens, "100+ languages"). Checked live: «Բյուջեն 500 է» vs "The budget is 500" similarity 0.937 vs 0.503 for an unrelated sentence (sanity check, not research data).
- **Never cut text silently:** Ollama by default truncates long input (to 2048 tokens on 0.40.22). We send `truncate: false` and `num_ctx` + `num_batch` = 8192; a longer text is an error, marked (`dims = 0`) and skipped, never retried. Alternative: chunking long messages (later, if it happens in practice).
- **Indexing runs in the background after every answer, for every chat, whatever its strategy, plus a backfill of all chats at start.** Why: switching a chat to S3 later works at once; the maintenance cost is recorded per conversation as runs with `kind = index`. "Catch-up" design: whatever is missing is embedded next time (Ollama down, restart). Archived messages are not embedded.
- **Vectors are derived data:** stored in SQLite (`embeddings`, migration 7), deleted together with their message by a trigger.

## 2026-12-13 - S3 vector retrieval (decided by the student, built in v1.5.0)
- **Unit: single messages**, not a message with its neighbour. Why: the classic vector-retrieval baseline, simplest to explain and compare. Known weakness: short replies ("yes", "the second one") carry little meaning and are rarely found; that is one motivation for S4. "With neighbours" can be added later as a separate ablation (S3 vs S3 + neighbours).
- **Top k = 8** similar messages after the recency window (`memory.topK`, 1-50), tuned later on pilot data, not on test scenarios. The recency window is **not searched**, so all k picks are extra messages (none lost as a duplicate). S3 often uses less of the budget than S1; that is part of the cost result.
- **Embedding server down: answer with the recency window only**, run recorded as `vector:fallback`, so experiments can exclude these answers. Alternative: refuse to answer (cleaner data, worse for chat users).
- **`!memory` with Linux-style options** (student's idea): `!memory <question>` previews the call for that question; `-a` / `--all` lists every ranked candidate with its score and result; `-h` / `--help`; `--` ends the options. Scores belong to `!memory` (what the model sees), not `!usage` (how much it cost).
- Technical: similarity by a plain loop in TypeScript (milliseconds at diploma scale; a vector index is future work); the question's embedding call is recorded as a run (`kind = index`, `strategy = query:vector`) and its vector kept as the message's vector; ties go to the newer message.
- **Still open, now relevant (decide before S3 experiments):** packer "stop at the first item that does not fit" vs "skip it and continue". With S3 a long similar message can block shorter ones after it.
- **Possible later (not now):** `!memory -l` / `--last`: what the last answer actually received; needs storing the selected items per run (schema change).

## 2026-12-15 - session builder (approved by the student, built in v1.6.0)
- **Gap 30 minutes, size cap 2000 tokens** (`memory.sessionGapMinutes`, `memory.sessionMaxTokens`); may be varied as an experiment parameter. A pause of exactly the gap keeps the session; only a longer one splits. A session that reaches the cap closes at once; one message above the cap is a session of its own (messages are never split).
- **Third boundary: `!new`** (close reason `new`): a restarted conversation never continues an old session.
- **The session text is not stored** (the earlier plan in `docs/architecture.md` had `text` and `summary` columns): it is read from the messages of the id range, so there is no second copy of the text. A summary column can be added with S2/S5 if needed.
- **Built synchronously after each answer** (database work only, no model call, so no run is recorded) plus a backfill at start; a failure is logged and caught up with the next answer.
- **Deleting a message deletes its whole session** (trigger), since sessions are derived. Archived messages are grouped too (a `new` boundary where the archive time changes), so sessions can be **rebuilt from scratch** with the same result (delete the rows, build again; also to try another gap or cap in an experiment). Known limitation: if a single message in the middle of an older session were deleted, the rest of it would not be regrouped (no command does this).
- **Closing time** = when the session could not grow any more: `gap` → last message + gap, `size` → last message, `new` → archive time. Independent of when the builder happened to run.
- Not yet: session vectors and their use (S5), closing idle sessions by a timer (now at the next answer or at start; needed when extraction runs at session close, M4b).

## 2026-12-15 - S2 rolling summary (decided by the student, built in v1.7.0)
- **Rolling summary combined with S1** (the student's design): new version = model(previous version + the next older messages); then every message after the summary that fits. Only messages outside the recency window are summarized.
- **Writer:** `groq-gpt-oss-20b` by default (`memory.summaryModel`), changeable per chat with `!summary model <name>`. Temperature 0; each version records its model.
- **When and how long:** an update once about 2000 tokens of older messages are not covered (`memory.summaryChunkTokens`), target length 600 tokens (`memory.summaryMaxTokens`, asked for in the prompt).
- **Where it is used:** always with S2; with other strategies only after `!summary on` (runs `<strategy>+summary`, so experiments can tell them apart). Summaries are written only for chats that use them.
- **Stored:** every version (migration 9), for the drift analysis; versions from before `!new` are kept but not used; deleting a covered message deletes the versions that contain it.
- **Sent as a labelled user message**, never as a system message (prompt-injection safety: it is written from user text).
- **A message longer than a chunk is cut in the summary prompt** (marked `[...cut]`, the stored message is not changed), so one huge paste cannot block all later updates. This differs from embeddings, where too-long text is never cut (`docs/decisions.md`, 2026-12-13), because a summary is lossy anyway.
- **Guards (from the independent review):** summary calls stop at `limits.warnAtFraction` of the model's daily quota and make at most 2 calls per update; a summary longer than twice the target is cut; a version is saved only if its messages are still active.
- Moved forward from M4c: cheap to build and useful as a classic comparison and as an add-on.

## Proposed, waiting for the student's decision
- **Per-chat limits and `!usage` count answers only; per-model provider quotas count every call (answers in v1.4.0; quotas changed in v1.7.0; student to confirm).** v1.7.0: summary calls go to a hosted chat model (Groq), whose free daily quota belongs to the API key and counts every request, so `requestsPerDay` / `tokensPerDay` per model and `!requests` now count `kind = index` runs too (embedding runs of local Ollama appear only in the totals, not as a configured model).
  v1.4.0: Why: the first message after the upgrade embeds a long chat's whole backlog, which could push it over `tokensPerDayPerConversation` and block the user for background work. Maintenance runs (`kind = index`) stay in the `runs` table for the research analysis (H4). Open: when maintenance costs money (hosted extractor, M4b), it may need its own limit or count toward the USD limit; a separate "maintenance" line in `!usage` is possible.
- **Vectors of sessions and events (S4/S5) need their own cleanup** when their source messages are deleted; the v1.4.0 trigger covers message vectors only.
- **Research design (from the 2026-12-08 review):** add a no-switch condition with the second model (A->A, B->B, A->B), so switch loss is not confused with model B being weaker.
- **Research design:** automatically check that every planted fact appears in the simulated user's messages before a scenario is used.
- **Research design:** calculate the number of model calls of the full experiment (including extraction) against free-tier daily quotas before M5.
- **Research design:** the harness forces temperature 0 (the chat default in `models.json` is 0.7) and records it.
- `EventExtractor` interface (M4b; draft in docs/architecture.md).
- **Graphiti as an external reference point** (stretch, M5, only if time): a small run on a subset of scenarios, reported separately from the ablation. Cost: Python service and a graph database, about 1-2 weeks, many LLM calls.
- **User-correctable memory: pinned notes (idea by the student, 2026-12-15; not now).** A user who sees that the running summary lost an important fact adds it, e.g. `!summary add <fact>` / `!summary remove <n>`. Design if built: the notes are a separate list that the summarizer never rewrites (a fact typed into the summary text could be dropped again by the next rolling update); sent next to the summary as a labelled user-role message; every add/remove recorded as an event; runs that use notes get their own strategy label (e.g. `summary+notes`), so experiments leave them out or compare them, like `:fallback` runs. Why not now: human corrections would mix into S2's results, so S2 would no longer be an automatic strategy comparable with S3-S5; fact loss of the summary is measured better and repeatably by the harness (planted facts, retention checks). Useful for the pilot (trust, user control) and as a pilot metric ("how often users had to correct memory"); overlaps with S4, where a user-added fact is a `fact` event, so it may fit better in M4b. Thesis: limitations / future work.
- **Keyword search (SQLite FTS5) next to vectors** for events and entity names.
- **Multi-speaker scenarios** in the evaluation to test `said_by` / `about` (hypothesis H6 in `docs/evaluation.md`).
- Retry with backoff on rate limits (429), honouring `Retry-After`.
- Catch up on messages missed during a WebSocket reconnect.
- An ESLint setup with security rules (adds dev dependencies).
- Typing indicator in Mattermost while the model is working.
- **Token estimate: add a fixed per-request overhead** (seen live 2026-12-13: short prompts estimated about 60-75 tokens below Groq's count for `groq-gpt-oss-20b`, e.g. 97 vs 171; long prompts were close). Measure per model with `npm run analyze` (token calibration table) before M5, because the experiments use small fixed budgets (1k tokens: about 7% error).
- **Say when an answer was cut at the reply limit** (seen live 2026-12-12: a `groq-qwen3.8-27b` answer stopped mid-sentence at exactly 1024 output tokens and was shown as if complete). Options: add a note such as "_answer cut at reply limit_" when the provider reports `finish_reason: length`, and/or raise `maxOutputTokens` (which shrinks the history budget).

## Pending
- "Special system prompts" idea (student to describe); currently one system prompt in `models.json`.
- The extractor model (embedding model decided: bge-m3).
- Extraction timing (per message / per session close / batch).
- Inactivity gap and size cap values.
- Final edge types for the event graph (draft in docs/memory-strategies.md, extended with entities on 2026-12-13).
