# AI Memory Layer for Mattermost (working title)

> Diploma project. This file is the main source of context for the project.
> **AI assistants: read this file completely, then `docs/HANDOFF.md` (conversation context), before helping.**
> Keep it up to date. If a decision changes, change it here and in `docs/decisions.md`.
>
> **Last updated:** October 2026 · **Current milestone:** M1 (in progress) · **Deadline:** spring 2027 (exact date TBD)

## 1. General idea

People use several AI chatbots (GPT, Claude, local models) because each has different strengths and costs.
Switching between them loses context: at best you copy a summary by hand, which is slow and drops details.
Users also have little visibility into token use, cost, and where their data is stored.

This project is a **bot added to a self-hosted Mattermost** that sits between users and AI models and provides:

- **Model-independent conversation memory.** History is stored in a neutral format, so the model can be switched mid-conversation (for example GPT-like -> Claude -> local model) with minimal information loss.
- **Memory strategies** that can be compared: last N messages, rolling summary, user-pinned facts, optional retrieval (embeddings), and a hybrid under a token budget.
- **Token and cost tracking** per user or team, with budget limits and notifications.
- **Data control:** self-hosted, with a local-model option.

It is **not** a system for collecting ecosystem-change data (an early misreading of the pitch), and **not** a new chat application: Mattermost is the user interface.

The idea was **accepted** by the supervisor. The pitch document (in Armenian) was written earlier and is kept outside the repository.

### Research question

Which memory strategy (last N, summary, retrieval, pinned facts, or a combination) best preserves facts when the model is switched mid-conversation, at an acceptable token and cost overhead?

Be careful with wording: say "measurably reduces information loss", never "no loss".

## 2. Positioning and related work

### Product value (beyond the diploma)

Model-independent memory, cost transparency and limits, independence from a single provider, data control (self-hosted and local models), AI inside team chat, open source and adaptable (universities, small companies). Similar tools exist; the differentiator is **measured memory portability and cost control inside team chat**.

### Mattermost Agents plugin (the obvious comparison)

What it already does (from its docs and README, checked in October 2026): multi-provider LLM integration including OpenAI-compatible endpoints such as Ollama, thread and channel summaries, semantic search, MCP tools, and token usage logging. Some capabilities depend on the license tier, and the tier chart is changing.

What was **not found** in the docs checked (to be verified again before the defense): portable memory across model switches, selectable memory strategies, measured information loss, per-user budgets.

Suggested answer if the committee asks about the difference:
the Agents plugin is a general-purpose assistant for enterprise workspaces; this project is a narrow research prototype about preserving context when switching models, with measured comparison of memory strategies. Mattermost is only the interface and the core is platform-independent, so the results apply elsewhere. The claim is **not** that it replaces Agents; the contribution is the memory layer and its evaluation.

Do not say: "mine is better", "nothing similar exists", "mine has more features".

If asked "why not extend the Agents plugin?": it is written in Go and lives inside Mattermost; the core here is separate and reusable (for example a Telegram adapter); research needs a controllable harness where memory strategies can be swapped and benchmarks run automatically; the evaluation results matter for any system.

See `docs/related-work.md` for draft notes.

## 3. Scope

### MVP (must have)

1. Bot in Mattermost working with **3 cheap OpenAI-compatible models** plus **1 local model** (Ollama). A Claude adapter is optional (time and budget permitting).
2. Conversation storage in a provider-neutral format and **model switching** (`!model`).
3. **Token and cost tracking**, budget limits, notifications through Mattermost.
4. **At least two memory strategies**, compared against baselines (no memory, last N).
5. **Evaluation harness** with AI-simulated users and a ground-truth fact ledger, plus a **small human pilot** for usability (about 15-20 people including test accounts, with consent).

### Stretch goals (only after M5 produces first real results)

Choose at most 1-2. Ordered by value for the thesis:

1. **Stronger evaluation:** more scenarios (fact types, updated facts such as "I changed my mind", different conversation lengths), repeated runs with confidence intervals, several switch points.
2. **Armenian token-overhead study** across models and its effect on budget and cost (measure before claiming).
3. **`!memory` and `!forget` commands:** view, edit, pin, delete memory (transparency and privacy).
4. **Second adapter (for example Telegram)** to prove the core is platform-independent.
5. **Baseline comparison** with Mattermost Agents or Open WebUI (strong related-work material; may hit license limits).
6. **Docker Compose one-command setup and CI** (tests on GitHub Actions), useful for open-source release.
7. Fact-extraction memory (a third strategy), retrieval and hybrid memory, usage dashboard, automatic model routing, local-only mode.

Rule: before starting any extra, ask "does it strengthen the research question or the demo?". If not, skip it or list it as future work.

### Out of scope for the diploma (future work)

Easy install for non-technical users, public open-source release and community, adaptation as a university or organization platform, mobile push notification setup, university SSO.

## 4. Architecture

```mermaid
flowchart TB
  subgraph USERS["Users"]
    H["Human users<br/>web, desktop, mobile"]
    S["AI-simulated users<br/>test accounts"]
  end

  subgraph MM["Mattermost server - self-hosted, Docker"]
    MMS["Channels, DMs, threads<br/>notifications, webhooks"]
  end

  subgraph BOT["Bot service - Node.js / TypeScript"]
    MA["Mattermost adapter<br/>REST + WebSocket"]
    CMD["Text commands<br/>!new  !model  !memory  !cost"]

    subgraph CORE["Core - independent of Mattermost"]
      CS["Conversation store<br/>neutral format"]
      MEM["Memory manager<br/>last N, summary, pinned facts, retrieval"]
      CB["Context builder<br/>token budget per model"]
      RT["Model router"]
      AD["Provider adapters<br/>OpenAI-compatible, Ollama, optional Claude"]
      UC["Usage and cost tracker<br/>price table, budget limits"]
      NT["Notification module"]
    end
  end

  DB[("SQLite<br/>conversations, memory, usage, config")]

  subgraph LLM["Model providers"]
    P1["3 cheap OpenAI-compatible models"]
    P2["Local model via Ollama"]
    P3["Claude - optional"]
  end

  subgraph EVAL["Evaluation harness - separate from runtime"]
    SC["Scenario generator<br/>planted facts ledger"]
    SU["Simulated users"]
    RUN["Runner<br/>switches model mid-conversation"]
    JD["Scorer / judge"]
    RP["Reports<br/>recall, tokens, cost, latency"]
  end

  H --> MMS
  S --> MMS
  MMS <--> MA
  MA --> CMD
  MA --> CS
  CS <--> MEM
  MEM --> CB
  CB --> RT
  RT --> AD
  AD --> P1
  AD --> P2
  AD --> P3
  AD --> UC
  UC --> NT
  NT --> MA

  CMD -->|"switch model"| RT
  CMD -->|"pin or edit facts"| MEM
  CMD -->|"show usage"| UC

  CS -.-> DB
  MEM -.-> DB
  UC -.-> DB

  SC --> SU
  SU -.->|"generate messages"| LLM
  SU --> RUN
  RUN -->|"drives conversations"| CORE
  SC -->|"ground truth"| JD
  RUN --> JD
  JD --> RP
```

A simplified picture for non-technical audiences exists separately (`architecture_simple.svg`, kept outside the repository).

### Message flow and model switch

```mermaid
sequenceDiagram
  actor U as User
  participant MM as Mattermost
  participant B as Bot service
  participant C as Core memory and context
  participant L as Model provider

  U->>MM: Message in a direct message channel
  MM->>B: WebSocket event
  B->>C: Store message in neutral format
  C->>C: Select memory - window, summary, pinned facts, retrieval
  C->>C: Build context within the active model token budget
  C->>L: Request via provider adapter
  L-->>C: Reply and usage numbers
  C->>C: Save reply, log tokens and cost
  C-->>B: Reply text
  B-->>MM: Post reply
  MM-->>U: Reply shown
  Note over U,L: After !model other-model the same stored history is rebuilt for the new model context window
```

### Components

| Component | Responsibility | Status |
|---|---|---|
| Mattermost adapter | The only code that knows Mattermost: REST, WebSocket, bot account, posting messages | Done (echo bot) |
| Text commands | `!new` works; `!model`, `!memory`, `!cost`, `!forget` planned | Partly |
| Conversation store | Provider-neutral messages in SQLite behind a `ConversationStore` interface | Done, 5 tests |
| Context builder | Last messages within a token budget; throws a clear error if nothing fits | Done, 7 tests |
| Token counter | Placeholder heuristic, to be calibrated on real models (including Armenian) | Placeholder |
| Provider interface and OpenAI-compatible adapter | `generate(messages)` returns text, usage (or null), model id | Code written; tests expected to bring the total to 17 passing (verify) |
| Model router, usage and cost tracker, notifications | Choose model, record usage, enforce budgets | Not started |
| Memory strategies beyond last N | Summary, pinned facts, retrieval, hybrid | Not started |
| Evaluation harness | Planted-fact scenarios, simulated users, scoring, reports | Not started |

## 5. Tech stack and development environment

- **Language:** TypeScript on Node.js (v22.22.1 in use). TypeScript 7.x with strict options from `tsc --init` (including `exactOptionalPropertyTypes`). Avoid adding Python or Go without a strong reason.
- **Chat platform:** Mattermost self-hosted in Docker. The bot is a **separate service** using a bot account, not a plugin.
- **Storage:** SQLite through Node's built-in `node:sqlite` (experimental warning is expected); fallback is `better-sqlite3`.
- **Models:** OpenAI-compatible HTTP endpoints through plain `fetch` (no SDK), Ollama for a local model, optional Claude adapter.
- **Tests:** Node's built-in test runner through `tsx --test`. Provider tests use a fake local HTTP server, so no real API is needed.
- **Developer machine:** Windows with WSL2 (Ubuntu), Docker Desktop with WSL integration, VS Code connected to WSL. Keep the project inside the WSL filesystem, not under `/mnt/c`.

## 6. Repository layout (actual)

```
diploma/                      # git root
├─ README.md
├─ .gitignore                 # .env, node_modules, dist, data
├─ docs/
│  ├─ architecture.mermaid
│  ├─ decisions.md            # decision log
│  ├─ ai-usage-log.md         # where AI assistance was used
│  ├─ related-work.md         # draft notes
│  └─ HANDOFF.md              # conversation context for a new assistant session
└─ bot/
   ├─ package.json            # scripts: dev, test, typecheck
   ├─ tsconfig.json
   ├─ .env.example            # real .env is never committed
   ├─ src/
   │  ├─ index.ts             # wiring: Mattermost messages -> store -> reply
   │  ├─ config.ts
   │  ├─ adapters/mattermost/client.ts
   │  └─ core/
   │     ├─ conversation/     # types.ts, store.ts, sqliteStore.ts
   │     ├─ context/          # tokenCounter.ts, builder.ts
   │     └─ providers/        # types.ts, openaiCompatible.ts
   ├─ tests/                  # sqliteStore, contextBuilder, openaiCompatible tests
   └─ data/                   # SQLite file (ignored by git)
```

The evaluation harness (`eval/`) does not exist yet.

## 7. Current status

| # | Milestone | Status |
|---|---|---|
| M0 | Setup: Mattermost in Docker, bot account, echo bot | **Done** |
| M1 | First model: neutral conversation store, one OpenAI-compatible adapter, bot answers with an AI model | **In progress.** Store and persistence done and confirmed; context builder done (7 tests passing); provider adapter code written but not yet confirmed; bot still replies with "Echo" and is not yet wired to a real model |
| M2 | Multiple models: 3 OpenAI-compatible + local model, `!model` switches mid-conversation | Not started |
| M3 | Cost: token and cost tracking, budget limits, notifications | Not started |
| M4 | Memory: last N, pinned facts, summary; hybrid if time allows | Not started |
| M5 | Evaluation: harness, experiments, human pilot | Not started |
| M6 | Finish: feature freeze, thesis writing, demo rehearsal | Not started |

**What works now:** the bot answers direct messages with `Echo: ...` plus a stored-message counter, keeps history in SQLite across restarts, and `!new` starts a fresh conversation.

**Next steps:**
1. Confirm the provider files exist and `npm test` shows all tests passing (expected 17).
2. Choose the first real model route: (a) Ollama locally (free, offline, lower quality especially for Armenian) or (b) a hosted OpenAI-compatible provider (needs a key; check price, compatibility, data terms on official pages first).
3. Wire the bot: history -> context builder -> provider -> store reply -> post. Handle `ContextTooLargeError` and provider errors with a friendly message.
4. Continue with M2.

## 8. Decisions made

| Decision | Notes |
|---|---|
| Mattermost is the UI; no custom chat system | Saves time; focus stays on memory and model layer |
| Bot as a separate service, not a plugin | Core stays independent; avoids Go and plugin license limits |
| Core is independent of Mattermost and of providers | Allows other adapters later (for example Telegram) |
| Neutral conversation format | Basis for model switching |
| TypeScript and Node.js | Matches the student's skills |
| `node:sqlite` behind a store interface | Experimental, so replaceable by `better-sqlite3`; `busy_timeout` and WAL enabled |
| One Mattermost DM channel = one conversation (`mattermost:<channel_id>`) | Core sees only an opaque conversation id; can change to per-thread later |
| Text commands use a `!` prefix | Mattermost intercepts messages starting with `/` as slash commands; real slash commands possible later |
| Plain `fetch` for OpenAI-compatible APIs, no SDK | Proposed by the assistant: fewer dependencies, easier to explain; student may change it |
| First memory strategy: last messages within a token budget | Budget = context window minus reply reserve |
| Token counter is a placeholder heuristic | Ratios (ASCII 4 chars per token, other scripts 1.5) are guesses; calibrate by measurement |
| 3 cheap OpenAI-compatible models + local model; Claude optional | Controls cost; a Claude adapter would prove the neutral format works across different APIs |
| Evaluation with AI-simulated users plus a small human pilot | Simulated users for the recall benchmark, humans for usability |
| Demo uses a made-up organization and accounts | No dependence on university resources or approval |
| Project is non-commercial | Free self-hosted Mattermost is enough for about 20 users |
| GitHub repository kept private for now | Open-source release and license choice come later |

## 9. Open questions

- Exact providers and models (first real model route: Ollama or hosted).
- Exact hand-in and defense date, exam periods, and the resulting feature-freeze date.
- University rules on AI assistance (ask the supervisor) and mandatory thesis sections.
- Names: the thesis title and the application name (no candidates agreed yet).
- Whether retrieval (embeddings) is included.
- Open-source license for own code.
- Language of the thesis and of the repository documentation.

## 10. Facts to verify before relying on them

- **Mattermost free tiers and licenses.** Reported: the Entry tier is free and self-hosted with limits (about 10,000 message history and 100 users, per an announcement); Team Edition user cap reportedly reduced in v11 (forum post). Sources conflicted; confirm on official pages for the exact build.
- **Mattermost Agents plugin license.** Reported as Apache-2 except an enterprise directory under a source-available license; some features depend on license tier.
- **Mattermost mobile push** for self-hosted setups is likely limited (test push service or own push proxy); web and desktop notifications are enough for the demo.
- **Provider prices and rate limits.** Third-party pages reported Claude Haiku 4.5 at about $1 per million input and $5 per million output tokens, batch about 50% cheaper; verify on the official pricing page. Keep prices in a config file.
- **Armenian token overhead:** the claim that Armenian needs noticeably more tokens than English must be measured before use in the thesis.
- **Mattermost Agents capabilities:** re-check docs before the defense.

## 11. Evaluation plan (summary)

1. Build scenarios with planted facts (names, numbers, preferences) at different positions. Keep a **ground-truth ledger**.
2. Simulated users generate the conversation. The ledger, not the simulator, defines what is true.
3. Switch the model mid-conversation.
4. Ask recall questions and score them.
5. Compare strategies against baselines (no memory, last N) on: fact recall rate, contradictions, tokens, cost, latency.
6. Use **different models** for simulated user, system under test, and judge. Spot-check the judge by hand.
7. Use cheap or local models for bulk runs; a stronger model only for a final round. Set spending caps.
8. Run a small human pilot with consent for usability feedback.

## 12. Timeline (proposed, deadline spring 2027)

Exact dates TBD. Proposed internal deadlines: feature freeze at least 3 weeks before the defense; complete thesis draft about 2 weeks before. Write each thesis section right after its milestone (`docs/decisions.md` is raw material for the methodology chapter).

- **Oct-Nov:** M1-M3 (models, switching, costs)
- **Dec-Jan:** M4 (memory strategies), first thesis drafts
- **Feb:** M5 (evaluation harness and first experiments)
- **Mar:** more experiments, 1-2 stretch goals, small human pilot
- **Apr:** freeze, finish thesis, prepare the defense

Account for exam sessions and holidays; real free time is usually less than planned.

## 13. Setup and run

Prerequisites: Windows with WSL2 (Ubuntu), Docker Desktop with WSL integration, Node.js LTS, git.

**Mattermost (quick test instance):**
```
docker run --name mattermost-preview -d --publish 8065:8065 mattermost/mattermost-preview
```
Open http://localhost:8065, create the first user (admin) and a team. Stop and start with `docker stop mattermost-preview` and `docker start mattermost-preview`. Removing the container deletes its data.

**Bot account:** System Console -> Integrations -> Bot Accounts -> enable bot account creation; then Integrations -> Bot Accounts -> Add Bot Account (for example `memory-bot`); copy the token immediately (shown once); add the bot to the team. Menu names vary slightly by version.

**Bot service:**
```
cd bot
npm install
cp .env.example .env        # then put the bot token into .env
npm run dev                 # starts the bot (auto-restarts on file changes)
npm run typecheck
npm test
```

Environment variables (`bot/.env`, never committed):
```
MATTERMOST_URL=http://localhost:8065
MATTERMOST_BOT_TOKEN=
DATABASE_PATH=./data/app.db     # optional, this is the default
```
Provider variables (base URL, API key, model per provider) and a daily budget will be added when the bot is wired to real models.

**Try it:** in Mattermost open a direct message with the bot and write "hello". Use `!new` to start a new conversation.

## 14. Known gotchas (lessons learned)

- **Only one bot instance at a time.** Two running instances opened the same SQLite file and caused `database is locked` and duplicate replies. Check with `pgrep -af "src/index.ts"` and stop extras with `pkill -f "src/index.ts"`.
- **Check `pwd` before `npm init` or `rm`.** A failed `mkdir bot && cd bot` once left later commands running in the wrong folder.
- **VS Code and WSL:** connect to the **Ubuntu** distro, not `docker-desktop` (an internal Alpine system that cannot run the VS Code server).
- **Never paste tokens or API keys into chats, commits, or screenshots.** If one leaks, create a new token and revoke the old one.
- **Strict TypeScript:** `exactOptionalPropertyTypes` rejects `undefined` for optional properties; add properties only when defined.
- **`sed` replacements can silently fail.** For important edits, overwrite the whole file and verify with `grep`.
- **Count the tests.** The expected total should match the number of test files; a lower count means a file is missing.
- **Mattermost slash commands:** messages starting with `/` do not reach the bot; use `!`.

## 15. Instructions for AI assistants

The student is the **author** of this project and must be able to explain and defend every part of it.

**How to work**
1. **Small steps.** Propose one runnable step at a time, say how to run and test it, and what the expected result is. Prefer full-file overwrites (`cat > file << 'EOF'`) over fragile in-place edits, and ask the student to confirm outputs (test counts, `pwd`) before moving on.
2. **Explain.** Briefly explain why the code is written this way and the trade-offs, so the student can defend it.
3. **Don't decide silently.** For design choices, present options with trade-offs and let the student choose. Record the choice in `docs/decisions.md`.
4. **Stay in scope.** Follow the MVP list. Suggest extras only as stretch goals or future work.
5. **Ask when unsure.** If key context is missing, ask one clear question instead of guessing.
6. **Language.** The student writes in English and Armenian. Reply in the language of their latest message. Code, comments, commit messages, and repository docs are in English; documents for the supervisor were requested in Armenian.

**Honesty and academic integrity**
7. **Never invent** numbers, benchmark results, citations, prices, or license terms. Mark uncertain facts and point to the official source; check current information before stating prices, limits, or licenses.
8. **Do not write the thesis text.** Give feedback, structure suggestions, gap checks, and language help on the student's own writing.
9. **Results must come from the student's own experiments.** Help build the harness and interpret outputs, but never fabricate or "estimate" data.
10. If something may go beyond the university's rules on AI assistance, say so and tell the student to ask the supervisor. Help the student log AI help in `docs/ai-usage-log.md`.

**Engineering rules**
11. **TypeScript, strict mode.** Do not introduce other languages without discussing it.
12. **Keep the core independent.** Only `bot/src/adapters/mattermost/` may import Mattermost libraries; `bot/src/core/` must not depend on Mattermost or on any provider.
13. **Neutral format first.** Convert to provider formats only inside provider adapters.
14. **Config over constants.** Model names, prices, limits, and budgets live in configuration.
15. **Secrets** only in environment variables. No keys in code, logs, or commits.
16. **Cost safety.** Default to cheap or local models in tests; respect the daily budget once it exists.
17. **Privacy.** Store the minimum needed. Real users must consent and know what is stored and where it is sent.
18. **Tests.** Add tests for context building, token counting, cost calculation, and memory strategies; keep the evaluation harness reproducible (fixed seeds, saved scenarios).

## 16. Updating this file

After each milestone: update the status table, decisions, open questions, verified facts, and known gotchas. Keep `docs/HANDOFF.md` in sync when the project state changes a lot.
