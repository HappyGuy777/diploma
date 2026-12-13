import type { MemoryItem, MemoryStrategy } from './types.js';

// S0 - no memory: the lower baseline. Selects nothing, so the model gets only the recency
// window that the packer adds for every strategy (the last few messages).
// Shows how much any long-term memory helps at all.
export class NoMemoryStrategy implements MemoryStrategy {
  readonly id = 'none';
  readonly label = 'S0';
  readonly description = 'no long-term memory: only the last few messages (baseline)';

  async select(): Promise<MemoryItem[]> {
    return [];
  }
}
