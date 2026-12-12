# Memory strategies

> The research subject. Five strategies, compared under the same token budget, with and without a model switch.
> Terms: `docs/glossary.md`. Pipelines and tables: `docs/architecture.md`. Experiments: `docs/evaluation.md`.

## 1. Overview

| ID | Strategy | Idea in one line | Needs | Role in the study |
|---|---|---|---|---|
| S0 | No memory | Only the recency window | - | Lower baseline |
| S1 | Last-N | Newest messages that fit | - | Main baseline (done) |
| S2 | Rolling summary | Summary of older messages + newest | LLM for summaries | Classic comparison |
| S3 | Vector retrieval | Messages most similar to the question | Embedding model | "Vectors only" |
| S4 | EGM - Event Graph Memory | Relevant events + their links + sources | Extractor LLM + embeddings for events | "Graph" (main contribution) |
| S5 | VEGM - Vector Event Graph Memory | EGM + raw session nodes | All of the above | "Vectors + graph" (main contribution) |

Every strategy also gets the **recency window** (last 2-4 messages), so differences come from long-term memory only.

S3, S4 and S5 form an **ablation**: vectors only / graph / both. This shows which component causes any gain.

Origin of the ideas: the event graph (S4) and the session-node extension (S5) were proposed by the student; the assistant helped structure them (edge types, inactivity-gap sessions, ablation design). See `docs/ai-usage-log.md`.

## 2. S1 - Last-N (baseline, implemented)

Walk from the newest message backwards, add messages while they fit into the budget, stop at the first that does not fit. Implemented in `bot/src/core/context/builder.ts` (7 tests).

Weakness the study expects to show: a fact from early in the conversation disappears as soon as the conversation is longer than the budget.

## 3. S2 - Rolling summary

When the unsummarised part exceeds a threshold, a model writes or updates a short summary. Prompt = summary + newest messages.

Interesting for model switching: the summary is written by one model and read by another (cross-model effect). Two variants to consider: summary written by the active model, or by a fixed summariser model.

Cheap variant: a session node's optional summary (S5) can serve as the summary, so S2 may share code with S5.

## 4. S3 - Vector retrieval

Every message gets an embedding (fixed embedding model). For a question: embed it, compute similarity with all message embeddings of the conversation, take top-k, pack them in chronological order.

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

### Node and edge types (first version, keep small)

- Event types: `fact`, `decision`, `topic`, `open_question`.
- Edges: `source` (event → message), `follows` (earlier → later event in the same topic), `supersedes` (new → old version), `relates_to`, `part_of` (event → topic).
- Each event: short text, optional entity/value (`budget` / `700`), status `current` or `superseded`, time, embedding, source message ids.

### Building

After new messages: the **extractor** (one fixed cheap or local model, temperature 0, strict JSON output) receives the new messages and the recent current events, and returns new events and edges. If a new fact has the same entity as a current fact, the old one becomes `superseded`.

### Answering

```
question → embed → top-k events (by similarity)
         → expand 1-2 hops along edges; always replace a superseded event by its newest version
         → collect source messages (provenance)
         → pack: current facts first, then source excerpts, then recency window
```

### Expected strengths and risks

- + Gives the current value of changed facts (the `supersedes` edge).
- + Compact: few tokens per fact.
- - Extraction errors: a missed fact is lost; an invented fact is harmful. Measured as extraction precision/recall.
- - Maintenance cost: every message goes through the extractor once.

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
| Embedding model | local (Ollama) / hosted | Local, fixed for all experiments (verify availability and quality) |
| top-k and hop depth | k = 3-10, hops = 1-2 | Start k = 5, hops = 1; tune on a separate dev set, not on test scenarios |
| Inactivity gap and size cap | minutes / tokens | Start with values from pilot data; record as config |
| Summary in session nodes | yes / no | Optional; enables cheap S2 |

## 8. Implementation order

1. S1 last-N - done.
2. S3 vector retrieval - builds the embedding infrastructure.
3. S4 EGM - adds extraction and the graph.
4. S5 VEGM - connects 2 and 3 (small step at that point).
5. S2 summary - cheap, last or as a session-node variant.

Minimum for a defendable study: S0, S1, S3, S4, S5. If time runs short, S2 is cut first.
