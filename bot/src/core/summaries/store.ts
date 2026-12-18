import type { DatabaseSync, StatementSync } from 'node:sqlite';

// One version of a conversation's running summary. Every update adds a new version (migration 9),
// so the analysis can follow how the summary changed and whether facts got lost on the way.
export interface Summary {
  id: number;
  conversationId: string;
  firstMessageId: number; // covers this conversation's messages first..through
  throughMessageId: number;
  content: string;
  estTokens: number;
  modelId: string; // which model wrote this version
  createdAt: string;
}

export type NewSummary = Omit<Summary, 'id' | 'createdAt'>;

export interface SummaryStore {
  // The newest version that belongs to the current conversation: it starts at or after the first
  // active message (versions from before !new are kept for research but never used)
  latest(conversationId: string, firstActiveMessageId: number): Summary | null;
  // Saves a version only if its first and last covered messages are still active (not deleted or
  // archived by `!new` while the model was writing it); otherwise nothing is saved and null returned
  add(summary: NewSummary): Summary | null;
  count(conversationId: string, firstActiveMessageId: number): number; // versions of the current conversation
}

interface Row {
  id: number;
  conversation_id: string;
  first_message_id: number;
  through_message_id: number;
  content: string;
  est_tokens: number;
  model_id: string;
  created_at: string;
}

export class SqliteSummaryStore implements SummaryStore {
  private selectLatest: StatementSync;
  private insert: StatementSync;
  private selectCount: StatementSync;

  constructor(
    db: DatabaseSync,
    private clock: () => Date = () => new Date(),
  ) {
    this.selectLatest = db.prepare(`
      SELECT id, conversation_id, first_message_id, through_message_id, content, est_tokens, model_id, created_at
      FROM summaries WHERE conversation_id = ? AND first_message_id >= ? ORDER BY id DESC LIMIT 1`);
    this.insert = db.prepare(`
      INSERT INTO summaries (conversation_id, first_message_id, through_message_id, content, est_tokens, model_id, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM messages WHERE id = ? AND conversation_id = ? AND archived_at IS NULL)
        AND EXISTS (SELECT 1 FROM messages WHERE id = ? AND conversation_id = ? AND archived_at IS NULL)`);
    this.selectCount = db.prepare('SELECT COUNT(*) AS n FROM summaries WHERE conversation_id = ? AND first_message_id >= ?');
  }

  latest(conversationId: string, firstActiveMessageId: number): Summary | null {
    const row = this.selectLatest.get(conversationId, firstActiveMessageId) as unknown as Row | undefined;
    if (!row) return null;
    return {
      id: row.id,
      conversationId: row.conversation_id,
      firstMessageId: row.first_message_id,
      throughMessageId: row.through_message_id,
      content: row.content,
      estTokens: row.est_tokens,
      modelId: row.model_id,
      createdAt: row.created_at,
    };
  }

  add(summary: NewSummary): Summary | null {
    const createdAt = this.clock().toISOString();
    const result = this.insert.run(
      summary.conversationId,
      summary.firstMessageId,
      summary.throughMessageId,
      summary.content,
      summary.estTokens,
      summary.modelId,
      createdAt,
      summary.firstMessageId,
      summary.conversationId,
      summary.throughMessageId,
      summary.conversationId,
    );
    if (Number(result.changes) === 0) return null;
    return { ...summary, id: Number(result.lastInsertRowid), createdAt };
  }

  count(conversationId: string, firstActiveMessageId: number): number {
    return (this.selectCount.get(conversationId, firstActiveMessageId) as { n: number }).n;
  }
}
