import { clusterBootstrapMeanInterval, groupBy, mean, wilsonInterval, type Interval } from './statistics.js';
import { round, type Table } from './table.js';

// Analysis of evaluation-harness results (M5). The harness will write one JSON line per
// quiz question; this file defines that format and turns the lines into the tables that
// answer the research question. Results must come from real runs: never type them by hand.

export type Verdict = 'correct' | 'stale' | 'wrong' | 'no_answer';

export interface EvalResult {
  scenarioId: string; // which scripted conversation
  repetition: number; // 1, 2, 3... (same scenario, different simulated phrasing)
  strategy: string; // 'none' | 'last-n' | 'summary' | 'vector' | 'hybrid' | 'egm' | 'vegm'
  switchCondition: 'none' | 'switch';
  modelBefore: string;
  modelAfter: string; // equals modelBefore when switchCondition = 'none'
  budgetTokens: number; // fixed memory budget for this run
  factId: string; // ledger fact asked about
  factType: string; // 'static' | 'updated' | 'preference' | 'decision' | ...
  factPosition: 'early' | 'middle' | 'late';
  verdict: Verdict; // judge decision (spot-checked by hand)
  promptTokens: number; // tokens sent to answer this question
  maintenanceTokens: number; // memory upkeep tokens attributed to this question (0 for last-n)
  costUsd: number;
  latencyMs: number;
}

const VERDICTS: readonly Verdict[] = ['correct', 'stale', 'wrong', 'no_answer'];

// Parses JSON Lines (one object per line) and checks every field, reporting the line number
export function parseEvalResults(text: string): EvalResult[] {
  const results: EvalResult[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === '') return;
    const where = `line ${index + 1}`;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(line) as Record<string, unknown>;
    } catch {
      throw new Error(`${where}: not valid JSON`);
    }
    const text = (key: string) => {
      if (typeof raw[key] !== 'string' || raw[key] === '') throw new Error(`${where}: "${key}" must be text`);
      return raw[key] as string;
    };
    const number = (key: string) => {
      if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key])) throw new Error(`${where}: "${key}" must be a number`);
      return raw[key] as number;
    };
    const switchCondition = text('switchCondition');
    if (switchCondition !== 'none' && switchCondition !== 'switch') {
      throw new Error(`${where}: "switchCondition" must be "none" or "switch"`);
    }
    const factPosition = text('factPosition');
    if (factPosition !== 'early' && factPosition !== 'middle' && factPosition !== 'late') {
      throw new Error(`${where}: "factPosition" must be early, middle or late`);
    }
    const verdict = text('verdict');
    if (!(VERDICTS as readonly string[]).includes(verdict)) {
      throw new Error(`${where}: "verdict" must be one of ${VERDICTS.join(', ')}`);
    }
    results.push({
      scenarioId: text('scenarioId'),
      repetition: number('repetition'),
      strategy: text('strategy'),
      switchCondition,
      modelBefore: text('modelBefore'),
      modelAfter: text('modelAfter'),
      budgetTokens: number('budgetTokens'),
      factId: text('factId'),
      factType: text('factType'),
      factPosition,
      verdict: verdict as Verdict,
      promptTokens: number('promptTokens'),
      maintenanceTokens: number('maintenanceTokens'),
      costUsd: number('costUsd'),
      latencyMs: number('latencyMs'),
    });
  });
  return results;
}

const share = (part: number, whole: number) => (whole === 0 ? null : part / whole);
const formatInterval = (interval: Interval | null) =>
  interval === null ? null : `${round(interval.low, 3)}-${round(interval.high, 3)}`;
const recallOf = (results: EvalResult[]) => share(results.filter((r) => r.verdict === 'correct').length, results.length);
const modelPairOf = (r: EvalResult) => `${r.modelBefore} -> ${r.modelAfter}`;

// 1. Main table: recall and cost per strategy, switch condition and budget
export function strategySummary(results: EvalResult[]): Table {
  const groups = groupBy(results, (r) => `${r.strategy}\u0000${r.switchCondition}\u0000${r.budgetTokens}\u0000${modelPairOf(r)}`);
  const rows = [...groups.values()].map((group) => {
    const first = group[0]!;
    const correct = group.filter((r) => r.verdict === 'correct').length;
    const updated = group.filter((r) => r.factType === 'updated');
    return [
      first.strategy,
      first.switchCondition,
      modelPairOf(first),
      first.budgetTokens,
      group.length,
      round(share(correct, group.length), 3),
      formatInterval(wilsonInterval(correct, group.length)),
      round(share(updated.filter((r) => r.verdict === 'correct').length, updated.length), 3),
      round(share(updated.filter((r) => r.verdict === 'stale').length, updated.length), 3),
      round(share(group.filter((r) => r.verdict === 'wrong').length, group.length), 3),
      round(mean(group.map((r) => r.promptTokens)), 0),
      round(mean(group.map((r) => r.maintenanceTokens)), 0),
      round(mean(group.map((r) => r.costUsd)), 6),
      round(mean(group.map((r) => r.latencyMs)), 0),
    ];
  });
  return {
    title: 'Recall by strategy',
    description:
      'Share of correct answers per strategy, switch condition, model pair and memory budget, with a 95% Wilson interval. Current-fact accuracy and stale rate use only facts that changed during the conversation. Tokens, cost and latency are averages per question.',
    columns: ['strategy', 'switch', 'models', 'budget', 'questions', 'recall', 'recall 95% CI', 'current-fact acc.', 'stale rate', 'wrong rate', 'avg prompt tokens', 'avg maintenance tokens', 'avg cost USD', 'avg latency ms'],
    rows,
  };
}

// 2. Switch loss: recall without a switch minus recall with a switch, same strategy and budget.
//    Positive = the switch itself lost information (H5 in docs/evaluation.md).
export function switchLoss(results: EvalResult[]): Table {
  const groups = groupBy(results, (r) => `${r.strategy}\u0000${r.budgetTokens}\u0000${r.modelBefore}`);
  const rows = [...groups.values()].map((group) => {
    const first = group[0]!;
    const noSwitch = group.filter((r) => r.switchCondition === 'none');
    const withSwitch = group.filter((r) => r.switchCondition === 'switch');
    const recallNoSwitch = recallOf(noSwitch);
    const recallWithSwitch = recallOf(withSwitch);
    const loss = recallNoSwitch !== null && recallWithSwitch !== null ? recallNoSwitch - recallWithSwitch : null;
    const switchTargets = [...new Set(withSwitch.map((r) => r.modelAfter))].join(', ') || '-';
    return [first.strategy, first.budgetTokens, first.modelBefore, switchTargets, noSwitch.length, withSwitch.length, round(recallNoSwitch, 3), round(recallWithSwitch, 3), round(loss, 3)];
  });
  return {
    title: 'Switch loss',
    description:
      'Recall without a model switch minus recall with a switch, for the same strategy, budget and starting model. This separates loss caused by the switch from loss caused by the budget (truncation).',
    columns: ['strategy', 'budget', 'starting model', 'switched to', 'questions no switch', 'questions switch', 'recall no switch', 'recall switch', 'switch loss'],
    rows,
  };
}

// 3. Recall by fact position (early facts are the first to fall out of a small budget)
export function recallByPosition(results: EvalResult[]): Table {
  const groups = groupBy(results, (r) => `${r.strategy}\u0000${r.budgetTokens}\u0000${r.factPosition}`);
  const rows = [...groups.values()].map((group) => {
    const first = group[0]!;
    const correct = group.filter((r) => r.verdict === 'correct').length;
    return [first.strategy, first.budgetTokens, first.factPosition, group.length, round(share(correct, group.length), 3), formatInterval(wilsonInterval(correct, group.length))];
  });
  return {
    title: 'Recall by fact position',
    description: 'Recall split by where the fact was planted in the conversation (both switch conditions together).',
    columns: ['strategy', 'budget', 'fact position', 'questions', 'recall', 'recall 95% CI'],
    rows,
  };
}

// 4. Paired comparison against a baseline: for every scenario run that both strategies did under
//    exactly the same conditions (scenario, repetition, switch, budget, models), take the recall
//    difference. The mean difference gets a cluster-bootstrap 95% interval that resamples whole
//    scenarios, because repetitions of one scenario are not independent.
export function pairedComparison(results: EvalResult[], baseline = 'last-n'): Table {
  const conditionKey = (r: EvalResult) => `${r.switchCondition}\u0000${r.budgetTokens}\u0000${modelPairOf(r)}`;
  const unitKey = (r: EvalResult) => `${r.scenarioId}\u0000${r.repetition}\u0000${conditionKey(r)}`;

  // recall per unit for one strategy, remembering the unit's scenario and condition
  const recallPerUnit = (strategy: string) => {
    const units = groupBy(results.filter((r) => r.strategy === strategy), unitKey);
    return new Map(
      [...units].map(([key, group]) => [key, { recall: recallOf(group) ?? 0, scenarioId: group[0]!.scenarioId, condition: group[0]! }]),
    );
  };
  const baselineUnits = recallPerUnit(baseline);
  const strategies = [...new Set(results.map((r) => r.strategy))].filter((s) => s !== baseline);

  const rows = strategies.flatMap((strategy) => {
    const pairs = [...recallPerUnit(strategy)]
      .filter(([key]) => baselineUnits.has(key))
      .map(([key, unit]) => ({ ...unit, difference: unit.recall - (baselineUnits.get(key)?.recall ?? 0) }));
    return [...groupBy(pairs, (pair) => conditionKey(pair.condition)).values()].map((conditionPairs) => {
      const first = conditionPairs[0]!.condition;
      const clusters = [...groupBy(conditionPairs, (pair) => pair.scenarioId).values()].map((cluster) =>
        cluster.map((pair) => pair.difference),
      );
      const interval = clusterBootstrapMeanInterval(clusters);
      return [
        strategy,
        baseline,
        first.switchCondition,
        modelPairOf(first),
        first.budgetTokens,
        conditionPairs.length,
        clusters.length,
        round(mean(conditionPairs.map((pair) => pair.difference)), 3),
        formatInterval(interval),
        interval === null ? null : interval.low > 0 ? 'better' : interval.high < 0 ? 'worse' : 'no clear difference',
      ];
    });
  });
  return {
    title: `Paired comparison with ${baseline}`,
    description: `Mean recall difference (strategy minus ${baseline}) over scenario runs done under identical conditions, with a cluster-bootstrap 95% interval (2000 resamples of whole scenarios, fixed seed). "Better"/"worse" only when the whole interval is above/below zero; few scenarios give wide intervals.`,
    columns: ['strategy', 'baseline', 'switch', 'models', 'budget', 'paired runs', 'scenarios', 'mean recall difference', '95% CI', 'reading'],
    rows,
  };
}

export function analyzeEval(results: EvalResult[], baseline = 'last-n'): Table[] {
  return [strategySummary(results), switchLoss(results), recallByPosition(results), pairedComparison(results, baseline)];
}
