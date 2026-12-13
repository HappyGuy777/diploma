import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toMessageAuthor } from '../src/adapters/mattermost/author.js';

test('a Mattermost user becomes a neutral author with a platform prefix', () => {
  assert.deepEqual(toMessageAuthor('abc123', 'ashot'), { ref: 'mattermost:abc123', name: 'ashot' });
});

test('without a username (lookup failed) only the stable id is kept', () => {
  assert.deepEqual(toMessageAuthor('abc123'), { ref: 'mattermost:abc123' });
  assert.deepEqual(toMessageAuthor('abc123', '   '), { ref: 'mattermost:abc123' });
});

test('a very long name is cut to 64 characters', () => {
  assert.equal(toMessageAuthor('abc123', 'x'.repeat(200)).name?.length, 64);
});
