import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { openDatabase } from '../storage/sqlite.js';
import type { ConversationStore } from './store.js';
import type { Message, NewMessage, Role } from './types.js';

// Shape of a row as stored in the database
type Row = {
  id: number;
  conversation_id: string;
  role: Role;
  content: string;
  model_id: string | null;
  created_at: string;
};

function rowToMessage(r: Row): Message {
  const base = {
    id: r.id,
    conversationId: r.conversation_id,
    role: r.role,
    content: r.content,
    createdAt: r.created_at,
  };
  // modelId is optional: only include it when the row has one
  return r.model_id === null ? base : { ...base, modelId: r.model_id };
}

export class SqliteConversationStore implements ConversationStore {
  private db: DatabaseSync;
  private ownsDb: boolean;
  private insert: StatementSync;
  private select: StatementSync;
  private remove: StatementSync;
  private archiveActive: StatementSync;
  private countArchivedStatement: StatementSync;

  // Pass a path (the store opens its own database, as before)
  // or an already opened database shared with other stores.
  constructor(
    pathOrDb: string | DatabaseSync,
    private clock: () => Date = () => new Date(),
  ) {
    this.ownsDb = typeof pathOrDb === 'string';
    this.db = typeof pathOrDb === 'string' ? openDatabase(pathOrDb) : pathOrDb;

    this.insert = this.db.prepare(
      'INSERT INTO messages (conversation_id, role, content, model_id, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    this.select = this.db.prepare(
      'SELECT id, conversation_id, role, content, model_id, created_at FROM messages WHERE conversation_id = ? AND archived_at IS NULL ORDER BY id ASC',
    );
    // Only the active history: archived messages stay until someone removes them on purpose
    this.remove = this.db.prepare('DELETE FROM messages WHERE conversation_id = ? AND archived_at IS NULL');
    this.archiveActive = this.db.prepare(
      'UPDATE messages SET archived_at = ? WHERE conversation_id = ? AND archived_at IS NULL',
    );
    this.countArchivedStatement = this.db.prepare(
      'SELECT COUNT(*) AS archived FROM messages WHERE conversation_id = ? AND archived_at IS NOT NULL',
    );
  }

  addMessage(msg: NewMessage): Message {
    const createdAt = new Date().toISOString();
    const result = this.insert.run(
      msg.conversationId,
      msg.role,
      msg.content,
      msg.modelId ?? null,
      createdAt,
    );
    return { ...msg, id: Number(result.lastInsertRowid), createdAt };
  }

  getMessages(conversationId: string): Message[] {
    const rows = this.select.all(conversationId) as unknown as Row[];
    return rows.map(rowToMessage);
  }

  clear(conversationId: string): number {
    return Number(this.remove.run(conversationId).changes);
  }

  archive(conversationId: string): number {
    return Number(this.archiveActive.run(this.clock().toISOString(), conversationId).changes);
  }

  countArchived(conversationId: string): number {
    return (this.countArchivedStatement.get(conversationId) as { archived: number }).archived;
  }

  // Closes the database only if this store opened it
  close(): void {
    if (this.ownsDb) this.db.close();
  }
}
