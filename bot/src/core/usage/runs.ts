import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { Usage } from '../providers/types.js';

// One model call with its measurements. "answer" = reply to the user;
// "index" = memory maintenance (embeddings, extraction), used from M4.
export interface NewRun {
  conversationId: string;
  kind: 'answer' | 'index';
  modelId: string; // our id from models.json
  providerModel: string; // the provider's model name
  strategy: string; // memory strategy, e.g. "last-n"
  temperature: number | null;
  estInputTokens: number; // our estimate before sending
  inputTokens: number | null; // reported by the provider (null if not reported)
  outputTokens: number | null;
  costUsd: number | null; // null when usage is unknown
  latencyMs: number;
  status: 'ok' | 'error';
  error: string | null;
  // Prompt details for research (token-estimate calibration, Armenian overhead, truncation).
  // Optional so that older callers and tests stay simple.
  promptChars?: number; // characters sent (all messages)
  promptNonAsciiShare?: number; // 0..1, share of non-ASCII characters (e.g. Armenian script)
  contextMessages?: number; // history messages included
  droppedMessages?: number; // history messages left out because of the budget
}

// Totals over a set of runs (one conversation, one model, or a time window)
export interface UsageTotals {
  requests: number; // all calls that reached a provider (ok + error)
  answers: number; // successful calls
  errors: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

// Kept for !settings (same numbers as UsageTotals without the request count)
export type UsageSummary = Omit<UsageTotals, 'requests'>;

export interface ModelRequestCount {
  modelId: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

// Totals of one kind of work in a conversation (e.g. kind "index", strategy "summary:update")
export interface StrategyTotals {
  kind: NewRun['kind'];
  strategy: string;
  totals: UsageTotals;
}

export interface RunStore {
  add(run: NewRun): number;
  summary(conversationId: string): UsageSummary;
  // `sinceIso` = only runs created at or after this time (ISO 8601). Omit for all time.
  conversationTotals(conversationId: string, sinceIso?: string): UsageTotals;
  modelTotals(modelId: string, sinceIso: string): UsageTotals;
  requestsByModel(sinceIso: string): ModelRequestCount[];
  // EVERY run of a conversation (answers and maintenance), grouped by kind and strategy (`!usage -a`)
  conversationBreakdown(conversationId: string, sinceIso?: string): StrategyTotals[];
}

// Prices are USD per million tokens, from models.json (0 for free tiers)
export function computeCost(
  usage: Usage | null,
  price: { inputPerMTok: number; outputPerMTok: number },
): number | null {
  if (!usage) return null;
  return (usage.inputTokens * price.inputPerMTok + usage.outputTokens * price.outputPerMTok) / 1_000_000;
}

// Share of non-ASCII characters in a text (0 for pure English, close to 1 for Armenian)
export function nonAsciiShare(text: string): number {
  let total = 0;
  let nonAscii = 0;
  for (const character of text) {
    total++;
    if (character.charCodeAt(0) >= 128) nonAscii++;
  }
  return total === 0 ? 0 : nonAscii / total;
}

type TotalsRow = {
  requests: number | null;
  answers: number | null;
  errors: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
};

const TOTALS_COLUMNS = `
  COUNT(*) AS requests,
  SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS answers,
  SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors,
  SUM(input_tokens) AS input_tokens,
  SUM(output_tokens) AS output_tokens,
  SUM(cost_usd) AS cost_usd`;

function rowToTotals(row: TotalsRow): UsageTotals {
  return {
    requests: row.requests ?? 0,
    answers: row.answers ?? 0,
    errors: row.errors ?? 0,
    inputTokens: row.input_tokens ?? 0,
    outputTokens: row.output_tokens ?? 0,
    costUsd: row.cost_usd ?? 0,
  };
}

// The earliest possible ISO time, used when "all time" is wanted
const BEGINNING_OF_TIME = '0000-01-01T00:00:00.000Z';

export class SqliteRunStore implements RunStore {
  private insert: StatementSync;
  private totalsByConversation: StatementSync;
  private totalsByModel: StatementSync;
  private countsByModel: StatementSync;
  private breakdownByConversation: StatementSync;

  constructor(
    db: DatabaseSync,
    private clock: () => Date = () => new Date(),
  ) {
    this.insert = db.prepare(`
      INSERT INTO runs (conversation_id, kind, model_id, provider_model, strategy, temperature,
        est_input_tokens, input_tokens, output_tokens, cost_usd, latency_ms, status, error,
        prompt_chars, prompt_non_ascii_share, context_messages, dropped_messages, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Per-chat limits and usage count ANSWERS only (kind = 'answer'): memory maintenance
    // (kind = 'index', e.g. embeddings, summaries) must never block a user or show up as replies;
    // it stays in the runs table for the research analysis (maintenance cost, H4).
    // Per-MODEL quotas count EVERY call to that model (answers and maintenance): the provider's
    // free-tier quota counts summary calls too (since v1.7.0, when summaries started using a chat model).
    this.totalsByConversation = db.prepare(
      `SELECT ${TOTALS_COLUMNS} FROM runs WHERE kind = 'answer' AND conversation_id = ? AND created_at >= ?`,
    );
    this.totalsByModel = db.prepare(
      `SELECT ${TOTALS_COLUMNS} FROM runs WHERE model_id = ? AND created_at >= ?`,
    );
    this.countsByModel = db.prepare(`
      SELECT model_id, COUNT(*) AS requests,
        COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens
      FROM runs WHERE created_at >= ? GROUP BY model_id ORDER BY model_id
    `);
    this.breakdownByConversation = db.prepare(`
      SELECT kind, strategy, ${TOTALS_COLUMNS}
      FROM runs WHERE conversation_id = ? AND created_at >= ? GROUP BY kind, strategy ORDER BY kind, strategy
    `);
  }

  add(run: NewRun): number {
    const result = this.insert.run(
      run.conversationId,
      run.kind,
      run.modelId,
      run.providerModel,
      run.strategy,
      run.temperature,
      run.estInputTokens,
      run.inputTokens,
      run.outputTokens,
      run.costUsd,
      Math.round(run.latencyMs),
      run.status,
      run.error,
      run.promptChars ?? null,
      run.promptNonAsciiShare ?? null,
      run.contextMessages ?? null,
      run.droppedMessages ?? null,
      this.clock().toISOString(),
    );
    return Number(result.lastInsertRowid);
  }

  summary(conversationId: string): UsageSummary {
    const { requests: _requests, ...summary } = this.conversationTotals(conversationId);
    return summary;
  }

  conversationTotals(conversationId: string, sinceIso: string = BEGINNING_OF_TIME): UsageTotals {
    return rowToTotals(this.totalsByConversation.get(conversationId, sinceIso) as TotalsRow);
  }

  modelTotals(modelId: string, sinceIso: string): UsageTotals {
    return rowToTotals(this.totalsByModel.get(modelId, sinceIso) as TotalsRow);
  }

  conversationBreakdown(conversationId: string, sinceIso: string = BEGINNING_OF_TIME): StrategyTotals[] {
    const rows = this.breakdownByConversation.all(conversationId, sinceIso) as unknown as (TotalsRow & { kind: NewRun['kind']; strategy: string })[];
    return rows.map((row) => ({ kind: row.kind, strategy: row.strategy, totals: rowToTotals(row) }));
  }

  requestsByModel(sinceIso: string): ModelRequestCount[] {
    const rows = this.countsByModel.all(sinceIso) as unknown as {
      model_id: string;
      requests: number;
      input_tokens: number;
      output_tokens: number;
    }[];
    return rows.map((row) => ({
      modelId: row.model_id,
      requests: row.requests,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
    }));
  }
}
