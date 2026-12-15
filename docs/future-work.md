# Future work: enterprise team product ("SimpleChat" direction)

> **Not part of the diploma scope.** Ideas for turning the diploma core into a team or enterprise AI platform after the thesis.
> Based on the student's earlier "SimpleChat" architecture audit (kept outside the repository) and on what the diploma builds.
> Rule while the diploma is in progress: if an idea here does not strengthen the research question or the demo, it stays here.

## 1. Vision

A self-hosted AI layer for team chat: people ask questions in Mattermost (or another platform) and get answers grounded in the team's own conversations and documents, with verifiable sources, permission checks, cost control and audit. Mattermost stays the communication layer; the intelligence, memory, policies and audit live in a separate platform under the organisation's control.

The diploma answers the hardest technical question first: **how to select and keep the right context across models at an acceptable cost.** The enterprise product adds scale, permissions and governance on top.

## 2. What carries over from the diploma

| Diploma component | Becomes in the product |
|---|---|
| Neutral message format, platform adapter | Ingestion of channels and threads from several platforms |
| Provider adapters + model router | Model gateway: one interface for local and cloud models, explicit routing rules |
| Usage & cost tracker, budgets | Per-team and per-project budgets, cost reports, chargeback |
| EGM / VEGM event graph | Organisational memory: decisions, facts and their history with provenance ("what did we decide about X, and when did it change?") |
| Session nodes | Episodic memory of discussions (incident timelines, meeting-like threads) |
| Evaluation harness | Continuous quality checks and regression tests for retrieval and answers |
| `!memory` / `!forget` | User and admin control over stored memory, deletion and retention |

## 3. What changes

| Area | Diploma | Product |
|---|---|---|
| Scope of context | One user's DM with the bot | Channels, threads, files; many users |
| Permissions | Not needed (own DM) | **Checked at query time** against the platform's real permission model, not only at indexing time |
| Database | SQLite | PostgreSQL (+ pgvector), clear schemas; specialised search only when measurements require it |
| Ingestion | Live WebSocket only | Supported APIs and events, controlled initial import, periodic reconciliation, handling of edits and deletions |
| Runtime | Single process | API service + background workers + reliable queue |
| Actions | Answers only | Tools and agents with allow-lists, argument checks, limits and human confirmation for risky actions |
| Operations | Local Docker | Container deployment, backups, metrics, traces, structured logs |

Stack question for later: the audit suggested Python/FastAPI; the diploma core is TypeScript. Keep TypeScript unless the team or ecosystem needs (ML tooling, existing services) clearly justify a rewrite.

## 4. Security requirements (design before agents)

1. **Per-source authorisation** at search time and again before data is sent to a model; handle private channels, membership changes and revoked access. Derived memory (embeddings, events) must carry the access scope of its sources, otherwise it becomes a leak channel.
2. **Separate identities**: user, AI agent and service account are different subjects; no admin rights for convenience.
3. **Prompt-injection defence**: message content is untrusted data; the model may propose a tool call, the backend decides.
4. **Tool control**: least privilege, allow-lists, validation, rate limits, approval for dangerous operations.
5. **Audit**: who asked, what was accessed, which tools ran, access-check results, source ids; no secrets or full sensitive prompts in logs.
6. **Data lifecycle**: edits and deletions propagate to indexes and facts; retention periods; backups; deletion of derived data.

## 5. Possible components (logical, can start as modules of one service)

Mattermost adapter · API gateway (auth, sessions, streaming) · Orchestrator · Context engine · Memory service (event graph) · Policy engine · Model gateway · Tool runtime · Audit and observability · Background workers · PostgreSQL · Object storage when needed.

## 6. Example use cases

- "What did we decide about the SIEM migration last week?" - answer with links to the original messages.
- Incident timeline: events extracted from an incident channel, ordered, with superseded statements marked (useful for security and operations teams).
- Onboarding: "what are our current standards for X?" from semantic memory with sources.
- Cost governance: which teams use which models, at what cost.
- File RAG: documents attached in chat or in a knowledge base, linked into the event graph.

## 7. Roadmap (after the diploma)

1. **Foundation**: PostgreSQL migration, API service, identity, one model through the gateway.
2. **Retrieval over channels**: import + incremental sync, full-text + vector search, permission filtering, source links.
3. **Organisational memory**: EGM/VEGM at channel scale, provenance, contradiction handling, retention.
4. **Tools and agents**: controlled multi-step tasks with approvals and budgets.
5. **Enterprise readiness**: security and isolation tests, load tests, retrieval quality evaluation, backup/restore, admin UI.

Acceptance criteria to define up front: answer quality with correct sources; no access to data from channels the user cannot see (via search, memory or agents); freshness after edits/deletions; latency and cost limits.

## 8. Other future ideas from the diploma discussions

- Mattermost settings UI: change model, strategy and other settings with buttons or menus instead of `!` commands (polish item for the diploma if time allows; needs a small HTTP endpoint in the bot for Mattermost callbacks).
- Second platform adapter (Telegram) to prove platform independence. The event-entity graph is ready for it: the adapter only has to give the neutral author reference (`telegram:<id>`).
- Cross-platform person linking: one human with a Mattermost and a Telegram account becomes one `person` entity (needs a verified account-linking step, not guessing by name).
- Matrix protocol adapter (its event-graph room model fits the event-graph memory idea).
- Topic-shift detection for session boundaries.
- User-correctable memory ("pinned notes"): users add facts the automatic memory lost; kept apart from the automatic summary and labelled in runs (proposed 2026-12-15, see `docs/decisions.md`).
- Automatic model routing based on measured quality, latency and cost.
- Usage dashboard; local-only mode; one-command Docker Compose install; open-source release.
- Adaptation for universities (internal communication platform + AI assistant).
