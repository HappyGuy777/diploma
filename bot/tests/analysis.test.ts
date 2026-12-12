// Tests for the research analysis code. All data here is made up inside the tests to check the
// formulas; it is NOT experimental data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bootstrapMeanInterval, clusterBootstrapMeanInterval, groupBy, mean, median, percentile, seededRandom,
  standardDeviation, wilsonInterval,
} from '../src/analysis/statistics.js';
import { round, slug, toCsv, toMarkdown, type Table } from '../src/analysis/table.js';
import { dailyUsage, modelSwitches, runsByModel, scriptBucket, tokenCalibration, type RunRecord } from '../src/analysis/runsAnalysis.js';
import {
  pairedComparison, parseEvalResults, recallByPosition, strategySummary, switchLoss, type EvalResult,
} from '../src/analysis/evalAnalysis.js';

const close = (actual: number | null, expected: number, tolerance = 1e-3) =>
  assert.ok(actual !== null && Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

// ---------- statistics ----------

test('mean, median, percentile, standard deviation', () => {
  assert.equal(mean([]), null);
  assert.equal(mean([1, 2, 3, 4]), 2.5);
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(percentile([1, 2, 3, 4, 5], 0), 1);
  assert.equal(percentile([1, 2, 3, 4, 5], 100), 5);
  assert.equal(percentile([10, 20], 95), 19.5);
  close(standardDeviation([2, 4, 4, 4, 5, 5, 7, 9]), 2.138);
  assert.equal(standardDeviation([1]), null);
});

test('Wilson interval matches known values', () => {
  const zeroOfTen = wilsonInterval(0, 10)!;
  close(zeroOfTen.low, 0);
  close(zeroOfTen.high, 0.2775);
  const half = wilsonInterval(50, 100)!;
  close(half.low, 0.4038);
  close(half.high, 0.5962);
  assert.equal(wilsonInterval(0, 0), null);
});

test('seeded random numbers repeat and stay in [0, 1)', () => {
  const a = seededRandom(7);
  const b = seededRandom(7);
  const values = Array.from({ length: 1000 }, () => a());
  assert.deepEqual(values.slice(0, 5), Array.from({ length: 5 }, () => b()));
  assert.ok(values.every((v) => v >= 0 && v < 1));
});

test('bootstrap intervals contain the mean, are repeatable, and clusters widen them', () => {
  const values = [0, 0, 1, 1, 1, 0, 1, 1, 0, 1];
  const interval = bootstrapMeanInterval(values)!;
  assert.ok(interval.low <= 0.6 && interval.high >= 0.6);
  assert.deepEqual(bootstrapMeanInterval(values), interval); // fixed seed

  // Same 10 values as 2 clusters of 5 identical values: much less independent information
  const clustered = clusterBootstrapMeanInterval([[0, 0, 0, 0, 0], [1, 1, 1, 1, 1]])!;
  const independent = bootstrapMeanInterval([0, 0, 0, 0, 0, 1, 1, 1, 1, 1])!;
  assert.ok(clustered.high - clustered.low > independent.high - independent.low);
  assert.equal(clusterBootstrapMeanInterval([]), null);
});

test('groupBy keeps first-seen order', () => {
  const groups = groupBy(['b1', 'a1', 'b2'], (s) => s[0]!);
  assert.deepEqual([...groups.keys()], ['b', 'a']);
  assert.deepEqual(groups.get('b'), ['b1', 'b2']);
});

// ---------- tables ----------

test('Markdown and CSV output escape special characters', () => {
  const table: Table = {
    title: 'Runs by model',
    description: 'd',
    columns: ['name', 'value'],
    rows: [['a|b', null], ['line\nbreak', 'say "hi", ok'], ['cr\rhere', 1.5]],
  };
  const markdown = toMarkdown(table);
  assert.match(markdown, /\| a\\\|b \| - \|/);
  assert.match(markdown, /\| line break \|/);
  const csv = toCsv(table);
  assert.match(csv, /^name,value\n/);
  assert.match(csv, /"say ""hi"", ok"/);
  assert.match(csv, /"cr\rhere"/);
  assert.match(csv, /a\|b,\n/); // null -> empty cell
  assert.equal(slug('Paired comparison with last-n'), 'paired-comparison-with-last-n');
  assert.equal(round(1.23456, 2), 1.23);
  assert.equal(round(Number.NaN), null);
  assert.match(toMarkdown({ ...table, rows: [] }), /_No data\._/);
});

// ---------- live-bot runs ----------

function run(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    conversationId: 'c1', kind: 'answer', modelId: 'model-a', strategy: 'last-n', temperature: 0.7,
    estInputTokens: 100, inputTokens: 120, outputTokens: 50, costUsd: 0, latencyMs: 1000, status: 'ok',
    promptNonAsciiShare: 0, droppedMessages: 0, createdAt: '2026-10-17T10:00:00.000Z', ...overrides,
  };
}

test('runs by model: counts, error rate, latency and tokens per model', () => {
  const table = runsByModel([
    run({ latencyMs: 1000 }), run({ latencyMs: 3000 }), run({ status: 'error', inputTokens: null, outputTokens: null }),
    run({ modelId: 'model-b' }),
  ]);
  const rowA = table.rows.find((row) => row[0] === 'model-a')!;
  assert.equal(rowA[2], 3); // calls
  assert.equal(rowA[3], 0.333); // error rate
  assert.equal(rowA[4], 2000); // median latency of successful calls
  assert.equal(rowA[6], 120); // avg input tokens
  assert.equal(table.rows.length, 2);
});

test('token calibration splits by script and computes real/estimated ratios', () => {
  assert.equal(scriptBucket(0.1), 'mostly latin (<20% non-ascii)');
  assert.equal(scriptBucket(0.9), 'mostly non-latin (>=50%)');
  assert.equal(scriptBucket(null), 'unknown');
  const table = tokenCalibration([
    run({ estInputTokens: 100, inputTokens: 120, promptNonAsciiShare: 0 }),
    run({ estInputTokens: 100, inputTokens: 140, promptNonAsciiShare: 0.1 }),
    run({ estInputTokens: 100, inputTokens: 250, promptNonAsciiShare: 0.9 }),
    run({ inputTokens: null }), // no usage reported -> ignored
  ]);
  const latin = table.rows.find((row) => String(row[1]).startsWith('mostly latin'))!;
  assert.equal(latin[2], 2);
  assert.equal(latin[3], 1.3);
  const armenian = table.rows.find((row) => String(row[1]).startsWith('mostly non-latin'))!;
  assert.equal(armenian[3], 2.5);
});

test('model switches compare the answers just before and after a switch', () => {
  const runs = [
    run({ createdAt: '2026-10-17T10:00:00.000Z', latencyMs: 1000 }),
    run({ createdAt: '2026-10-17T10:01:00.000Z', latencyMs: 2000 }),
    run({ createdAt: '2026-10-17T10:03:00.000Z', modelId: 'model-b', latencyMs: 500 }),
    run({ createdAt: '2026-10-17T10:04:00.000Z', modelId: 'model-b', status: 'error' }),
    run({ conversationId: 'other', createdAt: '2026-10-17T10:05:00.000Z' }),
  ];
  const events = [{ conversationId: 'c1', type: 'model_switch', details: { from: 'model-a', to: 'model-b' }, messageCount: 4, createdAt: '2026-10-17T10:02:00.000Z' }];
  const row = modelSwitches(runs, events).rows[0]!;
  assert.deepEqual(row.slice(2, 9), ['model-a', 'model-b', 4, 2, 2, 1500, 500]);
  assert.equal(row[11], 1); // one error after the switch
});

test('daily usage groups by UTC day and model', () => {
  const table = dailyUsage([
    run({ createdAt: '2026-10-17T23:59:00.000Z' }), run({ createdAt: '2026-10-18T00:01:00.000Z' }), run({ createdAt: '2026-10-18T05:00:00.000Z', costUsd: 0.5 }),
  ]);
  assert.deepEqual(table.rows.map((row) => [row[0], row[2]]), [['2026-10-17', 1], ['2026-10-18', 2]]);
  assert.equal(table.rows[1]![6], 0.5);
});

// ---------- evaluation results ----------

function result(overrides: Partial<EvalResult> = {}): EvalResult {
  return {
    scenarioId: 's1', repetition: 1, strategy: 'last-n', switchCondition: 'none', modelBefore: 'A', modelAfter: 'A',
    budgetTokens: 2000, factId: 'f1', factType: 'static', factPosition: 'early', verdict: 'correct',
    promptTokens: 1000, maintenanceTokens: 0, costUsd: 0, latencyMs: 800, ...overrides,
  };
}

test('parseEvalResults reads JSON Lines and reports the line of a mistake', () => {
  const good = JSON.stringify(result());
  assert.equal(parseEvalResults(`${good}\n\n${good}\r\n`).length, 2);
  assert.throws(() => parseEvalResults(`${good}\n{oops`), /line 2: not valid JSON/);
  assert.throws(() => parseEvalResults(JSON.stringify({ ...result(), verdict: 'maybe' })), /line 1: "verdict"/);
  assert.throws(() => parseEvalResults(JSON.stringify({ ...result(), budgetTokens: '2k' })), /"budgetTokens" must be a number/);
  assert.throws(() => parseEvalResults(JSON.stringify({ ...result(), switchCondition: 'yes' })), /switchCondition/);
});

test('strategy summary: recall, current-fact accuracy and stale rate', () => {
  const table = strategySummary([
    result({ verdict: 'correct' }),
    result({ verdict: 'wrong' }),
    result({ factType: 'updated', verdict: 'stale' }),
    result({ factType: 'updated', verdict: 'correct' }),
  ]);
  const row = table.rows[0]!;
  assert.deepEqual(row.slice(0, 5), ['last-n', 'none', 'A -> A', 2000, 4]);
  assert.equal(row[5], 0.5); // recall 2/4
  assert.equal(row[7], 0.5); // current-fact accuracy 1/2
  assert.equal(row[8], 0.5); // stale rate 1/2
  assert.equal(row[9], 0.25); // wrong rate
});

test('switch loss = recall without switch minus recall with switch', () => {
  const table = switchLoss([
    result({ verdict: 'correct' }), result({ verdict: 'correct' }),
    result({ switchCondition: 'switch', modelAfter: 'B', verdict: 'correct' }),
    result({ switchCondition: 'switch', modelAfter: 'B', verdict: 'wrong' }),
  ]);
  assert.deepEqual(table.rows[0], ['last-n', 2000, 'A', 'B', 2, 2, 1, 0.5, 0.5]);
});

test('recall by position separates early and late facts', () => {
  const table = recallByPosition([result({ factPosition: 'early', verdict: 'wrong' }), result({ factPosition: 'late' })]);
  assert.deepEqual(table.rows.map((row) => [row[2], row[4]]), [['early', 0], ['late', 1]]);
});

test('paired comparison only pairs identical conditions and resamples whole scenarios', () => {
  const results: EvalResult[] = [];
  for (const scenarioId of ['s1', 's2', 's3', 's4']) {
    for (const repetition of [1, 2]) {
      results.push(result({ scenarioId, repetition, strategy: 'last-n', verdict: 'wrong' }));
      results.push(result({ scenarioId, repetition, strategy: 'vegm', verdict: 'correct' }));
    }
  }
  // A baseline run on a different model must not be paired with the strategy's runs
  results.push(result({ scenarioId: 's1', strategy: 'last-n', modelBefore: 'B', modelAfter: 'B', verdict: 'correct' }));

  const table = pairedComparison(results, 'last-n');
  assert.equal(table.rows.length, 1);
  const row = table.rows[0]!;
  assert.deepEqual(row.slice(0, 7), ['vegm', 'last-n', 'none', 'A -> A', 2000, 8, 4]);
  assert.equal(row[7], 1); // every pair: 1 - 0
  assert.equal(row[9], 'better');
});

test('paired comparison says "no clear difference" when results disagree', () => {
  const results: EvalResult[] = [];
  ['s1', 's2', 's3', 's4'].forEach((scenarioId, index) => {
    results.push(result({ scenarioId, strategy: 'last-n', verdict: index % 2 === 0 ? 'correct' : 'wrong' }));
    results.push(result({ scenarioId, strategy: 'egm', verdict: index % 2 === 0 ? 'wrong' : 'correct' }));
  });
  assert.equal(pairedComparison(results).rows[0]![9], 'no clear difference');
});
