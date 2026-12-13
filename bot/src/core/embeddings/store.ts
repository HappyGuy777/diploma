import type { DatabaseSync, StatementSync } from 'node:sqlite';

// A stored message that still needs a vector
export interface MessageToEmbed {
  id: number;
  content: string;
}

export interface EmbeddingStore {
  // Active (not archived) messages of a conversation that have no vector yet for this model, oldest first
  messagesWithoutEmbedding(conversationId: string, model: string, limit: number): MessageToEmbed[];
  // Saves a vector; ignored if the message was deleted meanwhile or already has one
  saveMessageEmbedding(messageId: number, model: string, vector: Float32Array): void;
  // Marks a message that is too long to embed, so it is not retried on every message
  markTooLong(messageId: number, model: string): void;
  // Conversations that have active messages without a vector for this model (for the backfill)
  conversationsWithoutEmbeddings(model: string): string[];
  // Vectors of the active messages of a conversation (skipped ones are left out)
  messageEmbeddings(conversationId: string, model: string): Map<number, Float32Array>;
}

// Vectors are stored as raw 32-bit floats (1024 dims = 4 KB per message)
function toBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}

function fromBlob(blob: Uint8Array, dims: number): Float32Array | null {
  if (blob.byteLength !== dims * 4) return null; // damaged row: ignore it instead of using wrong numbers
  // Copy into a fresh buffer: a Float32Array needs its start aligned to 4 bytes
  return new Float32Array(Uint8Array.from(blob).buffer);
}

export class SqliteEmbeddingStore implements EmbeddingStore {
  private missing: StatementSync;
  private insert: StatementSync;
  private selectForConversation: StatementSync;
  private selectConversations: StatementSync;

  constructor(
    db: DatabaseSync,
    private clock: () => Date = () => new Date(),
  ) {
    this.missing = db.prepare(`
      SELECT m.id, m.content FROM messages m
      WHERE m.conversation_id = ? AND m.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.item_kind = 'message' AND e.item_id = m.id AND e.model = ?)
      ORDER BY m.id ASC LIMIT ?`);
    // INSERT ... SELECT WHERE EXISTS: if the message was deleted while its vector was being computed
    // (indexing runs in the background), nothing is saved, so no orphan vector stays behind.
    this.insert = db.prepare(`
      INSERT OR IGNORE INTO embeddings (item_kind, item_id, model, dims, vector, created_at)
      SELECT 'message', ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?)`);
    this.selectForConversation = db.prepare(`
      SELECT e.item_id, e.dims, e.vector FROM embeddings e JOIN messages m ON m.id = e.item_id
      WHERE e.item_kind = 'message' AND e.model = ? AND e.dims > 0 AND m.conversation_id = ? AND m.archived_at IS NULL`);
    this.selectConversations = db.prepare(`
      SELECT DISTINCT m.conversation_id AS id FROM messages m
      WHERE m.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.item_kind = 'message' AND e.item_id = m.id AND e.model = ?)
      ORDER BY m.conversation_id`);
  }

  conversationsWithoutEmbeddings(model: string): string[] {
    return (this.selectConversations.all(model) as unknown as { id: string }[]).map((row) => row.id);
  }

  messagesWithoutEmbedding(conversationId: string, model: string, limit: number): MessageToEmbed[] {
    const rows = this.missing.all(conversationId, model, limit) as unknown as MessageToEmbed[];
    return rows.map((row) => ({ id: row.id, content: row.content })); // plain objects, not database rows
  }

  saveMessageEmbedding(messageId: number, model: string, vector: Float32Array): void {
    this.insert.run(messageId, model, vector.length, toBlob(vector), this.clock().toISOString(), messageId);
  }

  markTooLong(messageId: number, model: string): void {
    this.insert.run(messageId, model, 0, new Uint8Array(0), this.clock().toISOString(), messageId);
  }

  messageEmbeddings(conversationId: string, model: string): Map<number, Float32Array> {
    const rows = this.selectForConversation.all(model, conversationId) as unknown as { item_id: number; dims: number; vector: Uint8Array }[];
    const vectors = new Map<number, Float32Array>();
    for (const row of rows) {
      const vector = fromBlob(row.vector, row.dims);
      if (vector) vectors.set(row.item_id, vector);
    }
    return vectors;
  }
}
