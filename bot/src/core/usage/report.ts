import type { ModelRegistry } from '../models/registry.js';
import type { ConversationLimits } from './limits.js';
import type { RunStore, UsageTotals } from './runs.js';

// Builds the texts for !tokens, !requests, !money and !usage.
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
  return [
    tokensReport(input),
    '',
    moneyReport(input),
    '',
    requestsReport(input),
    '',
    `**This chat in total:** ${allTime.answers} replies, ${allTime.errors} errors.`,
  ].join('\n');
}
