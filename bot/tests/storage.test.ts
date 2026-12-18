import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, SCHEMA_VERSION } from '../src/core/storage/sqlite.js';
import { SqliteConversationStore } from '../src/core/conversation/sqliteStore.js';
import { SqliteSettingsStore } from '../src/core/conversation/settings.js';
import { computeCost, nonAsciiShare, SqliteRunStore, type NewRun } from '../src/core/usage/runs.js';
import { SqliteEventStore } from '../src/core/conversation/events.js';

const exampleRun: NewRun = {
  conversationId: 'c1',
  kind: 'answer',
  modelId: 'model-a',
  providerModel: 'vendor/model-a',
  strategy: 'last-n',
  temperature: 0.7,
  estInputTokens: 100,
  inputTokens: 120,
  outputTokens: 30,
  costUsd: 0.001,
  latencyMs: 812.4,
  status: 'ok',
  error: null,
};

test('settings default to null and keep untouched fields on update', () => {
  const settings = new SqliteSettingsStore(openDatabase(':memory:'));
  assert.deepEqual(settings.get('c1'), { modelId: null, temperature: null, deleteMode: null, strategyId: null, summaryEnabled: null, summaryModelId: null });

  settings.update('c1', { temperature: 0.2 });
  settings.update('c1', { modelId: 'model-b' });
  settings.update('c1', { deleteMode: 'delete' });
  assert.deepEqual(settings.get('c1'), { modelId: 'model-b', temperature: 0.2, deleteMode: 'delete', strategyId: null, summaryEnabled: null, summaryModelId: null });
  assert.deepEqual(settings.get('other'), { modelId: null, temperature: null, deleteMode: null, strategyId: null, summaryEnabled: null, summaryModelId: null });
});

test('run summary adds up tokens and cost and counts errors separately', () => {
  const runs = new SqliteRunStore(openDatabase(':memory:'));
  assert.deepEqual(runs.summary('c1'), { answers: 0, errors: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });

  runs.add(exampleRun);
  runs.add({ ...exampleRun, inputTokens: 80, outputTokens: 20, costUsd: 0.002 });
  runs.add({ ...exampleRun, inputTokens: null, outputTokens: null, costUsd: null, status: 'error', error: 'HTTP 429' });

  const summary = runs.summary('c1');
  assert.equal(summary.answers, 2);
  assert.equal(summary.errors, 1);
  assert.equal(summary.inputTokens, 200);
  assert.equal(summary.outputTokens, 50);
  assert.ok(Math.abs(summary.costUsd - 0.003) < 1e-12);
});

test('computeCost uses prices per million tokens and returns null without usage', () => {
  const price = { inputPerMTok: 1, outputPerMTok: 5 };
  assert.equal(computeCost({ inputTokens: 1_000_000, outputTokens: 200_000 }, price), 2);
  assert.equal(computeCost(null, price), null);
});

test('stores can share one database', () => {
  const db = openDatabase(':memory:');
  const conversations = new SqliteConversationStore(db);
  const runs = new SqliteRunStore(db);
  conversations.addMessage({ conversationId: 'c1', role: 'user', content: 'hi' });
  runs.add(exampleRun);
  conversations.close(); // must not close a database it did not open
  assert.equal(runs.summary('c1').answers, 1);
});

test('an old database file (messages only) is upgraded without losing data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-db-'));
  const path = join(dir, 'old.db');
  try {
    // Simulate a database created before migrations existed (user_version = 0)
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant')),
      content TEXT NOT NULL, model_id TEXT, created_at TEXT NOT NULL)`);
    old.exec(`INSERT INTO messages (conversation_id, role, content, created_at) VALUES ('c1', 'user', 'kept', 'x')`);
    old.close();

    const db = openDatabase(path);
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number };
    assert.equal(version.user_version, SCHEMA_VERSION);
    assert.equal(new SqliteConversationStore(db).getMessages('c1')[0]?.content, 'kept');
    assert.deepEqual(new SqliteSettingsStore(db).get('c1'), { modelId: null, temperature: null, deleteMode: null, strategyId: null, summaryEnabled: null, summaryModelId: null });
    db.close();

    // Opening again must not re-run migrations or fail
    openDatabase(path).close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('events are stored in order with JSON details', () => {
  const db = openDatabase(':memory:');
  const events = new SqliteEventStore(db, () => new Date('2026-10-17T10:00:00Z'));
  events.add({ conversationId: 'c1', type: 'model_switch', details: { from: 'a', to: 'b' }, messageCount: 4 });
  events.add({ conversationId: 'c2', type: 'conversation_reset', details: { clearedMessages: 2 }, messageCount: 0 });
  const list = events.list('c1');
  assert.equal(list.length, 1);
  assert.deepEqual(list[0]?.details, { from: 'a', to: 'b' });
  assert.equal(list[0]?.messageCount, 4);
  assert.equal(list[0]?.createdAt, '2026-10-17T10:00:00.000Z');
});

test('daily totals only count runs since the given time, per conversation and per model', () => {
  const clock = { now: new Date('2026-10-16T22:00:00Z') };
  const runs = new SqliteRunStore(openDatabase(':memory:'), () => clock.now);
  runs.add(exampleRun); // yesterday
  clock.now = new Date('2026-10-17T08:00:00Z');
  runs.add(exampleRun);
  runs.add({ ...exampleRun, conversationId: 'c2', modelId: 'model-b' });
  runs.add({ ...exampleRun, status: 'error', inputTokens: null, outputTokens: null, costUsd: null });

  const today = '2026-10-17T00:00:00.000Z';
  assert.equal(runs.conversationTotals('c1').requests, 3); // all time
  assert.deepEqual(runs.conversationTotals('c1', today), {
    requests: 2, answers: 1, errors: 1, inputTokens: 120, outputTokens: 30, costUsd: 0.001,
  });
  assert.equal(runs.modelTotals('model-a', today).requests, 2);
  assert.deepEqual(runs.requestsByModel(today).map((row) => [row.modelId, row.requests]), [['model-a', 2], ['model-b', 1]]);
});

test('runs keep optional prompt details for research', () => {
  const db = openDatabase(':memory:');
  const runs = new SqliteRunStore(db);
  runs.add({ ...exampleRun, promptChars: 120, promptNonAsciiShare: 0.5, contextMessages: 3, droppedMessages: 1 });
  const row = db.prepare('SELECT prompt_chars, prompt_non_ascii_share, context_messages, dropped_messages FROM runs').get();
  assert.deepEqual({ ...row }, { prompt_chars: 120, prompt_non_ascii_share: 0.5, context_messages: 3, dropped_messages: 1 });
});

test('nonAsciiShare: English 0, Armenian close to 1', () => {
  assert.equal(nonAsciiShare('Hello'), 0);
  assert.equal(nonAsciiShare(''), 0);
  assert.ok(nonAsciiShare('Բարև ձեզ') > 0.8);
});

test('a version-2 database (before conversation events) is upgraded to the current version', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-db-'));
  const path = join(dir, 'v2.db');
  try {
    const v2 = new DatabaseSync(path);
    v2.exec(`
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL,
        role TEXT NOT NULL, content TEXT NOT NULL, model_id TEXT, created_at TEXT NOT NULL);
      CREATE TABLE conversation_settings (conversation_id TEXT PRIMARY KEY, model_id TEXT, temperature REAL, updated_at TEXT NOT NULL);
      CREATE TABLE runs (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, kind TEXT NOT NULL,
        model_id TEXT NOT NULL, provider_model TEXT NOT NULL, strategy TEXT NOT NULL, temperature REAL,
        est_input_tokens INTEGER NOT NULL, input_tokens INTEGER, output_tokens INTEGER, cost_usd REAL,
        latency_ms INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL);
      INSERT INTO runs (conversation_id, kind, model_id, provider_model, strategy, est_input_tokens, latency_ms, status, created_at)
        VALUES ('c1', 'answer', 'model-a', 'p', 'last-n', 10, 100, 'ok', '2026-10-17T00:00:00.000Z');
      PRAGMA user_version = 2;
    `);
    v2.close();

    const db = openDatabase(path);
    assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, SCHEMA_VERSION);
    const runs = new SqliteRunStore(db);
    assert.equal(runs.conversationTotals('c1').requests, 1); // old run kept
    runs.add({ ...exampleRun, promptChars: 5 }); // new columns usable
    new SqliteEventStore(db).add({ conversationId: 'c1', type: 'model_switch', details: {}, messageCount: 1 });
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a version-4 database is upgraded: old messages keep working with an unknown author, old settings with the default strategy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-db-'));
  const path = join(dir, 'v4.db');
  try {
    // Build the schema exactly up to migration 4, as an existing bot database would have it
    const v4 = new DatabaseSync(path);
    v4.exec(`
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL,
        role TEXT NOT NULL, content TEXT NOT NULL, model_id TEXT, created_at TEXT NOT NULL, archived_at TEXT);
      CREATE TABLE conversation_settings (conversation_id TEXT PRIMARY KEY, model_id TEXT, temperature REAL,
        updated_at TEXT NOT NULL, delete_mode TEXT);
      INSERT INTO conversation_settings (conversation_id, model_id, updated_at) VALUES ('c1', 'model-b', '2026-12-12T10:00:00.000Z');
      INSERT INTO messages (conversation_id, role, content, created_at)
        VALUES ('c1', 'user', 'old message', '2026-12-12T10:00:00.000Z');
      PRAGMA user_version = 4;
    `);
    v4.close();

    const db = openDatabase(path);
    assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, SCHEMA_VERSION);
    const store = new SqliteConversationStore(db);
    const [old] = store.getMessages('c1');
    assert.equal(old?.content, 'old message');
    assert.equal(old?.author, undefined); // old rows: author unknown
    store.addMessage({ conversationId: 'c1', role: 'user', content: 'new', author: { ref: 'mattermost:u1', name: 'ashot' } });
    assert.deepEqual(store.getMessages('c1')[1]?.author, { ref: 'mattermost:u1', name: 'ashot' });
    // Migration 6: the old settings are kept, the strategy is "default" (null) until the chat chooses one
    assert.deepEqual(new SqliteSettingsStore(db).get('c1'), { modelId: 'model-b', temperature: null, deleteMode: null, strategyId: null, summaryEnabled: null, summaryModelId: null });
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a version-6 database is upgraded to embeddings (migration 7): messages kept, the delete trigger works', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-db-'));
  const path = join(dir, 'v6.db');
  try {
    // Exactly the schema up to migration 6, with one message, as the live bot database had it
    const v6 = new DatabaseSync(path);
    v6.exec(`
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL,
        role TEXT NOT NULL, content TEXT NOT NULL, model_id TEXT, created_at TEXT NOT NULL, archived_at TEXT,
        author_ref TEXT, author_name TEXT);
      CREATE TABLE conversation_settings (conversation_id TEXT PRIMARY KEY, model_id TEXT, temperature REAL,
        updated_at TEXT NOT NULL, delete_mode TEXT, strategy_id TEXT);
      INSERT INTO messages (conversation_id, role, content, created_at) VALUES ('c1', 'user', 'old', '2026-12-13T08:00:00.000Z');
      PRAGMA user_version = 6;
    `);
    v6.close();

    const db = openDatabase(path);
    assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, SCHEMA_VERSION);
    const store = new SqliteConversationStore(db);
    const [old] = store.getMessages('c1');
    assert.equal(old?.content, 'old');
    db.prepare("INSERT INTO embeddings VALUES ('message', ?, 'bge-m3', 1, ?, 't')").run(old!.id, new Uint8Array(4));
    store.clear('c1'); // deleting the message deletes its vector (trigger)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM embeddings').get() as { n: number }).n, 0);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
