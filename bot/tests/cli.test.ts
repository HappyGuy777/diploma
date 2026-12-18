// Runs the analysis commands as real processes, like `npm run analyze` would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/core/storage/sqlite.js';
import { SqliteRunStore } from '../src/core/usage/runs.js';
import { SqliteEventStore } from '../src/core/conversation/events.js';
import { BOT_DIR, runScript } from './helpers.js';

const ANALYZE_RUNS = join(BOT_DIR, 'src', 'analysis', 'analyzeRuns.ts');
const ANALYZE_EVAL = join(BOT_DIR, 'src', 'analysis', 'analyzeEval.ts');

test('npm run analyze writes a Markdown report and CSV files from the database', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'analyze-'));
  try {
    const db = openDatabase(join(dir, 'app.db'));
    const runs = new SqliteRunStore(db);
    for (const latencyMs of [800, 1200]) {
      runs.add({
        conversationId: 'c1', kind: 'answer', modelId: 'model-a', providerModel: 'p', strategy: 'last-n', temperature: 0.7,
        estInputTokens: 100, inputTokens: 130, outputTokens: 40, costUsd: 0, latencyMs, status: 'ok', error: null,
        promptChars: 400, promptNonAsciiShare: 0, contextMessages: 2, droppedMessages: 0,
      });
    }
    new SqliteEventStore(db).add({ conversationId: 'c1', type: 'model_switch', details: { from: 'model-a', to: 'model-b' }, messageCount: 2 });
    db.close();

    const { code, stdout, stderr } = await runScript(ANALYZE_RUNS, ['--db', join(dir, 'app.db'), '--out', join(dir, 'reports')], { cwd: dir });
    assert.equal(code, 0, stderr);
    assert.match(stdout, /Report written to/);
    const [folder] = readdirSync(join(dir, 'reports'));
    const files = readdirSync(join(dir, 'reports', folder!));
    assert.ok(files.includes('report.md'));
    assert.ok(files.includes('runs-by-model.csv'));
    assert.ok(files.includes('token-estimate-calibration.csv'));
    const report = readFileSync(join(dir, 'reports', folder!, 'report.md'), 'utf8');
    assert.match(report, /\| model-a \| last-n \| 2 \| 0 \| 1000 \|/);
    assert.match(report, /2 runs, 1 events/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('npm run analyze fails clearly when the database does not exist', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'analyze-'));
  try {
    const { code, stderr } = await runScript(ANALYZE_RUNS, ['--db', join(dir, 'missing.db')], { cwd: dir });
    assert.equal(code, 1);
    assert.match(stderr, /Database not found/);
    assert.equal(existsSync(join(dir, 'missing.db')), false); // must not create an empty database
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('npm run analyze:eval reads JSON Lines results and writes the research tables', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'analyze-eval-'));
  try {
    // Made-up lines that only test the file format and the command, not real results
    const line = (strategy: string, verdict: string, scenarioId: string) =>
      JSON.stringify({
        scenarioId, repetition: 1, strategy, switchCondition: 'switch', modelBefore: 'A', modelAfter: 'B', budgetTokens: 2000,
        factId: 'f1', factType: 'static', factPosition: 'early', verdict, promptTokens: 900, maintenanceTokens: 0, costUsd: 0, latencyMs: 700,
      });
    writeFileSync(join(dir, 'results.jsonl'), [line('last-n', 'wrong', 's1'), line('vegm', 'correct', 's1')].join('\n'));

    const { code, stderr } = await runScript(ANALYZE_EVAL, ['--results', join(dir, 'results.jsonl'), '--out', join(dir, 'reports')], { cwd: dir });
    assert.equal(code, 0, stderr);
    const [folder] = readdirSync(join(dir, 'reports'));
    const files = readdirSync(join(dir, 'reports', folder!));
    assert.deepEqual(files.sort(), ['paired-comparison-with-last-n.csv', 'recall-by-fact-position.csv', 'recall-by-strategy.csv', 'report.md', 'switch-loss.csv']);

    const bad = await runScript(ANALYZE_EVAL, ['--results', join(dir, 'nope.jsonl')], { cwd: dir });
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /Usage: npm run analyze:eval/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
