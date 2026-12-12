// Command: npm run analyze -- [--db ./data/app.db] [--out ./reports]
// Reads the live bot's database (read-only) and writes a report about models, token
// estimates, model switches and daily usage. Safe to run while the bot is running.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { analyzeRuns, type EventRecord, type RunRecord } from './runsAnalysis.js';
import { readOption, writeReport } from './writeReport.js';

type RunRow = {
  conversation_id: string;
  kind: string;
  model_id: string;
  strategy: string;
  temperature: number | null;
  est_input_tokens: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  latency_ms: number;
  status: string;
  prompt_non_ascii_share: number | null;
  dropped_messages: number | null;
  created_at: string;
};

type EventRow = { conversation_id: string; type: string; details: string; message_count: number; created_at: string };

function main(): void {
  const args = process.argv.slice(2);
  const databasePath = readOption(args, 'db', './data/app.db');
  const outDir = readOption(args, 'out', './reports');
  if (!existsSync(databasePath)) {
    console.error(`Database not found: ${databasePath} (run the bot first, or pass --db <path>)`);
    process.exit(1);
  }

  const db = new DatabaseSync(databasePath, { readOnly: true });
  const runs: RunRecord[] = (db.prepare('SELECT * FROM runs ORDER BY id').all() as unknown as RunRow[]).map((row) => ({
    conversationId: row.conversation_id,
    kind: row.kind,
    modelId: row.model_id,
    strategy: row.strategy,
    temperature: row.temperature,
    estInputTokens: row.est_input_tokens,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    costUsd: row.cost_usd,
    latencyMs: row.latency_ms,
    status: row.status,
    promptNonAsciiShare: row.prompt_non_ascii_share ?? null,
    droppedMessages: row.dropped_messages ?? null,
    createdAt: row.created_at,
  }));
  const events: EventRecord[] = (
    db.prepare('SELECT * FROM conversation_events ORDER BY id').all() as unknown as EventRow[]
  ).map((row) => ({
    conversationId: row.conversation_id,
    type: row.type,
    details: JSON.parse(row.details) as Record<string, unknown>,
    messageCount: row.message_count,
    createdAt: row.created_at,
  }));
  db.close();

  const folder = writeReport(
    outDir,
    'runs',
    'Live bot usage report',
    `Source: ${databasePath} (${runs.length} runs, ${events.length} events). Live-chat data describes behaviour and cost; fact recall comes from the evaluation harness.`,
    analyzeRuns(runs, events),
  );
  console.log(`Report written to ${folder}`);
}

main();
