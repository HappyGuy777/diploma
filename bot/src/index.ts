// Entry point: connects the pieces. No business logic here.
//   Mattermost (adapter)  ->  Orchestrator (core)  ->  model providers
import { readFileSync } from 'node:fs';
import { config } from './config.js';
import { loadModelsConfig } from './modelsConfig.js';
import { MattermostClient } from './adapters/mattermost/client.js';
import { toMessageAuthor } from './adapters/mattermost/author.js';
import { openDatabase } from './core/storage/sqlite.js';
import { SqliteConversationStore } from './core/conversation/sqliteStore.js';
import { SqliteSettingsStore } from './core/conversation/settings.js';
import { SqliteRunStore } from './core/usage/runs.js';
import { SqliteEventStore } from './core/conversation/events.js';
import { ModelRegistry } from './core/models/registry.js';
import { HeuristicTokenCounter } from './core/context/tokenCounter.js';
import { Orchestrator } from './core/orchestrator/orchestrator.js';
import { OllamaEmbedder } from './core/embeddings/ollama.js';
import { SqliteEmbeddingStore } from './core/embeddings/store.js';
import { MessageIndexer } from './core/embeddings/indexer.js';
import { createStrategies } from './core/memory/registry.js';
import { SqliteLexicalIndex } from './core/memory/lexical.js';
import { SqliteSessionStore } from './core/sessions/store.js';
import { SessionBuilder } from './core/sessions/builder.js';
import { SqliteSummaryStore } from './core/summaries/store.js';
import { Summarizer } from './core/summaries/summarizer.js';

const mattermost = new MattermostClient(config.mattermostUrl, config.botToken);

// One database file shared by all stores
const database = openDatabase(config.databasePath);
const modelsConfig = loadModelsConfig(config.modelsConfigPath);
const models = new ModelRegistry(modelsConfig, process.env);

// The bot version shown by !start / !help. Bump it in package.json with every CHANGELOG entry.
function readBotVersion(): string {
  try {
    const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown };
    return typeof packageJson.version === 'string' ? packageJson.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

const runs = new SqliteRunStore(database);
const tokenCounter = new HeuristicTokenCounter();

// Embeddings (local Ollama), if configured and enabled in models.json
const embeddingConfig = modelsConfig.embedding?.enabled ? modelsConfig.embedding : null;
const embedder = embeddingConfig ? new OllamaEmbedder(embeddingConfig) : null;
const embeddingStore = new SqliteEmbeddingStore(database);
const indexer = embedder ? new MessageIndexer({ embedder, store: embeddingStore, runs, tokenCounter }) : null;
// The memory strategies: S0, S1, S2, and S3/S3.5 when embeddings are on (they search the same vectors)
// Sessions (for S5): built after every answer; values from the "memory" block of models.json
const sessions = new SessionBuilder({
  store: new SqliteSessionStore(database),
  tokenCounter,
  config: { gapMinutes: modelsConfig.memory.sessionGapMinutes, maxTokens: modelsConfig.memory.sessionMaxTokens },
});
// S3.5 searches the same vectors plus the keyword index (FTS5, migration 10)
const strategies = createStrategies(
  modelsConfig.memory,
  embedder ? { vector: { embedder, store: embeddingStore, runs, tokenCounter }, lexical: new SqliteLexicalIndex(database) } : {},
);

const conversations = new SqliteConversationStore(database);
// Running summaries (S2 and `!summary on`): written in the background by memory.summaryModel
const summarizer = new Summarizer({
  store: new SqliteSummaryStore(database),
  conversations,
  models,
  runs,
  tokenCounter,
  config: {
    chunkTokens: modelsConfig.memory.summaryChunkTokens,
    maxTokens: modelsConfig.memory.summaryMaxTokens,
    recentWindow: modelsConfig.memory.recentWindow,
    quotaFraction: modelsConfig.limits.warnAtFraction,
  },
});

const orchestrator = new Orchestrator({
  conversations,
  settings: new SqliteSettingsStore(database),
  runs,
  events: new SqliteEventStore(database),
  models,
  tokenCounter,
  systemPrompt: modelsConfig.systemPrompt,
  defaultTemperature: modelsConfig.defaultTemperature,
  defaultDeleteMode: modelsConfig.defaultDeleteMode,
  limits: modelsConfig.limits,
  memory: modelsConfig.memory,
  strategies,
  sessions,
  summarizer,
  ...(indexer ? { indexer } : {}),
  botVersion: readBotVersion(),
});

function logModelStatus(): void {
  const available = models.list().map((m) => m.config.id);
  console.log(`Models available: ${available.join(', ') || 'none'}; default: ${models.defaultId ?? 'none'}`);
  for (const m of models.unavailable()) console.log(`Model not available: ${m.config.id} (${m.reason})`);
  console.log(`Memory strategies: ${strategies.map((s) => `${s.id} (${s.label})`).join(', ')}; default: ${modelsConfig.memory.defaultStrategy}`);
}

// Says at start whether embeddings work, then embeds what is still missing (backfill).
// Runs in the background: the bot answers either way. The "ping" is a health check, not memory
// work, so it is not recorded as a run.
async function startEmbeddings(): Promise<void> {
  if (!embedder || !embeddingConfig || !indexer) {
    console.log('Embeddings: off (no enabled "embedding" block in models.json)');
    return;
  }
  if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(embeddingConfig.baseUrl)) {
    console.warn(`Warning: the embedding server ${embeddingConfig.baseUrl} is not on this machine; message text is sent there.`);
  }
  try {
    const { vectors } = await embedder.embed(['ping']);
    console.log(`Embeddings: ${embedder.modelId} at ${embeddingConfig.baseUrl} (${vectors[0]?.length} dimensions)`);
  } catch (err) {
    console.log(`Embeddings not available: ${err instanceof Error ? err.message : String(err)}. Messages are embedded later, once it works.`);
    return;
  }
  const backfill = await indexer.indexAll();
  if (backfill.conversations > 0) {
    console.log(`Embeddings backfill: ${backfill.embedded} message(s) in ${backfill.conversations} conversation(s)${backfill.errors ? `, ${backfill.errors} stopped early` : ''}`);
  }
}

async function main() {
  const me = await mattermost.getMe();
  console.log(`Logged in as ${me.username} (${me.id})`);
  logModelStatus();
  // Sessions backfill: quick (no model calls), so done before connecting. Derived data: a failure
  // is logged and caught up with the next answer, it never stops the bot from starting.
  try {
    const built = sessions.buildAll();
    if (built.added > 0) console.log(`Sessions: ${built.added} message(s) grouped in ${built.conversations} conversation(s)`);
  } catch (err) {
    console.error('Sessions backfill failed (retried with the next answer)', err);
  }
  void startEmbeddings().catch((err) => console.error('Embeddings start failed', err));

  mattermost.listen(async ({ post, channelType }) => {
    if (post.user_id === me.id) return; // ignore the bot's own messages (avoids loops)
    if (channelType !== 'D') return; // react to direct messages only
    if (post.type?.startsWith('system_')) return; // ignore system messages (joins, header changes, ...)
    const text = post.message.trim();
    if (!text) return;

    // The Mattermost adapter decides what a "conversation" is: one per DM channel.
    // The core only sees this opaque id.
    const conversationId = `mattermost:${post.channel_id}`;

    try {
      // Who wrote it, in the core's neutral form ("mattermost:<user_id>" + username)
      const author = toMessageAuthor(post.user_id, await mattermost.getUsername(post.user_id));
      const reply = await orchestrator.handleMessage(conversationId, text, author);
      await mattermost.createPost(post.channel_id, reply, post.root_id);
    } catch (err) {
      console.error('Failed to handle message', err);
      // Tell the user instead of staying silent (this may also fail if Mattermost is down)
      await mattermost
        .createPost(post.channel_id, 'Sorry, something went wrong. Please try again.', post.root_id)
        .catch(() => undefined);
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
