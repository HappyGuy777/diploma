import type { Message } from '../conversation/types.js';
import { messageItem } from '../memory/types.js';
import { packContext, type BuiltContext } from '../memory/packer.js';
import type { TokenCounter } from './tokenCounter.js';

// The original S1 context builder, kept as a thin wrapper over the shared packer
// (core/memory/packer.ts), so its tests keep proving that the packer behaves like S1 always did.
export { ContextTooLargeError, type BuiltContext } from '../memory/packer.js';

export interface ContextOptions {
  contextWindowTokens: number; // the model's total context window
  replyReserveTokens: number; // room kept free for the model's answer
  counter: TokenCounter;
  systemPrompt?: string;
  maxMessages?: number; // optional hard cap on how many history messages to send
  perMessageOverhead?: number; // extra tokens per message for role/formatting (default 4)
}

// Strategy 1: keep the most recent messages that fit into the token budget.
export function buildContext(history: Message[], options: ContextOptions): BuiltContext {
  const newestFirst = [...history].reverse().map((message) => messageItem(message, 'recent'));
  const { maxMessages, ...rest } = options;
  const { messages, estimatedTokens, droppedCount } = packContext(history, newestFirst, {
    ...rest,
    recentWindow: 0,
    ...(maxMessages === undefined ? {} : { maxItems: maxMessages }),
  });
  return { messages, estimatedTokens, droppedCount };
}
