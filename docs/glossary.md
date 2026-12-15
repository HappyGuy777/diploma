# Glossary

Terms used in this project, in plain language. When a term appears in the thesis for the first time, define it the same way as here.
Grouped by topic; within a group, roughly from basic to advanced.

## 1. Language models

| Term | Meaning in this project |
|---|---|
| **LLM (large language model)** | A model that takes text in and generates text out (GPT-like models, Claude, Llama, ...). Here also called "chat model". |
| **Token** | The unit a model reads and pays for. Roughly a word piece: about 4 English characters, often fewer characters for Armenian (to be measured). |
| **Context window** | The maximum number of tokens a model can read in one request (input + output). Different models have different windows. Armenian term (confirmed by the student 2026-12-15): «համատեքստի պատուհան»; «context» = «համատեքստ». In the thesis the English term is given in brackets at its first mention only. |
| **Prompt** | Everything sent to the model in one request: system prompt + selected memory + recent messages + the new question. |
| **System prompt** | Fixed instructions placed at the start of every prompt ("You are a helpful assistant ..."). |
| **Temperature** | A setting that controls randomness. `0` = most deterministic; used in experiments for reproducibility. |
| **Seed** | A number some providers accept to make sampling repeatable. Not supported everywhere. |
| **Provider** | A company or server that runs a model behind an API (hosted provider, or Ollama locally). |
| **OpenAI-compatible API** | The common HTTP format `POST /v1/chat/completions` that many providers and Ollama accept. Lets one adapter talk to many providers. |
| **Ollama** | A tool that runs open models locally on your own machine, with an OpenAI-compatible API. Free in money, limited by hardware. |
| **Local model** | A model running on our own hardware. Data does not leave the machine. |
| **Usage** | Token counts reported by the provider for a request: input (prompt) tokens and output (completion) tokens. |
| **KV cache** | A model's internal memory of an already-read prompt. It belongs to one specific model and **cannot** move to another model, which is why this project stores neutral text instead. |

## 2. Architecture

| Term | Meaning in this project |
|---|---|
| **Mattermost** | Open-source, self-hosted team chat. Used only as the user interface (presentation layer). We do not modify it. |
| **Bot account** | A special Mattermost user with a token, used by our service to read and post messages. |
| **WebSocket** | A long-lived connection on which Mattermost pushes events (for example "a new post was created") to the bot. |
| **REST API** | Normal HTTP requests the bot uses to act (for example create a post). |
| **Adapter** | Code that translates between an outside system and our neutral format. Two kinds: platform adapters and provider adapters. |
| **Platform adapter** | Translates a chat platform (Mattermost; later maybe Telegram) to neutral messages and back. The only code that knows the platform. |
| **Provider adapter** | Translates neutral messages into one provider's API format and back. The only code that knows a provider. |
| **Core** | Everything in `bot/src/core/`. Independent of Mattermost and of any provider. |
| **Orchestrator** | The core module that runs the steps of one request in order: store, choose model, check budget, build context, call model, save, record usage. |
| **Neutral message format** | Our own message shape `{conversationId, role, content, modelId, createdAt}`, not tied to any provider. The basis for model switching. |
| **Conversation** | A sequence of messages treated as one dialogue. Currently one Mattermost direct-message channel = one conversation (`mattermost:<channel_id>`). |
| **Model switch** | Changing the active model in the middle of a conversation (`!model`). History stays the same; only the model that reads it changes. |
| **Model router** | Keeps track of which model is active for each conversation and its settings (context window, price). |
| **Usage and cost tracker** | Records tokens and cost of every model call and checks budgets. The measuring instrument of the research. |
| **Budget (money)** | A spending limit per user/team/day. |
| **Run** | One model call with all its measurements (model, strategy, temperature, tokens, cost, latency, ok/error). Stored in the `runs` table. |
| **models.json** | Configuration file with models, providers, context budgets, prices, default temperature and system prompt. No secrets. |
| **Model registry** | Code that reads `models.json` and the keys in `.env` and knows which models can be used right now. |
| **Free tier** | A provider's no-cost plan with request and token limits per minute/day; prompts may be logged. |
| **Rate limit (HTTP 429)** | The provider refuses requests because a per-minute or per-day limit was reached. |
| **Conversation settings** | Per-conversation choices (model, temperature) set with commands; empty = defaults from `models.json`. |
| **Source of truth** | The data everything else is derived from. Here: the raw stored messages. All indexes (embeddings, sessions, event graph) are derived and can be rebuilt. |

## 3. Context and memory

| Term | Meaning in this project |
|---|---|
| **Memory strategy** | A rule for choosing which past information goes into the prompt. The thing this research compares. |
| **Token budget** | How many tokens the selected context may use: context window minus reply reserve (and, in experiments, a fixed smaller limit). |
| **Reply reserve** | Tokens kept free for the model's answer. |
| **Context builder / packing** | Putting the selected items into the prompt within the token budget, in a fixed priority order, without duplicates. |
| **Recency window** | The last few messages, always included by every strategy so the model keeps the immediate flow. |
| **Memory preview (`!memory`)** | A read-only view of what the memory strategy would send to the model with the next message, with token counts and what no longer fits. Armenian term (proposed, student to confirm): «հիշողության նախադիտում». |
| **Last-N (S1)** | Baseline strategy: the newest messages that fit into the budget. Older ones are dropped. |
| **Rolling summary (S2)** | Old messages are compressed into a short summary written by a model; summary + recent messages are sent. Rolling: each new version is written from the previous version + the next older messages (v1.7.0). Armenian (thesis outline): «Ավտոմատ ամփոփում». |
| **Summary version** | One stored state of a conversation's rolling summary, with the message range it covers and the model that wrote it; all versions are kept to study fact loss (drift). |
| **Summary add-on** | The running summary sent together with another strategy (`!summary on`, e.g. S3 + summary); runs are named `vector+summary`. |
| **Drift (summary)** | Facts lost or distorted when a summary is rewritten again and again; an error carries into all later versions. |
| **Pinned facts** | Facts the user marks explicitly (`!memory pin ...`). Always included. |
| **Embedding** | A list of numbers (vector) that represents the meaning of a text. Similar meanings give nearby vectors. |
| **Embedding model** | The model that produces embeddings. Kept **fixed** in all experiments; changing it requires re-embedding everything. |
| **Embedding matrix** | All stored embeddings arranged as one matrix, so similarity to a query can be computed for all of them at once. An implementation detail of vector search. |
| **Cosine similarity** | The usual measure of how close two embeddings are (1 = same direction, 0 = unrelated). |
| **Top-k** | The k most similar items returned by a search. |
| **Vector retrieval / semantic search (S3)** | Strategy: embed the question, find the most similar stored items, add them to the prompt. |
| **RAG (retrieval-augmented generation)** | General name for "search first, then generate". In this project retrieval is over **the conversation itself**, not over external files (file RAG is future work). |
| **Session (episode)** | A group of consecutive messages that belong together in time. A session ends after an **inactivity gap** or when it reaches a **size cap** (here also with `!new`). Built since v1.6.0 (30 min, 2000 tokens). |
| **Inactivity gap** | Minutes of silence after which the current session is closed (value is an experiment parameter). |
| **Session node** | A session stored as raw text + embedding (+ optional short summary), as a node in the graph. |
| **Event** | A meaningful unit extracted from messages: a fact, decision, topic or open question. Stored as a short text + type + time + embedding. |
| **Event extraction / extractor** | An LLM step that reads new messages and outputs events and links. One fixed (cheap or local) extractor model is used in experiments. |
| **Event graph** | Events as nodes, connected by typed edges. An index on top of the stored messages. |
| **Entity** | A person, project or other thing that events are about. A node in the event graph, with a name and aliases. Armenian term (proposed, student to confirm): «էություն». |
| **Event-entity graph** | The EGM design since 2026-12-13: events are the main nodes, entities are anchors linked by `about` and `said_by`. Armenian term (proposed, student to confirm): «իրադարձություն-էություն գրաֆ». |
| **Entity resolution** | Deciding which entity a name or user refers to ("Marc", "@marc" and "he" → one person). Chat users are resolved by platform ids, other names by the extractor. Armenian term (proposed, student to confirm): «էությունների նույնականացում». |
| **Author reference** | A neutral id of the message author made by the platform adapter, for example `mattermost:<user_id>`; the core never sees platform ids directly. Armenian term (proposed, student to confirm): «հեղինակի հղում». |
| **Edge types** | `source` (event → message), `contains` (session → event), `next` (session → following session), `follows` (event → later event in the same topic), `supersedes` (newer event replaces an older one), `relates_to` (loosely related), `part_of` (event → topic), `about` (event → entity), `said_by` (event → person who wrote the source message). |
| **Validity interval** | `valid_from` / `valid_to` on an event: when the fact was true. An empty `valid_to` means it is still current. Idea taken from Zep / Graphiti. Armenian term (proposed, student to confirm): «վավերականության միջակայք». |
| **Superseded fact** | A fact that was later changed ("budget 500" → "budget 700"). The old one is kept for history, gets a `valid_to`, and is not current any more. |
| **EGM (S4) - Event Graph Memory** | Strategy: find relevant events by meaning (and through entities named in the question), follow their edges (always to the newest version), fetch their source messages, pack them. |
| **VEGM (S5) - Vector Event Graph Memory** | EGM plus session nodes: search both events and sessions; events give precise current facts, sessions give the raw surrounding text and catch facts the extractor missed. |
| **Provenance** | Knowing which original message(s) a memory item came from. Every event and session keeps it. |
| **Maintenance cost** | Tokens/money/time spent building memory (extraction, embeddings, summaries), as opposed to answering. |

## 4. Evaluation

| Term | Meaning in this project |
|---|---|
| **Scenario** | A scripted test conversation with facts planted at known positions. |
| **Planted fact** | A fact deliberately put into a scenario (name, number, preference, decision). |
| **Updated fact** | A planted fact that is changed later in the same scenario ("I changed my mind"). |
| **Distractor** | A similar-looking but irrelevant statement that tests whether the strategy picks the right fact. |
| **Ground-truth ledger** | The list of planted facts with their correct current values. Defines what is true; the simulator and the judge do not. |
| **Simulated user** | An LLM that plays the user in a scenario and writes natural messages containing the planted facts. |
| **System under test** | Our core with one memory strategy and one chat model. |
| **Judge (LLM-as-judge)** | A separate model that compares an answer with the ledger. Spot-checked by hand. |
| **Baseline** | A simple strategy to compare against: no memory, and last-N. |
| **Fact recall** | Share of quiz questions answered correctly. |
| **Current-fact accuracy** | For updated facts: share of answers giving the newest value. |
| **Stale-fact rate** | For updated facts: share of answers giving an old value. |
| **Switch loss vs truncation loss** | Information lost because the model changed vs because history did not fit the budget. Separated with the 2x2 design. |
| **2x2 design** | Every strategy is run with and without a model switch, at the same budget, so the two kinds of loss can be told apart. |
| **Ablation study** | Comparing variants that add or remove one component (vectors only, graph only, both) to see which component causes the gain. S3/S4/S5 form one. |
| **Extraction precision / recall** | How many extracted events are correct / how many planted facts were extracted at all. |
| **Entity error rate** | Share of entities that were wrongly split (one person as two entities) or wrongly merged (two people as one). |
| **Latency** | Time from the user's message to the reply. |
| **Confidence interval** | A range showing how certain a measured average is, from repeated runs. |
| **Human pilot** | A small test with real people (with consent) for usability, not for the main numbers. |

## 5. Engineering

| Term | Meaning in this project |
|---|---|
| **CI (continuous integration)** | Automatic checks (typecheck, tests, security scans) on every push, in GitHub Actions. |
| **CD (continuous delivery/deployment)** | Automatic release or deployment after CI. Not used yet (the bot runs locally). |
| **gitleaks** | Tool that scans the git history for secrets; runs in CI. |
| **npm audit** | Checks dependencies against a database of known vulnerabilities. |
| **Dependabot** | GitHub service that opens pull requests to update dependencies. |
| **Code coverage** | Share of code lines executed by the tests. |
| **End-to-end (e2e) test** | Test of the whole running program with fake external services. |
| **JSON Lines (.jsonl)** | One JSON object per line; the format of evaluation results. |
| **Wilson interval** | A 95% confidence interval for a proportion (e.g. recall) that works well for small samples. |
| **Bootstrap / cluster bootstrap** | Estimating uncertainty by resampling the data many times; the cluster version resamples whole scenarios because repetitions of one scenario are related. |
| **Paired comparison** | Comparing two strategies on exactly the same scenario runs, so scenario difficulty cancels out. |
| **Threat model** | List of what must be protected, from whom, and how (`docs/security.md`). |
| **Redaction** | Replacing a secret with `[redacted]` before text is logged or stored. |
| **Quota (daily)** | Maximum requests or tokens per UTC day for a model or a chat, set in `models.json`. |
| **Archived message** | A message moved out of the active history by `!new` (keep mode). Stored for research, never sent to a model again. |
| **Delete mode** | Per-chat choice of what `!new` does: `keep` (archive, default) or `delete` (remove for good). Set with `!deletemode`. |
| **Conversation event** | A recorded non-message event: model switch, temperature change, reset. |
| **SQLite** | A database stored in one file. Used through Node's built-in `node:sqlite` (experimental). |
| **WAL / busy_timeout** | SQLite settings: write-ahead logging lets reads and writes overlap; busy timeout waits instead of failing when the file is locked. |
| **Strict TypeScript** | TypeScript with strict checks, including `exactOptionalPropertyTypes` (optional properties may be missing but not `undefined`). |
| **Fake server (in tests)** | A tiny local HTTP server that imitates a provider, so tests need no real API or key. |
| **Prompt injection** | Text inside messages that tries to make the model ignore its instructions. Messages are treated as data, never as commands. |
| **Per-conversation queue** | Handling messages of one conversation one at a time so slow model calls do not mix contexts (`KeyedQueue`). |
| **Migration** | A numbered database schema change applied once; SQLite's `user_version` remembers which ones a file already has. |
