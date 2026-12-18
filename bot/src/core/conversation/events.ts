import type { DatabaseSync, StatementSync } from 'node:sqlite';

// Things that happen in a conversation besides messages, recorded for research.
// The most important one is the model switch: the analysis scripts use it to compare
// answers before and after a switch. `messageCount` is how many messages the conversation
// had at that moment, so the switch point can be located in the history.
export type ConversationEventType = 'model_switch' | 'temperature_change' | 'conversation_reset' | 'strategy_change' | 'summary_change';

export interface NewConversationEvent {
  conversationId: string;
  type: ConversationEventType;
  details: Record<string, unknown>; // stored as JSON, e.g. { from: 'model-a', to: 'model-b' }
  messageCount: number;
}

export interface ConversationEvent extends NewConversationEvent {
  id: number;
  createdAt: string;
}

export interface EventStore {
  add(event: NewConversationEvent): ConversationEvent;
  list(conversationId: string): ConversationEvent[];
}

type Row = {
  id: number;
  conversation_id: string;
  type: ConversationEventType;
  details: string;
  message_count: number;
  created_at: string;
};

export class SqliteEventStore implements EventStore {
  private insert: StatementSync;
  private select: StatementSync;

  constructor(
    db: DatabaseSync,
    private clock: () => Date = () => new Date(),
  ) {
    this.insert = db.prepare(
      'INSERT INTO conversation_events (conversation_id, type, details, message_count, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    this.select = db.prepare(
      'SELECT id, conversation_id, type, details, message_count, created_at FROM conversation_events WHERE conversation_id = ? ORDER BY id ASC',
    );
  }

  add(event: NewConversationEvent): ConversationEvent {
    const createdAt = this.clock().toISOString();
    const result = this.insert.run(
      event.conversationId,
      event.type,
      JSON.stringify(event.details),
      event.messageCount,
      createdAt,
    );
    return { ...event, id: Number(result.lastInsertRowid), createdAt };
  }

  list(conversationId: string): ConversationEvent[] {
    const rows = this.select.all(conversationId) as unknown as Row[];
    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      type: row.type,
      details: JSON.parse(row.details) as Record<string, unknown>,
      messageCount: row.message_count,
      createdAt: row.created_at,
    }));
  }
}
