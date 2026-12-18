import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseModelsConfig } from '../src/modelsConfig.js';
import { ModelRegistry, type ModelsConfig } from '../src/core/models/registry.js';
import type { ModelProvider } from '../src/core/providers/types.js';

function validConfig(): Record<string, unknown> {
  return {
    defaultModel: 'b',
    defaultTemperature: 0.7,
    systemPrompt: 'Be helpful.',
    providers: {
      hosted: { baseUrl: 'https://example.test/v1', apiKeyEnv: 'HOSTED_KEY' },
      local: { baseUrl: 'http://localhost:11434/v1', apiKeyEnv: null },
    },
    models: [
      { id: 'a', provider: 'local', model: 'local-model', contextTokens: 4000, maxOutputTokens: 500, inputPricePerMTok: 0, outputPricePerMTok: 0 },
      { id: 'b', provider: 'hosted', model: 'vendor/b', contextTokens: 8000, maxOutputTokens: 1000, inputPricePerMTok: 1, outputPricePerMTok: 2 },
      { id: 'c', provider: 'hosted', model: 'vendor/c', contextTokens: 8000, maxOutputTokens: 1000, inputPricePerMTok: 0, outputPricePerMTok: 0, enabled: false },
    ],
  };
}

// A provider factory that creates simple fakes instead of real HTTP clients
const fakeFactory = (model: { id: string }): ModelProvider => ({
  id: model.id,
  generate: async () => ({ text: 'fake', usage: null, modelId: model.id }),
});

test('the models.json shipped with the bot is valid', () => {
  const raw = JSON.parse(readFileSync(new URL('../models.json', import.meta.url), 'utf8'));
  const config = parseModelsConfig(raw);
  assert.ok(config.models.length > 0);
  assert.ok(config.models.some((m) => m.id === config.defaultModel));
});

test('validation explains what is wrong', () => {
  const broken = validConfig();
  (broken['models'] as Record<string, unknown>[])[0]!['contextTokens'] = 'big';
  assert.throws(() => parseModelsConfig(broken), /models\[0\].*contextTokens/);

  const tooLargeReply = validConfig();
  (tooLargeReply['models'] as Record<string, unknown>[])[0]!['maxOutputTokens'] = 4000;
  assert.throws(() => parseModelsConfig(tooLargeReply), /maxOutputTokens/);

  const duplicate = validConfig();
  (duplicate['models'] as Record<string, unknown>[])[1]!['id'] = 'a';
  assert.throws(() => parseModelsConfig(duplicate), /used twice/);
});

test('"enabled" is optional and defaults to true', () => {
  const config = parseModelsConfig(validConfig());
  assert.deepEqual(config.models.map((m) => m.enabled), [true, true, false]);
});

test('registry uses only models whose key is set and that are enabled', () => {
  const config: ModelsConfig = parseModelsConfig(validConfig());

  const withoutKey = new ModelRegistry(config, {}, fakeFactory);
  assert.deepEqual(withoutKey.list().map((m) => m.config.id), ['a']); // local model needs no key
  assert.equal(withoutKey.defaultId, 'a'); // configured default "b" has no key -> first available
  assert.deepEqual(
    withoutKey.unavailable().map((m) => [m.config.id, m.reason]),
    [['b', 'HOSTED_KEY is not set'], ['c', 'disabled in models.json']],
  );

  const withKey = new ModelRegistry(config, { HOSTED_KEY: 'secret' }, fakeFactory);
  assert.equal(withKey.defaultId, 'b');
  assert.ok(withKey.get('b'));
  assert.equal(withKey.get('c'), undefined);
});

test('limits and quotas are optional; missing values mean "no limit"', () => {
  const config = parseModelsConfig(validConfig());
  assert.deepEqual(config.limits, { tokensPerDay: null, usdPerDay: null, warnAtFraction: 0.8 });
  assert.equal(config.models[0]?.requestsPerDay, null);

  const withLimits = { ...validConfig(), limits: { tokensPerDayPerConversation: 1000, usdPerDayPerConversation: 0.5, warnAtFraction: 0.9 } };
  assert.deepEqual(parseModelsConfig(withLimits).limits, { tokensPerDay: 1000, usdPerDay: 0.5, warnAtFraction: 0.9 });

  const badFraction = { ...validConfig(), limits: { warnAtFraction: 2 } };
  assert.throws(() => parseModelsConfig(badFraction), /warnAtFraction/);
});

test('config mistakes that would break every request are rejected at start', () => {
  assert.throws(() => parseModelsConfig({ ...validConfig(), defaultModel: 'typo' }), /defaultModel.*not in the models list/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), defaultTemperature: 5 }), /defaultTemperature/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), limits: { warnAtFraction: 0 } }), /warnAtFraction/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), providers: { hosted: { baseUrl: 'x', apiKeyEnv: '' } } }), /apiKeyEnv/);
  assert.throws(() => parseModelsConfig([]), /JSON object/);
});

test('defaultDeleteMode is optional ("keep") and must be keep or delete', () => {
  assert.equal(parseModelsConfig(validConfig()).defaultDeleteMode, 'keep');
  assert.equal(parseModelsConfig({ ...validConfig(), defaultDeleteMode: 'delete' }).defaultDeleteMode, 'delete');
  assert.throws(() => parseModelsConfig({ ...validConfig(), defaultDeleteMode: 'archive' }), /defaultDeleteMode/);
});

test('the memory block is optional, and defaultStrategy, recentWindow, topK and the session values are checked', () => {
  assert.deepEqual(parseModelsConfig(validConfig()).memory, {
    defaultStrategy: 'last-n', recentWindow: 4, topK: 8, sessionGapMinutes: 30, sessionMaxTokens: 2000,
    summaryModel: null, summaryChunkTokens: 2000, summaryMaxTokens: 600,
    hybridRrfK: 2, hybridMaxHits: 20, hybridNeighbours: 2, hybridBotWeight: 0.5,
  });
  assert.deepEqual(
    parseModelsConfig({ ...validConfig(), memory: { defaultStrategy: 'none', recentWindow: 2, topK: 3, sessionGapMinutes: 5, sessionMaxTokens: 500 } }).memory,
    { defaultStrategy: 'none', recentWindow: 2, topK: 3, sessionGapMinutes: 5, sessionMaxTokens: 500, summaryModel: null, summaryChunkTokens: 2000, summaryMaxTokens: 600,
      hybridRrfK: 2, hybridMaxHits: 20, hybridNeighbours: 2, hybridBotWeight: 0.5 },
  );
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { sessionGapMinutes: 0 } }), /sessionGapMinutes/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { sessionGapMinutes: 1.5 } }), /sessionGapMinutes/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { sessionGapMinutes: 1441 } }), /one day/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { sessionMaxTokens: 99 } }), /sessionMaxTokens/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { sessionMaxTokens: 100_001 } }), /from 100 to 100000/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { sessionMaxTokens: 500.5 } }), /sessionMaxTokens/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { defaultStrategy: 'egm' } }), /defaultStrategy/); // not built yet
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { topK: 0 } }), /topK/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { topK: 2.5 } }), /topK/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { topK: 51 } }), /from 1 to 50/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { recentWindow: 2.5 } }), /recentWindow/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { recentWindow: -1 } }), /recentWindow/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { recentWindow: 0 } }), /from 1 to 50/); // the question must fit
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: 'last-n' }), /memory/);
});

test('S3 (vector) as the default strategy needs an enabled embedding block', () => {
  const embedding = { baseUrl: 'http://localhost:11434', model: 'bge-m3', contextTokens: 8192 };
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { defaultStrategy: 'vector' } }), /needs an enabled "embedding" block/);
  assert.throws(
    () => parseModelsConfig({ ...validConfig(), memory: { defaultStrategy: 'vector' }, embedding: { ...embedding, enabled: false } }),
    /needs an enabled "embedding" block/,
  );
  assert.equal(parseModelsConfig({ ...validConfig(), memory: { defaultStrategy: 'vector' }, embedding }).memory.defaultStrategy, 'vector');
  // S3.5 searches the same vectors (plus keywords): same rule
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { defaultStrategy: 'hybrid' } }), /needs an enabled "embedding" block/);
  assert.equal(parseModelsConfig({ ...validConfig(), memory: { defaultStrategy: 'hybrid' }, embedding }).memory.defaultStrategy, 'hybrid');
});

test('the S3.5 (hybrid) settings are optional and checked', () => {
  const memory = parseModelsConfig({ ...validConfig(), memory: { hybridRrfK: 0, hybridMaxHits: 50, hybridNeighbours: 0, hybridBotWeight: 1 } }).memory;
  assert.deepEqual([memory.hybridRrfK, memory.hybridMaxHits, memory.hybridNeighbours, memory.hybridBotWeight], [0, 50, 0, 1]);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { hybridRrfK: -1 } }), /hybridRrfK/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { hybridRrfK: 2.5 } }), /hybridRrfK/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { hybridMaxHits: 0 } }), /hybridMaxHits/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { hybridMaxHits: 101 } }), /from 1 to 100/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { hybridNeighbours: 6 } }), /hybridNeighbours/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { hybridBotWeight: -0.1 } }), /hybridBotWeight/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), memory: { hybridBotWeight: '0.5' } }), /hybridBotWeight/);
});

test('the embedding block is optional and checked', () => {
  assert.equal(parseModelsConfig(validConfig()).embedding, null);
  const embedding = { baseUrl: 'http://localhost:11434', model: 'bge-m3', contextTokens: 8192 };
  assert.deepEqual(parseModelsConfig({ ...validConfig(), embedding }).embedding, { ...embedding, enabled: true, timeoutMs: 30000 });
  assert.equal(parseModelsConfig({ ...validConfig(), embedding: { ...embedding, enabled: false } }).embedding?.enabled, false);
  assert.throws(() => parseModelsConfig({ ...validConfig(), embedding: { ...embedding, baseUrl: 'localhost:11434' } }), /baseUrl/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), embedding: { ...embedding, contextTokens: 0 } }), /contextTokens/);
  assert.throws(() => parseModelsConfig({ ...validConfig(), embedding: { ...embedding, model: '' } }), /model/);
});
