import type { UsageTotals } from './runs.js';

// Daily limits. Every value can be null (= no limit).
//   - Per model: protects the free-tier quota of a provider key (shared by all conversations).
//   - Per conversation: fairness and cost control (in DMs one conversation = one user).
// A "day" is the UTC calendar day (OpenRouter resets at 00:00 UTC; other providers may differ).
export interface ModelQuota {
  requestsPerDay: number | null;
  tokensPerDay: number | null;
}

export interface ConversationLimits {
  tokensPerDay: number | null;
  usdPerDay: number | null;
  warnAtFraction: number; // e.g. 0.8 = warn when 80% of a limit is used
}

export interface LimitCheckInput {
  modelId: string;
  modelQuota: ModelQuota;
  modelUsageToday: UsageTotals;
  conversationLimits: ConversationLimits;
  conversationUsageToday: UsageTotals;
}

export interface LimitCheckResult {
  allowed: boolean;
  blockedReason: string | null; // shown to the user when not allowed
  warnings: string[]; // shown after the reply when a limit is close
}

// One limit = how much is used and how much is allowed
interface Meter {
  label: string;
  used: number;
  limit: number | null;
  format: (value: number) => string;
}

const formatCount = (value: number) => String(Math.round(value));
const formatUsd = (value: number) => `$${value.toFixed(4)}`;

function meters(input: LimitCheckInput): Meter[] {
  const model = input.modelUsageToday;
  const conversation = input.conversationUsageToday;
  return [
    {
      label: `requests to \`${input.modelId}\` today`,
      used: model.requests,
      limit: input.modelQuota.requestsPerDay,
      format: formatCount,
    },
    {
      label: `tokens on \`${input.modelId}\` today`,
      used: model.inputTokens + model.outputTokens,
      limit: input.modelQuota.tokensPerDay,
      format: formatCount,
    },
    {
      label: 'tokens in this chat today',
      used: conversation.inputTokens + conversation.outputTokens,
      limit: input.conversationLimits.tokensPerDay,
      format: formatCount,
    },
    {
      label: 'spending in this chat today',
      used: conversation.costUsd,
      limit: input.conversationLimits.usdPerDay,
      format: formatUsd,
    },
  ];
}

// Decides before a model call whether it may run, and which limits are close.
// Pure function (no database), so it is easy to test.
export function checkLimits(input: LimitCheckInput): LimitCheckResult {
  const warnings: string[] = [];
  for (const meter of meters(input)) {
    if (meter.limit === null) continue;
    if (meter.used >= meter.limit) {
      return {
        allowed: false,
        blockedReason: `Daily limit reached: ${meter.label} ${meter.format(meter.used)} of ${meter.format(meter.limit)}. It resets at 00:00 UTC.`,
        warnings: [],
      };
    }
    if (meter.used >= meter.limit * input.conversationLimits.warnAtFraction) {
      warnings.push(`${meter.label}: ${meter.format(meter.used)} of ${meter.format(meter.limit)} used.`);
    }
  }
  return { allowed: true, blockedReason: null, warnings };
}

// Start of the current UTC day as an ISO string, used to query today's runs
export function startOfUtcDay(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}
