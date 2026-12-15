# Architecture and pipelines

> Detailed technical description. Overview and status are in the root `README.md`; terms are in `docs/glossary.md`; memory strategies in `docs/memory-strategies.md`.
> Items marked **(proposed)** are not yet confirmed by the student; when confirmed, move them to `docs/decisions.md`.

## 1. Layers

```
EXTERNAL     Mattermost (chat UI, self-hosted)           AI models (hosted + Ollama, Claude optional)
                │  WebSocket in / REST out                        ▲  HTTP (OpenAI-compatible)
OUR SERVICE  Platform adapter ──► ORCHESTRATOR ──────────► Provider adapters
             + text commands          │
                                      ├─ Model router            (which model is active)
                                      ├─ Memory strategies   ◄── RESEARCH SUBJECT
                                      │    S1 last-N · S2 summary · S3 vector · S4 EGM · S5 VEGM
                                      ├─ Memory indexer          (sessions, embeddings, event graph)
                                      ├─ Context builder         (token budget, packing)
                                      └─ Usage & cost tracker    (measurement, budgets)
                                      │
DATA         SQLite: messages · conversations · runs · sessions · events · edges · embeddings
                                      ▲
SEPARATE     Evaluation harness: calls the orchestrator directly (no Mattermost) → thesis results
CROSS-CUT    Configuration · secrets (.env) · privacy and consent
```

Two external systems (Mattermost, model providers) are connected through **adapters**. Everything between them is the **core**, which speaks only the neutral message format. This gives:

- **Model switching** without converting history: only the outgoing translation changes.
- **Platform independence**: another chat platform, or the evaluation harness, needs only a new adapter.
- A clear answer to "why not extend Mattermost Agents": the research subject lives in a reusable, testable core.

## 2. Components

| Component | Responsibility | Must not | Status |
|---|---|---|---|
| Platform adapter (Mattermost) | WebSocket events, filter (own posts, DMs only, empty), map channel to conversation id, post replies | Contain AI or memory logic | Done |
| Text commands (core, `orchestrator/commands.ts`, `commandHandlers.ts`) | `!commands`, `!new`, `!deletemode`, `!settings`, `!temperature`, `!model`, `!strategy`, `!usage`, `!tokens`, `!requests`, `!money`, `!memory`; later `!forget` | Bypass the orchestrator | Done |
| Orchestrator (`core/orchestrator/`) | Run the pipeline steps in order; one entry point used by both Mattermost and the eval harness; per-conversation queue | Know Mattermost or provider formats | Done |
| Conversation store | Save and load neutral messages | Change stored messages | Done, 5 tests |
| Model registry / router (`core/models/registry.ts`) | Usable models from `models.json` + keys; active model per conversation (settings); switches recorded as events | Hard-code model names or prices | Done |
| Memory strategies | Choose context items for a question (S1-S5) | Call a provider directly (use injected interfaces) | `MemoryStrategy` interface + shared packer done (`core/memory/`); S1 done |
| Memory indexer | Build derived indexes after messages arrive: sessions, embeddings, events and edges | Block the reply to the user | Message embeddings done (`core/embeddings/`, v1.4.0); sessions done (`core/sessions/`, v1.6.0); events later |
| Context builder | Pack system prompt + selected items + recency window into the token budget | Exceed the budget | Done for S1, 7 tests |
| Token counter | Estimate tokens before sending | Be trusted without calibration | Placeholder heuristic |
| Provider adapters | Neutral messages → provider API → text + usage; temperature, max tokens, seed | Make access or budget decisions | OpenAI-compatible done and wired |
| Usage & cost tracker (`core/usage/`) | Record each run; compute cost; daily quotas and limits; warnings; usage reports | Store prompts or secrets in logs | Done |
| Evaluation harness | Scenarios, simulated users, switch, quiz, judge, reports | Run inside the live bot | Not started |

All tests: 99 passing, typecheck clean (2026-10-17). File-by-file description: `docs/developer-guide.md`.

## 3. Main pipeline: one user message (target)

```
User writes in a DM
 ①  Mattermost → WebSocket "posted" → platform adapter
       ignore own posts, non-DM, empty; conversationId = "mattermost:<channel_id>"
 ②  Command? (!new, !model, ...) → handle, reply, stop
 ③  per-conversation queue: wait for the previous message of this conversation
 ④  Store user message (neutral format)                       → SQLite messages
 ⑤  Router: active model, its context window and price          ← config
 ⑥  Budget check (money): over the limit → polite refusal
 ⑦  Memory strategy selects context items for this question      ← RESEARCH
 ⑧  Context builder packs: system prompt → memory items → recency window → question
       too large → ContextTooLargeError → friendly message
 ⑨  Provider adapter → model → text + usage
 ⑩  Store assistant message (with modelId); (proposed) store a run row
 ⑪  Cost tracker: add cost, warn near the limit
 ⑫  Platform adapter posts the reply
 ⑬  Memory indexer (after the reply, not blocking): update session, embeddings, events
```

Implemented (M1-M3): ①-⑫ with S1 only in ⑦; the limit check ⑥ runs before the call and again after it (warnings). Next: ⑦ for S2-S5 and ⑬ (M4).

## 4. Model switch

```
messages 1-40 answered by model-a
user: "!model model-b"  → router: active = model-b   (stored history unchanged)
message 41 → the strategy rebuilds context from the SAME history for model-b's window and budget
```

Nothing is converted at switch time. What changes is what fits into the new budget and how the new model interprets memory written by the old one (for example a summary written by model-a). Derived indexes (embeddings, events) do not depend on the chat model; they depend only on the fixed embedding and extractor models.

## 5. Memory indexing pipeline (for S3-S5)

Runs after the reply, so the user never waits for it.

```
new messages
  ├─► Session builder: append to the open session; close it after the inactivity gap or size cap
  │      closed session → raw text (+ optional short summary) → embedding → session node
  ├─► Embedder: message embeddings (S3) and session embeddings (S5)
  └─► Event extractor (fixed cheap/local LLM): new messages (with authors) + recent events + known entities
         → new events (fact / decision / topic / open question) and entities (person / project / other)
         → edges: source, contains, follows, supersedes, relates_to, part_of, about, said_by
         → event embeddings
  every step records its maintenance cost as a run (kind = "index")
```

Rules:
- Messages are the **source of truth**. Sessions, embeddings, events and edges are derived and can be rebuilt from messages at any time (`rebuild-index` script, planned).
- Deleting a message (or `!forget`) deletes or marks its derived items.
- Extraction timing (after every message vs in batches) is an open design choice; see `docs/memory-strategies.md`.

## 6. Retrieval and packing pipeline

```
question
  → strategy.select(question, budget)
       S1: newest messages that fit
       S2: summary of older part + newest messages
       S3: embed question → top-k similar messages
       S4: embed question → top-k events (+ current events of entities named in the question)
           → follow edges (supersedes → newest) → source messages
       S5: S4 + top-k session nodes → merge
  → items with provenance (source message ids) and priority
  → context builder:
       1. system prompt
       2. current facts / events (S4, S5)
       3. retrieved excerpts / session text (S3, S5) or summary (S2)
       4. recency window (last 2-4 messages, all strategies)
       5. the question
     remove duplicates (same source message id), stop at the budget
```

## 7. Data model

| Table | Columns (draft) | Status |
|---|---|---|
| `messages` | id, conversation_id, role, content, model_id, created_at, archived_at, author_ref, author_name (set by `!new` in keep mode; archived messages are never sent to a model) | Exists (archived_at since migration 4; author_ref, author_name since migration 5, for `said_by` in S4; NULL for older rows) |
| `conversations` | id, platform_ref, active_model, strategy, started_at, closed_at | Not needed for now: `!new` archives with `messages.archived_at` instead |
| `conversation_settings` | conversation_id, model_id, temperature, delete_mode (`keep`/`delete`), strategy_id, summary_enabled (NULL = only with S2, 1 = add-on on, 0 = off), summary_model_id, updated_at | Exists (M1, delete_mode since migration 4, strategy_id since migration 6, summary columns since migration 9) |
| `conversation_events` | id, conversation_id, type (`model_switch`/`temperature_change`/`conversation_reset`/`strategy_change`/`summary_change`), details (JSON), message_count, created_at | Exists (M2) |
| `runs` | id, conversation_id, kind (`answer`/`index`), model_id, provider_model, strategy, temperature, est_input_tokens, input_tokens, output_tokens, cost_usd, latency_ms, status, error, prompt_chars, prompt_non_ascii_share, context_messages, dropped_messages, created_at | Exists (M1, extended M2) |
| `sessions` | id, conversation_id, first_message_id, last_message_id, message_count, est_tokens, started_at, ended_at, closed_at, close_reason (`gap`/`size`/`new`); text read from the messages, not copied; triggers delete a session with its messages and a session's vector with the session | Exists (migration 8, v1.6.0) |
| `summaries` | id, conversation_id, first_message_id, through_message_id, content, est_tokens, model_id, created_at; every version kept (rolling: each covers first..through); a trigger deletes the versions that cover a deleted message | Exists (migration 9, v1.7.0) |
| `events` | id, conversation_id, type, text, entity_id, attribute, value, valid_from, valid_to (empty = current), created_at | Planned (S4) |
| `entities` | id, conversation_id, type (`person`/`project`/`other`), name, created_at | Planned (S4) |
| `entity_aliases` | entity_id, alias (normalised name or neutral author ref such as `mattermost:<user_id>`) | Planned (S4) |
| `edges` | from_kind, from_id, type, to_kind, to_id (types include `about`, `said_by`) | Planned (S4, S5) |
| `embeddings` | item_kind (`message`/`session`/`event`/`entity`), item_id, model, dims (0 = too long, skipped), vector (BLOB, 32-bit floats), created_at; a trigger deletes a message's vector with the message | Exists (migration 7); filled for messages |
| `pinned_facts` | id, conversation_id, text, source_message_id | Optional ("pinned notes", proposed 2026-12-15, see `docs/decisions.md`) |

At diploma scale (thousands of items) vector similarity can be computed in TypeScript over vectors loaded from SQLite. A SQLite vector extension can be considered later only if measurements show a need and it works with `node:sqlite` (not verified).

## 8. Proposed code layout

```
bot/src/
├─ index.ts                       # wiring only
├─ config.ts
├─ adapters/mattermost/           # platform adapter + command parsing
└─ core/
   ├─ orchestrator.ts             # (proposed) handleMessage(conversationId, text) → reply
   ├─ conversation/               # types, store, sqliteStore   (exists)
   ├─ providers/                  # types, openaiCompatible      (exists)
   ├─ router/                     # active model per conversation
   ├─ usage/                      # runs, prices, budgets
   ├─ context/                    # tokenCounter, builder/packing (exists)
   └─ memory/
      ├─ types.ts                 # MemoryStrategy, Embedder, EventExtractor interfaces
      ├─ strategies/              # lastN, summary, vector, egm, vegm
      └─ index/                   # sessions, embeddings, eventGraph
eval/                             # harness, scenarios, reports (separate entry point)
```

Interfaces (draft, to be refined when M4 starts):

```ts
interface MemoryStrategy {
  readonly name: 'last-n' | 'summary' | 'vector' | 'egm' | 'vegm';
  select(input: {
    conversationId: string;
    question: string;
    budgetTokens: number;
    counter: TokenCounter;
  }): Promise<MemoryItem[]>;
}

interface MemoryItem {
  kind: 'message' | 'summary' | 'session' | 'event' | 'pinned';
  text: string;
  sourceMessageIds: number[];   // provenance
  priority: number;             // used by the packer
}

interface Embedder { embed(texts: string[]): Promise<number[][]>; readonly model: string; }
interface EventExtractor { extract(newMessages: Message[], recentEvents: EventNode[]): Promise<Extraction>; }
```

## 9. Architecture rules

1. Only `adapters/mattermost/` knows Mattermost. Only provider adapters know API formats.
2. The core speaks the neutral format; conversion happens only at the edges.
3. Messages are the source of truth; indexes are derived and rebuildable.
4. Strategies get models through interfaces (`Embedder`, `EventExtractor`, `ModelProvider`), so tests use fakes.
5. Models, prices, context windows, budgets, gap and size parameters live in configuration.
6. Every model call (answer or indexing) is recorded as a run.
7. Message content is data, never instructions (prompt injection).
8. Secrets only in `.env`; no prompts or keys in logs.
