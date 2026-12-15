# Memory strategies

> The research subject. Five strategies, compared under the same token budget, with and without a model switch.
> Terms: `docs/glossary.md`. Pipelines and tables: `docs/architecture.md`. Experiments: `docs/evaluation.md`.

## 1. Overview

| ID | Strategy | Idea in one line | Needs | Role in the study |
|---|---|---|---|---|
| S0 | No memory | Only the recency window | - | Lower baseline |
| S1 | Last-N | Newest messages that fit | - | Main baseline (done) |
| S2 | Rolling summary (implemented) | Summary of older messages + newest | LLM for summaries | Classic comparison |
| S3 | Vector retrieval | Messages most similar to the question | Embedding model | "Vectors only" |
| S4 | EGM - Event Graph Memory | Relevant events + their entities and links + sources | Extractor LLM + embeddings for events | "Graph" (main contribution) |
| S5 | VEGM - Vector Event Graph Memory | EGM + raw session nodes | All of the above | "Vectors + graph" (main contribution) |

Every strategy also gets the **recency window** (last 2-4 messages), so differences come from long-term memory only.

S3, S4 and S5 form an **ablation**: vectors only / graph / both. This shows which component causes any gain.

Origin of the ideas: the event graph (S4) and the session-node extension (S5) were proposed by the student; the assistant helped structure them (edge types, inactivity-gap sessions, ablation design). On 2026-12-13 the student extended EGM with entity nodes (event-entity graph); validity intervals were adopted from Zep / Graphiti, the closest related system. See `docs/ai-usage-log.md` and `docs/related-work.md`.

## 2. S1 - Last-N (baseline, implemented)

Walk from the newest message backwards, add messages while they fit into the budget, stop at the first that does not fit. Implemented in `bot/src/core/context/builder.ts` (7 tests).

Weakness the study expects to show: a fact from early in the conversation disappears as soon as the conversation is longer than the budget.

## 3. S2 - Rolling summary

**Implemented in v1.7.0** (`bot/src/core/memory/summary.ts`, `bot/src/core/summaries/`). Decided by the student (2026-12-15):

- **Rolling:** new version = model(previous version + the next older messages not covered yet). Older = outside the recency window; the window is never summarized, because it is sent raw anyway.
- **When:** in the background after an answer, once about `memory.summaryChunkTokens` (default 2000) of older messages are not covered; a long backlog (e.g. after switching a chat to S2) is summarized in chunks of that size, one model call each, at most 2 calls per answer, and never beyond 80% of the model's daily quota (the rest is kept for answers). Target length `memory.summaryMaxTokens` (default 600), asked for in the prompt; a longer summary is cut at twice the target.
- **Who writes it:** `memory.summaryModel` (default `groq-gpt-oss-20b`), changeable per chat with `!summary model <name>`; each version records its model (cross-model effect: written by one model, read by another).
- **Prompt:** system prompt, then the summary as a **labelled user message** (never a system message: it is written from what users typed), then every message after the summary that fits, in order. Until the first version exists, S2 behaves like S1.
- **Add-on:** `!summary on` sends the summary with any other strategy too (runs then say e.g. `vector+summary`); S2 always uses it.
- **Stored:** every version (table `summaries`, migration 9; saved only if its messages are still active, so `!new` during an update leaves nothing behind), so the analysis can follow how facts survive or get lost from version to version. Each call is a run (`kind = index`, `strategy = summary:update`, temperature 0). A failed call keeps the previous version; the next answer tries again. Versions from before `!new` are kept but never used; deleting a covered message deletes the versions that contain it.
- One message longer than a chunk is cut to about the chunk size in the summary prompt (stays stored in full).

Expected weaknesses: details are compressed away (numbers, exact wording); drift - every rewrite can lose or distort a fact, and errors carry into all later versions; an extra model call per chunk (cost, free-tier quota). Expected strength: updated facts can be kept as one current value ("budget: 700 (earlier 500)").

With an add-on, an older message can reach the model twice (in the summary and as a retrieved message); this is accepted and visible in `!memory`. S1 + summary repeats the covered messages whenever they fit, so the meaningful add-ons are S0 + summary and S3 + summary (and S4/S5 later).

Not built: user corrections of the summary (proposed as separate "pinned notes", see `docs/decisions.md`).

## 4. S3 - Vector retrieval

**Implemented in v1.5.0** (`bot/src/core/memory/vector.ts`). Every message gets an embedding (bge-m3 through local Ollama, fixed for the study). For a question: embed it, compute cosine similarity with the embeddings of the conversation's messages **outside the recency window**, take the top k (default 8, `memory.topK`) as single messages, most similar first; the shared packer adds them after the window and sends everything in chronological order. If the embedding server is down, only the recency window is sent and the run is marked `vector:fallback`. `!memory -a <question>` shows the full ranking with scores.

Known weakness of single messages: short replies ("yes", "the second one") have little meaning of their own and are rarely found.

Expected weakness: for updated facts it finds both the old and the new value (both are similar to the question) and has no notion of which is current.

## 5. S4 - EGM (Event Graph Memory)

### Idea

Raw messages stay in the database unchanged. On top of them, an **event graph** is built: nodes are events (facts, decisions, topics, open questions); edges link events to each other and to their source messages. To answer, the system searches the graph instead of the message history and fetches only the pieces it points to.

```
MESSAGES   #3 "budget is 500"      #12 "deadline May 5"      #25 "ok, budget 700 then"
              ▲ source                ▲ source                   ▲ source
EVENTS     [FACT budget=500] ──supersedes◄── [FACT budget=700]
                 └──part_of──► [TOPIC project plan] ◄──part_of──┘
                                      ▲ part_of
                               [FACT deadline=May 5]
```

### Event-entity graph (design decided 2026-12-13)

Events stay the main nodes. **Entities** (people, projects, other things) are a second kind of node that events are attached to, so the graph can also answer "what did Marc say about the diploma?" or "what was decided for project X?". The entity idea was proposed by the student; validity times were taken from Zep / Graphiti (see `docs/related-work.md`).

```
[PERSON Ashot] ◄─said_by─ [DECISION budget=700] ─about─► [PROJECT Diploma]
                               │ supersedes                     ▲ about
                               ▼                                │
                         [FACT budget=500] ─────────────────────┘
                         valid: Dec 1 → Dec 10
```

### Node and edge types (first version, keep small)

- Event types: `fact`, `decision`, `topic`, `open_question`.
- Entity types: `person`, `project`, `other`.
- Edges:
  - `source` (event → message): provenance.
  - `about` (event → entity): from the extractor.
  - `said_by` (event → person): from the author of the source message, given by the platform (no LLM).
  - `supersedes` (new → old version), `follows` (earlier → later event in the same topic), `relates_to`, `part_of` (event → topic).
- Each event: short text, optional attribute/value (`budget` / `700`), **validity interval** `valid_from` / `valid_to` (`valid_to` empty = still current; "current/superseded" is derived from it), time, embedding, source message ids.
- Each entity: type, canonical name, embedding of the name, aliases.
- A `person` may have a **role** (teacher, student, rector, ...) from the Mattermost profile Position field, with a validity interval; the model sees it only as a label ("ashot (student)"), no rules about whose statement wins.

### Resolving entities (who or what is meant)

- **Chat users** are resolved by the platform, not by the LLM: the adapter turns the message author (and `@mentions`) into a neutral reference such as `mattermost:<user_id>` (later `telegram:<id>`) plus a display name. The core keeps one `person` entity per reference in an alias table and never sees platform ids directly, so a second platform only has to fill the same field. Linking the same human across platforms is future work.
- **Everything else** (names in plain text, people who are not chat users, projects) is resolved by the extractor: it receives the list of existing entities and must reuse their ids; names are normalised (case, spaces). No fuzzy merging in the first version.

### Building

After new messages: the **extractor** (one fixed cheap or local model, temperature 0, strict JSON output) receives the new messages (with their authors), the recent current events and the existing entities, and returns new events, entities and edges. If a new fact has the same **entity + attribute** as a current fact, the old one gets `valid_to` set and a `supersedes` edge from the new one. Matching on entity + attribute (instead of a free-text entity string) keeps "budget" of project A from replacing "budget" of project B.

### Answering

```
question → embed → top-k events (by similarity)
         + entities named in the question (by name or embedding) → their current events
         → expand 1-2 hops along edges; always replace a superseded event by its newest version
         → collect source messages (provenance)
         → pack: current facts first, then source excerpts, then recency window
```

### Expected strengths and risks

- + Gives the current value of changed facts (the `supersedes` edge and validity interval), and can also say what the value was before.
- + Answers "who said / what about X" questions through `said_by` and `about`.
- + Compact: few tokens per fact.
- - Extraction errors: a missed fact is lost; an invented fact is harmful. Measured as extraction precision/recall.
- - Entity resolution errors: one person split into two entities, or two merged into one. Measured as an entity error rate.
- - Maintenance cost: every message goes through the extractor once.
- - In a one-to-one chat `said_by` adds little; its value shows only in multi-speaker conversations.

## 6. S5 - VEGM (Vector Event Graph Memory)

### Idea

EGM plus a second level of nodes: **sessions**. Consecutive messages are grouped into sessions; each closed session is stored as raw text (+ optional summary) with an embedding and becomes a node. Events link to the session they came from.

```
SESSIONS  [S1 10:00-10:07] ──next──► [S2 10:31-10:40] ──next──► [S3 ...]
               │ contains                 │ contains
EVENTS    [FACT budget=500] ──────superseded by──────► [FACT budget=700]
```

Answering searches **both** levels: events give precise current facts; session nodes give the raw surrounding text ("why it changed") and catch facts the extractor missed.

### Session boundaries

Not fixed clock windows (they cut topics arbitrarily). A session closes after an **inactivity gap** (no messages for X minutes) or when it reaches a **size cap** (about N tokens). X and N are configuration values and can be varied as an experiment parameter. Topic-shift detection is future work.

**Built in v1.6.0** (`bot/src/core/sessions/`): X = 30 minutes, N = 2000 tokens; `!new` also closes a session. Session vectors and the S5 strategy itself come later.

Sessions are stored as database rows, not as separate files.

### Packing rule (avoid duplicates)

1. current facts from events;
2. session excerpts not already covered by selected events' source messages;
3. recency window;
4. stop at the budget.

### Expected strengths and risks

- + Recall safety net over EGM; context for decisions.
- + Session nodes are cheap (embedding only, no LLM unless a summary is wanted).
- - More tokens per answer than EGM; two indexes to keep in sync.

## 7. Design choices still open

| Question | Options | Default proposal |
|---|---|---|
| Extraction timing | after every message / batch every N messages / at session close | At session close (cheaper; matches S5); compare with per-message if time allows |
| Extractor model | active chat model / fixed model | Fixed cheap or local model (removes a confounder) |
| Embedding model | local (Ollama) / hosted | **Decided:** bge-m3 through local Ollama, fixed for all experiments (v1.4.0) |
| top-k and hop depth | k = 3-10, hops = 1-2 | **S3: k = 8** (student, 2026-12-13, `memory.topK`); hops = 1 for S4; tune on a separate dev set, not on test scenarios |
| Inactivity gap and size cap | minutes / tokens | Start with values from pilot data; record as config |
| Summary in session nodes | yes / no | Optional; enables cheap S2 |
| Entity types | person/project/other / richer types | Keep three for the first version |
| Entity resolution for text names | extractor reuses ids / plus fuzzy or embedding merging | Extractor reuses ids + name normalisation; measure errors before adding more |
| Keyword search next to vectors | vectors only / vectors + SQLite full-text search (FTS5) | Option to try for events and entity names (idea also used by Graphiti); decide after first S4 results |

## 8. Implementation order

1. S1 last-N - done.
2. S3 vector retrieval - done (embeddings v1.4.0, retrieval v1.5.0).
3. S2 rolling summary - done (v1.7.0, built earlier than planned because it was cheap and also works as an add-on).
4. S4 EGM - adds extraction and the graph.
5. S5 VEGM - connects S3 and S4 (small step at that point).

Minimum for a defendable study: S0, S1, S3, S4, S5; S2 is now available as a classic comparison.
