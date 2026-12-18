import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Schema changes are applied in order. SQLite's built-in `user_version` number
// remembers which ones a database file already has, so old files are upgraded
// on start and nothing runs twice. Never edit an old step: add a new one.
const MIGRATIONS: string[] = [
  // 1: conversation messages (the source of truth)
  `
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant')),
    content TEXT NOT NULL,
    model_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages (conversation_id, id);
  `,
  // 2: per-conversation settings and one row per model call (runs)
  `
  CREATE TABLE IF NOT EXISTS conversation_settings (
    conversation_id TEXT PRIMARY KEY,
    model_id TEXT,
    temperature REAL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('answer', 'index')),
    model_id TEXT NOT NULL,
    provider_model TEXT NOT NULL,
    strategy TEXT NOT NULL,
    temperature REAL,
    est_input_tokens INTEGER NOT NULL,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cost_usd REAL,
    latency_ms INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ok', 'error')),
    error TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_runs_conversation ON runs (conversation_id, id);
  `,
  // 3: conversation events (model switches etc.) for research, prompt size details on runs,
  //    and indexes for the daily usage queries (limits)
  `
  CREATE TABLE IF NOT EXISTS conversation_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    type TEXT NOT NULL,
    details TEXT NOT NULL,
    message_count INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_events_conversation ON conversation_events (conversation_id, id);
  ALTER TABLE runs ADD COLUMN prompt_chars INTEGER;
  ALTER TABLE runs ADD COLUMN prompt_non_ascii_share REAL;
  ALTER TABLE runs ADD COLUMN context_messages INTEGER;
  ALTER TABLE runs ADD COLUMN dropped_messages INTEGER;
  CREATE INDEX IF NOT EXISTS idx_runs_model_time ON runs (model_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_runs_conversation_time ON runs (conversation_id, created_at);
  `,
  // 4: archiving instead of deleting on !new (archived_at = when the message left the active history;
  //    messages archived together share the same value), and the per-chat delete mode
  `
  ALTER TABLE messages ADD COLUMN archived_at TEXT;
  CREATE INDEX IF NOT EXISTS idx_messages_active ON messages (conversation_id, archived_at, id);
  ALTER TABLE conversation_settings ADD COLUMN delete_mode TEXT CHECK (delete_mode IN ('keep', 'delete'));
  `,
  // 5: who wrote each user message (neutral ref like "mattermost:<user_id>" + name at that time).
  //    Needed for `said_by` in the event-entity graph (S4). Old rows stay NULL = author unknown.
  `
  ALTER TABLE messages ADD COLUMN author_ref TEXT;
  ALTER TABLE messages ADD COLUMN author_name TEXT;
  `,
  // 6: memory strategy chosen per chat with !strategy (NULL = the default from models.json).
  //    No CHECK on the values: strategies are added over time; the code validates the name.
  `
  ALTER TABLE conversation_settings ADD COLUMN strategy_id TEXT;
  `,
  // 7: embeddings (vectors) of stored items, for S3-S5. Derived data: can be rebuilt from the messages.
  //    One row per item and embedding model (vectors of different models are never compared).
  //    vector = 32-bit floats as bytes; dims = 0 marks a text that was too long to embed (skipped, not retried).
  //    The trigger deletes a message's vector together with the message (`!new` in delete mode), so no
  //    derived copy of deleted text stays behind.
  `
  CREATE TABLE IF NOT EXISTS embeddings (
    item_kind TEXT NOT NULL CHECK (item_kind IN ('message', 'session', 'event', 'entity')),
    item_id INTEGER NOT NULL,
    model TEXT NOT NULL,
    dims INTEGER NOT NULL,
    vector BLOB NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (item_kind, item_id, model)
  );
  CREATE TRIGGER IF NOT EXISTS delete_message_embeddings AFTER DELETE ON messages
  BEGIN
    DELETE FROM embeddings WHERE item_kind = 'message' AND item_id = OLD.id;
  END;
  `,
  // 8: sessions (for S5): runs of consecutive messages of one conversation, closed after an inactivity
  //    gap, at a size cap, or when the conversation is restarted with !new ("new"). Derived data:
  //    the text is NOT copied, it is read from the messages first_message_id..last_message_id.
  //    closed_at NULL = still open. Triggers: deleting a message deletes its session (it can be
  //    rebuilt), and deleting a session deletes its vector (S5 later).
  `
  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    first_message_id INTEGER NOT NULL,
    last_message_id INTEGER NOT NULL,
    message_count INTEGER NOT NULL,
    est_tokens INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    closed_at TEXT,
    close_reason TEXT CHECK (close_reason IN ('gap', 'size', 'new')),
    CHECK ((closed_at IS NULL) = (close_reason IS NULL))
  );
  CREATE INDEX IF NOT EXISTS sessions_by_conversation ON sessions (conversation_id, last_message_id);
  CREATE TRIGGER IF NOT EXISTS delete_message_sessions AFTER DELETE ON messages
  BEGIN
    DELETE FROM sessions
    WHERE conversation_id = OLD.conversation_id AND OLD.id BETWEEN first_message_id AND last_message_id;
  END;
  CREATE TRIGGER IF NOT EXISTS delete_session_embeddings AFTER DELETE ON sessions
  BEGIN
    DELETE FROM embeddings WHERE item_kind = 'session' AND item_id = OLD.id;
  END;
  `,
  // 9: running summaries (S2 and the summary add-on). Every update is a NEW row (a version), so the
  //    analysis can see how a summary changed over time (and whether facts got lost). A version covers
  //    the messages of its conversation first_message_id..through_message_id. Derived data, written by
  //    a model: deleting a covered message deletes the versions that contain its content.
  //    Settings: summary_enabled (NULL = only with S2, 1 = also with other strategies, 0 = off),
  //    summary_model_id (NULL = memory.summaryModel from models.json).
  `
  CREATE TABLE IF NOT EXISTS summaries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    first_message_id INTEGER NOT NULL,
    through_message_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    est_tokens INTEGER NOT NULL,
    model_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS summaries_by_conversation ON summaries (conversation_id, id);
  CREATE TRIGGER IF NOT EXISTS delete_message_summaries AFTER DELETE ON messages
  BEGIN
    DELETE FROM summaries
    WHERE conversation_id = OLD.conversation_id AND OLD.id BETWEEN first_message_id AND through_message_id;
  END;
  ALTER TABLE conversation_settings ADD COLUMN summary_enabled INTEGER;
  ALTER TABLE conversation_settings ADD COLUMN summary_model_id TEXT;
  `,
  // 10: full-text index of message texts for S3.5 (hybrid retrieval: vectors + keywords).
  //    FTS5 with the trigram tokenizer: matches any 3-character substring, so inflected forms
  //    (ru/hy endings) are found by a word's stem. External content: the text is NOT copied, the
  //    index reads it from "messages" (derived data, rebuildable with the 'rebuild' command).
  //    Triggers keep it in step: a deleted message (!new in delete mode) leaves the index too.
  `
  CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    content, content='messages', content_rowid='id', tokenize='trigram'
  );
  INSERT INTO messages_fts(messages_fts) VALUES ('rebuild');
  CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages
  BEGIN
    INSERT INTO messages_fts(rowid, content) VALUES (NEW.id, NEW.content);
  END;
  CREATE TRIGGER IF NOT EXISTS messages_fts_delete AFTER DELETE ON messages
  BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', OLD.id, OLD.content);
  END;
  CREATE TRIGGER IF NOT EXISTS messages_fts_update AFTER UPDATE OF content ON messages
  BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', OLD.id, OLD.content);
    INSERT INTO messages_fts(rowid, content) VALUES (NEW.id, NEW.content);
  END;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

// path: a file path, or ':memory:' for an in-memory database (used in tests)
export function openDatabase(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);

  // Wait up to 5s instead of failing at once when the file is busy;
  // WAL mode lets reads and writes overlap
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');

  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v] ?? '');
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      // SQLite may already have rolled back by itself; never hide the original error
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore: no transaction was active
      }
      throw err;
    }
  }
  return db;
}
