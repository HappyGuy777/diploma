# Related work (draft notes)

> **Status: unverified list.** Names and years below were recalled during a discussion, not checked. Before citing anything, open the original paper or official page, confirm authors, year, venue and what it actually claims, then move the entry to the "Verified" section with a short note in your own words.

## How this project differs (draft wording)

Graph- and vector-based memory for LLMs is an active field. The contribution here is **not** a new memory system in general, but a **measured comparison of memory strategies, including an event-graph memory and its vector/session variant, for preserving facts (including changing facts) when the model is switched mid-conversation under a fixed token budget, inside team chat.**

Do not claim: "nothing similar exists", "mine is better".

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
- Zep / Graphiti - temporal knowledge graph for agent memory; facts with validity over time (closest to the `supersedes` idea; check carefully).

### Benchmarks for long-term conversational memory
- LoCoMo (around 2024) - very long multi-session conversations with memory questions.
- LongMemEval (around 2024) - benchmark for long-term memory of chat assistants, including knowledge updates.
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
