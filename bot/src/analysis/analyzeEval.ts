// Command: npm run analyze:eval -- --results <file.jsonl> [--baseline last-n] [--out ./reports]
// Reads evaluation-harness results (one JSON object per line, format in evalAnalysis.ts and
// docs/evaluation.md) and writes recall, switch-loss and paired-comparison tables.
import { existsSync, readFileSync } from 'node:fs';
import { analyzeEval, parseEvalResults } from './evalAnalysis.js';
import { readOption, writeReport } from './writeReport.js';

function main(): void {
  const args = process.argv.slice(2);
  const resultsPath = readOption(args, 'results', '');
  const baseline = readOption(args, 'baseline', 'last-n');
  const outDir = readOption(args, 'out', './reports');
  if (!resultsPath || !existsSync(resultsPath)) {
    console.error('Usage: npm run analyze:eval -- --results <file.jsonl> [--baseline last-n] [--out ./reports]');
    process.exit(1);
  }

  const results = parseEvalResults(readFileSync(resultsPath, 'utf8'));
  const strategies = [...new Set(results.map((result) => result.strategy))];
  const folder = writeReport(
    outDir,
    'eval',
    'Evaluation report',
    `Source: ${resultsPath} (${results.length} answers; strategies: ${strategies.join(', ') || 'none'}; baseline: ${baseline}).`,
    analyzeEval(results, baseline),
  );
  console.log(`Report written to ${folder}`);
}

main();
