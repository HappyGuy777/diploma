import type { ModelRegistry } from '../models/registry.js';
import type { ConversationLimits } from './limits.js';
import type { RunStore, StrategyTotals, UsageTotals } from './runs.js';

// Builds the texts for !tokens, !requests, !money, !usage and `!usage -a`.
// Only reads data; never changes anything.

export interface UsageReportInput {
  conversationId: string;
  runs: RunStore;
  models: ModelRegistry;
  limits: ConversationLimits;
  startOfToday: string; // ISO time of 00:00 UTC today
}

const formatNumber = (value: number) => Math.round(value).toLocaleString('en-US');
const formatUsd = (value: number) => `$${value.toFixed(4)}`;

// "1,234 of 200,000 (1%)" or just "1,234" when there is no limit
function withLimit(used: number, limit: number | null, format: (value: number) => string): string {
  if (limit === null) return `${format(used)} (no limit)`;
  const percent = limit > 0 ? Math.round((used / limit) * 100) : 0;
  return `${format(used)} of ${format(limit)} (${percent}%)`;
}

function totalTokens(totals: UsageTotals): number {
  return totals.inputTokens + totals.outputTokens;
}

export function tokensReport(input: UsageReportInput): string {
  const today = input.runs.conversationTotals(input.conversationId, input.startOfToday);
  const allTime = input.runs.conversationTotals(input.conversationId);
  return [
    '**Tokens in this chat**',
    `- Today: ${withLimit(totalTokens(today), input.limits.tokensPerDay, formatNumber)} ` +
      `(${formatNumber(today.inputTokens)} input + ${formatNumber(today.outputTokens)} output)`,
    `- All time: ${formatNumber(totalTokens(allTime))} ` +
      `(${formatNumber(allTime.inputTokens)} input + ${formatNumber(allTime.outputTokens)} output)`,
    '- Counted from the numbers the providers report; calls without reported usage count as 0.',
  ].join('\n');
}

export function moneyReport(input: UsageReportInput): string {
  const today = input.runs.conversationTotals(input.conversationId, input.startOfToday);
  const allTime = input.runs.conversationTotals(input.conversationId);
  return [
    '**Cost of this chat**',
    `- Today: ${withLimit(today.costUsd, input.limits.usdPerDay, formatUsd)}`,
    `- All time: ${formatUsd(allTime.costUsd)}`,
    '- Prices come from models.json (free tiers are $0).',
  ].join('\n');
}

// Requests are counted per model across all chats, because a provider's free quota
// belongs to the API key, not to one conversation.
export function requestsReport(input: UsageReportInput): string {
  const countsToday = new Map(input.runs.requestsByModel(input.startOfToday).map((row) => [row.modelId, row]));
  const lines = input.models.list().map(({ config }) => {
    const used = countsToday.get(config.id)?.requests ?? 0;
    const tokensUsed = (countsToday.get(config.id)?.inputTokens ?? 0) + (countsToday.get(config.id)?.outputTokens ?? 0);
    const tokenPart = config.tokensPerDay === null ? '' : `; tokens ${withLimit(tokensUsed, config.tokensPerDay, formatNumber)}`;
    return `- \`${config.id}\`: ${withLimit(used, config.requestsPerDay, formatNumber)}${tokenPart}`;
  });
  const conversationToday = input.runs.conversationTotals(input.conversationId, input.startOfToday);
  return [
    '**Requests today (all chats, resets 00:00 UTC)**',
    ...(lines.length > 0 ? lines : ['- no models available']),
    `- From this chat today: ${conversationToday.requests} (${conversationToday.errors} failed)`,
  ].join('\n');
}

export function usageReport(input: UsageReportInput): string {
  const allTime = input.runs.conversationTotals(input.conversationId);
  const upkeep = upkeepLine(input);
  return [
    tokensReport(input),
    '',
    moneyReport(input),
    '',
    requestsReport(input),
    '',
    `**This chat in total:** ${allTime.answers} replies, ${allTime.errors} errors.`,
    ...(upkeep ? [upkeep] : []),
  ].join('\n');
}

// ---------- what the tokens were spent on (`!usage -a`) ----------

// Every run belongs to one purpose. Answers are what the limits above count; the rest is memory
// upkeep (background work for the memory strategies), recorded as runs of kind "index".
export type UsagePurpose = 'answers' | 'summary' | 'embeddings' | 'question-search' | 'preview' | 'other';

const PURPOSES: { purpose: UsagePurpose; label: string }[] = [
  { purpose: 'answers', label: 'Answers' },
  { purpose: 'summary', label: 'Summary writing (S2)' },
  { purpose: 'embeddings', label: 'Message embeddings (S3, S3.5)' },
  { purpose: 'question-search', label: 'Question search (S3, S3.5)' },
  { purpose: 'preview', label: '`!memory` previews' },
  { purpose: 'other', label: 'Other upkeep' },
];

export function purposeOf(kind: StrategyTotals['kind'], strategy: string): UsagePurpose {
  if (kind === 'answer') return 'answers';
  if (strategy === 'summary:update') return 'summary';
  if (strategy === 'index:message-embeddings') return 'embeddings';
  if (strategy.startsWith('query:')) return 'question-search';
  if (strategy.startsWith('preview:')) return 'preview';
  return 'other'; // e.g. event extraction later (M4b): shown, never lost
}

const EMPTY: UsageTotals = { requests: 0, answers: 0, errors: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };

function addTotals(a: UsageTotals, b: UsageTotals): UsageTotals {
  return {
    requests: a.requests + b.requests,
    answers: a.answers + b.answers,
    errors: a.errors + b.errors,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    costUsd: a.costUsd + b.costUsd,
  };
}

function byPurpose(rows: StrategyTotals[]): Map<UsagePurpose, UsageTotals> {
  const result = new Map<UsagePurpose, UsageTotals>();
  for (const row of rows) {
    const purpose = purposeOf(row.kind, row.strategy);
    result.set(purpose, addTotals(result.get(purpose) ?? EMPTY, row.totals));
  }
  return result;
}

// One line for plain `!usage` (empty when the chat had no upkeep work)
export function upkeepLine(input: UsageReportInput): string {
  const totals = byPurpose(input.runs.conversationBreakdown(input.conversationId));
  const parts = PURPOSES.filter(({ purpose }) => purpose !== 'answers')
    .map(({ purpose, label }) => ({ label, tokens: totalTokens(totals.get(purpose) ?? EMPTY), calls: (totals.get(purpose) ?? EMPTY).requests }))
    .filter((part) => part.calls > 0);
  if (parts.length === 0) return '';
  const sum = parts.reduce((total, part) => total + part.tokens, 0);
  const shortLabel = (label: string) => label.replace(/ \(S[\d., S]+\)$/, '').toLowerCase(); // "(S2)", "(S3, S3.5)"
  return `**Memory upkeep in this chat (all time):** ${formatNumber(sum)} tokens (${parts.map((p) => `${shortLabel(p.label)} ${formatNumber(p.tokens)}`).join(' · ')}). Details: \`!usage -a\`.`;
}

export const USAGE_HELP_TEXT = [
  '**`!usage`** - usage and limits of this chat',
  '- `!usage` - tokens, cost and requests (limits count answers only) and one line about memory upkeep',
  '- `!usage -a` (`--all`) - what the tokens were spent on: answers, summary writing, embeddings, question search, `!memory` previews; today and all time',
  '- `!usage -h` (`--help`) - this help',
].join('\n');

export function usageBreakdownReport(input: UsageReportInput): string {
  const today = byPurpose(input.runs.conversationBreakdown(input.conversationId, input.startOfToday));
  const allTime = byPurpose(input.runs.conversationBreakdown(input.conversationId));
  const shown = PURPOSES.filter(({ purpose }) => (allTime.get(purpose) ?? EMPTY).requests > 0);
  if (shown.length === 0) return '**What this chat spent tokens on**\n- Nothing yet.';
  const cells = (totals: UsageTotals) => {
    const failed = totals.errors > 0 ? ` (${totals.errors} failed)` : '';
    return `${formatNumber(totals.requests)}${failed} | ${formatNumber(totalTokens(totals))} | ${formatUsd(totals.costUsd)}`;
  };
  const sum = (map: Map<UsagePurpose, UsageTotals>) => [...map.values()].reduce(addTotals, EMPTY);
  const upkeepTokens = totalTokens(sum(allTime)) - totalTokens(allTime.get('answers') ?? EMPTY);
  const share = totalTokens(sum(allTime)) > 0 ? Math.round((upkeepTokens / totalTokens(sum(allTime))) * 100) : 0;
  return [
    '**What this chat spent tokens on**',
    '',
    '| What | Today: calls | Today: tokens | Today: cost | All time: calls | All time: tokens | All time: cost |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...shown.map(({ purpose, label }) => `| ${label} | ${cells(today.get(purpose) ?? EMPTY)} | ${cells(allTime.get(purpose) ?? EMPTY)} |`),
    `| **Total** | ${cells(sum(today))} | ${cells(sum(allTime))} |`,
    '',
    `- Memory upkeep is ${share}% of all tokens of this chat (all time).`,
    '- Tokens as the providers report them (input + output); embeddings have input tokens only. Calls without reported usage count as 0.',
    '- Daily limits per chat count answers only; a model\'s daily quota (`!requests`) counts every call to it.',
  ].join('\n');
}
