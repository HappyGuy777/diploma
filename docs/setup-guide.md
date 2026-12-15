# Setup and run guide

> For anyone who wants to install and run the bot. No knowledge of the code needed.
> For how the code works, see `docs/developer-guide.md`.

## 1. What you need

| Tool | Why | Check it works |
|---|---|---|
| Windows with WSL2 (Ubuntu) | Linux environment for development | `wsl -l -v` in PowerShell shows Ubuntu, version 2 |
| Docker Desktop (WSL integration on) | Runs Mattermost | `docker --version` in Ubuntu |
| Node.js 22 or newer | Runs the bot (`node:sqlite` needs 22+) | `node --version` |
| git | Gets the code | `git --version` |
| At least one AI provider key | So the bot can answer | see section 4 |
| Ollama with `bge-m3` (optional; needed for S3-S5) | Local embedding model: turns messages into vectors | `curl -s http://localhost:11434/api/version` and `ollama list` shows `bge-m3` |

Keep the project inside the Ubuntu file system (for example `~/diploma`), not under `/mnt/c/...`. It is much faster there.

## 2. Start Mattermost

```
docker run --name mattermost-preview -d --publish 8065:8065 mattermost/mattermost-preview
```

Open http://localhost:8065, create the first user (admin) and a team.

- Stop: `docker stop mattermost-preview`. Start again: `docker start mattermost-preview`.
- Removing the container (`docker rm`) **deletes all its data**.

## 3. Create the bot account

1. System Console → Integrations → Bot Accounts → enable bot account creation.
2. Integrations → Bot Accounts → Add Bot Account (for example `memory-bot`).
3. Copy the token **immediately** (it is shown once).
4. Add the bot to your team.

Menu names vary slightly between Mattermost versions.

## 4. Get AI provider keys (free tiers)

The bot reads the list of models from `bot/models.json`. A model is used only when its key is in `bot/.env`. One key is enough to start; two give you different model families for switching experiments.

| Provider | Models in models.json | Free limits (checked 2026-10-17, can change) | Get a key |
|---|---|---|---|
| **Groq** (recommended first) | `groq-gpt-oss-20b` (default), `groq-qwen3.8-27b` | 30 requests/min, 1000/day, 8000 tokens/min per model | https://console.groq.com/keys |
| **OpenRouter** | `openrouter-gemma-4-31b` | 20 requests/min, 50/day (1000/day after buying 10 credits once) | https://openrouter.ai/keys |
| Google Gemini | `gemini-flash` (disabled until checked) | Shown only in Google AI Studio | https://aistudio.google.com/apikey |

Privacy: free tiers may log prompts or use them to improve products. Use only test data (the made-up demo organisation) and tell pilot users where their messages are sent.

Free models are sometimes renamed or removed. If a model stops working, check the provider's model list and update the `model` field in `bot/models.json`.

## 5. Install and configure the bot

```
cd ~/diploma/bot
pwd                          # should end with /diploma/bot
npm install
cp .env.example .env
```

Edit `.env` (for example with `code .env` or `nano .env`):

```
MATTERMOST_URL=http://localhost:8065
MATTERMOST_BOT_TOKEN=<the bot token from step 3>
GROQ_API_KEY=<your Groq key>
OPENROUTER_API_KEY=<your OpenRouter key, optional>
```

Never commit `.env` and never paste keys into chats or screenshots. If a key leaks, revoke it and create a new one.

### Embeddings (Ollama, optional)

Install once, as one line (needs `zstd`): `sudo apt-get update && sudo apt-get install -y zstd && curl -fsSL https://ollama.com/install.sh | sh && ollama pull bge-m3`. With systemd in WSL, Ollama runs as a background service; otherwise start it with `ollama serve`. The `embedding` block in `bot/models.json` points to it (`baseUrl`, `model`, `contextTokens` 8192, `timeoutMs`); set `"enabled": false` to turn embeddings off. Without Ollama the bot still answers; messages are embedded later, once Ollama runs.

## 6. Check and run

```
npm run typecheck            # expect no output (no errors)
npm test                     # expect: # fail 0 (about 227 tests)
npm run dev                  # starts the bot; restarts when files change
```

On start the bot prints which models it can use:

```
Logged in as memory-bot (...)
Models available: groq-gpt-oss-20b, groq-qwen3.8-27b; default: groq-gpt-oss-20b
Model not available: openrouter-gemma-4-31b (OPENROUTER_API_KEY is not set)
Model not available: gemini-flash (disabled in models.json)
Embeddings: bge-m3 at http://localhost:11434 (1024 dimensions)
WebSocket connected
Embeddings backfill: 30 message(s) in 1 conversation(s)     (only when old messages had no vector yet)
```

`node:sqlite` prints an "experimental" warning. That is expected. If it says `Embeddings not available: ... could not be reached`, Ollama is not running (`sudo systemctl start ollama`).

## 7. Use it

Open a direct message with the bot in Mattermost.

| You write | What happens |
|---|---|
| any text | The bot answers with the active model |
| `!commands` (or `!help`) | List of commands |
| `!start` | Bot version and the list of commands (same as `!help` / `!commands`) |
| `!memory` / `!memory <question>` / `!memory -a <question>` / `!memory -h` | Read-only preview of the memory: which stored messages the next answer would receive (and why: `similar 0.82` for S3), tokens used of the budget, what is not sent, how many are archived / the same for this question (not stored, no model called) / also every candidate S3 ranked, with its score / help (`--all`, `--help`; `--` before a question that starts with `-`) |
| `!settings` | Model, temperature, memory strategy, system prompt |
| `!strategy` / `!strategy none` (or `S0`) / `!strategy last-n` (or `S1`) / `!strategy summary` (or `S2`) / `!strategy vector` (or `S3`, needs embeddings) / `!strategy default` | List memory strategies / switch this chat (the stored history is kept; only what is sent changes) / back to the default (`memory.defaultStrategy` in `models.json`) |
| `!summary` / `!summary on` / `!summary off` / `!summary default` / `!summary model <name>` / `!summary model default` / `!summary -h` | The running summary of older messages (S2 always uses it): status, covered messages and the current text / also send it with the current strategy (e.g. S3 + summary) / stop / back to "only with S2" / which model writes this chat's summary / back to `memory.summaryModel` / help. Changes are recorded as events. |
| `!temperature` / `!temperature 0.3` / `!temperature default` | Show / set (0 to 2) / reset the temperature for this chat |
| `!model` / `!model groq-qwen3.8-27b` / `!model default` | List models / switch this chat to another model (history is kept) / back to the default |
| `!usage` | All usage numbers and limits |
| `!tokens` | Tokens used in this chat (today and in total) |
| `!requests` | Requests per model today against the free-tier quotas (all chats) |
| `!money` | Cost of this chat (today and in total) |
| `!new` | Start a new conversation. The old messages are archived (default) or deleted, see `!deletemode`; settings and usage records are kept |
| `!deletemode` / `!deletemode keep` / `!deletemode delete` / `!deletemode default` | Show / archive old messages on `!new` (kept for research, never sent to the model) / delete them on `!new` / back to the default (`defaultDeleteMode` in `models.json`) |

Memory settings are in the `memory` block of `bot/models.json` (optional): `defaultStrategy` (`none`, `last-n`, or `vector` if the `embedding` block is enabled), `recentWindow` (how many newest messages every strategy gets first, default 4) `topK` (S3: how many similar older messages are added, default 8), `sessionGapMinutes` and `sessionMaxTokens` (sessions for S5: a pause longer than the gap or reaching the size cap starts a new session; defaults 30 and 2000), `summaryModel` (the model that writes running summaries, default `groq-gpt-oss-20b`; `null` = the default chat model), `summaryChunkTokens` (update once this many tokens of older messages are not covered, default 2000, 100-20000) and `summaryMaxTokens` (target summary length, default 600, 50-4000); chunk + 2 x length + about 500 must fit into the summary model's context minus its reply limit (also checked by `!summary model`). Summary calls count toward the model's daily quota (since v1.7.0, like every call to the provider), stop at `limits.warnAtFraction` of it so the rest stays for answers, and make at most 2 calls per update. S3 needs Ollama running with `bge-m3`; if it is down, S3 answers with the recency window only.

Daily limits are set in `bot/models.json`: `requestsPerDay` and `tokensPerDay` per model (free-tier quotas, shared by all chats) and `limits` for each chat (`tokensPerDayPerConversation`, `usdPerDayPerConversation`, `warnAtFraction`). `null` means no limit. Days are UTC days (reset at 04:00 Yerevan time).

## 8. Research reports

After using the bot for a while (from the `bot/` folder):

```
npm run analyze              # report from data/app.db into reports/runs-<time>/
```

It contains runs per model, token-estimate calibration (English vs Armenian prompts), model switches and daily usage, as `report.md` plus CSV files for Excel. Evaluation results (from M5) are analysed with `npm run analyze:eval -- --results <file.jsonl>`.

## 9. Checks before committing, and CI

```
npm run check                # typecheck + tests + docs check + secret check
```

On GitHub the same checks run automatically on every push (`.github/workflows/ci.yml`), plus a secret scan of the whole history and a dependency audit. The CI files are in the hidden folder `.github` in the repository root (folders starting with a dot are hidden in some file browsers; use `ls -a`). See `docs/security.md` for the security checklist.

## 10. Troubleshooting

| Problem | Fix |
|---|---|
| `Missing environment variable: ...` | The value is empty in `bot/.env` |
| "No AI model is available yet" | No provider key set; add one to `.env` and restart |
| "rejected the API key" | Wrong or revoked key; create a new one |
| "hit its rate limit" | Free-tier limit reached; wait, or use another model |
| `database is locked`, double replies | Two bot instances are running. `pgrep -af "src/index.ts"`, stop extras with `pkill -f "src/index.ts"` |
| Messages starting with `/` get no reply | Mattermost handles `/` itself; use `!` commands |
| `Cannot read the models file` | Run the bot from the `bot/` folder, or set `MODELS_CONFIG` in `.env` |
| "Daily limit reached" | A quota or limit from `models.json` is used up; switch with `!model`, wait for 00:00 UTC, or raise the limit |
| "used up its reply length" | The reasoning model spent its reply tokens thinking; raise `maxOutputTokens` for that model |
| `models.json: "defaultModel" ... is not in the models list` | Typo in `defaultModel` |

Data: the bot's database is `bot/data/app.db` (ignored by git). Deleting it removes all stored conversations, settings and usage records.
