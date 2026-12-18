import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/core/storage/sqlite.js';
import { SqliteConversationStore } from '../src/core/conversation/sqliteStore.js';
import { SqliteSettingsStore } from '../src/core/conversation/settings.js';
import { SqliteEventStore } from '../src/core/conversation/events.js';
import { SqliteRunStore } from '../src/core/usage/runs.js';
import { ModelRegistry, type ModelConfig, type ModelsConfig } from '../src/core/models/registry.js';
import { Orchestrator } from '../src/core/orchestrator/orchestrator.js';
import { MessageIndexer } from '../src/core/embeddings/indexer.js';
import { SqliteEmbeddingStore } from '../src/core/embeddings/store.js';
import { EmbeddingError, type Embedder } from '../src/core/embeddings/types.js';
import { createStrategies } from '../src/core/memory/registry.js';
import { SessionBuilder } from '../src/core/sessions/builder.js';
import { SqliteSessionStore } from '../src/core/sessions/store.js';
import type { ConversationLimits } from '../src/core/usage/limits.js';
import { ProviderError, type ChatMessage, type GenerateOptions, type ModelProvider } from '../src/core/providers/types.js';

// A fake model: records what it was asked and answers with a fixed text (or throws)
class FakeProvider implements ModelProvider {
  calls: { messages: ChatMessage[]; options: GenerateOptions | undefined }[] = [];
  failWith: Error | null = null;
  delayMs = 0;
  constructor(readonly id: string, private replyText = `reply from ${id}`) {}

  async generate(messages: ChatMessage[], options?: GenerateOptions) {
    this.calls.push({ messages, options });
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (this.failWith) throw this.failWith;
    return { text: this.replyText, usage: { inputTokens: 1000, outputTokens: 500 }, modelId: `vendor/${this.id}` };
  }
}

function model(id: string, overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id,
    provider: 'hosted',
    model: `vendor/${id}`,
    contextTokens: 4000,
    maxOutputTokens: 500,
    inputPricePerMTok: 0,
    outputPricePerMTok: 0,
    enabled: true,
    requestsPerDay: null,
    tokensPerDay: null,
    ...overrides,
  };
}

const NO_LIMITS: ConversationLimits = { tokensPerDay: null, usdPerDay: null, warnAtFraction: 0.8 };

interface SetupOptions {
  env?: Record<string, string>;
  models?: ModelConfig[];
  limits?: ConversationLimits;
  now?: Date;
  defaultDeleteMode?: 'keep' | 'delete';
  memory?: { defaultStrategy: string; recentWindow: number; topK?: number };
  embedder?: Embedder; // given = S3 (vector) is available, with this fake embedder
  sessions?: { gapMinutes: number; maxTokens: number }; // given = sessions are built
  indexer?: (deps: { db: ReturnType<typeof openDatabase>; runs: SqliteRunStore }) => MessageIndexer;
}

// Builds an orchestrator with an in-memory database and fake models
function setup(options: SetupOptions = {}) {
  const modelsConfig: ModelsConfig = {
    defaultModel: 'model-a',
    defaultTemperature: 0.7,
    defaultDeleteMode: options.defaultDeleteMode ?? 'keep',
    systemPrompt: 'You are a test assistant.',
    memory: { topK: 8, sessionGapMinutes: 30, sessionMaxTokens: 2000, summaryModel: null, summaryChunkTokens: 2000, summaryMaxTokens: 600, hybridRrfK: 2, hybridMaxHits: 20, hybridNeighbours: 1, hybridBotWeight: 0.5, ...(options.memory ?? { defaultStrategy: 'last-n', recentWindow: 4 }) },
    embedding: null,
    limits: options.limits ?? NO_LIMITS,
    providers: { hosted: { baseUrl: 'https://example.test/v1', apiKeyEnv: 'KEY' } },
    models: options.models ?? [
      model('model-a', { inputPricePerMTok: 2, outputPricePerMTok: 4 }),
      model('model-b'),
      model('model-off', { enabled: false }),
    ],
  };
  const clockState = { now: options.now ?? new Date('2026-10-17T10:00:00Z') };
  const clock = () => clockState.now;
  const db = openDatabase(':memory:');
  const fakes = new Map<string, FakeProvider>();
  const models = new ModelRegistry(modelsConfig, options.env ?? { KEY: 'test-key' }, (config) => {
    const fake = new FakeProvider(config.id);
    fakes.set(config.id, fake);
    return fake;
  });
  const conversations = new SqliteConversationStore(db, clock);
  const settings = new SqliteSettingsStore(db);
  const runs = new SqliteRunStore(db, clock);
  const events = new SqliteEventStore(db, clock);
  const orchestrator = new Orchestrator({
    conversations,
    settings,
    runs,
    events,
    models,
    tokenCounter: { count: (text: string) => text.length }, // 1 char = 1 token, easy to reason about
    systemPrompt: modelsConfig.systemPrompt,
    defaultTemperature: modelsConfig.defaultTemperature,
    defaultDeleteMode: modelsConfig.defaultDeleteMode,
    limits: modelsConfig.limits,
    memory: modelsConfig.memory,
    ...(options.embedder
      ? {
          strategies: createStrategies(modelsConfig.memory, {
            vector: { embedder: options.embedder, store: new SqliteEmbeddingStore(db), runs, tokenCounter: { count: (text: string) => text.length } },
          }),
        }
      : {}),
    ...(options.sessions
      ? {
          sessions: new SessionBuilder({
            store: new SqliteSessionStore(db),
            tokenCounter: { count: (text: string) => text.length },
            config: options.sessions,
            clock,
          }),
        }
      : {}),
    ...(options.indexer ? { indexer: options.indexer({ db, runs }) } : {}),
    botVersion: '9.9.9',
    clock,
  });
  return { orchestrator, conversations, settings, runs, events, clockState, db, fake: (id: string) => fakes.get(id)! };
}

// ---------- answering ----------

test('answers with the default model and stores both messages', async () => {
  const { orchestrator, conversations, fake } = setup();
  const reply = await orchestrator.handleMessage('c1', 'Hello');

  assert.equal(reply, 'reply from model-a');
  const stored = conversations.getMessages('c1');
  assert.deepEqual(stored.map((m) => [m.role, m.content, m.modelId]), [
    ['user', 'Hello', undefined],
    ['assistant', 'reply from model-a', 'model-a'],
  ]);
  // The model got the system prompt first, then the user message
  assert.deepEqual(fake('model-a').calls[0]?.messages.map((m) => m.role), ['system', 'user']);
  assert.equal(fake('model-a').calls[0]?.options?.temperature, 0.7);
  assert.equal(fake('model-a').calls[0]?.options?.maxTokens, 500);
});

test('the author given by the adapter is stored on the user message only, and not sent to the model', async () => {
  const { orchestrator, conversations, fake } = setup();
  await orchestrator.handleMessage('c1', 'Hello', { ref: 'mattermost:u1', name: 'ashot' });
  await orchestrator.handleMessage('c1', 'Again'); // no author given: stored as unknown

  const stored = conversations.getMessages('c1');
  assert.deepEqual(stored.map((m) => [m.role, m.author]), [
    ['user', { ref: 'mattermost:u1', name: 'ashot' }],
    ['assistant', undefined],
    ['user', undefined],
    ['assistant', undefined],
  ]);
  // Behaviour unchanged for now: the model sees the text only, not who wrote it
  const sent = JSON.stringify(fake('model-a').calls[1]?.messages);
  assert.ok(!sent.includes('ashot') && !sent.includes('mattermost:u1'));
});

test('records a run with tokens, cost and strategy', async () => {
  const { orchestrator, runs } = setup();
  await orchestrator.handleMessage('c1', 'Hello');
  const totals = runs.conversationTotals('c1');
  assert.equal(totals.requests, 1);
  assert.equal(totals.inputTokens, 1000);
  assert.equal(totals.outputTokens, 500);
  // 1000 * $2/M + 500 * $4/M = $0.004
  assert.ok(Math.abs(totals.costUsd - 0.004) < 1e-12);
});

test('the second message includes the earlier history', async () => {
  const { orchestrator, fake } = setup();
  await orchestrator.handleMessage('c1', 'My budget is 500');
  await orchestrator.handleMessage('c1', 'What is my budget?');
  const secondCall = fake('model-a').calls[1]?.messages.map((m) => m.content);
  assert.deepEqual(secondCall, ['You are a test assistant.', 'My budget is 500', 'reply from model-a', 'What is my budget?']);
});

test('two quick messages in one conversation are answered in order with full context', async () => {
  const { orchestrator, fake } = setup();
  fake('model-a').delayMs = 30; // a slow model
  await Promise.all([orchestrator.handleMessage('c1', 'first'), orchestrator.handleMessage('c1', 'second')]);
  // The second call must already see the first reply (no mixed-up context)
  assert.deepEqual(fake('model-a').calls[1]?.messages.map((m) => m.content), [
    'You are a test assistant.', 'first', 'reply from model-a', 'second',
  ]);
});

// ---------- errors ----------

test('a rate-limit error gives a friendly message and is recorded as an error run', async () => {
  const { orchestrator, runs, conversations, fake } = setup();
  fake('model-a').failWith = new ProviderError('Provider model-a returned HTTP 429: slow down', 'model-a', 429);
  const reply = await orchestrator.handleMessage('c1', 'Hello');
  assert.match(reply, /rate limit/);
  assert.equal(runs.conversationTotals('c1').errors, 1);
  // The user's message is kept so it is part of the next attempt
  assert.deepEqual(conversations.getMessages('c1').map((m) => m.role), ['user']);
});

test('without any API key the bot explains what to configure', async () => {
  const { orchestrator } = setup({ env: {} });
  const reply = await orchestrator.handleMessage('c1', 'Hello');
  assert.match(reply, /No AI model is available/);
  assert.match(reply, /KEY is not set/);
});

test('a message that does not fit gets a friendly reply', async () => {
  const { orchestrator } = setup();
  const reply = await orchestrator.handleMessage('c1', 'x'.repeat(5000)); // budget is 4000 - 500
  assert.match(reply, /too long/);
});

// ---------- basic commands ----------

test('!commands and !help list the commands; unknown commands are explained', async () => {
  const { orchestrator } = setup();
  assert.match(await orchestrator.handleMessage('c1', '!commands'), /!requests/);
  assert.match(await orchestrator.handleMessage('c1', '!help'), /!money/);
  assert.match(await orchestrator.handleMessage('c1', '!dance'), /Unknown command `!dance`/);
});

test('!start is the same as !help and shows the bot version first', async () => {
  const { orchestrator } = setup();
  const start = await orchestrator.handleMessage('c1', '!start');
  assert.equal(start, await orchestrator.handleMessage('c1', '!help'));
  assert.match(start, /^Bot version 9\.9\.9\n/);
  assert.match(start, /!memory/);
});

// ---------- !memory (read-only preview) ----------

test('!memory on an empty conversation says only the system prompt is sent', async () => {
  const { orchestrator } = setup();
  const reply = await orchestrator.handleMessage('c1', '!memory');
  assert.match(reply, /Strategy: `last-n` \(S1\) · Model: `model-a`/);
  assert.match(reply, /Memory is empty/);
});

test('!memory lists exactly the stored messages the model receives, and is neither stored nor sent', async () => {
  const { orchestrator, conversations, runs, fake } = setup();
  await orchestrator.handleMessage('c1', 'My budget is 500');
  const reply = await orchestrator.handleMessage('c1', '!memory');

  assert.match(reply, /system prompt \+ 2 of 2 stored message\(s\)/);
  assert.match(reply, /All stored messages fit/);
  assert.match(reply, /\[1\] user: My budget is 500\n\[2\] assistant \(model-a\): reply from model-a/);
  // Commands are not part of the history and do not call a model
  assert.equal(conversations.getMessages('c1').length, 2);
  assert.equal(runs.conversationTotals('c1').requests, 1);
  assert.equal(fake('model-a').calls.length, 1);
});

test('!memory shows which old messages no longer fit, matching the next real call', async () => {
  // Budget 300 - 100 = 200 tokens; 1 char = 1 token plus 4 per message
  const { orchestrator, fake } = setup({ models: [model('model-a', { contextTokens: 300, maxOutputTokens: 100 })] });
  await orchestrator.handleMessage('c1', 'A'.repeat(60));
  await orchestrator.handleMessage('c1', 'B'.repeat(60));
  const reply = await orchestrator.handleMessage('c1', '!memory');

  assert.match(reply, /3 of 4 stored message\(s\), about \d+ of 200 tokens/);
  assert.match(reply, /1 older message\(s\) no longer fit/);
  assert.doesNotMatch(reply, /AAAA/);
  assert.match(reply, /\[2\] assistant/); // numbering keeps the position in the stored history

  await orchestrator.handleMessage('c1', 'C');
  const sent = fake('model-a').calls.at(-1)?.messages.map((m) => m.content).join(' ') ?? '';
  assert.doesNotMatch(sent, /AAAA/); // the real call dropped the same message
  assert.match(sent, /BBBB/);
});

test('!memory mentions archived messages and never shows them', async () => {
  const { orchestrator } = setup();
  await orchestrator.handleMessage('c1', 'Old secret plan');
  await orchestrator.handleMessage('c1', '!new');
  await orchestrator.handleMessage('c1', 'Fresh start');
  const reply = await orchestrator.handleMessage('c1', '!memory');
  assert.match(reply, /2 archived message\(s\)/);
  assert.doesNotMatch(reply, /secret plan/);
  assert.match(reply, /Fresh start/);
});

test('!memory shortens long messages and works without a model', async () => {
  const { orchestrator } = setup();
  await orchestrator.handleMessage('c1', 'line one\nline two ' + 'z'.repeat(400));
  const reply = await orchestrator.handleMessage('c1', '!memory');
  assert.match(reply, /\[1\] user: line one line two z+…/);
  assert.doesNotMatch(reply, /z{201}/);

  const { orchestrator: noModels } = setup({ env: {} });
  await noModels.handleMessage('c1', 'Hello');
  assert.match(await noModels.handleMessage('c1', '!memory'), /No model is available, so nothing is sent\. Stored messages: 1/);
});

test('!temperature shows, sets, validates and resets the value, and records changes', async () => {
  const { orchestrator, fake, events } = setup();
  assert.match(await orchestrator.handleMessage('c1', '!temperature'), /0\.7 \(default\)/);
  assert.match(await orchestrator.handleMessage('c1', '!temperature 0,2'), /set to 0\.2/); // comma accepted
  assert.match(await orchestrator.handleMessage('c1', '!temperature 5'), /from 0 to 2/);
  assert.match(await orchestrator.handleMessage('c1', '!temperature abc'), /from 0 to 2/);

  await orchestrator.handleMessage('c1', 'Hi');
  assert.equal(fake('model-a').calls[0]?.options?.temperature, 0.2);

  assert.match(await orchestrator.handleMessage('c1', '!temperature default'), /reset/);
  assert.match(await orchestrator.handleMessage('c1', '!temperature'), /0\.7 \(default\)/);

  const changes = events.list('c1').filter((e) => e.type === 'temperature_change').map((e) => e.details);
  assert.deepEqual(changes, [{ from: 0.7, to: 0.2 }, { from: 0.2, to: 0.7 }]);
});

test('settings are per conversation', async () => {
  const { orchestrator } = setup();
  await orchestrator.handleMessage('c1', '!temperature 0');
  assert.match(await orchestrator.handleMessage('c2', '!temperature'), /0\.7 \(default\)/);
});

test('!settings shows model, temperature, strategy and prompt', async () => {
  const { orchestrator } = setup();
  await orchestrator.handleMessage('c1', 'Hello');
  const text = await orchestrator.handleMessage('c1', '!settings');
  assert.match(text, /model-a/);
  assert.match(text, /Temperature: 0\.7 \(default\)/);
  assert.match(text, /Memory strategy: `last-n` \(S1\) \(default\)/);
  assert.match(text, /You are a test assistant\./);
  assert.match(text, /Messages in this conversation: 2/);
});

test('!new archives the history by default: kept in the database, never sent to the model again', async () => {
  const { orchestrator, conversations, events, fake } = setup();
  await orchestrator.handleMessage('c1', '!temperature 0.1');
  await orchestrator.handleMessage('c1', 'My secret plan');
  assert.match(await orchestrator.handleMessage('c1', '!new'), /2 old message\(s\) archived/);
  assert.equal(conversations.getMessages('c1').length, 0);
  assert.equal(conversations.countArchived('c1'), 2);
  assert.match(await orchestrator.handleMessage('c1', '!temperature'), /0\.1/); // settings kept

  await orchestrator.handleMessage('c1', 'Fresh start');
  const sent = fake('model-a').calls.at(-1)?.messages.map((m) => m.content).join(' ') ?? '';
  assert.doesNotMatch(sent, /secret plan/); // archived messages are not in the context
  const reset = events.list('c1').find((e) => e.type === 'conversation_reset');
  assert.deepEqual(reset?.details, { mode: 'keep', messages: 2 });
});

test('!deletemode delete makes !new delete; earlier archives are not touched', async () => {
  const { orchestrator, conversations, events } = setup();
  await orchestrator.handleMessage('c1', 'first topic');
  await orchestrator.handleMessage('c1', '!new'); // archived (default keep)

  assert.match(await orchestrator.handleMessage('c1', '!deletemode'), /\*\*keep\*\*.*\(default\)/s);
  assert.match(await orchestrator.handleMessage('c1', '!deletemode delete'), /\*\*delete\*\*.*archived earlier are not affected/s);
  await orchestrator.handleMessage('c1', 'second topic');
  assert.match(await orchestrator.handleMessage('c1', '!new'), /2 old message\(s\) deleted/);
  assert.equal(conversations.getMessages('c1').length, 0);
  assert.equal(conversations.countArchived('c1'), 2); // the first topic is still archived
  assert.deepEqual(events.list('c1').filter((e) => e.type === 'conversation_reset').map((e) => e.details), [
    { mode: 'keep', messages: 2 },
    { mode: 'delete', messages: 2 },
  ]);
});

test('!deletemode is per conversation, can go back to the default, and rejects other values', async () => {
  const { orchestrator, settings } = setup();
  await orchestrator.handleMessage('c1', '!deletemode delete');
  assert.match(await orchestrator.handleMessage('c2', '!deletemode'), /\*\*keep\*\*/);
  assert.match(await orchestrator.handleMessage('c1', '!deletemode maybe'), /Use `!deletemode keep`/);
  assert.match(await orchestrator.handleMessage('c1', '!deletemode DEFAULT'), /\*\*keep\*\*/);
  assert.equal(settings.get('c1').deleteMode, null);
  assert.match(await orchestrator.handleMessage('c1', '!settings'), /Delete mode for `!new`: keep \(default\)/);
});

test('the default delete mode comes from models.json', async () => {
  const { orchestrator, conversations } = setup({ defaultDeleteMode: 'delete' });
  await orchestrator.handleMessage('c1', 'hello');
  assert.match(await orchestrator.handleMessage('c1', '!new'), /deleted/);
  assert.equal(conversations.countArchived('c1'), 0);
});

// ---------- !model (M2) ----------

test('!model lists available and unavailable models and marks the active one', async () => {
  const { orchestrator } = setup();
  const text = await orchestrator.handleMessage('c1', '!model');
  assert.match(text, /`model-a` \(active, default\)/);
  assert.match(text, /`model-b`/);
  assert.match(text, /`model-off`: disabled in models\.json/);
});

test('switching keeps the history, sends it to the new model and records the switch point', async () => {
  const { orchestrator, events, conversations, fake } = setup();
  await orchestrator.handleMessage('c1', 'My budget is 500');

  const switchReply = await orchestrator.handleMessage('c1', '!model model-b');
  assert.match(switchReply, /from `model-a` to `model-b`/);

  const reply = await orchestrator.handleMessage('c1', 'What is my budget?');
  assert.equal(reply, 'reply from model-b');
  // The new model received the whole earlier conversation, including model-a's reply
  assert.deepEqual(fake('model-b').calls[0]?.messages.map((m) => m.content), [
    'You are a test assistant.', 'My budget is 500', 'reply from model-a', 'What is my budget?',
  ]);
  // Each stored reply remembers which model wrote it
  assert.deepEqual(conversations.getMessages('c1').filter((m) => m.role === 'assistant').map((m) => m.modelId), [
    'model-a', 'model-b',
  ]);
  const switchEvent = events.list('c1').find((e) => e.type === 'model_switch');
  assert.deepEqual(switchEvent?.details, { from: 'model-a', to: 'model-b' });
  assert.equal(switchEvent?.messageCount, 2); // switched after 2 messages
});

test('!model rejects unknown and unavailable models and handles "default"', async () => {
  const { orchestrator, settings, events } = setup();
  assert.match(await orchestrator.handleMessage('c1', '!model nope'), /Unknown model `nope`/);
  assert.match(await orchestrator.handleMessage('c1', '!model model-off'), /not available: disabled/);
  assert.match(await orchestrator.handleMessage('c1', '!model model-a'), /already uses `model-a`/);

  await orchestrator.handleMessage('c1', '!model model-b');
  assert.match(await orchestrator.handleMessage('c1', '!model default'), /from `model-b` to `model-a`/);
  assert.equal(settings.get('c1').modelId, null); // follows the default again
  assert.equal(events.list('c1').filter((e) => e.type === 'model_switch').length, 2);
});

test('the context budget follows the active model after a switch', async () => {
  const { orchestrator, fake } = setup({
    models: [model('model-a', { contextTokens: 4000 }), model('model-small', { contextTokens: 900, maxOutputTokens: 100 })],
  });
  // Three long exchanges: they fit model-a (budget 3500) but not model-small (budget 800)
  for (const letter of ['a', 'b', 'c']) await orchestrator.handleMessage('c1', letter.repeat(300));
  await orchestrator.handleMessage('c1', '!model model-small');
  await orchestrator.handleMessage('c1', 'q');
  const sentToSmall = fake('model-small').calls[0]?.messages ?? [];
  const sentChars = sentToSmall.reduce((sum, m) => sum + m.content.length, 0);
  assert.ok(sentChars <= 800, `sent ${sentChars} characters, budget is 800`);
  assert.equal(sentToSmall.at(-1)?.content, 'q'); // the newest message is always included
});

// ---------- usage commands and limits (M3) ----------

test('!tokens, !money, !requests and !usage report the numbers', async () => {
  const { orchestrator } = setup({ models: [model('model-a', { requestsPerDay: 50, inputPricePerMTok: 2, outputPricePerMTok: 4 })] });
  await orchestrator.handleMessage('c1', 'Hello');

  assert.match(await orchestrator.handleMessage('c1', '!tokens'), /Today: 1,500 \(no limit\) \(1,000 input \+ 500 output\)/);
  assert.match(await orchestrator.handleMessage('c1', '!money'), /Today: \$0\.0040 \(no limit\)/);
  assert.match(await orchestrator.handleMessage('c1', '!requests'), /`model-a`: 1 of 50 \(2%\)/);
  const usage = await orchestrator.handleMessage('c1', '!usage');
  assert.match(usage, /Tokens in this chat/);
  assert.match(usage, /Cost of this chat/);
  assert.match(usage, /Requests today/);
  assert.match(usage, /1 replies, 0 errors/);
});

test('!usage -a splits the chat\'s tokens by purpose (answers, summary writing, embeddings, question search, previews), today and all time', async () => {
  const { orchestrator, runs, clockState } = setup();
  const base = { conversationId: 'c1', modelId: 'model-a', providerModel: 'p', temperature: null, estInputTokens: 1,
    outputTokens: 0, costUsd: 0, latencyMs: 1, status: 'ok' as const, error: null };
  // Yesterday: one summary call
  clockState.now = new Date('2026-10-16T10:00:00Z');
  runs.add({ ...base, kind: 'index', strategy: 'summary:update', inputTokens: 2000, outputTokens: 300 });
  clockState.now = new Date('2026-10-17T10:00:00Z');
  await orchestrator.handleMessage('c1', 'Hello'); // an answer: 1,000 + 500 tokens, $0.004
  runs.add({ ...base, kind: 'index', strategy: 'summary:update', inputTokens: 200, outputTokens: 10, status: 'error', error: 'x' });
  runs.add({ ...base, kind: 'index', modelId: 'bge-m3', strategy: 'index:message-embeddings', inputTokens: 170 });
  runs.add({ ...base, kind: 'index', modelId: 'bge-m3', strategy: 'query:vector', inputTokens: 12 });
  runs.add({ ...base, kind: 'index', modelId: 'bge-m3', strategy: 'preview:vector', inputTokens: 5 });
  runs.add({ ...base, kind: 'index', strategy: 'extract:events', inputTokens: 7 }); // a future kind of work is not lost
  runs.add({ ...base, conversationId: 'c2', kind: 'index', strategy: 'summary:update', inputTokens: 999 }); // another chat

  const table = await orchestrator.handleMessage('c1', '!usage -a');
  assert.match(table, /\| Answers \| 1 \| 1,500 \| \$0\.0040 \| 1 \| 1,500 \| \$0\.0040 \|/);
  assert.match(table, /\| Summary writing \(S2\) \| 1 \(1 failed\) \| 210 \| \$0\.0000 \| 2 \(1 failed\) \| 2,510 \| \$0\.0000 \|/);
  assert.match(table, /\| Message embeddings \(S3, S3\.5\) \| 1 \| 170 \|/);
  assert.match(table, /\| Question search \(S3, S3\.5\) \| 1 \| 12 \|/);
  assert.match(table, /\| `!memory` previews \| 1 \| 5 \|/);
  assert.match(table, /\| Other upkeep \| 1 \| 7 \|/);
  assert.match(table, /\| \*\*Total\*\* \| 6 \(1 failed\) \| 1,904 \| \$0\.0040 \| 7 \(1 failed\) \| 4,204 \| \$0\.0040 \|/);
  assert.match(table, /Memory upkeep is 64% of all tokens/); // 2,704 of 4,204
  assert.equal(await orchestrator.handleMessage('c1', '!usage --all'), table);
  assert.equal(await orchestrator.handleMessage('c1', '!usage —all'), table); // phone keyboard dash

  // Plain !usage: one line; the limits still count answers only
  const usage = await orchestrator.handleMessage('c1', '!usage');
  assert.match(usage, /\*\*Memory upkeep in this chat \(all time\):\*\* 2,704 tokens \(summary writing 2,510 · message embeddings 170 · question search 12 · `!memory` previews 5 · other upkeep 7\)\. Details: `!usage -a`\./);
  assert.match(usage, /Today: 1,500 \(no limit\)/);
});

test('!usage options: help, unknown options, no text; a chat without upkeep has no upkeep line', async () => {
  const { orchestrator } = setup();
  assert.match(await orchestrator.handleMessage('c1', '!usage -h'), /^\*\*`!usage`\*\* - usage and limits/);
  assert.match(await orchestrator.handleMessage('c1', '!usage -x'), /^Unknown option `-x` for `!usage`\./);
  assert.match(await orchestrator.handleMessage('c1', '!usage tokens please'), /^`!usage` takes no text/);
  assert.equal(await orchestrator.handleMessage('c1', '!usage -a'), '**What this chat spent tokens on**\n- Nothing yet.');
  await orchestrator.handleMessage('c1', 'Hello');
  assert.doesNotMatch(await orchestrator.handleMessage('c1', '!usage'), /Memory upkeep/);
});

test('security: an option typed into !usage is echoed cut and without backticks', async () => {
  const { orchestrator } = setup();
  const reply = await orchestrator.handleMessage('c1', '!usage -`@all`' + 'x'.repeat(50));
  assert.match(reply, /^Unknown option `-'@all'x{13}` for `!usage`\./);
});

test('the daily request quota of a model blocks further calls until the next UTC day', async () => {
  const { orchestrator, clockState, fake } = setup({ models: [model('model-a', { requestsPerDay: 2 }), model('model-b')] });
  await orchestrator.handleMessage('c1', 'one');
  await orchestrator.handleMessage('c2', 'two'); // quota is shared by all chats
  const blocked = await orchestrator.handleMessage('c1', 'three');
  assert.match(blocked, /Daily limit reached: requests to `model-a` today 2 of 2/);
  assert.equal(fake('model-a').calls.length, 2);

  // Another model still works
  await orchestrator.handleMessage('c1', '!model model-b');
  assert.equal(await orchestrator.handleMessage('c1', 'four'), 'reply from model-b');

  // Next day the quota is free again
  clockState.now = new Date('2026-10-18T00:00:01Z');
  await orchestrator.handleMessage('c1', '!model model-a');
  assert.equal(await orchestrator.handleMessage('c1', 'five'), 'reply from model-a');
});

test('per-conversation token limit warns near the limit, says when it is reached, then blocks', async () => {
  // Each reply uses 1,500 tokens (fake usage). Limit 3,500 -> warning from 2,800.
  const { orchestrator, fake } = setup({ limits: { tokensPerDay: 3500, usdPerDay: null, warnAtFraction: 0.8 } });
  assert.doesNotMatch(await orchestrator.handleMessage('c1', 'one'), /Note:/); // 1,500 used
  assert.match(await orchestrator.handleMessage('c1', 'two'), /Note: tokens in this chat today: 3000 of 3500 used/);
  assert.match(await orchestrator.handleMessage('c1', 'three'), /Note: Daily limit reached: tokens in this chat today 4500 of 3500/);
  assert.match(await orchestrator.handleMessage('c1', 'four'), /^Daily limit reached/);
  assert.equal(fake('model-a').calls.length, 3); // the fourth message never reached the model
  // Other conversations are not affected
  assert.equal(await orchestrator.handleMessage('c2', 'hi'), 'reply from model-a');
});

test('per-conversation money limit blocks when reached', async () => {
  const { orchestrator } = setup({
    models: [model('model-a', { inputPricePerMTok: 1000, outputPricePerMTok: 0 })], // $1 per reply
    limits: { tokensPerDay: null, usdPerDay: 1, warnAtFraction: 0.8 },
  });
  await orchestrator.handleMessage('c1', 'one');
  assert.match(await orchestrator.handleMessage('c1', 'two'), /Daily limit reached: spending in this chat today \$1\.0000 of \$1\.0000/);
});

// ---------- regressions found in code review ----------

test('a failure after a successful model call is not recorded as a failed model call', async () => {
  const { orchestrator, runs } = setup();
  const realAdd = runs.add.bind(runs);
  let calls = 0;
  runs.add = (run) => {
    calls++;
    if (run.status === 'ok') throw new Error('disk full');
    return realAdd(run);
  };
  await assert.rejects(orchestrator.handleMessage('c1', 'Hello'), /disk full/); // surfaces as a real error
  assert.equal(calls, 1); // no extra "error" run was written for a call that succeeded
});

test('an empty answer is explained and not stored in the history', async () => {
  const { orchestrator, conversations, fake, runs } = setup();
  fake('model-a').failWith = new ProviderError('no content', 'model-a', null, 'reply_limit');
  assert.match(await orchestrator.handleMessage('c1', 'Hello'), /used up its reply length/);
  assert.deepEqual(conversations.getMessages('c1').map((m) => m.role), ['user']);
  assert.equal(runs.conversationTotals('c1').errors, 1);
});

test('!temperature accepts only plain decimal numbers', async () => {
  const { orchestrator } = setup();
  for (const odd of ['0x1', '1e0', '0b1', '-0', ' ', '.5']) {
    assert.match(await orchestrator.handleMessage('c1', `!temperature ${odd}`), /from 0 to 2|Temperature is/, odd);
  }
  assert.match(await orchestrator.handleMessage('c1', '!temperature 2'), /set to 2/);
  assert.match(await orchestrator.handleMessage('c1', '!temperature 0'), /set to 0\b/);
});

test('timeout and network errors get a "did not respond" message', async () => {
  const { orchestrator, fake } = setup();
  fake('model-a').failWith = new ProviderError('timed out', 'model-a', null, 'timeout');
  assert.match(await orchestrator.handleMessage('c1', 'Hello'), /did not respond/);
});

test('commands from different conversations do not interfere', async () => {
  const { orchestrator } = setup();
  await Promise.all([
    orchestrator.handleMessage('c1', '!model model-b'),
    orchestrator.handleMessage('c2', '!temperature 1.5'),
  ]);
  assert.match(await orchestrator.handleMessage('c1', '!settings'), /model-b/);
  assert.match(await orchestrator.handleMessage('c1', '!settings'), /Temperature: 0\.7 \(default\)/);
  assert.match(await orchestrator.handleMessage('c2', '!settings'), /model-a.*\(default\)/);
});

// ---------- !strategy (memory strategy per chat) ----------

test('!strategy lists the strategies with the active and default one', async () => {
  const { orchestrator } = setup();
  const text = await orchestrator.handleMessage('c1', '!strategy');
  assert.match(text, /`none` S0: no long-term memory/);
  assert.match(text, /`last-n` S1 \(active, default\)/);
  assert.match(text, /last 4 messages \(recency window\)/);
  assert.equal(await orchestrator.handleMessage('c1', '!strategies'), text); // alias
});

test('!strategy switches by id or S-number, records the switch, and every run records the strategy used', async () => {
  const { orchestrator, settings, events, db } = setup();
  await orchestrator.handleMessage('c1', 'one');
  assert.match(await orchestrator.handleMessage('c1', '!strategy S0'), /from `last-n` \(S1\) to `none` \(S0\)/);
  assert.equal(settings.get('c1').strategyId, 'none');
  await orchestrator.handleMessage('c1', 'two');
  assert.match(await orchestrator.handleMessage('c1', '!strategy LAST-N'), /to `last-n` \(S1\)/);

  const switches = events.list('c1').filter((e) => e.type === 'strategy_change');
  assert.deepEqual(switches.map((e) => [e.details, e.messageCount]), [
    [{ from: 'last-n', to: 'none' }, 2],
    [{ from: 'none', to: 'last-n' }, 4],
  ]);
  const runStrategies = db.prepare("SELECT strategy FROM runs WHERE conversation_id = 'c1' ORDER BY id").all() as { strategy: string }[];
  assert.deepEqual(runStrategies.map((r) => r.strategy), ['last-n', 'none']);
});

test('S0 sends only the recency window; S1 sends everything that fits', async () => {
  const { orchestrator, fake } = setup();
  for (let i = 1; i <= 4; i++) await orchestrator.handleMessage('c1', `fact ${i}`); // 8 stored messages
  await orchestrator.handleMessage('c1', '!strategy none');
  await orchestrator.handleMessage('c1', 'question');

  const sent = fake('model-a').calls.at(-1)?.messages.map((m) => m.content);
  // Stored: fact 1, reply, fact 2, reply, fact 3, reply, fact 4, reply, question.
  // S0 = system prompt + only the last 4 of them (the recency window)
  assert.deepEqual(sent, ['You are a test assistant.', 'reply from model-a', 'fact 4', 'reply from model-a', 'question']);

  await orchestrator.handleMessage('c1', '!strategy last-n');
  await orchestrator.handleMessage('c1', 'question 2');
  assert.ok(fake('model-a').calls.at(-1)?.messages.some((m) => m.content === 'fact 1'));
});

test('!strategy rejects unknown names safely, handles "default" and "already uses"', async () => {
  const { orchestrator, settings, events } = setup();
  const reply = await orchestrator.handleMessage('c1', '!strategy `@channel` x'.padEnd(80, 'x'));
  // Shown inside one code span: backticks replaced, cut to 40 characters, so @channel cannot ping anyone
  assert.match(reply, /^Unknown memory strategy `'@channel' x{29}`\./);
  assert.ok(!reply.includes('`@channel`')); // the echoed text cannot break out of its code span
  assert.match(await orchestrator.handleMessage('c1', '!strategy last-n'), /already uses `last-n` \(S1\)/);

  await orchestrator.handleMessage('c1', '!strategy none');
  assert.match(await orchestrator.handleMessage('c1', '!strategy default'), /to `last-n` \(S1\)/);
  assert.equal(settings.get('c1').strategyId, null); // follows the default again
  assert.equal(events.list('c1').filter((e) => e.type === 'strategy_change').length, 2);
});

test('a chat whose saved strategy no longer exists falls back to the default', async () => {
  const { orchestrator, settings, db } = setup();
  settings.update('c1', { strategyId: 'removed-strategy' });
  assert.match(
    await orchestrator.handleMessage('c1', '!settings'),
    /Memory strategy: `last-n` \(S1\) \(default; the saved strategy `removed-strategy` no longer exists\)/,
  );
  assert.equal(await orchestrator.handleMessage('c1', 'hello'), 'reply from model-a');
  const run = db.prepare("SELECT strategy FROM runs WHERE conversation_id = 'c1'").get() as { strategy: string };
  assert.equal(run.strategy, 'last-n'); // the run records the strategy actually used
});

test('!memory previews exactly what the chat\'s strategy sends (S0: only the recency window)', async () => {
  const { orchestrator } = setup();
  for (let i = 1; i <= 3; i++) await orchestrator.handleMessage('c1', `fact ${i}`); // 6 stored messages
  await orchestrator.handleMessage('c1', '!strategy none');
  const preview = await orchestrator.handleMessage('c1', '!memory');
  assert.match(preview, /Strategy: `none` \(S0\)/);
  assert.match(preview, /system prompt \+ 4 of 6 stored message\(s\)/);
  assert.match(preview, /\[3\] user: fact 2/);
  assert.ok(!preview.includes('fact 1')); // outside the window: not sent, so not shown
});

test('!strategy default tells the user the chat now follows the default, even if it was the same strategy', async () => {
  const { orchestrator, settings, events } = setup();
  await orchestrator.handleMessage('c1', '!strategy last-n'); // explicit choice, same as the default
  assert.equal(settings.get('c1').strategyId, 'last-n');
  assert.match(await orchestrator.handleMessage('c1', '!strategy default'), /now follows the default strategy `last-n` \(S1\)/);
  assert.equal(settings.get('c1').strategyId, null);
  assert.equal(events.list('c1').filter((e) => e.type === 'strategy_change').length, 0); // nothing changed for the model
});

test('regression: S0 always sends the question, even if the code sets recentWindow 0', async () => {
  const { orchestrator, fake } = setup({ memory: { defaultStrategy: 'none', recentWindow: 0 } });
  await orchestrator.handleMessage('c1', 'first');
  await orchestrator.handleMessage('c1', 'my question');
  assert.deepEqual(fake('model-a').calls.at(-1)?.messages.map((m) => m.content), ['You are a test assistant.', 'my question']);
});

// ---------- embeddings in the background ----------

test('after an answer the new messages are embedded in the background; the reply does not wait for it', async () => {
  let release: () => void = () => undefined;
  const embedderReady = new Promise<void>((resolve) => (release = resolve));
  const embedded: string[][] = [];
  let indexer: MessageIndexer | undefined;
  const { orchestrator, db } = setup({
    indexer: ({ db, runs }) => {
      indexer = new MessageIndexer({
        embedder: {
          modelId: 'bge-m3',
          async embed(texts) {
            await embedderReady; // a slow embedding model
            embedded.push(texts);
            return { vectors: texts.map(() => Float32Array.from([1, 0])), inputTokens: 1 };
          },
        },
        store: new SqliteEmbeddingStore(db),
        runs,
        tokenCounter: { count: (t) => t.length },
      });
      return indexer;
    },
  });

  // The reply comes back while the embedding model is still "working"
  assert.equal(await orchestrator.handleMessage('c1', 'Hello'), 'reply from model-a');
  assert.deepEqual(embedded, []);

  release();
  await indexer!.indexConversation('c1'); // waits behind the running background job, then finds nothing new
  assert.deepEqual(embedded, [['Hello', 'reply from model-a']]);
  const index = db.prepare("SELECT COUNT(*) AS n FROM embeddings").get() as { n: number };
  assert.equal(index.n, 2);
});

test('commands do not start embedding (nothing new is stored)', async () => {
  let calls = 0;
  const { orchestrator } = setup({
    indexer: ({ db, runs }) =>
      new MessageIndexer({
        embedder: { modelId: 'bge-m3', embed: async (texts) => { calls++; return { vectors: texts.map(() => Float32Array.from([1])), inputTokens: 1 }; } },
        store: new SqliteEmbeddingStore(db),
        runs,
        tokenCounter: { count: (t) => t.length },
      }),
  });
  await orchestrator.handleMessage('c1', '!settings');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls, 0);
});

// ---------- S3: vector retrieval ----------

// Made-up "meaning" for tests: one dimension per topic word, plus a small constant
function topicVector(text: string): Float32Array {
  const t = text.toLowerCase();
  return Float32Array.from([t.includes('budget') ? 1 : 0, t.includes('color') ? 1 : 0, 0.2]);
}

function topicEmbedder() {
  const state = { down: false, calls: 0 };
  const embedder: Embedder = {
    modelId: 'fake-embed',
    async embed(texts) {
      state.calls += 1;
      if (state.down) throw new EmbeddingError('Ollama could not be reached', 'unavailable');
      return { vectors: texts.map(topicVector), inputTokens: null };
    },
  };
  return { embedder, state };
}

// A chat with S3 (window 2, top 1): a budget fact, a color fact, filler; all messages embedded
async function vectorChat() {
  const { embedder, state } = topicEmbedder();
  const env = setup({ embedder, memory: { defaultStrategy: 'vector', recentWindow: 2, topK: 1 } });
  for (const text of ['my budget is 500', 'my favourite color is blue', 'filler one']) await env.orchestrator.handleMessage('c1', text);
  const store = new SqliteEmbeddingStore(env.db);
  for (const message of env.conversations.getMessages('c1')) store.saveMessageEmbedding(message.id, 'fake-embed', topicVector(message.content));
  return { ...env, state };
}

test('S3 sends the recency window plus the older message most similar to the question', async () => {
  const { orchestrator, fake, db } = await vectorChat();
  assert.equal(await orchestrator.handleMessage('c1', 'what is my budget?'), 'reply from model-a');
  const sent = fake('model-a').calls.at(-1)!.messages.map((message) => message.content);
  // The budget fact (message 1) is far outside the window of 2, but it is found by meaning;
  // the color fact is not similar, so it is not sent
  assert.deepEqual(sent, ['You are a test assistant.', 'my budget is 500', 'reply from model-a', 'what is my budget?']);

  const lastRuns = db.prepare('SELECT kind, strategy, status FROM runs ORDER BY id DESC LIMIT 2').all().map((row) => ({ ...row }));
  assert.deepEqual(lastRuns, [
    { kind: 'answer', strategy: 'vector', status: 'ok' },
    { kind: 'index', strategy: 'query:vector', status: 'ok' }, // the question's embedding, recorded
  ]);
});

test('S3 with the embedding server down still answers with the recency window; the run is marked as fallback', async () => {
  const { orchestrator, fake, db, state } = await vectorChat();
  state.down = true;
  assert.equal(await orchestrator.handleMessage('c1', 'what is my budget?'), 'reply from model-a');
  const sent = fake('model-a').calls.at(-1)!.messages.map((message) => message.content);
  assert.deepEqual(sent, ['You are a test assistant.', 'reply from model-a', 'what is my budget?']);
  const answer = db.prepare("SELECT strategy FROM runs WHERE kind = 'answer' ORDER BY id DESC LIMIT 1").get() as { strategy: string };
  assert.equal(answer.strategy, 'vector:fallback'); // experiments can leave these out

  assert.match(await orchestrator.handleMessage('c1', '!memory -a budget'), /S3 could not search \(Ollama could not be reached\), so only the recency window would be sent/);
});

test('!memory with S3: hint without a question; a question previews the real call without storing or sending anything', async () => {
  const { orchestrator, fake, conversations, db } = await vectorChat();
  const callsBefore = fake('model-a').calls.length;

  assert.match(await orchestrator.handleMessage('c1', '!memory'), /S3 also picks older messages similar to your question, so this shows only the recency window\. Try `!memory <question>`/);

  const preview = await orchestrator.handleMessage('c1', '!memory what is my budget?');
  assert.match(preview, /Sent with this question: system prompt \+ the question \+ 2 of 6 stored message\(s\)/);
  assert.match(preview, /\[1\] user · similar 1\.00: my budget is 500/);
  assert.match(preview, /\[6\] assistant \(model-a\): reply from model-a/);
  assert.match(preview, /\[next\] user: what is my budget\?/);
  assert.ok(!preview.includes('color')); // not selected, not shown

  const all = await orchestrator.handleMessage('c1', '!memory -a what is my budget?');
  assert.match(all, /\*\*Ranking\*\* \(5 candidate\(s\), best first; the recency window is not searched\)/);
  assert.match(all, /1\.00 \[1\] user: my budget is 500 → sent/);
  assert.match(all, /0\.04 \[3\] user: my favourite color is blue → not in top 1/);

  // Read-only: nothing stored, no chat model called, the preview question got no vector
  assert.equal(conversations.getMessages('c1').length, 6);
  assert.equal(fake('model-a').calls.length, callsBefore);
  const vectors = db.prepare('SELECT COUNT(*) AS n FROM embeddings').get() as { n: number };
  assert.equal(vectors.n, 6);
});

test('!memory <question> shows exactly what the real call with that question sends (S3)', async () => {
  const { orchestrator, fake, db } = await vectorChat();
  const question = 'what is my\n  budget?'; // line breaks and spacing are kept, like in a real message
  const preview = await orchestrator.handleMessage('c1', `!memory ${question}`);
  await orchestrator.handleMessage('c1', question);
  const sent = fake('model-a').calls.at(-1)!.messages.slice(1).map((message) => message.content); // without the system prompt
  const shown = [...preview.matchAll(/^\[(?:\d+|next)\] [^:]+: (.*)$/gm)].map((match) => match[1]);
  assert.deepEqual(shown, sent.map((text) => text.replace(/\s+/g, ' ')));
  assert.equal(sent.length, 3); // budget fact + last reply + the question

  const queries = db.prepare("SELECT strategy FROM runs WHERE kind = 'index' ORDER BY id DESC LIMIT 2").all().map((row) => ({ ...row }));
  assert.deepEqual(queries, [{ strategy: 'query:vector' }, { strategy: 'preview:vector' }]); // preview recorded apart
});

test('a strategy error that is not an embedding error is not hidden by the fallback', async () => {
  const { orchestrator, settings } = setup({
    embedder: { modelId: 'fake-embed', embed: async () => { throw new TypeError('bug in our code'); } },
    memory: { defaultStrategy: 'last-n', recentWindow: 1 }, // so the first message is searched
  });
  settings.update('c1', { strategyId: 'vector' });
  await orchestrator.handleMessage('c1', 'first');
  await assert.rejects(orchestrator.handleMessage('c1', 'second'), /bug in our code/);
});

test('!memory options: help, unknown option, -a needs a question, -a with a strategy that does not rank', async () => {
  const { orchestrator } = await vectorChat();
  assert.match(await orchestrator.handleMessage('c1', '!memory -h'), /`!memory -a <question>` \(or `--all`\)/);
  assert.match(await orchestrator.handleMessage('c1', '!memory -x'), /^Unknown option `-x` for `!memory`\.\n\n\*\*`!memory`\*\*/);
  assert.match(await orchestrator.handleMessage('c1', '!memory -a'), /`-a` needs a question: `!memory -a <question>`/);

  await orchestrator.handleMessage('c1', '!strategy S1');
  const s1 = await orchestrator.handleMessage('c1', '!memory -a budget');
  assert.match(s1, /Sent with this question: system prompt \+ the question \+ 6 of 6 stored message\(s\)/);
  assert.match(s1, /`-a` lists the candidates of a search strategy; S1 does not rank messages/);
});

test('!strategy S3 needs embeddings: a clear reply without them, a normal switch with them', async () => {
  const { orchestrator } = setup();
  assert.match(await orchestrator.handleMessage('c1', '!strategy S3'), /^Memory strategy `S3` is not available: it needs embeddings/);
  assert.match(await orchestrator.handleMessage('c1', '!strategy vector'), /^Memory strategy `vector` is not available/);
  assert.ok(!(await orchestrator.handleMessage('c1', '!strategy')).includes('`vector`'));

  const withEmbeddings = setup({ embedder: topicEmbedder().embedder });
  assert.match(await withEmbeddings.orchestrator.handleMessage('c1', '!strategy'), /`vector` S3: the 8 older messages most similar in meaning to your question/);
  assert.match(await withEmbeddings.orchestrator.handleMessage('c1', '!strategy s3'), /from `last-n` \(S1\) to `vector` \(S3\)/);
});

// ---------- sessions (for S5) ----------

function sessionRows(db: ReturnType<typeof openDatabase>) {
  return db.prepare('SELECT first_message_id AS f, last_message_id AS l, close_reason AS reason FROM sessions ORDER BY id').all().map((row) => ({ ...row }));
}

test('sessions are built after every answer; a long pause starts a new one; !new closes the open one', async () => {
  const { orchestrator, db, clockState } = setup({ sessions: { gapMinutes: 30, maxTokens: 2000 } });
  await orchestrator.handleMessage('c1', 'first'); // messages 1-2
  await orchestrator.handleMessage('c1', 'second'); // 3-4
  assert.deepEqual(sessionRows(db), [{ f: 1, l: 4, reason: null }]);

  clockState.now = new Date(clockState.now.getTime() + 45 * 60_000); // 45 minutes later
  await orchestrator.handleMessage('c1', 'after a break'); // 5-6
  assert.deepEqual(sessionRows(db), [{ f: 1, l: 4, reason: 'gap' }, { f: 5, l: 6, reason: null }]);

  assert.match(
    await orchestrator.handleMessage('c1', '!memory'),
    /Sessions \(for S5, not sent yet\): 1 closed, 1 open \(2 message\(s\), about \d+ tokens\); a session ends after 30 min of silence, at about 2000 tokens, or with `!new`\./,
  );

  await orchestrator.handleMessage('c1', '!new');
  assert.deepEqual(sessionRows(db).at(-1), { f: 5, l: 6, reason: 'new' });
  await orchestrator.handleMessage('c1', 'fresh start'); // 7-8
  // Only the sessions of the current conversation are counted, not the archived ones
  assert.match(await orchestrator.handleMessage('c1', '!memory'), /Sessions \(for S5, not sent yet\): 0 closed, 1 open \(2 message\(s\)/);
});

test('regression: a failed answer before !new does not leave its message outside every session', async () => {
  const { orchestrator, db, fake } = setup({ sessions: { gapMinutes: 30, maxTokens: 2000 } });
  await orchestrator.handleMessage('c1', 'first'); // 1-2, grouped
  fake('model-a').failWith = new ProviderError('down', 'model-a', null);
  await orchestrator.handleMessage('c1', 'lost?'); // 3: stored, no answer, no build
  await orchestrator.handleMessage('c1', '!new');
  assert.deepEqual(sessionRows(db), [{ f: 1, l: 3, reason: 'new' }]);
});

test('!new in delete mode removes the sessions of the deleted messages', async () => {
  const { orchestrator, db } = setup({ sessions: { gapMinutes: 30, maxTokens: 2000 }, defaultDeleteMode: 'delete' });
  await orchestrator.handleMessage('c1', 'first');
  assert.equal(sessionRows(db).length, 1);
  await orchestrator.handleMessage('c1', '!new');
  assert.deepEqual(sessionRows(db), []);
});

test('commands are not put into sessions, and a failing session builder never costs the user the reply', async () => {
  const { orchestrator, db } = setup({ sessions: { gapMinutes: 30, maxTokens: 2000 } });
  await orchestrator.handleMessage('c1', '!settings');
  assert.deepEqual(sessionRows(db), []);

  db.exec("CREATE TRIGGER break_sessions BEFORE INSERT ON sessions BEGIN SELECT RAISE(FAIL, 'disk full'); END;");
  const errors: unknown[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    assert.equal(await orchestrator.handleMessage('c1', 'hello'), 'reply from model-a');
  } finally {
    console.error = originalError;
  }
  assert.equal(errors.length, 1); // logged
  db.exec('DROP TRIGGER break_sessions');
  await orchestrator.handleMessage('c1', 'again'); // catch-up: the missed messages join now
  assert.deepEqual(sessionRows(db), [{ f: 1, l: 4, reason: null }]);
});
