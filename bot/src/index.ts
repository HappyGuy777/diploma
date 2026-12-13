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

const orchestrator = new Orchestrator({
  conversations: new SqliteConversationStore(database),
  settings: new SqliteSettingsStore(database),
  runs: new SqliteRunStore(database),
  events: new SqliteEventStore(database),
  models,
  tokenCounter: new HeuristicTokenCounter(),
  systemPrompt: modelsConfig.systemPrompt,
  defaultTemperature: modelsConfig.defaultTemperature,
  defaultDeleteMode: modelsConfig.defaultDeleteMode,
  limits: modelsConfig.limits,
  memory: modelsConfig.memory,
  botVersion: readBotVersion(),
});

function logModelStatus(): void {
  const available = models.list().map((m) => m.config.id);
  console.log(`Models available: ${available.join(', ') || 'none'}; default: ${models.defaultId ?? 'none'}`);
  for (const m of models.unavailable()) console.log(`Model not available: ${m.config.id} (${m.reason})`);
}

async function main() {
  const me = await mattermost.getMe();
  console.log(`Logged in as ${me.username} (${me.id})`);
  logModelStatus();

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
