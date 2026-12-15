import type { DatabaseSync, StatementSync } from 'node:sqlite';

// Why a session was closed:
//   gap  - no message for longer than the inactivity gap
//   size - the session reached the size cap (estimated tokens)
//   new  - the conversation was restarted with !new (its messages were archived)
export type CloseReason = 'gap' | 'size' | 'new';

// A session: a run of consecutive messages of one conversation (S5 uses closed sessions as nodes).
// The text is not stored: it is the messages of THIS conversation with ids first_message_id..last_message_id
// (ids are shared by all conversations, so the range may skip ids of other chats: always filter by conversation).
//
// closedAt = the moment the session could not grow any more:
//   gap  → its last message time + the gap;  size → its last message time;  new → when its messages were archived
export interface Session {
  id: number;
  conversationId: string;
  firstMessageId: number;
  lastMessageId: number;
  messageCount: number;
  estTokens: number; // our token estimate of the messages' text
  startedAt: string; // time of the first message (ISO 8601)
  endedAt: string; // time of the last message
  closedAt: string | null; // null = open (the next message may still join it)
  closeReason: CloseReason | null;
}

// What the builder needs to know about a message
export interface SessionMessage {
  id: number;
  content: string;
  createdAt: string;
  archivedAt: string | null; // set by !new; messages archived together share the same time
}

export interface SessionStore {
  // The open session of a conversation, if any
  openSession(conversationId: string): Session | null;
  // When the open session's last message was archived (!new), or null if it is still active
  archivedAt(messageId: number): string | null;
  // Messages after the last message that is already in a session, oldest first. Archived ones too:
  // so nothing is skipped when !new archives messages that were not grouped yet, and sessions can be
  // rebuilt from scratch (delete the rows, build again).
  messagesToAdd(conversationId: string): SessionMessage[];
  create(conversationId: string, message: SessionMessage, tokens: number): Session;
  extend(session: Session, message: SessionMessage, tokens: number): Session;
  close(session: Session, closedAt: string, reason: CloseReason): Session;
  // All sessions of a conversation, oldest first (also those of archived messages)
  list(conversationId: string): Session[];
  // Conversations with messages that are not in a session yet (for the backfill)
  conversationsToBuild(): string[];
  // Conversations with an open session (to close idle ones at start)
  conversationsWithOpenSession(): string[];
  transaction<T>(work: () => T): T;
}

interface SessionRow {
  id: number;
  conversation_id: string;
  first_message_id: number;
  last_message_id: number;
  message_count: number;
  est_tokens: number;
  started_at: string;
  ended_at: string;
  closed_at: string | null;
  close_reason: CloseReason | null;
}

function rowToSession(row: SessionRow): Session {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    firstMessageId: row.first_message_id,
    lastMessageId: row.last_message_id,
    messageCount: row.message_count,
    estTokens: row.est_tokens,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    closedAt: row.closed_at,
    closeReason: row.close_reason,
  };
}

const COLUMNS =
  'id, conversation_id, first_message_id, last_message_id, message_count, est_tokens, started_at, ended_at, closed_at, close_reason';

export class SqliteSessionStore implements SessionStore {
  private selectOpen: StatementSync;
  private selectArchivedAt: StatementSync;
  private selectToAdd: StatementSync;
  private insert: StatementSync;
  private update: StatementSync;
  private updateClose: StatementSync;
  private selectAll: StatementSync;
  private selectToBuild: StatementSync;
  private selectWithOpen: StatementSync;

  constructor(private db: DatabaseSync) {
    this.selectOpen = db.prepare(
      `SELECT ${COLUMNS} FROM sessions WHERE conversation_id = ? AND closed_at IS NULL ORDER BY id DESC LIMIT 1`,
    );
    this.selectArchivedAt = db.prepare('SELECT archived_at FROM messages WHERE id = ?');
    // "After the last message already in a session": sessions are runs in id order, so a message
    // is new if its id is above every session's last message (archived sessions included)
    this.selectToAdd = db.prepare(`
      SELECT m.id, m.content, m.created_at, m.archived_at FROM messages m
      WHERE m.conversation_id = ?
        AND m.id > COALESCE((SELECT MAX(s.last_message_id) FROM sessions s WHERE s.conversation_id = m.conversation_id), 0)
      ORDER BY m.id ASC`);
    this.insert = db.prepare(`
      INSERT INTO sessions (conversation_id, first_message_id, last_message_id, message_count, est_tokens, started_at, ended_at)
      VALUES (?, ?, ?, 1, ?, ?, ?)`);
    this.update = db.prepare(
      'UPDATE sessions SET last_message_id = ?, message_count = message_count + 1, est_tokens = est_tokens + ?, ended_at = ? WHERE id = ?',
    );
    this.updateClose = db.prepare('UPDATE sessions SET closed_at = ?, close_reason = ? WHERE id = ?');
    this.selectAll = db.prepare(`SELECT ${COLUMNS} FROM sessions WHERE conversation_id = ? ORDER BY id ASC`);
    this.selectToBuild = db.prepare(`
      SELECT DISTINCT m.conversation_id AS id FROM messages m
      WHERE m.id > COALESCE((SELECT MAX(s.last_message_id) FROM sessions s WHERE s.conversation_id = m.conversation_id), 0)
      ORDER BY m.conversation_id`);
    this.selectWithOpen = db.prepare('SELECT DISTINCT conversation_id AS id FROM sessions WHERE closed_at IS NULL ORDER BY conversation_id');
  }

  openSession(conversationId: string): Session | null {
    const row = this.selectOpen.get(conversationId) as unknown as SessionRow | undefined;
    return row ? rowToSession(row) : null;
  }

  archivedAt(messageId: number): string | null {
    const row = this.selectArchivedAt.get(messageId) as { archived_at: string | null } | undefined;
    return row?.archived_at ?? null;
  }

  messagesToAdd(conversationId: string): SessionMessage[] {
    const rows = this.selectToAdd.all(conversationId) as unknown as { id: number; content: string; created_at: string; archived_at: string | null }[];
    return rows.map((row) => ({ id: row.id, content: row.content, createdAt: row.created_at, archivedAt: row.archived_at }));
  }

  create(conversationId: string, message: SessionMessage, tokens: number): Session {
    const result = this.insert.run(conversationId, message.id, message.id, tokens, message.createdAt, message.createdAt);
    return {
      id: Number(result.lastInsertRowid),
      conversationId,
      firstMessageId: message.id,
      lastMessageId: message.id,
      messageCount: 1,
      estTokens: tokens,
      startedAt: message.createdAt,
      endedAt: message.createdAt,
      closedAt: null,
      closeReason: null,
    };
  }

  extend(session: Session, message: SessionMessage, tokens: number): Session {
    this.update.run(message.id, tokens, message.createdAt, session.id);
    return {
      ...session,
      lastMessageId: message.id,
      messageCount: session.messageCount + 1,
      estTokens: session.estTokens + tokens,
      endedAt: message.createdAt,
    };
  }

  close(session: Session, closedAt: string, reason: CloseReason): Session {
    this.updateClose.run(closedAt, reason, session.id);
    return { ...session, closedAt, closeReason: reason };
  }

  list(conversationId: string): Session[] {
    return (this.selectAll.all(conversationId) as unknown as SessionRow[]).map(rowToSession);
  }

  conversationsToBuild(): string[] {
    return (this.selectToBuild.all() as unknown as { id: string }[]).map((row) => row.id);
  }

  conversationsWithOpenSession(): string[] {
    return (this.selectWithOpen.all() as unknown as { id: string }[]).map((row) => row.id);
  }

  // One build is all or nothing: a failure halfway never leaves a session half-updated.
  // A savepoint (not BEGIN) also works when a caller already has a transaction open.
  transaction<T>(work: () => T): T {
    this.db.exec('SAVEPOINT session_build');
    try {
      const result = work();
      this.db.exec('RELEASE session_build');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK TO session_build');
        this.db.exec('RELEASE session_build');
      } catch {
        // ignore: the savepoint is already gone; never hide the original error
      }
      throw err;
    }
  }
}
