import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLimits, startOfUtcDay, type LimitCheckInput } from '../src/core/usage/limits.js';
import type { UsageTotals } from '../src/core/usage/runs.js';

function totals(overrides: Partial<UsageTotals> = {}): UsageTotals {
  return { requests: 0, answers: 0, errors: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, ...overrides };
}

function input(overrides: Partial<LimitCheckInput> = {}): LimitCheckInput {
  return {
    modelId: 'model-a',
    modelQuota: { requestsPerDay: null, tokensPerDay: null },
    modelUsageToday: totals(),
    conversationLimits: { tokensPerDay: null, usdPerDay: null, warnAtFraction: 0.8 },
    conversationUsageToday: totals(),
    ...overrides,
  };
}

test('no limits configured: always allowed, no warnings', () => {
  const result = checkLimits(input({ modelUsageToday: totals({ requests: 10_000 }) }));
  assert.deepEqual(result, { allowed: true, blockedReason: null, warnings: [] });
});

test('model request quota: warning at 80%, blocked at 100%', () => {
  const quota = { requestsPerDay: 50, tokensPerDay: null };
  assert.deepEqual(checkLimits(input({ modelQuota: quota, modelUsageToday: totals({ requests: 39 }) })).warnings, []);
  assert.match(checkLimits(input({ modelQuota: quota, modelUsageToday: totals({ requests: 40 }) })).warnings[0] ?? '', /40 of 50/);
  const blocked = checkLimits(input({ modelQuota: quota, modelUsageToday: totals({ requests: 50 }) }));
  assert.equal(blocked.allowed, false);
  assert.match(blocked.blockedReason ?? '', /requests to `model-a` today 50 of 50/);
});

test('model token quota counts input plus output tokens', () => {
  const result = checkLimits(input({
    modelQuota: { requestsPerDay: null, tokensPerDay: 1000 },
    modelUsageToday: totals({ inputTokens: 600, outputTokens: 400 }),
  }));
  assert.equal(result.allowed, false);
});

test('conversation money limit uses dollars with 4 decimals', () => {
  const result = checkLimits(input({
    conversationLimits: { tokensPerDay: null, usdPerDay: 0.5, warnAtFraction: 0.8 },
    conversationUsageToday: totals({ costUsd: 0.45 }),
  }));
  assert.equal(result.allowed, true);
  assert.match(result.warnings[0] ?? '', /\$0\.4500 of \$0\.5000/);
});

test('several warnings can appear together', () => {
  const result = checkLimits(input({
    modelQuota: { requestsPerDay: 10, tokensPerDay: null },
    modelUsageToday: totals({ requests: 9 }),
    conversationLimits: { tokensPerDay: 100, usdPerDay: null, warnAtFraction: 0.8 },
    conversationUsageToday: totals({ inputTokens: 90 }),
  }));
  assert.equal(result.warnings.length, 2);
});

test('start of the UTC day', () => {
  assert.equal(startOfUtcDay(new Date('2026-10-17T23:59:59Z')), '2026-10-17T00:00:00.000Z');
  // 02:00 in Yerevan (UTC+4) is still the previous UTC day
  assert.equal(startOfUtcDay(new Date('2026-10-18T02:00:00+04:00')), '2026-10-17T00:00:00.000Z');
});
