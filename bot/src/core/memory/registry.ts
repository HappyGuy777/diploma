import { HybridStrategy } from './hybrid.js';
import { LastNStrategy } from './lastN.js';
import type { LexicalIndex } from './lexical.js';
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
  hybridRrfK: number; // S3.5: reciprocal rank fusion constant (small keeps the union of both rankings)
  hybridMaxHits: number; // S3.5: fused hits offered to the packer (each with its neighbours)
  hybridNeighbours: number; // S3.5: neighbours on each side of a hit (0 = none)
  hybridBotWeight: number; // S3.5: weight of the bot's own messages in the fused score, 0..1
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
  hybridRrfK: 2,
  hybridMaxHits: 20,
  hybridNeighbours: 2,
  hybridBotWeight: 0.5,
};

// Every strategy id that exists, in thesis order (S0, S1, S2, S3, S3.5, later S4-S5).
// Some need services (S3 and S3.5 need embeddings), so not all of them are available in every setup.
export const STRATEGY_IDS: readonly string[] = ['none', 'last-n', SummaryStrategy.ID, VectorStrategy.ID, HybridStrategy.ID];

// Strategies that need embeddings; only available when the "embedding" block is enabled
export const EMBEDDING_STRATEGY_IDS: readonly string[] = [VectorStrategy.ID, HybridStrategy.ID];
// The same, with their thesis labels, lowercase (for a helpful `!strategy S3` reply)
export const EMBEDDING_STRATEGY_NAMES: readonly string[] = [
  VectorStrategy.ID,
  VectorStrategy.LABEL.toLowerCase(),
  HybridStrategy.ID,
  HybridStrategy.LABEL.toLowerCase(),
];

// Services some strategies need (from index.ts or tests). Missing = that strategy is not offered.
export interface StrategyServices {
  vector?: Omit<VectorStrategyDeps, 'topK'>;
  lexical?: LexicalIndex; // S3.5's keyword index (with `vector`, S3.5 is offered)
}

// The strategies available in this setup, in thesis order
export function createStrategies(config: MemoryConfig = DEFAULT_MEMORY_CONFIG, services: StrategyServices = {}): MemoryStrategy[] {
  const strategies: MemoryStrategy[] = [new NoMemoryStrategy(), new LastNStrategy(), new SummaryStrategy()];
  if (services.vector) strategies.push(new VectorStrategy({ ...services.vector, topK: config.topK }));
  if (services.vector && services.lexical) {
    strategies.push(
      new HybridStrategy({
        ...services.vector,
        lexical: services.lexical,
        rrfK: config.hybridRrfK,
        maxHits: config.hybridMaxHits,
        neighbours: config.hybridNeighbours,
        botWeight: config.hybridBotWeight,
      }),
    );
  }
  return strategies;
}

// Finds a strategy by its id or its thesis label, ignoring case: "last-n", "S1" and "s1" all work
export function findStrategy(strategies: readonly MemoryStrategy[], name: string): MemoryStrategy | undefined {
  const wanted = name.trim().toLowerCase();
  return strategies.find((strategy) => strategy.id === wanted || strategy.label.toLowerCase() === wanted);
}
