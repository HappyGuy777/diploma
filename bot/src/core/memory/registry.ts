import { LastNStrategy } from './lastN.js';
import { NoMemoryStrategy } from './none.js';
import type { MemoryStrategy } from './types.js';

// Memory settings from models.json ("memory" block)
export interface MemoryConfig {
  defaultStrategy: string; // used by chats that did not choose one with !strategy
  recentWindow: number; // newest messages every strategy gets first (the recency window); at least 1
}

export const DEFAULT_MEMORY_CONFIG: MemoryConfig = { defaultStrategy: 'last-n', recentWindow: 4 };

// All strategies that exist, in thesis order (S0, S1, later S3-S5).
// S3-S5 will need an embedder, so this becomes a function of injected services then.
export function createStrategies(): MemoryStrategy[] {
  return [new NoMemoryStrategy(), new LastNStrategy()];
}

export const STRATEGY_IDS: readonly string[] = createStrategies().map((strategy) => strategy.id);

// Finds a strategy by its id or its thesis label, ignoring case: "last-n", "S1" and "s1" all work
export function findStrategy(strategies: readonly MemoryStrategy[], name: string): MemoryStrategy | undefined {
  const wanted = name.trim().toLowerCase();
  return strategies.find((strategy) => strategy.id === wanted || strategy.label.toLowerCase() === wanted);
}
