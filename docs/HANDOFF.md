# Handoff: context from previous Claude conversations

> Purpose: let a new Claude session (for example in another account with an empty memory) continue this project without asking everything again.
> Read the root `README.md` first (project, architecture, status, rules), then this file. Use `docs/glossary.md` for terms.
> **Do not publish this file** if the repository becomes public (it contains personal working context). Delete it or add it to `.gitignore` before any public release.

## 1. How to start the new session

Suggested first message (adjust the language):

> I am continuing my diploma project with your help. Please read README.md and docs/HANDOFF.md (attached), then tell me in 5 lines what you understood: the project goal, the current milestone, and the next step. Follow the "Instructions for AI assistants" section in README.md. Do not start coding until I confirm your summary.

If the new account supports projects or file attachments, add `README.md`, `docs/HANDOFF.md`, `docs/glossary.md`, `docs/architecture.md`, `docs/memory-strategies.md`, `docs/decisions.md` and `docs/ai-usage-log.md` as project knowledge. These files are the memory.

## 2. About the user (as stated in the conversations)

- Writing a bachelor diploma project; deadline is spring 2027 (exact date not yet given). The idea was accepted by the supervisor.
- Programming background: JavaScript and React; no Python yet but can learn; open to Go if needed. New to Linux/WSL, Docker and strict TypeScript, so give exact commands and explain unfamiliar tools.
- Works on Windows with WSL2 (Ubuntu), Docker Desktop and VS Code.
- Writes in English and Armenian; also has architecture notes in Russian. Replies follow the language of the latest message. Sometimes writes thoughts quickly and informally: restate the idea back in structured form and ask for confirmation.
- Wants step-by-step instructions with copy-paste blocks, honest ratings and analysis, and wants to understand the code well enough to defend it. Asked the assistant to act as co-worker developer and mentor.
- Thinks in ideas and likes to iterate on them (proposed EGM and VEGM); give an honest rating, strengths, risks and a concrete design.
- The project is non-commercial; the demo uses a made-up organization and about 20 test or pilot accounts.
- The user pasted a Mattermost bot token into a chat once; they were advised to create a new one. Remind gently if secrets appear again.

## 3. Conversation timeline (short)

1. **Two ideas compared.** Idea 1: unified AI layer (memory, cost, model switching) for several chatbots (about 7.5-8/10 as a diploma). Idea 2: internal communication platform for the university (about 5.5/10). Idea 2 became a possible future use case.
2. **Mattermost chosen** as the UI; bot as a separate service (not a plugin). Licensing checked at a high level (README section 11).
3. **Feasibility.** Original MVP difficulty about 4-5/10; 10-14 weeks part-time plus buffer. Hard parts: memory quality and evaluation.
4. **Test strategy.** AI-simulated users with a ground-truth ledger, plus a small human pilot.
5. **Pitch.** Armenian pitch for the supervisor (`docs/diploma_pitch_hy.docx`). Accepted.
6. **Academic integrity.** AI helps with design review, code, debugging and explanations; the user decides the research design, writes the thesis text, keeps an AI-usage log, and should ask the supervisor about AI-assistance policy (not yet confirmed as asked).
7. **README and diagrams** created (Mermaid + a simplified graphic kept outside the repo).
8. **Environment** set up: WSL2, Docker Desktop, Mattermost preview container, bot account, private GitHub repository.
9. **M0:** echo bot working.
10. **M1 so far:** neutral message types and store; SQLite store with persistence; `!new`; context builder with placeholder token counter; provider interface and OpenAI-compatible adapter.
11. **Comparison with Mattermost Agents** and the committee answer (README section 2).
12. **Stretch goals and timeline** (README sections 3 and 8).
13. **2026-10-17 review (new session, Claude in Cowork).** Assistant read the whole folder, ran the tests (17 passing, typecheck clean), rated the project (diploma about 8/10; novelty about 6/10 before the event-graph idea; standalone product about 4.5/10) and found research-design issues: experiments need a fixed token budget, a switch / no-switch condition to separate switch loss from truncation loss, and temperature 0 for reproducibility. Code suggestions: per-conversation queue, `!new` should not delete data, `runs` table, orchestrator module, `MemoryStrategy` interface.
14. **SimpleChat audit.** The user shared a Russian architecture audit for an enterprise AI platform on top of Mattermost (Python/FastAPI/PostgreSQL, permission-aware retrieval, policy engine, agents). Assessed as good advice for a different, much larger product; moved to `docs/future-work.md`, not part of the diploma.
15. **Architecture alignment.** Agreed layers: Mattermost (external UI) → platform adapter → orchestrator → model router, memory strategies, context builder, cost tracker → provider adapters → models; SQLite; separate evaluation harness. Cost tracking is the measuring instrument, not the research subject. Retrieval over the conversation, not over files.
16. **EGM and VEGM (user's ideas).** The user proposed an event graph over stored messages (search the graph instead of the history; platform-independent; good for model switching) and then session nodes (chunks of a session as nodes in the graph). The assistant structured them: event types, edge types including `supersedes`, inactivity-gap sessions instead of fixed 5-minute windows, packing rules, the S3/S4/S5 ablation. A friend's "matrix" suggestion turned out to mean the embedding matrix (an implementation detail of vector search); the Matrix protocol and KV-cache storage were discussed and not adopted.
17. **Docs restructured** (same day): main README moved to the root, new glossary, architecture, memory-strategies, evaluation, related-work and future-work files; decision log updated.
18. **M1 code (same day).** The user works in a Desktop copy of the repo (no .git) and copies files into the WSL repo. Chose free hosted providers and: orchestrator, queue, temperature, runs table, `!settings`, `!temperature`. Asked for: comments and descriptive names, a changelog for every change, a developer guide (file map) and a setup guide, and **approval before any big change**. Built with 45 passing tests using fake models; not yet run against real providers. `!model` deliberately left for M2. The user has an idea for "special system prompts" to describe.
19. **M2 + M3 + analysis + CI (same day).** The user had no npm on the current device and asked for the remaining code. Chose: M2, research analysis scripts, all three limit kinds with commands `!commands` `!tokens` `!requests` `!money` `!usage`; asked for CI/CD, self-review and security checks (for defense questions). Built and verified here: 99 tests, actionlint-clean workflow, an independent review agent found 4 bugs (fixed). Asked for a reminder about `!new`, then decided: `!new` keeps (archives) by default; `!deletemode keep|delete|default` per chat (done, 104 tests).

## 4. Files

- In the repo: root `README.md`; `docs/` glossary, architecture (.md + .mermaid), memory-strategies, evaluation, related-work (unverified draft), future-work, decisions, ai-usage-log, HANDOFF, pitch (`diploma_pitch_hy.docx`), thesis requirements photo; `docs/README.md` is a pointer and can be deleted; the `bot/` project.
- Outside the repo: the simplified architecture graphic (`architecture_simple.svg`); the SimpleChat audit (Russian markdown).

## 5. Confirmed vs not yet confirmed

**Confirmed:**
- Docker, WSL, Mattermost, bot account and token, API check.
- Echo bot with SQLite storage, persistence after restart, `!new`.
- Provider files exist; 17 tests pass and typecheck is clean (run by the assistant on 2026-10-17 on a copy of the repository with Node 22). After the M1 code: 45 tests pass (assistant's run).
- `busy_timeout` and WAL are present in `sqliteStore.ts`.

- 2026-12-08: the M2/M3 code (orchestrator, `!model`, limits, analysis, CI) was missing from the WSL repository (only the docs had been copied); synced from the Desktop copy on branch `sync-desktop-m2-m3`. In the WSL repository: `npm run check` passes (104 tests), coverage about 86%, `npm audit` clean after updating `ws` to 8.23.1; the existing `bot/data/app.db` (schema version 0, 12 messages) upgrades to version 4 without losing messages (tested on a copy).

**Not yet confirmed:**
- That the user committed and pushed the current state and the new docs.
- That the M1 code works against real providers (Groq/OpenRouter model names checked only from docs on 2026-10-17).
- That the student agrees with the items in the "Proposed" section of `docs/decisions.md`.
- That the supervisor knows about the refined research focus (event-graph strategies).

## 6. Pending items

**Update 2026-12-08** (takes priority over the list below): commit, merge and push the branch `sync-desktop-m2-m3`, check CI; live test; decide the strategy interfaces; start M4a; supervisor (focus, AI policy, dates). The Desktop copy contains a `bot/.env` file: the student should delete that copy (keys only in the WSL `bot/.env`). Research-design suggestions from the 2026-12-08 review are in the "Proposed" list of `docs/decisions.md`.

1. User: copy the changed files into the WSL repo (including hidden `.github/`), keys are already in `bot/.env`; run `npm install`, `npm run check` (expect ~104 tests passing), `npm run dev`; test messages, `!model`, `!usage`; push and confirm CI is green. Delete `docs/README.md` (pointer) if desired.
2. Ask the user to describe the "special system prompts" idea; design it before coding.
3. M4a (embeddings, S3, sessions) after the live test.
4. Decide the remaining proposed items in `docs/decisions.md` (`conversations` table, strategy interfaces, retry on 429, typing indicator).
5. **Names** (offered 2026-10-17, not yet chosen). Thesis title options:
   - "Portable Conversation Memory for Multi-Model AI in Team Chat" (current working title)
   - "Event-Graph Memory for Preserving Context Across Language Model Switches"
   - "Comparing Memory Strategies for Model-Independent AI Conversations: From Recency Windows to Vector Event Graphs"
   Application name: not yet proposed; the user should check availability (GitHub, domain, package names) of any candidate.
6. Tell the supervisor about the refined focus (EGM/VEGM); optionally update the Armenian pitch.
7. Ask for the exact defense or hand-in date and exam periods; then a week-by-week plan.
8. The user should ask the supervisor about the AI-assistance policy.
9. Verify every entry in `docs/related-work.md` before citing.
10. Explain the simplified architecture graphic for the presentation (and update it for EGM/VEGM).

## 7. Lessons for the assistant

The full working rules are in `README.md` section 14 (updated 2026-10-17: approval before big changes, quality gate, independent review, documentation, security, delivery workflow, definition of done). The lessons below explain where some of them came from.

- Long command blocks that mixed several steps caused errors. Give shorter blocks, start with `pwd`, explain what to expect.
- A `sed` replacement silently did nothing. Prefer overwriting whole files and verifying with `grep`.
- The user may skip an earlier code block without saying so; check test counts and `ls` output.
- Two bot instances at once cause `database is locked`.
- Do not claim uncertain facts about prices, licenses, papers or Mattermost features; check official sources and say what was verified.
- Mattermost does not deliver `/...` messages to bots; use `!` commands.
- The user sometimes writes only "it worked"; confirm what exactly worked when it matters; one clear question at a time.
- When the user reports success, update the status table in README and the decision log.
- When the user describes an idea informally, restate it in structured form first and ask whether it matches; then rate it.
- Ask for approval before big changes; record every change in `CHANGELOG.md` and keep `docs/developer-guide.md` and `docs/setup-guide.md` current.

## 8. Keeping this file useful

After each working session, update sections 5 and 6, and add a line to `docs/ai-usage-log.md`. Replace this file with a shorter note once the project has stabilized.
