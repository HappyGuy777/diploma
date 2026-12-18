import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Message, Role } from '../src/core/conversation/types.js';
import { LastNStrategy } from '../src/core/memory/lastN.js';
import { ContextTooLargeError, packContext } from '../src/core/memory/packer.js';
import { messageItem, type MemoryItem } from '../src/core/memory/types.js';

// 1 character = 1 token, no per-message overhead: easy to reason about
const options = {
  contextWindowTokens: 100,
  replyReserveTokens: 20, // budget = 80
  counter: { count: (t: string) => t.length },
  perMessageOverhead: 0,
};

function msg(id: number, role: Role, content: string): Message {
  return { id, conversationId: 'c', role, content, createdAt: 't' };
}

// The message id of an item (summaries have none: -1)
const idOf = (item: MemoryItem) => (item.kind === 'message' ? item.message.id : -1);

// Ten messages of 10 tokens each: m1 ... m10 (padded to 10 characters)
const history = Array.from({ length: 10 }, (_, i) => msg(i + 1, i % 2 === 0 ? 'user' : 'assistant', `m${i + 1}`.padEnd(10, '.')));

test('S1 offers every message, newest first, each marked "recent"', async () => {
  const items = await new LastNStrategy().select({ conversationId: 'c', history, recentWindow: 0 });
  assert.deepEqual(items.map((item) => item.message.id), [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  assert.ok(items.every((item) => item.reason === 'recent' && item.sourceMessageIds[0] === item.message.id));
});

test('the recency window comes first, then the strategy items; older items picked out of order are sent in chronological order', () => {
  // A retrieval-like strategy (as S3 will be) that found messages 2 and 5 relevant
  const items = [messageItem(history[4]!, 'similar 0.9'), messageItem(history[1]!, 'similar 0.7')];
  const out = packContext(history, items, { ...options, recentWindow: 2 });

  assert.deepEqual(out.included.map((item) => [idOf(item), item.reason]), [
    [10, 'recent'],
    [9, 'recent'],
    [5, 'similar 0.9'],
    [2, 'similar 0.7'],
  ]);
  // The model reads them as the conversation happened
  assert.deepEqual(out.messages.map((m) => m.content.slice(0, 3)), ['m2.', 'm5.', 'm9.', 'm10']);
  assert.equal(out.droppedCount, 6);
  assert.equal(out.estimatedTokens, 40);
});

test('a message offered twice (window and strategy) is sent once', () => {
  const items = [messageItem(history[9]!, 'similar 0.9'), messageItem(history[0]!, 'similar 0.5')];
  const out = packContext(history, items, { ...options, recentWindow: 1 });
  assert.deepEqual(out.included.map(idOf), [10, 1]);
});

test('the window has priority: when the budget is full, strategy items are left out', () => {
  // budget 80 = system prompt (20) + 6 messages of 10
  const out = packContext(history, [messageItem(history[0]!, 'similar 0.9')], {
    ...options,
    systemPrompt: 's'.repeat(20),
    recentWindow: 8,
  });
  assert.deepEqual(out.included.map(idOf), [10, 9, 8, 7, 6, 5]);
  assert.equal(out.messages[0]?.role, 'system');
});

test('the packer stops at the first item that does not fit (does not skip to smaller ones)', () => {
  const big = msg(1, 'user', 'x'.repeat(75));
  const small = msg(2, 'user', 'tiny');
  const question = msg(3, 'user', 'question?'); // 9 tokens, in the window
  const out = packContext([big, small, question], [messageItem(big, 'similar 0.9'), messageItem(small, 'similar 0.8')], {
    ...options,
    recentWindow: 1,
  });
  // 9 + 75 > 80: the big item does not fit, and the small one after it is not tried
  assert.deepEqual(out.included.map(idOf), [3]);
});

test('nothing fits: ContextTooLargeError, same as before', () => {
  const huge = msg(1, 'user', 'x'.repeat(200));
  assert.throws(() => packContext([huge], [], { ...options, recentWindow: 4 }), ContextTooLargeError);
});

test('regression: recentWindow 0 means no window (slice(-0) would have taken the whole history)', () => {
  const out = packContext(history, [], { ...options, recentWindow: 0 });
  assert.deepEqual(out.included, []);
  assert.equal(out.droppedCount, 10);
});
