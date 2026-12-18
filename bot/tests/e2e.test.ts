// End-to-end test: starts the real bot (src/index.ts) as a separate process, connected to a
// fake Mattermost server and a fake AI provider on localhost. Checks the whole chain:
// WebSocket event -> filters -> orchestrator -> provider HTTP call -> SQLite -> REST reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { BOT_DIR, startScript, waitFor } from './helpers.js';

const BOT_TOKEN = 'test-bot-token';
const BOT_USER_ID = 'bot-user-id';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => resolve(body));
  });
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
}

// Fake Mattermost: /users/me, /posts and the WebSocket. Records posts the bot creates.
async function startFakeMattermost() {
  const createdPosts: { channel_id: string; message: string; root_id: string }[] = [];
  let authenticatedSocket: WebSocket | null = null;
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${BOT_TOKEN}`) {
      res.writeHead(401).end('{}');
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v4/users/me') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: BOT_USER_ID, username: 'memory-bot' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/v4/posts') {
      createdPosts.push(JSON.parse(await readBody(req)));
      res.writeHead(201, { 'Content-Type': 'application/json' }).end('{}');
      return;
    }
    res.writeHead(404).end('{}');
  });
  const sockets = new WebSocketServer({ server, path: '/api/v4/websocket' });
  sockets.on('connection', (socket) => {
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.action === 'authentication_challenge' && message.data?.token === BOT_TOKEN) authenticatedSocket = socket;
    });
  });
  const port = await listen(server);

  // Sends a "posted" event like Mattermost does (the post itself is a JSON string)
  const sendPost = (post: { user_id: string; channel_id: string; message: string; type?: string }, channelType = 'D') =>
    authenticatedSocket?.send(
      JSON.stringify({
        event: 'posted',
        data: { channel_type: channelType, post: JSON.stringify({ id: `p${Math.random()}`, root_id: '', type: '', ...post }) },
      }),
    );

  return {
    url: `http://127.0.0.1:${port}`,
    createdPosts,
    isConnected: () => authenticatedSocket !== null,
    sendPost,
    close: async () => {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// Fake OpenAI-compatible provider: answers with how many messages it received
async function startFakeProvider() {
  const requests: { authorization: string | undefined; body: { model: string; messages: { content: string }[]; temperature?: number } }[] = [];
  const server = createServer(async (req, res) => {
    const body = JSON.parse(await readBody(req));
    requests.push({ authorization: req.headers.authorization, body });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: `fake answer (${body.model}, ${body.messages.length} messages)` } }],
        usage: { prompt_tokens: 50, completion_tokens: 10 },
      }),
    );
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('the running bot answers DMs through the provider and ignores what it should ignore', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-e2e-'));
  const mattermost = await startFakeMattermost();
  const provider = await startFakeProvider();
  const modelsConfig = {
    defaultModel: 'fake-a',
    defaultTemperature: 0.5,
    systemPrompt: 'Test system prompt.',
    limits: { tokensPerDayPerConversation: null, usdPerDayPerConversation: null, warnAtFraction: 0.8 },
    // A summary call (chunk + 2 x summary + instructions) must fit into the 4000-token fake models
    memory: { summaryChunkTokens: 1000 },
    providers: { fake: { baseUrl: provider.url, apiKeyEnv: 'FAKE_API_KEY' } },
    models: [
      { id: 'fake-a', provider: 'fake', model: 'vendor/a', contextTokens: 4000, maxOutputTokens: 500, inputPricePerMTok: 0, outputPricePerMTok: 0 },
      { id: 'fake-b', provider: 'fake', model: 'vendor/b', contextTokens: 4000, maxOutputTokens: 500, inputPricePerMTok: 0, outputPricePerMTok: 0 },
    ],
  };
  writeFileSync(join(dir, 'models.json'), JSON.stringify(modelsConfig));

  const bot = startScript(join(BOT_DIR, 'src', 'index.ts'), [], {
    cwd: dir, // empty folder: no real .env is loaded
    env: {
      MATTERMOST_URL: mattermost.url,
      MATTERMOST_BOT_TOKEN: BOT_TOKEN,
      DATABASE_PATH: join(dir, 'data', 'app.db'),
      MODELS_CONFIG: join(dir, 'models.json'),
      FAKE_API_KEY: 'fake-key',
    },
  });
  let botOutput = '';
  bot.stdout?.on('data', (chunk) => (botOutput += chunk));
  bot.stderr?.on('data', (chunk) => (botOutput += chunk));

  try {
    await waitFor(mattermost.isConnected, 20_000, 'the bot to connect to the WebSocket');
    assert.match(botOutput, /Models available: fake-a, fake-b; default: fake-a/);

    // These must be ignored: the bot's own post, a public-channel post, a system post, an empty post
    mattermost.sendPost({ user_id: BOT_USER_ID, channel_id: 'dm1', message: 'my own message' });
    mattermost.sendPost({ user_id: 'u1', channel_id: 'town-square', message: 'hello all' }, 'O');
    mattermost.sendPost({ user_id: 'u1', channel_id: 'dm1', message: 'u1 joined', type: 'system_join_channel' });
    mattermost.sendPost({ user_id: 'u1', channel_id: 'dm1', message: '   ' });

    // A real DM gets an answer from the provider
    mattermost.sendPost({ user_id: 'u1', channel_id: 'dm1', message: 'My budget is 500' });
    await waitFor(() => mattermost.createdPosts.length >= 1, 10_000, 'the first reply');
    assert.equal(mattermost.createdPosts.length, 1); // nothing was answered for the ignored posts
    assert.deepEqual(mattermost.createdPosts[0], { channel_id: 'dm1', message: 'fake answer (vendor/a, 2 messages)', root_id: '' });
    assert.equal(provider.requests[0]?.authorization, 'Bearer fake-key');
    assert.equal(provider.requests[0]?.body.temperature, 0.5);

    // Switch the model; the next answer comes from model b with the whole history
    mattermost.sendPost({ user_id: 'u1', channel_id: 'dm1', message: '!model fake-b' });
    await waitFor(() => mattermost.createdPosts.length >= 2, 10_000, 'the switch confirmation');
    assert.match(mattermost.createdPosts[1]!.message, /from `fake-a` to `fake-b`/);

    mattermost.sendPost({ user_id: 'u1', channel_id: 'dm1', message: 'What is my budget?' });
    await waitFor(() => mattermost.createdPosts.length >= 3, 10_000, 'the answer after the switch');
    // system + 2 earlier messages + new question = 4
    assert.equal(mattermost.createdPosts[2]!.message, 'fake answer (vendor/b, 4 messages)');

    mattermost.sendPost({ user_id: 'u1', channel_id: 'dm1', message: '!usage' });
    await waitFor(() => mattermost.createdPosts.length >= 4, 10_000, 'the usage report');
    assert.match(mattermost.createdPosts[3]!.message, /Today: 120 \(no limit\)/); // 2 calls x (50 + 10) tokens
  } finally {
    bot.kill();
    await new Promise((resolve) => bot.once('exit', resolve));
    await mattermost.close();
    await provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
