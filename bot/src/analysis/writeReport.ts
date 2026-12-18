import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { slug, toCsv, toMarkdown, type Table } from './table.js';

// Command-line options shared by the analysis scripts: "--name value" pairs
export function readOption(args: string[], name: string, fallback: string): string {
  const index = args.indexOf(`--${name}`);
  const value = index >= 0 ? args[index + 1] : undefined;
  return value && !value.startsWith('--') ? value : fallback;
}

// Writes one Markdown file with all tables (for reading) and one CSV per table (for Excel/plots)
// into <outDir>/<prefix>-<timestamp>/ and returns that folder.
export function writeReport(outDir: string, prefix: string, heading: string, sourceNote: string, tables: Table[]): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const folder = join(outDir, `${prefix}-${timestamp}`);
  mkdirSync(folder, { recursive: true });

  const markdown = [
    `# ${heading}`,
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
    sourceNote,
    '',
    ...tables.map((table) => `${toMarkdown(table)}\n`),
  ].join('\n');
  writeFileSync(join(folder, 'report.md'), markdown);
  for (const table of tables) writeFileSync(join(folder, `${slug(table.title)}.csv`), toCsv(table));
  return folder;
}
