import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KeyedQueue } from '../src/core/orchestrator/queue.js';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('tasks with the same key run one after another, in order', async () => {
  const queue = new KeyedQueue();
  const events: string[] = [];
  const slowTask = queue.run('chat-1', async () => {
    events.push('first start');
    await wait(30);
    events.push('first end');
  });
  const fastTask = queue.run('chat-1', async () => {
    events.push('second start');
  });
  await Promise.all([slowTask, fastTask]);
  assert.deepEqual(events, ['first start', 'first end', 'second start']);
});

test('tasks with different keys run in parallel', async () => {
  const queue = new KeyedQueue();
  const events: string[] = [];
  const chatA = queue.run('chat-a', async () => {
    events.push('a start');
    await wait(30);
    events.push('a end');
  });
  const chatB = queue.run('chat-b', async () => {
    events.push('b start');
  });
  await Promise.all([chatA, chatB]);
  assert.deepEqual(events, ['a start', 'b start', 'a end']);
});

test('a failing task does not block the next one, and its error reaches the caller', async () => {
  const queue = new KeyedQueue();
  const failing = queue.run('chat-1', async () => {
    throw new Error('boom');
  });
  const next = queue.run('chat-1', async () => 'still runs');
  await assert.rejects(failing, /boom/);
  assert.equal(await next, 'still runs');
  await wait(0);
  assert.equal(queue.activeKeys, 0); // finished keys are forgotten
});
