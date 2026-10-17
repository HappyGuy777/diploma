# Handoff: context from the previous Claude conversation

> Purpose: let a new Claude session (for example in another account with an empty memory) continue this project without asking everything again.
> Read `README.md` first (project, architecture, status, rules), then this file.
> **Do not publish this file** if the repository becomes public (it contains personal working context). Delete it or add it to `.gitignore` before any public release.

## 1. How to start the new session

Suggested first message (adjust the language):

> I am continuing my diploma project with your help. Please read README.md and docs/HANDOFF.md (attached), then tell me in 5 lines what you understood: the project goal, the current milestone, and the next step. Follow the "Instructions for AI assistants" section in README.md. Do not start coding until I confirm your summary.

If the new account supports projects or file attachments, add `README.md` and `docs/HANDOFF.md` as project knowledge, and also `docs/decisions.md` and `docs/ai-usage-log.md`. The new account will not have any saved memory from the old one, so these files are the memory.

## 2. About the user (as stated in the conversation)

- Writing a diploma project; deadline is spring 2027 (exact date not yet given). The idea was accepted by the supervisor.
- Programming background: has used JavaScript and React; has not used Python but says they can learn; open to Go if needed. New to Linux/WSL, Docker, and strict TypeScript, so give exact commands and explain unfamiliar tools.
- Works on Windows with WSL2 (Ubuntu), Docker Desktop, and VS Code.
- Writes in English and Armenian (often Armenian for questions about steps). Replies should follow the language of the latest message.
- Wants step-by-step instructions with copy-paste blocks, honest ratings and analysis, and wants to understand the code well enough to defend it.
- The project is non-commercial; the demo will use a made-up organization and about 20 test or pilot accounts.
- The user pasted a Mattermost bot token into the chat once; they were advised to create a new one. Remind gently if secrets appear again.

## 3. Conversation timeline (short)

1. **Two ideas compared.** Idea 1: unified AI layer (memory, cost, model switching) for several chatbots. Idea 2: internal communication platform for the user's university. Analysis gave Idea 1 about 7.5-8/10 as a diploma (research angle, evaluation) and Idea 2 about 5.5/10 (commodity, thesis depth, adoption risk). Idea 2 was folded in as a possible future use case.
2. **Mattermost chosen** as the UI to avoid building a chat system. Bot as a separate service (not a plugin). Licensing and free tiers checked at a high level (see README section 10).
3. **Feasibility.** MVP difficulty estimated around 4-5/10 for someone comfortable with backend; full vision much harder. Rough time: 10-14 weeks of part-time work plus buffer. Hard parts: memory quality and the evaluation, not the plumbing.
4. **Test strategy.** Use AI-simulated users for a recall benchmark with a ground-truth fact ledger, plus a small human pilot for usability. Use cheap or local models for bulk tests.
5. **Pitch.** An Armenian pitch document for the supervisor was written (research question, MVP, evaluation, product value, risks). The idea was accepted.
6. **Academic integrity.** Agreed approach: AI helps with design review, code, debugging and explanations; the user decides the research design, understands everything, writes the thesis text themselves, keeps an AI-usage log, and should ask the supervisor about the university's AI-assistance policy (not yet confirmed as asked).
7. **README and diagrams.** Technical architecture diagram (Mermaid) and a simplified architecture graphic for non-technical audiences were created.
8. **Environment.** WSL2 + Docker Desktop + Mattermost preview container + bot account + GitHub repository (private). Several setup problems solved (see README section 14).
9. **M0:** echo bot working.
10. **M1 so far:** neutral message types and store interface; SQLite store with tests and persistence; `!new` command; context builder with a placeholder token counter and tests; provider interface and OpenAI-compatible adapter written.
11. **Comparison with Mattermost Agents** and the committee answer (README section 2).
12. **Stretch goals** and a proposed timeline for a spring deadline (README sections 3 and 12).

## 4. Files produced (some live outside the repository)

- In the repo: `README.md`, `docs/architecture.mermaid`, `docs/decisions.md`, `docs/ai-usage-log.md`, `docs/related-work.md`, `docs/HANDOFF.md`, the `bot/` project.
- Outside the repo (kept by the user): the Armenian pitch as a Word file (`diploma_pitch_hy.docx`), and the simplified architecture graphic (`architecture_simple.svg`, 16:9, for presentations).

## 5. What the user confirmed vs. not yet confirmed

**Confirmed working (user reported or showed output):**
- Docker, WSL, Mattermost, bot account and token, API check.
- Echo bot; later the bot with SQLite storage: message counter, persistence after restart, `!new`.
- Typecheck clean and 5 SQLite tests passing; the context builder tests passed (7 tests, total reported as 12).
- Code is pushed to the private GitHub repository.

**Not yet confirmed:**
- That the provider files exist (`bot/src/core/providers/types.ts`, `openaiCompatible.ts`, `bot/tests/openaiCompatible.test.ts`) and that the total is 17 passing tests. The last reported typecheck failed only because the `providers/` folder was missing; the files were provided afterwards.
- That the SQLite `busy_timeout` and WAL setting is present in `sqliteStore.ts` (verify with `grep -c busy_timeout`; expect 1).
- That `docs/related-work.md` was created.

## 6. Pending items

1. Confirm the provider files and the 17 passing tests; commit.
2. **Choose the first real model route:** (a) Ollama locally, or (b) a hosted OpenAI-compatible provider. The user has not answered yet. If (b), ask for 2-3 candidate providers and check current prices, compatibility, rate limits, and data terms on official pages. If the user is unsure, suggest starting with (a).
3. Wire the bot: history -> context builder -> provider -> store -> reply, with friendly handling of `ContextTooLargeError` and provider errors.
4. **Names:** the thesis title and the application name were requested earlier but never delivered. Offer options (a short catchy name plus a formal subtitle for the thesis), and remind the user to check availability (domain, GitHub, package names) themselves.
5. **Explain the simplified architecture graphic** for the presentation (it was created but not yet explained or iterated; an Armenian version of its text was offered).
6. Ask for the **exact defense or hand-in date** and exam periods, then produce a week-by-week plan with internal deadlines.
7. The user should **ask the supervisor about the AI-assistance policy** and whether declaration is required.
8. Optional: turn the Armenian pitch into the final version including the "Related work" idea, and prepare a short answer about Mattermost Agents.

## 7. Lessons for the assistant (what went wrong before)

- Long command blocks that mixed several steps caused errors (for example `mkdir bot && cd bot` failing, then `npm init` running in the wrong folder). Give shorter blocks, start with `pwd`, and explain what to expect.
- A `sed` replacement silently did nothing. Prefer overwriting whole files and verifying with `grep`.
- The user may skip an earlier code block without saying so; check test counts and `ls` output carefully (a total of 12 tests instead of 17 revealed missing files).
- Two bot instances at once cause `database is locked`.
- Do not claim uncertain facts about prices, licenses, or Mattermost features; check current official sources and say what was verified.
- Mattermost does not deliver `/...` messages to bots; use `!` commands.
- The user sometimes writes only "it worked"; confirm what exactly worked when the result matters, and keep asking one clear question at a time.
- When the user reports success, update the status table in README and the decision log.

## 8. Keeping this file useful

After each working session, update sections 5 and 6, and add a line to `docs/ai-usage-log.md`. Replace this file with a shorter note once the project has stabilized.
