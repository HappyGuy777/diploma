import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, SCHEMA_VERSION } from '../src/core/storage/sqlite.js';
import { SqliteConversationStore } from '../src/core/conversation/sqliteStore.js';
import { SessionBuilder } from '../src/core/sessions/builder.js';
import { SqliteSessionStore, type SessionStore } from '../src/core/sessions/store.js';

// Made-up test chat. The clock moves only when a test says so; 1 character = 1 token.
function setup(config = { gapMinutes: 30, maxTokens: 100 }) {
  const db = openDatabase(':memory:');
  const time = { now: new Date('2026-12-15T10:00:00Z') };
  const clock = () => time.now;
  const conversations = new SqliteConversationStore(db, clock);
  const store = new SqliteSessionStore(db);
  const builder = new SessionBuilder({ store, tokenCounter: { count: (text) => text.length }, config, clock });
  const at = (minutesFromStart: number) => (time.now = new Date(Date.parse('2026-12-15T10:00:00Z') + minutesFromStart * 60_000));
  const say = (content: string, conversationId = 'c') => conversations.addMessage({ conversationId, role: 'user', content });
  // Compact view of the sessions: [ids of this conversation's messages in it, close reason or "open"]
  const ids = (conversationId: string, first: number, last: number) =>
    (db.prepare('SELECT id FROM messages WHERE conversation_id = ? AND id BETWEEN ? AND ? ORDER BY id').all(conversationId, first, last) as { id: number }[]).map((r) => r.id);
  const shape = (conversationId = 'c') =>
    store.list(conversationId).map((s) => [ids(conversationId, s.firstMessageId, s.lastMessageId), s.closeReason ?? 'open']);
  return { db, conversations, store, builder, at, say, shape };
}

test('sessions: consecutive messages form one session; a pause longer than the gap starts a new one', () => {
  const { builder, at, say, shape, store } = setup();
  at(0); say('a');
  at(5); say('b');
  at(40); say('c'); // 35 minutes after "b": more than the 30-minute gap
  assert.deepEqual(builder.build('c'), { added: 3, opened: 2, closed: 1 });
  assert.deepEqual(shape(), [[[1, 2], 'gap'], [[3], 'open']]);

  const [first, second] = store.list('c');
  assert.equal(first?.messageCount, 2);
  assert.equal(first?.estTokens, 2);
  assert.equal(first?.startedAt, '2026-12-15T10:00:00.000Z');
  assert.equal(first?.endedAt, '2026-12-15T10:05:00.000Z');
  assert.equal(first?.closedAt, '2026-12-15T10:35:00.000Z'); // when the gap ran out, not when it was noticed
  assert.equal(second?.closedAt, null);
});

test('sessions: exactly the gap is still the same session (only a longer pause splits)', () => {
  const { builder, at, say, shape } = setup();
  at(0); say('a');
  at(30); say('b');
  builder.build('c');
  assert.deepEqual(shape(), [[[1, 2], 'open']]);
});

test('sessions: the size cap closes a session; one message above the cap is a session of its own', () => {
  const { builder, say, shape, store } = setup({ gapMinutes: 30, maxTokens: 10 });
  say('aaaa'); // 4
  say('bbbb'); // 8
  say('cccc'); // would be 12 > 10: new session
  say('x'.repeat(25)); // alone above the cap
  say('dd');
  builder.build('c');
  assert.deepEqual(shape(), [[[1, 2], 'size'], [[3], 'size'], [[4], 'size'], [[5], 'open']]);
  const [first] = store.list('c');
  assert.equal(first?.closedAt, first?.endedAt); // "size": closed at its last message
});

test('sessions: a session that reaches the cap exactly is closed at once', () => {
  const { builder, say, shape } = setup({ gapMinutes: 30, maxTokens: 10 });
  say('aaaaa');
  say('bbbbb'); // 10 = cap
  builder.build('c');
  assert.deepEqual(shape(), [[[1, 2], 'size']]);
});

test('sessions: catch-up adds only new messages; an idle open session is closed by a later build', () => {
  const { builder, at, say, shape } = setup();
  at(0); say('a');
  builder.build('c');
  assert.deepEqual(builder.build('c'), { added: 0, opened: 0, closed: 0 }); // nothing new: nothing changes
  at(10); say('b');
  assert.deepEqual(builder.build('c'), { added: 1, opened: 0, closed: 0 });
  assert.deepEqual(shape(), [[[1, 2], 'open']]);
  at(41); // 31 minutes of silence, no new message
  assert.deepEqual(builder.build('c'), { added: 0, opened: 0, closed: 1 });
  assert.deepEqual(shape(), [[[1, 2], 'gap']]);
});

test('sessions: !new (archive) closes the open session as "new"; later messages start a new session', () => {
  const { builder, conversations, at, say, shape, store } = setup();
  at(0); say('a');
  builder.build('c');
  at(2); conversations.archive('c');
  builder.build('c');
  assert.deepEqual(shape(), [[[1], 'new']]);
  assert.equal(store.list('c')[0]?.closedAt, '2026-12-15T10:02:00.000Z'); // the archive time
  at(3); say('b');
  builder.build('c');
  assert.deepEqual(shape(), [[[1], 'new'], [[2], 'open']]);
});

test('sessions: deleting messages deletes their sessions, and a session\'s vector goes with it (triggers)', () => {
  const { db, builder, conversations, say, store } = setup();
  say('a');
  say('b', 'other');
  builder.build('c');
  builder.build('other');
  const sessionId = store.list('c')[0]!.id;
  db.prepare("INSERT INTO embeddings VALUES ('session', ?, 'bge-m3', 1, ?, 't')").run(sessionId, new Uint8Array(4));
  conversations.clear('c'); // !new in delete mode
  assert.deepEqual(store.list('c'), []);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM embeddings').get() as { n: number }).n, 0);
  assert.equal(store.list('other').length, 1); // other chats untouched
});

test('sessions: conversations are kept apart, and buildAll backfills new messages and idle sessions', () => {
  const { builder, at, say, shape } = setup();
  at(0); say('a', 'c'); say('b', 'other');
  assert.deepEqual(builder.buildAll(), { conversations: 2, added: 2 });
  assert.deepEqual(shape('c'), [[[1], 'open']]);
  assert.deepEqual(shape('other'), [[[2], 'open']]);
  at(60); // the bot was off for an hour: both sessions are idle
  assert.deepEqual(builder.buildAll(), { conversations: 2, added: 0 });
  assert.deepEqual(shape('c'), [[[1], 'gap']]);
  assert.deepEqual(shape('other'), [[[2], 'gap']]);
});

test('sessions: a failure in the middle of a build changes nothing (one transaction)', () => {
  const { db, say, store } = setup();
  say('a');
  say('b');
  const failing: SessionStore = Object.assign(Object.create(Object.getPrototypeOf(store)), store, {
    extend: () => {
      throw new Error('disk full');
    },
  });
  const builder = new SessionBuilder({ store: failing, tokenCounter: { count: (t) => t.length }, config: { gapMinutes: 30, maxTokens: 100 } });
  assert.throws(() => builder.build('c'), /disk full/);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n, 0); // the created session was rolled back
});

test('sessions: a build inside a transaction the caller opened works (savepoint, not BEGIN)', () => {
  const { db, builder, say, shape } = setup();
  say('a');
  db.exec('BEGIN');
  builder.build('c');
  db.exec('COMMIT');
  assert.deepEqual(shape(), [[[1], 'open']]);
});

test('regression: messages archived by !new before they were grouped are not lost', () => {
  const { builder, conversations, at, say, shape } = setup();
  at(0); say('a');
  builder.build('c');
  at(1); say('b'); // e.g. the answer failed, so no build ran after it
  at(2); conversations.archive('c');
  at(3); say('c');
  builder.build('c');
  assert.deepEqual(shape(), [[[1, 2], 'new'], [[3], 'open']]);
});

test('sessions: two !new in a row are two boundaries; deleting all sessions and building again gives the same result', () => {
  const { db, builder, conversations, at, say, store } = setup({ gapMinutes: 30, maxTokens: 5 });
  at(0); say('a'); say('b');
  at(1); conversations.archive('c');
  at(2); say('ccc'); say('dd'); // 5 tokens: size
  at(3); conversations.archive('c');
  at(50); say('e'); at(90); say('f');
  builder.build('c');
  const before = store.list('c').map(({ id: _id, ...rest }) => rest);
  assert.deepEqual(before.map((s) => s.closeReason), ['new', 'size', 'gap', null]);
  assert.equal(before[0]?.closedAt, '2026-12-15T10:01:00.000Z'); // when the first !new archived it

  db.exec('DELETE FROM sessions');
  builder.buildAll();
  assert.deepEqual(store.list('c').map(({ id: _id, ...rest }) => rest), before); // rebuildable
});

test('sessions: messages of other chats in between do not count (ranges are read per conversation)', () => {
  const { builder, say, shape, store } = setup();
  say('a', 'c'); say('x', 'other'); say('b', 'c');
  builder.buildAll();
  assert.deepEqual(shape('c'), [[[1, 3], 'open']]);
  const [session] = store.list('c');
  assert.equal(session?.messageCount, 2); // id range 1..3, but only 2 messages of this chat
});

test('sessions: the gap and the cap must be positive', () => {
  const { store } = setup();
  assert.throws(() => new SessionBuilder({ store, tokenCounter: { count: () => 1 }, config: { gapMinutes: 0, maxTokens: 10 } }), /positive/);
  assert.throws(() => new SessionBuilder({ store, tokenCounter: { count: () => 1 }, config: { gapMinutes: 5, maxTokens: -1 } }), /positive/);
});

test('a version-7 database is upgraded to sessions (migration 8): messages kept, sessions built, triggers work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-db-'));
  const path = join(dir, 'v7.db');
  try {
    // The schema up to migration 7 (only the tables migration 8 touches), with two messages
    const v7 = new DatabaseSync(path);
    v7.exec(`
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL,
        role TEXT NOT NULL, content TEXT NOT NULL, model_id TEXT, created_at TEXT NOT NULL, archived_at TEXT,
        author_ref TEXT, author_name TEXT);
      CREATE TABLE embeddings (item_kind TEXT NOT NULL, item_id INTEGER NOT NULL, model TEXT NOT NULL, dims INTEGER NOT NULL,
        vector BLOB NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (item_kind, item_id, model));
      CREATE TABLE conversation_settings (conversation_id TEXT PRIMARY KEY, model_id TEXT, temperature REAL,
        updated_at TEXT NOT NULL, delete_mode TEXT, strategy_id TEXT);
      INSERT INTO messages (conversation_id, role, content, created_at) VALUES ('c1', 'user', 'old', '2026-12-13T08:00:00.000Z');
      INSERT INTO messages (conversation_id, role, content, created_at) VALUES ('c1', 'assistant', 'reply', '2026-12-13T08:00:05.000Z');
      PRAGMA user_version = 7;
    `);
    v7.close();

    const db = openDatabase(path);
    assert.ok(SCHEMA_VERSION >= 8);
    assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, SCHEMA_VERSION);
    const store = new SqliteSessionStore(db);
    const builder = new SessionBuilder({
      store, tokenCounter: { count: (t) => t.length }, config: { gapMinutes: 30, maxTokens: 2000 }, clock: () => new Date('2026-12-15T00:00:00Z'),
    });
    assert.deepEqual(builder.buildAll(), { conversations: 1, added: 2 }); // old messages are grouped at start
    assert.equal(store.list('c1')[0]?.closeReason, 'gap'); // two days idle
    assert.throws(() => db.prepare("UPDATE sessions SET close_reason = 'other'").run(), /CHECK/);
    assert.throws(() => db.prepare('UPDATE sessions SET closed_at = NULL').run(), /CHECK/); // closed_at and reason go together
    const objects = (db.prepare("SELECT name FROM sqlite_master WHERE name IN ('sessions_by_conversation', 'delete_message_sessions', 'delete_session_embeddings') ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    assert.deepEqual(objects, ['delete_message_sessions', 'delete_session_embeddings', 'sessions_by_conversation']);
    const sessionId = store.list('c1')[0]!.id;
    db.prepare("INSERT INTO embeddings VALUES ('session', ?, 'bge-m3', 1, ?, 't')").run(sessionId, new Uint8Array(4));
    new SqliteConversationStore(db).clear('c1');
    assert.deepEqual(store.list('c1'), []);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM embeddings').get() as { n: number }).n, 0); // the session's vector went too
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
