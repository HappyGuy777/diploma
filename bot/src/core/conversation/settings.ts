import type { DatabaseSync, StatementSync } from 'node:sqlite';

// Per-conversation choices made with commands (!model, !temperature, !deletemode, !strategy).
// null means "use the default from models.json".
// Delete mode decides what !new does: 'keep' archives the old messages, 'delete' removes them.
export type DeleteMode = 'keep' | 'delete';

export interface ConversationSettings {
  modelId: string | null;
  temperature: number | null;
  deleteMode: DeleteMode | null;
  strategyId: string | null; // memory strategy ('none', 'last-n', ...); null = default
}

export interface SettingsStore {
  get(conversationId: string): ConversationSettings;
  update(conversationId: string, changes: Partial<ConversationSettings>): ConversationSettings;
}

type Row = {
  model_id: string | null;
  temperature: number | null;
  delete_mode: DeleteMode | null;
  strategy_id: string | null;
};

export class SqliteSettingsStore implements SettingsStore {
  private select: StatementSync;
  private upsert: StatementSync;

  constructor(db: DatabaseSync) {
    this.select = db.prepare(
      'SELECT model_id, temperature, delete_mode, strategy_id FROM conversation_settings WHERE conversation_id = ?',
    );
    this.upsert = db.prepare(`
      INSERT INTO conversation_settings (conversation_id, model_id, temperature, delete_mode, strategy_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (conversation_id) DO UPDATE SET
        model_id = excluded.model_id,
        temperature = excluded.temperature,
        delete_mode = excluded.delete_mode,
        strategy_id = excluded.strategy_id,
        updated_at = excluded.updated_at
    `);
  }

  get(conversationId: string): ConversationSettings {
    const row = this.select.get(conversationId) as Row | undefined;
    return {
      modelId: row?.model_id ?? null,
      temperature: row?.temperature ?? null,
      deleteMode: row?.delete_mode ?? null,
      strategyId: row?.strategy_id ?? null,
    };
  }

  update(conversationId: string, changes: Partial<ConversationSettings>): ConversationSettings {
    const next = { ...this.get(conversationId), ...changes };
    this.upsert.run(
      conversationId,
      next.modelId,
      next.temperature,
      next.deleteMode,
      next.strategyId,
      new Date().toISOString(),
    );
    return next;
  }
}
