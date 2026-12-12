import { groupBy, mean, median, percentile } from './statistics.js';
import { round, type Table } from './table.js';

// Analysis of the live bot's database: how models behave, how good the token estimate is,
// and what happens around model switches. Pure functions over plain records, so they are
// easy to test; reading the database is done in analyzeRuns.ts.

export interface RunRecord {
  conversationId: string;
  kind: string;
  modelId: string;
  strategy: string;
  temperature: number | null;
  estInputTokens: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  latencyMs: number;
  status: string;
  promptNonAsciiShare: number | null;
  droppedMessages: number | null;
  createdAt: string;
}

export interface EventRecord {
  conversationId: string;
  type: string;
  details: Record<string, unknown>;
  messageCount: number;
  createdAt: string;
}

const numbersOf = (values: (number | null)[]) => values.filter((value): value is number => value !== null);

// 1. One row per model and strategy: volume, errors, latency, tokens, cost
export function runsByModel(runs: RunRecord[]): Table {
  const groups = groupBy(runs, (run) => `${run.modelId}\u0000${run.strategy}`);
  const rows = [...groups.values()].map((group) => {
    const ok = group.filter((run) => run.status === 'ok');
    const latencies = ok.map((run) => run.latencyMs);
    const first = group[0]!;
    return [
      first.modelId,
      first.strategy,
      group.length,
      round((group.length - ok.length) / group.length, 3),
      round(median(latencies), 0),
      round(percentile(latencies, 95), 0),
      round(mean(numbersOf(ok.map((run) => run.inputTokens))), 0),
      round(mean(numbersOf(ok.map((run) => run.outputTokens))), 0),
      round(mean(numbersOf(ok.map((run) => run.droppedMessages))), 2),
      round(numbersOf(group.map((run) => run.costUsd)).reduce((sum, cost) => sum + cost, 0), 6),
    ];
  });
  return {
    title: 'Runs by model',
    description:
      'All recorded model calls grouped by model and memory strategy. Latency and tokens use successful calls only; "avg dropped" is how many history messages did not fit the budget.',
    columns: ['model', 'strategy', 'calls', 'error rate', 'median latency ms', 'p95 latency ms', 'avg input tokens', 'avg output tokens', 'avg dropped', 'total cost USD'],
    rows,
  };
}

// Groups prompts by script: mostly Latin, mixed, mostly non-Latin (e.g. Armenian)
export function scriptBucket(nonAsciiShare: number | null): string {
  if (nonAsciiShare === null) return 'unknown';
  if (nonAsciiShare < 0.2) return 'mostly latin (<20% non-ascii)';
  if (nonAsciiShare < 0.5) return 'mixed (20-50%)';
  return 'mostly non-latin (>=50%)';
}

// 2. Token-estimate calibration: our heuristic estimate vs the provider's real input tokens.
//    ratio > 1 means the real count is higher than estimated (we under-estimate).
//    The split by script is the raw material for the Armenian token-overhead study.
export function tokenCalibration(runs: RunRecord[]): Table {
  const measured = runs.filter((run) => run.status === 'ok' && run.inputTokens !== null && run.estInputTokens > 0);
  const groups = groupBy(measured, (run) => `${run.modelId}\u0000${scriptBucket(run.promptNonAsciiShare)}`);
  const rows = [...groups.values()].map((group) => {
    const ratios = group.map((run) => (run.inputTokens ?? 0) / run.estInputTokens);
    const absoluteErrors = group.map((run) => Math.abs((run.inputTokens ?? 0) - run.estInputTokens) / (run.inputTokens || 1));
    const first = group[0]!;
    return [
      first.modelId,
      scriptBucket(first.promptNonAsciiShare),
      group.length,
      round(mean(ratios), 3),
      round(median(ratios), 3),
      round(mean(absoluteErrors), 3),
    ];
  });
  return {
    title: 'Token estimate calibration',
    description:
      'Real input tokens (from the provider) divided by our estimate. Use the median ratio to correct the heuristic token counter per model and script. Mean absolute error is relative to the real count.',
    columns: ['model', 'prompt script', 'calls', 'mean ratio real/estimated', 'median ratio', 'mean abs. error'],
    rows,
  };
}

// 3. Model switches: for every switch, the calls just before and just after it in the same conversation
export function modelSwitches(runs: RunRecord[], events: EventRecord[], windowSize = 3): Table {
  const switches = events.filter((event) => event.type === 'model_switch');
  const runsByConversation = groupBy(runs, (run) => run.conversationId);
  const rows = switches.map((event) => {
    const conversationRuns = (runsByConversation.get(event.conversationId) ?? []).filter((run) => run.kind === 'answer');
    const before = conversationRuns.filter((run) => run.createdAt < event.createdAt).slice(-windowSize);
    const after = conversationRuns.filter((run) => run.createdAt >= event.createdAt).slice(0, windowSize);
    const avgLatency = (list: RunRecord[]) => round(mean(list.filter((r) => r.status === 'ok').map((r) => r.latencyMs)), 0);
    const avgInput = (list: RunRecord[]) => round(mean(numbersOf(list.map((r) => r.inputTokens))), 0);
    return [
      event.conversationId,
      event.createdAt,
      String(event.details['from'] ?? '-'),
      String(event.details['to'] ?? '-'),
      event.messageCount,
      before.length,
      after.length,
      avgLatency(before),
      avgLatency(after),
      avgInput(before),
      avgInput(after),
      after.filter((run) => run.status === 'error').length,
    ];
  });
  return {
    title: 'Model switches',
    description: `Every recorded model switch with up to ${windowSize} answers before and after it in the same conversation. Live-chat data shows behaviour only; fact recall is measured by the evaluation harness.`,
    columns: ['conversation', 'time', 'from', 'to', 'messages at switch', 'runs before', 'runs after', 'latency before ms', 'latency after ms', 'input tokens before', 'input tokens after', 'errors after'],
    rows,
  };
}

// 4. Daily overview: requests, tokens and cost per UTC day and model
export function dailyUsage(runs: RunRecord[]): Table {
  const groups = groupBy(runs, (run) => `${run.createdAt.slice(0, 10)}\u0000${run.modelId}`);
  const rows = [...groups.values()].map((group) => {
    const first = group[0]!;
    return [
      first.createdAt.slice(0, 10),
      first.modelId,
      group.length,
      group.filter((run) => run.status === 'error').length,
      numbersOf(group.map((run) => run.inputTokens)).reduce((sum, value) => sum + value, 0),
      numbersOf(group.map((run) => run.outputTokens)).reduce((sum, value) => sum + value, 0),
      round(numbersOf(group.map((run) => run.costUsd)).reduce((sum, value) => sum + value, 0), 6),
    ];
  });
  rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])));
  return {
    title: 'Daily usage',
    description: 'Requests, tokens and cost per UTC day and model (compare with free-tier quotas).',
    columns: ['day (UTC)', 'model', 'requests', 'errors', 'input tokens', 'output tokens', 'cost USD'],
    rows,
  };
}

export function analyzeRuns(runs: RunRecord[], events: EventRecord[]): Table[] {
  return [runsByModel(runs), tokenCalibration(runs), modelSwitches(runs, events), dailyUsage(runs)];
}
