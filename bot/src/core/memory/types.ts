import type { Message } from '../conversation/types.js';

// The contract every memory strategy (S1-S5) follows. Decided 2026-12-13 (docs/decisions.md):
// a strategy only SELECTS what is relevant; one shared packer (packer.ts) builds the prompt
// and fits it into the budget, the same way for every strategy. So packing can never be a
// hidden difference between strategies in the experiments.

// One piece of memory a strategy picked, with the reason. For now only stored messages;
// S4/S5 will add kinds 'event' and 'session' (then `message` becomes text + type).
export interface MemoryItem {
  kind: 'message';
  message: Message;
  sourceMessageIds: number[]; // provenance: which stored messages this item comes from
  reason: string; // why it was picked, e.g. "recent" or "similar 0.82" (shown by !memory later)
}

export interface SelectInput {
  history: Message[]; // the active stored history, oldest first (the newest is the user's question)
  question?: string; // the text to search for (S3-S5); missing in the !memory preview
}

export interface MemoryStrategy {
  readonly id: string; // recorded in every run: 'last-n', later 'vector', 'egm', 'vegm'
  readonly label: string; // short name in the thesis: 'S1', 'S3', ...
  readonly description: string; // one line for `!strategy`
  // Items in order of importance (most important first). The packer takes them in this order
  // until the budget is full. Async because S3-S5 call an embedding model.
  select(input: SelectInput): Promise<MemoryItem[]>;
}

// A message as a memory item (used by strategies that pick whole messages)
export function messageItem(message: Message, reason: string): MemoryItem {
  return { kind: 'message', message, sourceMessageIds: [message.id], reason };
}
