import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, SCHEMA_VERSION } from '../src/core/storage/sqlite.js';
import { SqliteConversationStore } from '../src/core/conversation/sqliteStore.js';
import { SqliteRunStore } from '../src/core/usage/runs.js';
import { SqliteEmbeddingStore } from '../src/core/embeddings/store.js';
import { EmbeddingError, type Embedder } from '../src/core/embeddings/types.js';
import { HybridStrategy } from '../src/core/memory/hybrid.js';
import { buildLexicalQuery, SqliteLexicalIndex, type LexicalIndex } from '../src/core/memory/lexical.js';
import { createStrategies, DEFAULT_MEMORY_CONFIG, findStrategy, STRATEGY_IDS } from '../src/core/memory/registry.js';
import { packContext } from '../src/core/memory/packer.js';

// Made-up "meaning" for tests (like vectorStrategy.test.ts): one dimension per topic word.
function topicVector(text: string): Float32Array {
  const t = text.toLowerCase();
  return Float32Array.from([t.includes('budget') ? 1 : 0, t.includes('color') ? 1 : 0, 0.2]);
}

function fakeEmbedder() {
  const state = { down: false, calls: 0 };
  const embedder: Embedder = {
    modelId: 'fake-embed',
    async embed(texts) {
      state.calls += 1;
      if (state.down) throw new EmbeddingError('Ollama could not be reached', 'unavailable');
      return { vectors: texts.map(topicVector), inputTokens: texts.length * 5 };
    },
  };
  return { embedder, state };
}

function setup(options: { maxHits?: number; neighbours?: number; botWeight?: number; rrfK?: number; lexical?: LexicalIndex } = {}) {
  const db = openDatabase(':memory:');
  const conversations = new SqliteConversationStore(db);
  const store = new SqliteEmbeddingStore(db);
  const runs = new SqliteRunStore(db);
  const lexical = options.lexical ?? new SqliteLexicalIndex(db);
  const fake = fakeEmbedder();
  const strategy = new HybridStrategy({
    embedder: fake.embedder,
    store,
    runs,
    tokenCounter: { count: (text) => text.length },
    lexical,
    rrfK: options.rrfK ?? 2,
    maxHits: options.maxHits ?? 20,
    neighbours: options.neighbours ?? 1,
    botWeight: options.botWeight ?? 0.5,
  });
  const add = (content: string, embed = true, role: 'user' | 'assistant' = 'user', conversationId = 'c') => {
    const message = conversations.addMessage({ conversationId, role, content });
    if (embed) store.saveMessageEmbedding(message.id, 'fake-embed', topicVector(content));
    return message;
  };
  const ask = (question: string, recentWindow = 1) => {
    const q = add(question, false);
    return { input: { conversationId: 'c', history: conversations.getMessages('c'), recentWindow, question, questionMessageId: q.id }, q };
  };
  return { db, conversations, store, lexical, strategy, fake, add, ask };
}

// ---------------------------------------------------------------------------------------------
// Query building (P10)
// ---------------------------------------------------------------------------------------------
test('lexical query: words of 3+ letters, cut to their stem (p60), quoted, OR-joined, any script', () => {
  assert.equal(buildLexicalQuery('What is the Atlas budget?'), '"wha" OR "the" OR "atl" OR "budg"');
  // Cyrillic and Armenian letters count one each; endings are cut, so inflected forms match
  assert.equal(buildLexicalQuery('бюджета проекта'), '"бюдже" OR "проек"');
  assert.equal(buildLexicalQuery('հանդիպման օրը'), '"հանդիպ" OR "օրը"');
  assert.equal(buildLexicalQuery('budget, BUDGET, Budget'), '"budg"'); // one part per stem
  assert.equal(buildLexicalQuery('a to 50 ok'), null); // nothing the trigram index can match
  assert.equal(buildLexicalQuery('   '), null);
  assert.equal(buildLexicalQuery('raise it to 900'), '"rai" OR "900"');
  assert.equal(buildLexicalQuery('is it 2026 or 1200?'), '"2026" OR "1200"'); // numbers are kept whole
  assert.equal(buildLexicalQuery('bu\u200Bdget'), '"budg"'); // an invisible joiner does not split the word
  assert.equal(buildLexicalQuery('мои\u0306'), buildLexicalQuery('мой')); // decomposed й = composed й
  const long = Array.from({ length: 30 }, (_, i) => `x${i}yy`).join(' ');
  assert.equal(buildLexicalQuery(long)?.split(' OR ').length, 16); // long questions are cut
});

// ---------------------------------------------------------------------------------------------
// Index (migration 10) and its triggers
// ---------------------------------------------------------------------------------------------
test('the keyword index follows the messages: insert, archive, delete, edit, other chats', () => {
  const { db, conversations, lexical, add } = setup();
  const budget = add('The Atlas budget is 500');
  add('Бюджет проекта Атлас: 700', true, 'user');
  add('atlas budget in another chat', true, 'user', 'other');
  const ids = (q: string, c = 'c') => lexical.search(c, q, 10).map((h) => h.messageId);

  assert.deepEqual(ids('atlas budget'), [budget.id]); // the other chat is never searched
  assert.equal(ids('бюджета атласа').length, 1); // inflected Russian question finds "Бюджет ... Атлас" (case-insensitive)
  assert.ok((lexical.search('c', 'atlas budget', 10)[0]?.score ?? 0) > 0); // higher = better

  db.prepare('UPDATE messages SET content = ? WHERE id = ?').run('The Orion budget is 500', budget.id);
  assert.deepEqual(ids('atlas'), []); // the old text left the index
  assert.deepEqual(ids('orion'), [budget.id]);

  conversations.archive('c'); // !new in keep mode: archived messages are not searched
  assert.deepEqual(ids('orion'), []);
  const fresh = add('Orion budget again');
  assert.deepEqual(ids('orion'), [fresh.id]);
  conversations.clear('c'); // !new in delete mode: the text leaves the index too
  assert.deepEqual(ids('orion'), []);
  const left = db.prepare("SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH '\"orion\"'").get() as { n: number };
  assert.equal(left.n, 1); // only the archived row (still stored) is left in the index
});

test('a version-9 database is upgraded to the keyword index (migration 10): old messages are searchable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-db-'));
  const path = join(dir, 'v9.db');
  try {
    const v9 = new DatabaseSync(path);
    v9.exec(`
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL,
        role TEXT NOT NULL, content TEXT NOT NULL, model_id TEXT, created_at TEXT NOT NULL, archived_at TEXT,
        author_ref TEXT, author_name TEXT);
      INSERT INTO messages (conversation_id, role, content, created_at) VALUES ('c1', 'user', 'The Atlas deadline is Friday', '2026-12-13T08:00:00.000Z');
      INSERT INTO messages (conversation_id, role, content, created_at) VALUES ('c1', 'assistant', 'Noted.', '2026-12-13T08:00:05.000Z');
      PRAGMA user_version = 9;
    `);
    v9.close();

    const db = openDatabase(path);
    assert.ok(SCHEMA_VERSION >= 10);
    assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, SCHEMA_VERSION);
    const lexical = new SqliteLexicalIndex(db);
    assert.deepEqual(lexical.search('c1', 'atlas deadline?', 5).map((h) => h.messageId), [1]);
    const triggers = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'messages_fts_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    assert.deepEqual(triggers, ['messages_fts_delete', 'messages_fts_insert', 'messages_fts_update']);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// Fusion, expansion, bot weight
// ---------------------------------------------------------------------------------------------
test('S3.5 fuses both rankings: a message found only by its words (not embedded yet) is a hit', async () => {
  const { strategy, add, ask } = setup({ neighbours: 0 });
  const both = add('my budget is 500');
  const wordsOnly = add('Orion launch slipped', false); // no vector yet: S3 could not find it
  add('the weather is nice');
  const { input } = ask('orion budget?');
  const ranking = await strategy.rank(input);
  assert.equal(ranking.ranked[0]?.message.id, both.id); // in both lists
  const orion = ranking.ranked.find((item) => item.message.id === wordsOnly.id);
  assert.ok(orion, 'found by keywords only');
  assert.match(orion.reason, /^hybrid v#- w#\d$/);
  assert.match(ranking.ranked[0]!.reason, /^hybrid v#1 w#/);
});

test('S3.5 leaves out the recency window, adds neighbours (successor first) and cuts at maxHits', async () => {
  const { strategy, add, ask } = setup({ maxHits: 1, neighbours: 1 });
  const before = add('what about the color of the logo?');
  const referent = add('what about the Atlas budget?');
  const update = add('ok, make it 900'); // names neither the entity nor the attribute
  add('the budget note in the window'); // recency window (2): never a hit or a neighbour
  const { input } = ask('Atlas budget?', 2);
  const ranking = await strategy.rank(input);
  assert.equal(ranking.ranked[0]?.message.id, referent.id);
  assert.deepEqual(ranking.selected.map((item) => item.message.id), [referent.id, update.id, before.id]);
  assert.equal(ranking.selected[1]?.reason, `next to #${referent.id}`);
  assert.ok(ranking.ranked.every((item) => item.message.id <= update.id)); // no window message ranked
});

test('S3.5 with radius 2 brings the update that follows the bot\'s reply (the usual shape of a 1:1 chat)', async () => {
  const run = async (neighbours: number) => {
    const { strategy, add, ask } = setup({ maxHits: 1, neighbours });
    add('hello');
    const referent = add('what is the Atlas budget?');
    add('It is 500.', true, 'assistant');
    const update = add('ok, make it 900');
    add('Done, 900.', false, 'assistant');
    const { input } = ask('Atlas budget?', 2);
    const ids = (await strategy.select(input)).map((item) => item.message.id);
    return { hasReferent: ids.includes(referent.id), hasUpdate: ids.includes(update.id) };
  };
  assert.deepEqual(await run(1), { hasReferent: true, hasUpdate: false }); // the bot's reply sits in between
  assert.deepEqual(await run(2), { hasReferent: true, hasUpdate: true });
});

test('S3.5 neighbours are not repeated, and 0 neighbours means hits only', async () => {
  const { strategy, add, ask } = setup({ neighbours: 1 });
  const a = add('budget for Atlas is 500');
  const b = add('budget for Orion is 300');
  add('filler');
  const { input } = ask('budget?');
  const ids = (await strategy.select(input)).map((item) => item.message.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes(a.id) && ids.includes(b.id));
  const hitsOnly = setup({ neighbours: 0 });
  hitsOnly.add('budget for Atlas is 500');
  hitsOnly.add('unrelated filler');
  const asked = hitsOnly.ask('budget?');
  const selected = await hitsOnly.strategy.select(asked.input);
  assert.ok(selected.every((item) => item.reason.startsWith('hybrid')));
});

test('S3.5 bot weight: the bot restating a value ranks below the user message with the same match', async () => {
  const run = async (botWeight: number) => {
    const { strategy, add, ask } = setup({ botWeight, neighbours: 0 });
    const user = add('the Atlas budget is 500');
    const bot = add('the Atlas budget is 500', true, 'assistant'); // newer: wins ties at weight 1
    add('filler');
    const { input } = ask('Atlas budget?');
    const ranked = (await strategy.rank(input)).ranked.map((item) => item.message.id);
    return { first: ranked[0], user: user.id, bot: bot.id };
  };
  const equal = await run(1);
  assert.equal(equal.first, equal.bot); // same scores, newer first
  const down = await run(0.5);
  assert.equal(down.first, down.user);
});

test('S3.5 is deterministic and its question embedding is recorded as "query:hybrid"', async () => {
  const { db, strategy, add, ask } = setup();
  for (let i = 0; i < 12; i++) add(i % 3 === 0 ? `budget item ${i}` : `note ${i} about colors`);
  const { input } = ask('budget colors?');
  const first = (await strategy.select(input)).map((item) => item.message.id);
  const second = (await strategy.select(input)).map((item) => item.message.id);
  assert.deepEqual(first, second);
  const strategies = (db.prepare('SELECT strategy FROM runs').all() as { strategy: string }[]).map((r) => r.strategy);
  assert.deepEqual(strategies, ['query:hybrid', 'query:hybrid']);
  await strategy.select({ ...input, preview: true });
  assert.equal((db.prepare('SELECT strategy FROM runs ORDER BY id DESC LIMIT 1').get() as { strategy: string }).strategy, 'preview:hybrid');
});

test('S3.5 throws the EmbeddingError like S3 (window-only fallback), and needs no call without older messages', async () => {
  const { strategy, fake, add, ask } = setup();
  const { input } = ask('budget?', 4); // only the question: nothing older
  assert.deepEqual(await strategy.rank(input), { ranked: [], selected: [] });
  assert.equal(fake.state.calls, 0);
  add('budget 500');
  add('more');
  const asked = ask('budget?', 1);
  fake.state.down = true;
  await assert.rejects(strategy.rank(asked.input), EmbeddingError);
  assert.deepEqual(await strategy.rank({ ...asked.input, question: '  ' }), { ranked: [], selected: [] });
});

test('S3.5 with the shared packer is budget-monotone (P1): a bigger budget never drops an item', async () => {
  const { strategy, conversations, add, ask } = setup();
  for (let i = 0; i < 30; i++) add(`${i % 4 === 0 ? 'budget' : 'color'} message number ${i} ${'x'.repeat(i * 7 % 50)}`);
  const { input } = ask('budget?', 3);
  const items = await strategy.select(input);
  const history = conversations.getMessages('c');
  const included = (budget: number) =>
    packContext(history, items, { contextWindowTokens: budget, replyReserveTokens: 0, counter: { count: (t) => t.length }, recentWindow: 3 }).included.map((item) =>
      item.kind === 'message' ? item.message.id : -1,
    );
  let previous: number[] = [];
  for (let budget = 150; budget <= 3000; budget += 37) {
    const now = included(budget);
    assert.deepEqual(now.slice(0, previous.length), previous, `budget ${budget}`);
    previous = now;
  }
});

test('S3.5 is offered with embeddings and the keyword index, found by its label, and checks its settings', () => {
  assert.ok(STRATEGY_IDS.includes('hybrid'));
  const { store, lexical, fake } = setup();
  const runs = new SqliteRunStore(openDatabase(':memory:'));
  const vector = { embedder: fake.embedder, store, runs, tokenCounter: { count: (t: string) => t.length } };
  const withBoth = createStrategies(DEFAULT_MEMORY_CONFIG, { vector, lexical });
  assert.equal(findStrategy(withBoth, 's3.5')?.id, 'hybrid');
  assert.equal(findStrategy(withBoth, 'S3.5')?.label, 'S3.5');
  assert.equal(findStrategy(createStrategies(DEFAULT_MEMORY_CONFIG, { vector }), 'hybrid'), undefined); // no index, no S3.5
  const make = (over: Partial<{ rrfK: number; maxHits: number; neighbours: number; botWeight: number }>) =>
    new HybridStrategy({ ...vector, lexical, rrfK: 2, maxHits: 20, neighbours: 1, botWeight: 0.5, ...over });
  assert.throws(() => make({ rrfK: -1 }), /rrfK/);
  assert.throws(() => make({ maxHits: 0 }), /maxHits/);
  assert.throws(() => make({ neighbours: 1.5 }), /neighbours/);
  assert.throws(() => make({ botWeight: 1.5 }), /botWeight/);
  assert.throws(() => make({ botWeight: Number.NaN }), /botWeight/);
});
