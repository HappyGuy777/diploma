import type { Message } from '../conversation/types.js';

// The contract every memory strategy (S1-S5) follows. Decided 2026-12-13 (docs/decisions.md):
// a strategy only SELECTS what is relevant; one shared packer (packer.ts) builds the prompt
// and fits it into the budget, the same way for every strategy. So packing can never be a
// hidden difference between strategies in the experiments.

// One piece of memory a strategy picked, with the reason: a stored message, or a running summary
// of older messages (S2 and the summary add-on). S4/S5 will add kinds 'event' and 'session'.
export interface MessageItem {
  kind: 'message';
  message: Message;
  sourceMessageIds: number[]; // provenance: which stored messages this item comes from
  reason: string; // why it was picked, e.g. "recent" or "similar 0.82" (shown by !memory)
  score?: number; // similarity to the question (S3-S5), for ranking and `!memory -a`
}

export interface SummaryItem {
  kind: 'summary';
  summaryId: number; // the stored version
  text: string;
  firstMessageId: number; // it covers this conversation's messages first..through
  throughMessageId: number;
  modelId: string; // which model wrote it
  sourceMessageIds: number[];
  reason: string;
}

export type MemoryItem = MessageItem | SummaryItem;

export interface SelectInput {
  conversationId: string;
  history: Message[]; // the active stored history, oldest first (the newest is the user's question)
  // The packer always sends the last `recentWindow` messages first. Strategies that search (S3-S5)
  // leave them out, so all their picks are extra messages and none is lost as a duplicate.
  recentWindow: number;
  question?: string; // the text to search for (S3-S5); missing in a plain `!memory` preview
  questionMessageId?: number; // the stored message that holds the question (real answers only)
  // When a running summary is sent, the last message it covers: S2 then offers only newer messages
  summarizedThroughId?: number;
  preview?: boolean; // true = `!memory` preview: no answer follows (recorded apart in runs)
}

// A search strategy's full ranking (for `!memory -a`) and the part of it that it offers to the packer
export interface Ranking {
  ranked: MessageItem[]; // every candidate, best first, with its score
  selected: MessageItem[]; // what select() returns (e.g. the top k of `ranked`)
}

export interface MemoryStrategy {
  readonly id: string; // recorded in every run: 'last-n', later 'vector', 'egm', 'vegm'
  readonly label: string; // short name in the thesis: 'S1', 'S3', ...
  readonly description: string; // one line for `!strategy`
  // Items in order of importance (most important first). The packer takes them in this order
  // until the budget is full. Async because S3-S5 call an embedding model.
  select(input: SelectInput): Promise<MemoryItem[]>;
  // true = picks by the question (S3-S5); without a question only the recency window is sent
  readonly needsQuestion?: boolean;
  // true = always sent with the running summary (S2); other strategies get it only with `!summary on`
  readonly usesSummary?: boolean;
  // Search strategies only: the full ranking behind select(), from ONE embedding call
  rank?(input: SelectInput): Promise<Ranking>;
}

// A message as a memory item (used by strategies that pick whole messages)
export function messageItem(message: Message, reason: string): MessageItem {
  return { kind: 'message', message, sourceMessageIds: [message.id], reason };
}
