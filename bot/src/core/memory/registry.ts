import { LastNStrategy } from './lastN.js';
import { NoMemoryStrategy } from './none.js';
import { SummaryStrategy } from './summary.js';
import type { MemoryStrategy } from './types.js';
import { VectorStrategy, type VectorStrategyDeps } from './vector.js';

// Memory settings from models.json ("memory" block)
export interface MemoryConfig {
  defaultStrategy: string; // used by chats that did not choose one with !strategy
  recentWindow: number; // newest messages every strategy gets first (the recency window); at least 1
  topK: number; // S3: how many similar older messages are offered to the packer (after the window)
  sessionGapMinutes: number; // sessions (S5): a pause longer than this starts a new session
  sessionMaxTokens: number; // sessions (S5): size cap of one session (estimated tokens)
  summaryModel: string | null; // model that writes running summaries (S2); null = the default chat model
  summaryChunkTokens: number; // update the summary once this many tokens of older messages are not covered
  summaryMaxTokens: number; // target length of the summary
}

export const DEFAULT_MEMORY_CONFIG: MemoryConfig = {
  defaultStrategy: 'last-n',
  recentWindow: 4,
  topK: 8,
  sessionGapMinutes: 30,
  sessionMaxTokens: 2000,
  summaryModel: null,
  summaryChunkTokens: 2000,
  summaryMaxTokens: 600,
};

// Every strategy id that exists, in thesis order (S0, S1, S2, S3, later S4-S5).
// Some need services (S3 needs embeddings), so not all of them are available in every setup.
export const STRATEGY_IDS: readonly string[] = ['none', 'last-n', SummaryStrategy.ID, VectorStrategy.ID];

// Strategies that need embeddings; only available when the "embedding" block is enabled
export const EMBEDDING_STRATEGY_IDS: readonly string[] = [VectorStrategy.ID];
// The same, with their thesis labels, lowercase (for a helpful `!strategy S3` reply)
export const EMBEDDING_STRATEGY_NAMES: readonly string[] = [VectorStrategy.ID, VectorStrategy.LABEL.toLowerCase()];

// Services some strategies need (from index.ts or tests). Missing = that strategy is not offered.
export interface StrategyServices {
  vector?: Omit<VectorStrategyDeps, 'topK'>;
}

// The strategies available in this setup, in thesis order
export function createStrategies(config: MemoryConfig = DEFAULT_MEMORY_CONFIG, services: StrategyServices = {}): MemoryStrategy[] {
  const strategies: MemoryStrategy[] = [new NoMemoryStrategy(), new LastNStrategy(), new SummaryStrategy()];
  if (services.vector) strategies.push(new VectorStrategy({ ...services.vector, topK: config.topK }));
  return strategies;
}

// Finds a strategy by its id or its thesis label, ignoring case: "last-n", "S1" and "s1" all work
export function findStrategy(strategies: readonly MemoryStrategy[], name: string): MemoryStrategy | undefined {
  const wanted = name.trim().toLowerCase();
  return strategies.find((strategy) => strategy.id === wanted || strategy.label.toLowerCase() === wanted);
}
