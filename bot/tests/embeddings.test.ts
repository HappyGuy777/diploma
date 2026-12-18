import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../src/core/storage/sqlite.js';
import { SqliteConversationStore } from '../src/core/conversation/sqliteStore.js';
import { SqliteRunStore } from '../src/core/usage/runs.js';
import { OllamaEmbedder, type EmbeddingConfig } from '../src/core/embeddings/ollama.js';
import { SqliteEmbeddingStore } from '../src/core/embeddings/store.js';
import { MessageIndexer } from '../src/core/embeddings/indexer.js';
import { cosineSimilarity, EmbeddingError, type Embedder } from '../src/core/embeddings/types.js';

// ---------- a fake Ollama on localhost ----------

type Handler = (body: any) => { status: number; json: unknown };

function startFakeOllama(handler: Handler) {
  const bodies: any[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const body = JSON.parse(raw);
      bodies.push({ path: req.url, ...body });
      const reply = handler(body);
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.json));
    });
  });
  return new Promise<{ config: EmbeddingConfig; bodies: any[]; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        config: { enabled: true, baseUrl: `http://127.0.0.1:${port}`, model: 'bge-m3', contextTokens: 8192, timeoutMs: 2000 },
        bodies,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

const okVectors = (count: number) => ({ status: 200, json: { embeddings: Array.from({ length: count }, (_, i) => [i + 1, 0, 0]), prompt_eval_count: 7 } });

test('Ollama embedder: sends truncate:false and the full context settings, returns one vector per text', async () => {
  const fake = await startFakeOllama((body) => okVectors(body.input.length));
  try {
    const result = await new OllamaEmbedder(fake.config).embed(['a', 'b']);
    assert.deepEqual(result.vectors.map((v) => Array.from(v)), [[1, 0, 0], [2, 0, 0]]);
    assert.equal(result.inputTokens, 7);
    const sent = fake.bodies[0];
    assert.equal(sent.path, '/api/embed');
    assert.equal(sent.truncate, false); // never cut silently
    assert.deepEqual(sent.options, { num_ctx: 8192, num_batch: 8192 }); // both needed for 8K (checked live)
    assert.deepEqual(sent.input, ['a', 'b']);
  } finally {
    await fake.close();
  }
});

test('Ollama embedder: errors have a reason (too long, bad answer, not reachable)', async () => {
  const tooLong = await startFakeOllama(() => ({ status: 400, json: { error: 'the input length exceeds the context length' } }));
  const wrongCount = await startFakeOllama(() => okVectors(1));
  const notNumbers = await startFakeOllama(() => ({ status: 200, json: { embeddings: [['x']] } }));
  try {
    const reasonOf = async (config: EmbeddingConfig, texts: string[]) => {
      try {
        await new OllamaEmbedder(config).embed(texts);
        return 'no error';
      } catch (err) {
        return err instanceof EmbeddingError ? err.reason : 'other';
      }
    };
    assert.equal(await reasonOf(tooLong.config, ['long']), 'too_long');
    assert.equal(await reasonOf(wrongCount.config, ['a', 'b']), 'invalid_response');
    assert.equal(await reasonOf(notNumbers.config, ['a']), 'invalid_response');
    const closedPort = { ...tooLong.config, baseUrl: 'http://127.0.0.1:9' };
    assert.equal(await reasonOf(closedPort, ['a']), 'unavailable');
  } finally {
    await Promise.all([tooLong.close(), wrongCount.close(), notNumbers.close()]);
  }
});

test('cosine similarity: same direction 1, opposite -1, unrelated 0', () => {
  const v = (...xs: number[]) => Float32Array.from(xs);
  assert.equal(cosineSimilarity(v(1, 0), v(2, 0)), 1);
  assert.equal(cosineSimilarity(v(1, 0), v(-1, 0)), -1);
  assert.equal(cosineSimilarity(v(1, 0), v(0, 3)), 0);
  assert.throws(() => cosineSimilarity(v(1), v(1, 0)));
});

// ---------- storage ----------

function setupDb() {
  const db = openDatabase(':memory:');
  return {
    db,
    conversations: new SqliteConversationStore(db),
    store: new SqliteEmbeddingStore(db),
    runs: new SqliteRunStore(db),
  };
}

test('store: vectors survive the round trip; only active messages without a vector are listed', () => {
  const { conversations, store } = setupDb();
  const a = conversations.addMessage({ conversationId: 'c', role: 'user', content: 'a' });
  const b = conversations.addMessage({ conversationId: 'c', role: 'assistant', content: 'b' });
  conversations.addMessage({ conversationId: 'other', role: 'user', content: 'not mine' });

  store.saveMessageEmbedding(a.id, 'bge-m3', Float32Array.from([0.25, -0.5, 1]));
  assert.deepEqual(store.messagesWithoutEmbedding('c', 'bge-m3', 10), [{ id: b.id, content: 'b' }]);
  assert.deepEqual(Array.from(store.messageEmbeddings('c', 'bge-m3').get(a.id)!), [0.25, -0.5, 1]);
  // Another model's vectors are separate (never compared with each other)
  assert.equal(store.messagesWithoutEmbedding('c', 'other-model', 10).length, 2);

  conversations.archive('c'); // !new in keep mode: archived messages are not embedded or used
  assert.equal(store.messagesWithoutEmbedding('c', 'bge-m3', 10).length, 0);
  assert.equal(store.messageEmbeddings('c', 'bge-m3').size, 0);
});

test('store: deleting messages deletes their vectors; a vector for a deleted message is not saved', () => {
  const { db, conversations, store } = setupDb();
  const a = conversations.addMessage({ conversationId: 'c', role: 'user', content: 'secret' });
  store.saveMessageEmbedding(a.id, 'bge-m3', Float32Array.from([1, 0]));
  conversations.clear('c'); // !new in delete mode
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM embeddings').get() as { n: number }).n;
  assert.equal(count(), 0); // the trigger removed the derived vector too

  // Background indexing finished after the message was deleted: nothing is stored
  store.saveMessageEmbedding(a.id, 'bge-m3', Float32Array.from([1, 0]));
  assert.equal(count(), 0);
});

// ---------- indexer ----------

// A fake embedder: records calls; texts containing "LONG" are "too long"; can be switched off
function fakeEmbedder() {
  const calls: string[][] = [];
  const state = { down: false };
  const embedder: Embedder = {
    modelId: 'bge-m3',
    async embed(texts) {
      calls.push(texts);
      if (state.down) throw new EmbeddingError('Ollama could not be reached', 'unavailable');
      if (texts.length > 1 && texts.some((t) => t.includes('SLOW'))) throw new EmbeddingError('timed out', 'timeout');
      if (texts.some((t) => t.includes('LONG'))) throw new EmbeddingError('too long', 'too_long', 400);
      return { vectors: texts.map((t) => Float32Array.from([t.length, 1])), inputTokens: texts.length * 3 };
    },
  };
  return { embedder, calls, state };
}

test('indexer: embeds missing messages in batches and records each call as an index run', async () => {
  const { db, conversations, store, runs } = setupDb();
  for (let i = 1; i <= 5; i++) conversations.addMessage({ conversationId: 'c', role: 'user', content: `m${i}` });
  const { embedder, calls } = fakeEmbedder();
  const indexer = new MessageIndexer({ embedder, store, runs, tokenCounter: { count: (t) => t.length }, batchSize: 2 });

  assert.deepEqual(await indexer.indexConversation('c'), { embedded: 5, skippedTooLong: 0, error: null });
  assert.deepEqual(calls, [['m1', 'm2'], ['m3', 'm4'], ['m5']]);
  assert.equal(store.messageEmbeddings('c', 'bge-m3').size, 5);
  assert.deepEqual(await indexer.indexConversation('c'), { embedded: 0, skippedTooLong: 0, error: null }); // nothing left

  const recorded = db.prepare('SELECT kind, model_id, strategy, status, input_tokens, cost_usd, context_messages FROM runs').all();
  assert.equal(recorded.length, 3);
  assert.deepEqual({ ...recorded[0] }, {
    kind: 'index', model_id: 'bge-m3', strategy: 'index:message-embeddings', status: 'ok', input_tokens: 6, cost_usd: 0, context_messages: 2,
  });
});

test('indexer: a too-long message is found, marked and not retried; the others are embedded', async () => {
  const { conversations, store, runs } = setupDb();
  conversations.addMessage({ conversationId: 'c', role: 'user', content: 'ok 1' });
  conversations.addMessage({ conversationId: 'c', role: 'user', content: 'LONG text' });
  conversations.addMessage({ conversationId: 'c', role: 'user', content: 'ok 2' });
  const { embedder, calls } = fakeEmbedder();
  const indexer = new MessageIndexer({ embedder, store, runs, tokenCounter: { count: (t) => t.length } });

  assert.deepEqual(await indexer.indexConversation('c'), { embedded: 2, skippedTooLong: 1, error: null });
  assert.equal(store.messageEmbeddings('c', 'bge-m3').size, 2); // the long one has no usable vector
  const callsBefore = calls.length;
  await indexer.indexConversation('c');
  assert.equal(calls.length, callsBefore); // not retried
});

test('indexer: when Ollama is down it stops, records the error, and catches up later', async () => {
  const { db, conversations, store, runs } = setupDb();
  conversations.addMessage({ conversationId: 'c', role: 'user', content: 'hello' });
  const { embedder, state } = fakeEmbedder();
  const indexer = new MessageIndexer({ embedder, store, runs, tokenCounter: { count: (t) => t.length } });

  state.down = true;
  const failed = await indexer.indexConversation('c');
  assert.equal(failed.embedded, 0);
  assert.match(failed.error ?? '', /could not be reached/);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status = 'error' AND kind = 'index'").get() as { n: number }).n, 1);

  state.down = false;
  conversations.addMessage({ conversationId: 'c', role: 'assistant', content: 'later' });
  assert.equal((await indexer.indexConversation('c')).embedded, 2); // the missed one and the new one
});

test('indexer: two calls at once for one conversation do not embed the same message twice', async () => {
  const { conversations, store, runs } = setupDb();
  for (let i = 1; i <= 3; i++) conversations.addMessage({ conversationId: 'c', role: 'user', content: `m${i}` });
  const { embedder, calls } = fakeEmbedder();
  const indexer = new MessageIndexer({ embedder, store, runs, tokenCounter: { count: (t) => t.length } });
  await Promise.all([indexer.indexConversation('c'), indexer.indexConversation('c')]);
  assert.deepEqual(calls.flat().sort(), ['m1', 'm2', 'm3']);
});

// ---------- fixes from the independent review ----------

test('regression: index runs stay out of chat usage, but count toward the model quota (v1.7.0: a provider counts every call)', () => {
  const { runs } = setupDb();
  const base = { conversationId: 'c', modelId: 'm', providerModel: 'p', strategy: 's', temperature: null, estInputTokens: 10,
    inputTokens: 100, outputTokens: 0, costUsd: 0, latencyMs: 1, status: 'ok' as const, error: null };
  runs.add({ ...base, kind: 'answer' });
  runs.add({ ...base, kind: 'index', modelId: 'bge-m3' });
  runs.add({ ...base, kind: 'index', modelId: 'bge-m3', status: 'error' });
  assert.equal(runs.conversationTotals('c').requests, 1);
  assert.equal(runs.conversationTotals('c').inputTokens, 100);
  assert.equal(runs.modelTotals('bge-m3', '0000').requests, 2);
  assert.equal(runs.modelTotals('m', '0000').requests, 1);
  assert.deepEqual(runs.requestsByModel('0000').map((r) => r.modelId).sort(), ['bge-m3', 'm']);
});

test('regression: a batch that times out is split, so one slow message does not block the conversation', async () => {
  const { conversations, store, runs } = setupDb();
  conversations.addMessage({ conversationId: 'c', role: 'user', content: 'SLOW huge' });
  conversations.addMessage({ conversationId: 'c', role: 'user', content: 'fine' });
  const { embedder } = fakeEmbedder(); // a batch with "SLOW" times out; alone it works
  const indexer = new MessageIndexer({ embedder, store, runs, tokenCounter: { count: (t) => t.length } });
  assert.deepEqual(await indexer.indexConversation('c'), { embedded: 2, skippedTooLong: 0, error: null });
});

test('regression: Ollama down is not split into single requests (it would not help)', async () => {
  const { conversations, store, runs } = setupDb();
  for (let i = 1; i <= 3; i++) conversations.addMessage({ conversationId: 'c', role: 'user', content: `m${i}` });
  const { embedder, calls, state } = fakeEmbedder();
  state.down = true;
  await new MessageIndexer({ embedder, store, runs, tokenCounter: { count: (t) => t.length } }).indexConversation('c');
  assert.equal(calls.length, 1);
});

test('regression: calls while a job is waiting share it (no pile-up of retries)', async () => {
  const { conversations, store, runs } = setupDb();
  conversations.addMessage({ conversationId: 'c', role: 'user', content: 'm1' });
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  const embedder: Embedder = {
    modelId: 'bge-m3',
    async embed(texts) {
      calls++;
      await gate;
      return { vectors: texts.map(() => Float32Array.from([1])), inputTokens: 1 };
    },
  };
  const indexer = new MessageIndexer({ embedder, store, runs, tokenCounter: { count: (t) => t.length } });
  const running = indexer.indexConversation('c'); // starts and waits for the "slow model"
  await new Promise((resolve) => setTimeout(resolve, 5));
  const waiting = [1, 2, 3, 4, 5].map(() => indexer.indexConversation('c')); // all share ONE waiting job
  assert.equal(new Set(waiting).size, 1);
  release();
  await Promise.all([running, ...waiting]);
  assert.equal(calls, 1); // the waiting job found nothing left to do
});

test('backfill: embeds every conversation that still has messages without a vector', async () => {
  const { conversations, store, runs } = setupDb();
  conversations.addMessage({ conversationId: 'a', role: 'user', content: 'in a' });
  conversations.addMessage({ conversationId: 'b', role: 'user', content: 'in b' });
  conversations.addMessage({ conversationId: 'old', role: 'user', content: 'archived' });
  conversations.archive('old');
  const { embedder } = fakeEmbedder();
  const indexer = new MessageIndexer({ embedder, store, runs, tokenCounter: { count: (t) => t.length } });
  assert.deepEqual(await indexer.indexAll(), { conversations: 2, embedded: 2, errors: 0 });
  assert.deepEqual(await indexer.indexAll(), { conversations: 0, embedded: 0, errors: 0 });
});

test('store: a damaged vector row is ignored; a vector that starts mid-buffer is stored correctly', () => {
  const { db, conversations, store } = setupDb();
  const a = conversations.addMessage({ conversationId: 'c', role: 'user', content: 'a' });
  const b = conversations.addMessage({ conversationId: 'c', role: 'user', content: 'b' });
  const big = Float32Array.from([9, 0.1, 0.2, 0.3]);
  store.saveMessageEmbedding(a.id, 'bge-m3', big.subarray(1)); // a view that starts at byte 4
  db.prepare("INSERT INTO embeddings VALUES ('message', ?, 'bge-m3', 3, ?, 't')").run(b.id, new Uint8Array(5)); // wrong length
  const vectors = store.messageEmbeddings('c', 'bge-m3');
  assert.deepEqual(Array.from(vectors.get(a.id)!), Array.from(Float32Array.from([0.1, 0.2, 0.3])));
  assert.equal(vectors.has(b.id), false);
});
