// Command: npm run check:docs
// Checks that every file the documentation points to really exists, so docs do not silently go
// out of date when files are moved or renamed. Looks at Markdown links "[text](path)" and at
// file paths written in backticks such as `docs/glossary.md` or `bot/src/index.ts`.
// A line that contains the word "planned" or "(proposed)" is skipped (it names future files).
// Also checks that the newest CHANGELOG entry names the bot version from bot/package.json,
// so every version bump is logged (and every logged change bumps the version).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', 'reports']);
const FILE_EXTENSIONS = 'md|ts|json|mermaid|yml|example';

function markdownFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIP_DIRS.has(name) ? [] : markdownFiles(path);
    return name.endsWith('.md') ? [path] : [];
  });
}

// Returns the referenced paths of one line (relative to the repo root or to the Markdown file)
export function referencesInLine(line: string): { path: string; relativeToFile: boolean }[] {
  if (/planned|\(proposed\)/i.test(line)) return [];
  const found: { path: string; relativeToFile: boolean }[] = [];
  for (const match of line.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
    const target = match[1] ?? '';
    if (!/^[a-z]+:/i.test(target)) found.push({ path: target, relativeToFile: true }); // skip http:, mailto:
  }
  const backtickPath = new RegExp(`\`((?:docs|bot|\\.github)/[\\w./-]+\\.(?:${FILE_EXTENSIONS})|(?:README|CHANGELOG)\\.md)\``, 'g');
  for (const match of line.matchAll(backtickPath)) found.push({ path: match[1] ?? '', relativeToFile: false });
  return found;
}

// The newest entry is the first "## " heading; it must contain "v<version>", e.g. "## 2026-12-12 - v1.1.0 - ..."
export function changelogVersionProblem(changelog: string, version: string): string | null {
  const newest = changelog.split('\n').find((line) => line.startsWith('## '));
  if (!newest) return 'CHANGELOG.md has no "## " entry';
  // Whole version only: v1.1.0 must not match v1.1.01 or v1.1.0-rc
  const pattern = new RegExp(`\\bv${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`);
  if (!pattern.test(newest)) {
    return `the newest CHANGELOG.md entry does not name the bot version v${version} (bot/package.json): "${newest}"`;
  }
  return null;
}

function main(): void {
  const problems: string[] = [];
  const version = (JSON.parse(readFileSync(join(REPO_ROOT, 'bot', 'package.json'), 'utf8')) as { version: string }).version;
  const versionProblem = changelogVersionProblem(readFileSync(join(REPO_ROOT, 'CHANGELOG.md'), 'utf8'), version);
  if (versionProblem) problems.push(versionProblem);
  for (const file of markdownFiles(REPO_ROOT)) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        for (const reference of referencesInLine(line)) {
          const base = reference.relativeToFile ? dirname(file) : REPO_ROOT;
          // Paths like `bot/...` written inside bot/ docs still mean the repository root
          if (!existsSync(join(base, reference.path)) && !existsSync(join(REPO_ROOT, reference.path))) {
            problems.push(`${relative(REPO_ROOT, file)}:${index + 1}: missing "${reference.path}"`);
          }
        }
      });
  }
  if (problems.length > 0) {
    console.error(`Documentation check found ${problems.length} problem(s):\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(`Documentation references OK; CHANGELOG names v${version}`);
}

// Only run when started as a command (not when a test imports referencesInLine)
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
