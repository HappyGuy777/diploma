import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { openDatabase } from '../storage/sqlite.js';
import type { ConversationStore } from './store.js';
import type { Message, MessageAuthor, NewMessage, Role } from './types.js';

// Shape of a row as stored in the database
type Row = {
  id: number;
  conversation_id: string;
  role: Role;
  content: string;
  model_id: string | null;
  created_at: string;
  author_ref: string | null;
  author_name: string | null;
};

// Builds the optional author from the two columns; no ref means "author unknown"
function rowToAuthor(r: Row): MessageAuthor | undefined {
  if (r.author_ref === null) return undefined;
  return r.author_name === null ? { ref: r.author_ref } : { ref: r.author_ref, name: r.author_name };
}

function rowToMessage(r: Row): Message {
  const base = {
    id: r.id,
    conversationId: r.conversation_id,
    role: r.role,
    content: r.content,
    createdAt: r.created_at,
  };
  // modelId and author are optional: only include them when the row has them
  // (exactOptionalPropertyTypes: a property is either present with a value or absent)
  const author = rowToAuthor(r);
  return {
    ...base,
    ...(r.model_id === null ? {} : { modelId: r.model_id }),
    ...(author === undefined ? {} : { author }),
  };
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
      'INSERT INTO messages (conversation_id, role, content, model_id, created_at, author_ref, author_name) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    this.select = this.db.prepare(
      'SELECT id, conversation_id, role, content, model_id, created_at, author_ref, author_name FROM messages WHERE conversation_id = ? AND archived_at IS NULL ORDER BY id ASC',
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
    const createdAt = this.clock().toISOString(); // the same clock as archive(): replaceable in tests
    const result = this.insert.run(
      msg.conversationId,
      msg.role,
      msg.content,
      msg.modelId ?? null,
      createdAt,
      msg.author?.ref ?? null,
      msg.author?.name ?? null,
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
