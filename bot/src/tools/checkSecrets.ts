// Command: npm run check:secrets
// Quick local scan for API keys and tokens that were accidentally written into project files.
// Run it before every commit; CI also runs the stronger "gitleaks" scanner on the whole history.
// The real .env file is skipped on purpose (it is meant to hold secrets and is ignored by git).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', 'reports']);
const SKIP_FILES = new Set(['.env', 'package-lock.json']);
const TEXT_FILE = /\.(ts|js|mjs|json|md|yml|yaml|txt|example|mermaid|env\.\w+)$|^\.env\.|^\.gitignore$/;

// Patterns of real secrets. Placeholders such as "<your Groq key>" or "test-key" do not match.
export const SECRET_PATTERNS: { name: string; pattern: RegExp }[] = [
  { name: 'Groq API key', pattern: /gsk_[A-Za-z0-9]{20,}/ },
  { name: 'OpenRouter API key', pattern: /sk-or-v1-[A-Za-z0-9]{20,}/ },
  { name: 'OpenAI-style API key', pattern: /sk-(?:proj-)?[A-Za-z0-9_-]{32,}/ },
  { name: 'Google API key', pattern: /AIza[0-9A-Za-z_-]{35}/ },
  { name: 'Anthropic API key', pattern: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'GitHub token', pattern: /gh[pousr]_[A-Za-z0-9]{30,}/ },
  { name: 'Private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  // A filled-in value after one of our secret variable names (outside .env)
  { name: 'Filled-in secret variable', pattern: /\b(?:MATTERMOST_BOT_TOKEN|[A-Z]+_API_KEY)=[A-Za-z0-9_\-]{16,}/ },
];

export function findSecrets(text: string): { line: number; name: string }[] {
  const findings: { line: number; name: string }[] = [];
  text.split('\n').forEach((line, index) => {
    // One finding per line is enough (an OpenRouter key also looks like an OpenAI-style key)
    const match = SECRET_PATTERNS.find(({ pattern }) => pattern.test(line));
    if (match) findings.push({ line: index + 1, name: match.name });
  });
  return findings;
}

function projectFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIP_DIRS.has(name) ? [] : projectFiles(path);
    return !SKIP_FILES.has(name) && TEXT_FILE.test(name) ? [path] : [];
  });
}

function main(): void {
  const problems = projectFiles(REPO_ROOT).flatMap((file) =>
    findSecrets(readFileSync(file, 'utf8')).map((finding) => `${relative(REPO_ROOT, file)}:${finding.line}: looks like a ${finding.name}`),
  );
  if (problems.length > 0) {
    console.error(`Possible secrets found (remove them, and revoke the key if it was ever committed):\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log('No secrets found in project files');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
