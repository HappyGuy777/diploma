import type { Message } from '../conversation/types.js';
import type { TokenCounter } from '../context/tokenCounter.js';
import type { ChatMessage } from '../providers/types.js';
import { messageItem, type MemoryItem } from './types.js';

// The shared packer: the ONLY place where a prompt is put together, for every strategy.
//
//   1. system prompt (must fit, otherwise ContextTooLargeError)
//   2. candidates in this order:
//        a. the recency window: the last `recentWindow` messages, newest first (same for all strategies)
//        b. the strategy's items, in the strategy's order of importance (a running summary comes first)
//      an item that is already in is skipped (no duplicates)
//   3. take candidates one by one until the next one does not fit; then stop
//   4. send: system prompt, then the summary (if chosen), then the chosen messages in chronological order
//
// The summary is sent as a USER message with a label, never as a system message: it is written from
// what users typed, so it must not get the authority of the system prompt (prompt injection).
//
// "Stop at the first one that does not fit" (instead of skipping it and trying smaller ones)
// keeps S1 exactly as before: an unbroken run of the newest messages.

export interface PackOptions {
  contextWindowTokens: number; // the model's total context window
  replyReserveTokens: number; // room kept free for the model's answer
  counter: TokenCounter;
  systemPrompt?: string;
  recentWindow: number; // how many newest messages every strategy gets first (0 = none)
  maxItems?: number; // optional hard cap on how many messages to send
  perMessageOverhead?: number; // extra tokens per message for role/formatting (default 4)
}

export interface BuiltContext {
  messages: ChatMessage[]; // what is sent to the model
  estimatedTokens: number;
  droppedCount: number; // how many stored history messages are not sent
}

export interface PackedContext extends BuiltContext {
  included: MemoryItem[]; // the items that were sent, in the order they were taken (window first)
}

// The label in front of a running summary in the prompt
// (neutral wording: with S2 the covered messages are not sent, with an add-on some may also appear below)
export const SUMMARY_LABEL = 'Summary of the earlier conversation, written automatically from older messages:';

export function summaryPromptText(text: string): string {
  return `${SUMMARY_LABEL}\n${text}`;
}

export class ContextTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContextTooLargeError';
  }
}

export function packContext(history: Message[], items: MemoryItem[], options: PackOptions): PackedContext {
  const overhead = options.perMessageOverhead ?? 4;
  const cost = (text: string) => options.counter.count(text) + overhead;
  const maxItems = options.maxItems ?? Number.POSITIVE_INFINITY;
  if (maxItems < 1) throw new Error('maxItems must be at least 1');

  // 1. system prompt
  let used = 0;
  const head: ChatMessage[] = [];
  if (options.systemPrompt) {
    used += cost(options.systemPrompt);
    head.push({ role: 'system', content: options.systemPrompt });
  }
  const budget = options.contextWindowTokens - options.replyReserveTokens;
  if (used >= budget) {
    throw new ContextTooLargeError('The system prompt leaves no room in the context window');
  }

  // 2. candidates: recency window first, then the strategy's items
  // Careful: slice(-0) is slice(0) = the WHOLE history, so 0 needs its own case
  const window = options.recentWindow > 0 ? history.slice(-options.recentWindow).reverse() : [];
  const candidates = [...window.map((message) => messageItem(message, 'recent')), ...items];

  // 3. take them in order until the next one does not fit
  const included: MemoryItem[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    if (included.length >= maxItems) break;
    const key = item.kind === 'message' ? `message:${item.message.id}` : `summary:${item.summaryId}`;
    if (seen.has(key)) continue; // already in (e.g. S1 offers the window messages again)
    const c = cost(item.kind === 'message' ? item.message.content : summaryPromptText(item.text));
    if (used + c > budget) break;
    used += c;
    seen.add(key);
    included.push(item);
  }

  if (candidates.length > 0 && included.length === 0) {
    throw new ContextTooLargeError('The newest message does not fit into the context window');
  }

  // 4. chronological order, so the model reads the conversation as it happened
  const chosen = included
    .flatMap((item) => (item.kind === 'message' ? [item.message] : []))
    .sort((a, b) => a.id - b.id);
  const summaries = included.flatMap((item) => (item.kind === 'summary' ? [item] : []));
  return {
    messages: [
      ...head,
      ...summaries.map((item) => ({ role: 'user' as const, content: summaryPromptText(item.text) })),
      ...chosen.map((m) => ({ role: m.role, content: m.content })),
    ],
    estimatedTokens: used,
    droppedCount: history.length - chosen.length,
    included,
  };
}
