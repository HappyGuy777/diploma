// Shared helpers for tests that start the real scripts as separate processes.
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const BOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const TSX_CLI = join(BOT_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');

// Runs a TypeScript file with tsx (same as `npm run ...`), in the given working directory.
// The working directory matters: dotenv reads `.env` from it, so tests use an empty temp folder
// and never pick up real API keys.
export function startScript(scriptPath: string, args: string[], options: { cwd: string; env?: Record<string, string> }): ChildProcess {
  return spawn(process.execPath, [TSX_CLI, scriptPath, ...args], {
    cwd: options.cwd,
    env: { PATH: process.env['PATH'] ?? '', ...options.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// Runs a script to the end and returns its exit code and output
export function runScript(
  scriptPath: string,
  args: string[],
  options: { cwd: string; env?: Record<string, string> },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = startScript(scriptPath, args, options);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => (stdout += chunk));
    child.stderr?.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

// Waits until `check` returns true, polling every 25 ms, or fails after `timeoutMs`
export async function waitFor(check: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
