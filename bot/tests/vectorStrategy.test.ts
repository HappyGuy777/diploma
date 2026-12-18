import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/core/storage/sqlite.js';
import { SqliteConversationStore } from '../src/core/conversation/sqliteStore.js';
import { SqliteRunStore } from '../src/core/usage/runs.js';
import { SqliteEmbeddingStore } from '../src/core/embeddings/store.js';
import { EmbeddingError, type Embedder } from '../src/core/embeddings/types.js';
import { VectorStrategy } from '../src/core/memory/vector.js';
import { SqliteLexicalIndex } from '../src/core/memory/lexical.js';
import { createStrategies, DEFAULT_MEMORY_CONFIG, STRATEGY_IDS } from '../src/core/memory/registry.js';
import { parseMemoryArguments } from '../src/core/orchestrator/commands.js';

// Made-up "meaning" for tests: one dimension per topic word, plus a small constant.
// "budget" texts point the same way as a budget question; other texts point elsewhere.
function topicVector(text: string): Float32Array {
  const t = text.toLowerCase();
  return Float32Array.from([t.includes('budget') ? 1 : 0, t.includes('color') ? 1 : 0, 0.2]);
}

function fakeEmbedder() {
  const calls: string[][] = [];
  const state = { down: false };
  const embedder: Embedder = {
    modelId: 'fake-embed',
    async embed(texts) {
      calls.push(texts);
      if (state.down) throw new EmbeddingError('Ollama could not be reached', 'unavailable');
      return { vectors: texts.map(topicVector), inputTokens: texts.length * 5 };
    },
  };
  return { embedder, calls, state };
}

function setup(topK = 2) {
  const db = openDatabase(':memory:');
  const conversations = new SqliteConversationStore(db);
  const store = new SqliteEmbeddingStore(db);
  const runs = new SqliteRunStore(db);
  const fake = fakeEmbedder();
  let now = 0;
  const strategy = new VectorStrategy({
    embedder: fake.embedder,
    store,
    runs,
    tokenCounter: { count: (text) => text.length },
    topK,
    timer: () => (now += 7), // every call "takes" 7 ms
  });
  // Stores messages; `embed` = also store their vector (as the indexer would)
  const add = (content: string, embed = true, role: 'user' | 'assistant' = 'user') => {
    const message = conversations.addMessage({ conversationId: 'c', role, content });
    if (embed) store.saveMessageEmbedding(message.id, 'fake-embed', topicVector(content));
    return message;
  };
  return { db, conversations, store, strategy, fake, add };
}

test('S3 ranks older messages by similarity, leaves out the recency window and cuts at top k', async () => {
  const { db, conversations, store, strategy, fake, add } = setup(2);
  const budget = add('my budget is 500');
  const color = add('my favourite color is blue');
  const other = add('the weather is nice');
  const budgetAgain = add('the budget is tight, remember', true, 'assistant');
  add('recent budget note'); // in the window: never searched, even though it matches best
  const question = add('what is my budget?', false); // stored, but not embedded yet

  const history = conversations.getMessages('c');
  const ranking = await strategy.rank({ conversationId: 'c', history, recentWindow: 2, question: question.content, questionMessageId: question.id });

  // Ties (same score) go to the newer message
  assert.deepEqual(ranking.ranked.map((item) => item.message.id), [budgetAgain.id, budget.id, other.id, color.id]);
  assert.deepEqual(ranking.selected.map((item) => item.message.id), [budgetAgain.id, budget.id]); // top 2
  assert.equal(ranking.ranked[0]?.reason, 'similar 1.00');
  assert.ok((ranking.ranked[2]?.score ?? 1) < 0.5 && (ranking.ranked[3]?.score ?? 1) < 0.5);
  assert.deepEqual(await strategy.select({ conversationId: 'c', history, recentWindow: 2, question: question.content }), ranking.selected);

  assert.deepEqual(fake.calls, [['what is my budget?'], ['what is my budget?']]); // one call per rank/select, only the question
  // The question's vector is kept as its message's vector (the indexer will not embed it again)
  assert.ok(store.messageEmbeddings('c', 'fake-embed').has(question.id));

  const run = db.prepare('SELECT kind, model_id, provider_model, strategy, status, est_input_tokens, input_tokens, cost_usd, latency_ms FROM runs').get();
  assert.deepEqual({ ...run }, {
    kind: 'index', model_id: 'fake-embed', provider_model: 'ollama/fake-embed', strategy: 'query:vector',
    status: 'ok', est_input_tokens: 18, input_tokens: 5, cost_usd: 0, latency_ms: 7,
  });
});

test('S3 makes no embedding call without a question or without older messages', async () => {
  const { conversations, strategy, fake, add } = setup();
  add('my budget is 500');
  const history = conversations.getMessages('c');
  assert.deepEqual(await strategy.rank({ conversationId: 'c', history, recentWindow: 4 }), { ranked: [], selected: [] });
  assert.deepEqual(await strategy.rank({ conversationId: 'c', history, recentWindow: 4, question: '  ' }), { ranked: [], selected: [] });
  // Everything is inside the window: nothing older to search
  assert.deepEqual(await strategy.rank({ conversationId: 'c', history, recentWindow: 4, question: 'budget?' }), { ranked: [], selected: [] });
  assert.equal(fake.calls.length, 0);
});

test('S3 with recentWindow 0 searches the whole history (slice(0, -0) would be empty)', async () => {
  const { conversations, strategy, add } = setup();
  const only = add('my budget is 500');
  const ranking = await strategy.rank({ conversationId: 'c', history: conversations.getMessages('c'), recentWindow: 0, question: 'budget?' });
  assert.deepEqual(ranking.ranked.map((item) => item.message.id), [only.id]);
});

test('S3 cannot find messages without a vector yet (indexing not done)', async () => {
  const { conversations, strategy, add } = setup();
  add('my budget is 500', false); // not embedded
  const embedded = add('budget again');
  add('newest');
  const ranking = await strategy.rank({ conversationId: 'c', history: conversations.getMessages('c'), recentWindow: 1, question: 'budget?' });
  assert.deepEqual(ranking.ranked.map((item) => item.message.id), [embedded.id]);
});

test('S3: a failing embedding call is recorded as an error run and the EmbeddingError is passed on', async () => {
  const { db, conversations, strategy, fake, add } = setup();
  add('my budget is 500');
  add('newest');
  fake.state.down = true;
  await assert.rejects(
    strategy.select({ conversationId: 'c', history: conversations.getMessages('c'), recentWindow: 1, question: 'budget?' }),
    (err: unknown) => err instanceof EmbeddingError && err.reason === 'unavailable',
  );
  const run = db.prepare('SELECT kind, strategy, status, error, cost_usd FROM runs').get();
  assert.deepEqual({ ...run }, { kind: 'index', strategy: 'query:vector', status: 'error', error: 'Ollama could not be reached', cost_usd: null });
});

test('S3: an empty answer from the embedder is an EmbeddingError (so the caller falls back)', async () => {
  const { conversations, strategy, fake, add } = setup();
  add('my budget is 500');
  add('newest');
  fake.embedder.embed = async () => ({ vectors: [], inputTokens: null });
  await assert.rejects(
    strategy.select({ conversationId: 'c', history: conversations.getMessages('c'), recentWindow: 1, question: 'budget?' }),
    (err: unknown) => err instanceof EmbeddingError && err.reason === 'invalid_response',
  );
});

test('S3 skips vectors of another size (embedding model changed) and records previews apart', async () => {
  const { db, conversations, store, strategy, add } = setup();
  const old = add('my budget is 500', false);
  store.saveMessageEmbedding(old.id, 'fake-embed', Float32Array.from([1, 0])); // 2 numbers, the question has 3
  const current = add('budget again');
  add('newest');
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (text: string) => warnings.push(text);
  try {
    const input = { conversationId: 'c', history: conversations.getMessages('c'), recentWindow: 1, question: 'budget?', preview: true };
    const ranking = await strategy.rank(input);
    assert.deepEqual(ranking.ranked.map((item) => item.message.id), [current.id]);
    await strategy.rank(input);
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(warnings.length, 1); // said once, not on every question
  assert.match(warnings[0] ?? '', /1 stored vector\(s\) have another size than the question's \(3\)/);
  const recorded = db.prepare('SELECT DISTINCT strategy FROM runs').all().map((row) => ({ ...row }));
  assert.deepEqual(recorded, [{ strategy: 'preview:vector' }]); // retrieval statistics count real answers only
});

test('S3 refuses a topK below 1', () => {
  const { strategy } = setup();
  assert.match(strategy.description, /the 2 older messages most similar/);
  assert.throws(() => new VectorStrategy({ ...(strategy as any).deps, topK: 0 }), /topK/);
});

test('registry: S3 and S3.5 are offered only with embedding services; all ids are known to the config check', () => {
  assert.deepEqual(createStrategies().map((s) => s.id), ['none', 'last-n', 'summary']);
  const { embedder } = fakeEmbedder();
  const db = openDatabase(':memory:');
  const strategies = createStrategies(
    { ...DEFAULT_MEMORY_CONFIG, topK: 3 },
    {
      vector: { embedder, store: new SqliteEmbeddingStore(db), runs: new SqliteRunStore(db), tokenCounter: { count: (t) => t.length } },
      lexical: new SqliteLexicalIndex(db),
    },
  );
  assert.deepEqual(strategies.map((s) => s.id), [...STRATEGY_IDS]);
  assert.deepEqual(strategies.map((s) => s.label), ['S0', 'S1', 'S2', 'S3', 'S3.5']);
  assert.match(strategies[3]?.description ?? '', /the 3 older messages/); // topK from the config
});

test('!memory options are parsed Linux style', () => {
  assert.deepEqual(parseMemoryArguments(''), { help: false, all: false });
  assert.deepEqual(parseMemoryArguments('what is my budget?'), { help: false, all: false, question: 'what is my budget?' });
  // The question is kept exactly as typed (spacing, line breaks), like a real message
  assert.deepEqual(parseMemoryArguments('-a what   is my\nbudget?'), { help: false, all: true, question: 'what   is my\nbudget?' });
  assert.deepEqual(parseMemoryArguments('--all budget'), { help: false, all: true, question: 'budget' });
  assert.deepEqual(parseMemoryArguments('—all budget'), { help: false, all: true, question: 'budget' }); // phone keyboard dash
  assert.deepEqual(parseMemoryArguments('-h'), { help: true, all: false });
  assert.deepEqual(parseMemoryArguments('--help -a'), { help: true, all: true });
  assert.deepEqual(parseMemoryArguments('-- -5 degrees?'), { help: false, all: false, question: '-5 degrees?' });
  assert.deepEqual(parseMemoryArguments('budget -a'), { help: false, all: false, question: 'budget -a' }); // options only first
  assert.deepEqual(parseMemoryArguments('— budget'), { help: false, all: false, question: 'budget' }); // a lone dash = "--"
  assert.deepEqual(parseMemoryArguments('—is it true?'), { help: false, all: false, question: '—is it true?' }); // a dash glued to a word: question
  assert.deepEqual(parseMemoryArguments('-x budget'), { error: 'Unknown option `-x` for `!memory`.' });
  assert.deepEqual(parseMemoryArguments('-😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀'), { error: `Unknown option \`-${'😀'.repeat(19)}\` for \`!memory\`.` }); // whole characters
  assert.deepEqual(parseMemoryArguments('-`rm`'), { error: "Unknown option `-'rm'` for `!memory`." }); // backticks cannot break out
});
