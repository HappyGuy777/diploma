# Related work (draft notes)

> **Status: unverified list.** Names and years below were recalled during a discussion, not checked. Before citing anything, open the original paper or official page, confirm authors, year, venue and what it actually claims, then move the entry to the "Verified" section with a short note in your own words.

## How this project differs (draft wording)

Graph- and vector-based memory for LLMs is an active field. The contribution here is **not** a new memory system in general, but a **measured comparison of memory strategies, including an event-graph memory and its vector/session variant, for preserving facts (including changing facts) when the model is switched mid-conversation under a fixed token budget, inside team chat.**

Do not claim: "nothing similar exists", "mine is better".

### Closest system: Zep / Graphiti (comparison discussed 2026-12-13, not yet verified)

> From the assistant's knowledge, not checked against the sources. Before citing: read the Zep paper (Rasmussen et al., "Zep: A Temporal Knowledge Graph Architecture for Agent Memory", around January 2025) and the Graphiti repository README, then correct this section and move the entry to "Verified".

EGM belongs to the same family as Zep / Graphiti (and the graph mode of mem0). The thesis should present it as **a lightweight, event-centred variant of temporal graph memory, built for a controlled comparison**, not as a new kind of memory.

Similar:
- an LLM extracts facts from chat messages into a graph;
- a changed fact makes the old one out of date (Graphiti: validity times on the fact; EGM: `supersedes` plus a validity interval, adopted from Graphiti);
- raw messages are kept as the source of truth, with links from facts back to them (Graphiti: "episodes"; EGM: `source` edges);
- search combines meaning (embeddings) with graph links.

Different:

| | EGM / VEGM (this project) | Graphiti (as understood, to verify) |
|---|---|---|
| Main nodes | Events (fact, decision, topic, open question); entities are anchors | Entities; facts are edges between entities |
| Changed facts | Explicit `supersedes` chain + validity interval | Validity times on edges (two timelines: when true, when recorded) |
| Speakers | `said_by` from platform user ids, no LLM | Extracted like other entities (to verify) |
| Extraction | Once per closed session (planned) | Per episode, several LLM calls (entities, deduplication, facts, contradictions) |
| Raw text | VEGM session nodes grouped by inactivity gap, searched as a safety net | Episodes, mainly as provenance (to verify whether they are searched) |
| Prompt building | One shared packer and fixed token budget for all strategies | Returns facts; prompt building left to the application |
| Stack | TypeScript + SQLite inside the bot | Python + a graph database (Neo4j, FalkorDB, Kuzu, ...) |
| Goal | Measure fact loss across **model switches** under a fixed budget | General long-term memory for agents |

Why it was not used as S4: its own search and fact formatting would add a hidden difference to the S3/S4/S5 ablation; a second language and a graph database; several LLM calls per message would hit free-tier rate limits. Running Graphiti as an external reference point is an optional stretch idea (`docs/decisions.md`, Proposed).

## Candidates to check

### Long-context behaviour of LLMs
- "Lost in the Middle" - models use information at the start and end of long contexts better than in the middle (Liu et al., around 2023). Motivates selecting context instead of sending everything.

### Memory systems for LLM agents and assistants
- MemGPT / Letta - OS-like memory management (paging between context and external storage).
- Generative Agents (Park et al., around 2023) - memory stream with recency, importance and relevance scoring, plus reflection.
- mem0 - memory layer for assistants; reportedly has a graph mode.
- A-MEM - agentic memory with linked notes.
- Framework memory modules (for example in LangChain / LlamaIndex): buffer, summary, vector memory - the classic strategies S1-S3.

### Graph-based retrieval
- GraphRAG (Microsoft, around 2024) - builds a knowledge graph and community summaries from documents.
- HippoRAG (around 2024) - knowledge-graph retrieval inspired by human memory.
- Zep / Graphiti - temporal knowledge graph for agent memory; facts with validity over time. **Closest related system**; see the comparison above.

### Benchmarks for long-term conversational memory
- LoCoMo (around 2024) - very long multi-session conversations with memory questions.
- LongMemEval (around 2024) - benchmark for long-term memory of chat assistants, including knowledge updates. Its knowledge-update question type matches H2; consider borrowing its question types.
- These may provide methodology (question types, update handling) and possibly data for the evaluation.

### Evaluation methodology
- LLM-as-a-judge (for example the MT-Bench / Chatbot Arena paper, Zheng et al., around 2023) - known biases; motivates hand spot-checks.

### Tools and products (compare features, not "better/worse")
- Mattermost Agents plugin (checked October 2026, re-check before defense): multi-provider LLMs, summaries, semantic search, MCP tools, token usage logging.
- Open WebUI, LibreChat - multi-model chat interfaces.
- LLM gateways such as LiteLLM, OpenRouter - provider abstraction, usage and budget features.

### Tokenisation and languages
- Studies of tokenizer overhead for non-English languages ("token tax" / tokenization fairness). Relevant to the Armenian token-overhead study.

## Verified

(Empty. Add entries here only after reading the source.)
