import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OpenAICompatibleProvider } from '../src/core/providers/openaiCompatible.js';
import { ProviderError } from '../src/core/providers/types.js';

type Recorded = { path: string; auth: string | undefined; body: any };
type Reply = { status: number; json: unknown };

// A tiny fake "AI provider" running on localhost, so tests need no real API
function startFake(reply: Reply) {
  const requests: Recorded[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      requests.push({
        path: req.url ?? '',
        auth: req.headers.authorization,
        body: raw ? JSON.parse(raw) : null,
      });
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.json));
    });
  });
  return new Promise<{ baseUrl: string; requests: Recorded[]; close: () => Promise<void> }>(
    (resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as AddressInfo;
        resolve({
          baseUrl: `http://127.0.0.1:${port}/v1`,
          requests,
          close: () => new Promise<void>((done) => server.close(() => done())),
        });
      });
    },
  );
}

test('sends model and messages, returns text and usage', async () => {
  const fake = await startFake({
    status: 200,
    json: {
      choices: [{ message: { role: 'assistant', content: 'Բարև!' } }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    },
  });
  const provider = new OpenAICompatibleProvider({
    id: 'test',
    baseUrl: fake.baseUrl,
    apiKey: 'test-key',
    model: 'model-x',
  });

  const result = await provider.generate([{ role: 'user', content: 'Hello' }]);

  assert.equal(result.text, 'Բարև!');
  assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 3 });
  assert.equal(result.modelId, 'model-x');

  const req = fake.requests[0];
  assert.equal(req?.path, '/v1/chat/completions');
  assert.equal(req?.auth, 'Bearer test-key');
  assert.equal(req?.body.model, 'model-x');
  assert.deepEqual(req?.body.messages, [{ role: 'user', content: 'Hello' }]);
  await fake.close();
});

test('usage is null when the provider omits it', async () => {
  const fake = await startFake({
    status: 200,
    json: { choices: [{ message: { content: 'ok' } }] },
  });
  const provider = new OpenAICompatibleProvider({
    id: 'test',
    baseUrl: fake.baseUrl,
    apiKey: 'k',
    model: 'm',
  });
  const result = await provider.generate([{ role: 'user', content: 'x' }]);
  assert.equal(result.usage, null);
  await fake.close();
});

test('HTTP errors are reported without leaking the API key', async () => {
  const fake = await startFake({ status: 401, json: { error: 'bad key' } });
  const provider = new OpenAICompatibleProvider({
    id: 'prov-a',
    baseUrl: fake.baseUrl,
    apiKey: 'SECRET-KEY',
    model: 'm',
  });
  await assert.rejects(
    () => provider.generate([{ role: 'user', content: 'x' }]),
    (err: Error) => err.message.includes('prov-a') && err.message.includes('401') && !err.message.includes('SECRET-KEY'),
  );
  await fake.close();
});

test('throws when the response has no message content', async () => {
  const fake = await startFake({ status: 200, json: { choices: [] } });
  const provider = new OpenAICompatibleProvider({
    id: 'test',
    baseUrl: fake.baseUrl,
    apiKey: 'k',
    model: 'm',
  });
  await assert.rejects(() => provider.generate([{ role: 'user', content: 'x' }]), /no message content/);
  await fake.close();
});

test('sends no Authorization header when the API key is empty (local servers)', async () => {
  const fake = await startFake({
    status: 200,
    json: { choices: [{ message: { content: 'ok' } }] },
  });
  const provider = new OpenAICompatibleProvider({
    id: 'local',
    baseUrl: fake.baseUrl,
    apiKey: '',
    model: 'm',
  });
  await provider.generate([{ role: 'user', content: 'x' }]);
  assert.equal(fake.requests[0]?.auth, undefined);
  await fake.close();
});

test('sends temperature, max_tokens and seed only when they are set', async () => {
  const fake = await startFake({ status: 200, json: { choices: [{ message: { content: 'ok' } }] } });
  const provider = new OpenAICompatibleProvider({ id: 't', baseUrl: fake.baseUrl, apiKey: 'k', model: 'm' });

  await provider.generate([{ role: 'user', content: 'x' }], { temperature: 0, maxTokens: 50, seed: 7 });
  await provider.generate([{ role: 'user', content: 'x' }]);

  const [withOptions, withoutOptions] = fake.requests;
  assert.equal(withOptions?.body.temperature, 0); // 0 must be sent, not dropped as "falsy"
  assert.equal(withOptions?.body.max_tokens, 50);
  assert.equal(withOptions?.body.seed, 7);
  assert.equal('temperature' in (withoutOptions?.body ?? {}), false);
  assert.equal('max_tokens' in (withoutOptions?.body ?? {}), false);
  await fake.close();
});

test('HTTP errors carry the status code (used for friendly messages)', async () => {
  const fake = await startFake({ status: 429, json: { error: 'rate limited' } });
  const provider = new OpenAICompatibleProvider({ id: 't', baseUrl: fake.baseUrl, apiKey: 'k', model: 'm' });
  await assert.rejects(
    () => provider.generate([{ role: 'user', content: 'x' }]),
    (err: unknown) => err instanceof ProviderError && err.status === 429,
  );
  await fake.close();
});

test('an unreachable server becomes a ProviderError without a status', async () => {
  // Port 9 on localhost is normally closed, so the connection is refused
  const provider = new OpenAICompatibleProvider({ id: 't', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '', model: 'm' });
  await assert.rejects(
    () => provider.generate([{ role: 'user', content: 'x' }]),
    (err: unknown) => err instanceof ProviderError && err.status === null,
  );
});

test('empty content is an "empty_response", or "reply_limit" when the token limit was hit', async () => {
  const empty = await startFake({ status: 200, json: { choices: [{ message: { content: '' }, finish_reason: 'stop' }] } });
  const emptyProvider = new OpenAICompatibleProvider({ id: 't', baseUrl: empty.baseUrl, apiKey: '', model: 'm' });
  await assert.rejects(
    () => emptyProvider.generate([{ role: 'user', content: 'x' }]),
    (err: unknown) => err instanceof ProviderError && err.reason === 'empty_response' && err.status === null,
  );
  await empty.close();

  // Reasoning models: all reply tokens spent on hidden reasoning, content null
  const limited = await startFake({ status: 200, json: { choices: [{ message: { content: null }, finish_reason: 'length' }] } });
  const limitedProvider = new OpenAICompatibleProvider({ id: 't', baseUrl: limited.baseUrl, apiKey: '', model: 'm' });
  await assert.rejects(
    () => limitedProvider.generate([{ role: 'user', content: 'x' }]),
    (err: unknown) => err instanceof ProviderError && err.reason === 'reply_limit',
  );
  await limited.close();
});

test('a body that is not JSON (e.g. an HTML error page) becomes "invalid_response"', async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html>Bad gateway</html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const provider = new OpenAICompatibleProvider({ id: 't', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: '', model: 'm' });
  await assert.rejects(
    () => provider.generate([{ role: 'user', content: 'x' }]),
    (err: unknown) => err instanceof ProviderError && err.reason === 'invalid_response',
  );
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('the timeout also covers a body that arrives too slowly', async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"choices":'); // headers and part of the body, then nothing more
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const provider = new OpenAICompatibleProvider({
    id: 't', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: '', model: 'm', timeoutMs: 150,
  });
  await assert.rejects(
    () => provider.generate([{ role: 'user', content: 'x' }]),
    (err: unknown) => err instanceof ProviderError && err.reason === 'timeout',
  );
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
