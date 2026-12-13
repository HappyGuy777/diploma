import type { TokenCounter } from '../context/tokenCounter.js';
import { KeyedQueue } from '../orchestrator/queue.js';
import type { RunStore } from '../usage/runs.js';
import type { EmbeddingStore, MessageToEmbed } from './store.js';
import { EmbeddingError, type Embedder } from './types.js';

export interface IndexerDeps {
  embedder: Embedder;
  store: EmbeddingStore;
  runs: RunStore;
  tokenCounter: TokenCounter; // our estimate, recorded next to the server's count
  timer?: () => number; // milliseconds, replaceable in tests
  batchSize?: number; // texts per request (default 16)
}

export interface IndexResult {
  embedded: number; // messages that got a vector
  skippedTooLong: number; // messages longer than the model's limit (marked, not retried)
  error: string | null; // why indexing stopped early (e.g. Ollama not running); null = all done
}

// The memory indexing pipeline for messages (docs/architecture.md, section 5):
//   messages without a vector → embed in batches → save → record each call as a run (kind "index")
//
// "Catch-up" design: it always embeds whatever is still missing, so it does not matter if a
// previous run failed (Ollama was down) or the bot was restarted: the next call fills the gaps.
// Runs one at a time per conversation (KeyedQueue), so two quick messages never embed the same
// texts twice.
export class MessageIndexer {
  private queue = new KeyedQueue();
  private timer: () => number;
  private batchSize: number;

  constructor(private deps: IndexerDeps) {
    this.timer = deps.timer ?? (() => performance.now());
    this.batchSize = deps.batchSize ?? 16;
  }

  get modelId(): string {
    return this.deps.embedder.modelId;
  }

  // Jobs waiting to start, per conversation. A catch-up embeds everything missing, so one waiting
  // job is enough: more calls while it waits share it (10 quick messages while Ollama hangs
  // would otherwise mean 10 slow retries in a row).
  private waiting = new Map<string, Promise<IndexResult>>();

  indexConversation(conversationId: string): Promise<IndexResult> {
    const alreadyWaiting = this.waiting.get(conversationId);
    if (alreadyWaiting) return alreadyWaiting;
    const job = this.queue.run(conversationId, () => {
      this.waiting.delete(conversationId); // started: a new call from now on queues a new job
      return this.catchUp(conversationId);
    });
    this.waiting.set(conversationId, job);
    return job;
  }

  // Backfill: every conversation that still has messages without a vector (old databases,
  // chats that got no new message since embeddings were turned on). Run at start, in the background.
  async indexAll(): Promise<{ conversations: number; embedded: number; errors: number }> {
    const ids = this.deps.store.conversationsWithoutEmbeddings(this.modelId);
    let embedded = 0;
    let errors = 0;
    for (const id of ids) {
      const result = await this.indexConversation(id);
      embedded += result.embedded;
      if (result.error) errors += 1;
    }
    return { conversations: ids.length, embedded, errors };
  }

  private async catchUp(conversationId: string): Promise<IndexResult> {
    const result: IndexResult = { embedded: 0, skippedTooLong: 0, error: null };
    for (;;) {
      const batch = this.deps.store.messagesWithoutEmbedding(conversationId, this.modelId, this.batchSize);
      if (batch.length === 0) return result;
      try {
        await this.embedBatch(conversationId, batch, result);
      } catch (err) {
        result.error = err instanceof Error ? err.message : String(err);
        return result; // stop; the next call retries what is still missing
      }
    }
  }

  private async embedBatch(conversationId: string, batch: MessageToEmbed[], result: IndexResult): Promise<void> {
    try {
      const vectors = await this.embedAndRecord(conversationId, batch);
      batch.forEach((message, i) => this.deps.store.saveMessageEmbedding(message.id, this.modelId, vectors[i]!));
      result.embedded += batch.length;
    } catch (err) {
      // Ollama not reachable (or not our error): splitting would not help; stop and retry next time
      if (!(err instanceof EmbeddingError) || err.reason === 'unavailable') throw err;
      if (batch.length > 1) {
        // Something in this batch failed (a too-long text, a timeout on a big batch, an odd answer):
        // embed them one by one, so one problem message cannot block the whole conversation
        for (const message of batch) await this.embedBatch(conversationId, [message], result);
        return;
      }
      if (err.reason !== 'too_long') throw err; // a single message failing for another reason: retry later
      // A single text over the model's limit: mark it, so it is not retried on every message.
      // It is not cut: a shortened text would get a vector that silently misses part of it.
      this.deps.store.markTooLong(batch[0]!.id, this.modelId);
      result.skippedTooLong += 1;
    }
  }

  // One embedding call, recorded as a run like every model call (also when it fails)
  private async embedAndRecord(conversationId: string, batch: MessageToEmbed[]): Promise<Float32Array[]> {
    const text = batch.map((message) => message.content).join('\n');
    const baseRun = {
      conversationId,
      kind: 'index' as const,
      modelId: this.modelId,
      providerModel: `ollama/${this.modelId}`,
      strategy: 'index:message-embeddings', // what the maintenance work was for (not an answer strategy)
      temperature: null,
      estInputTokens: this.deps.tokenCounter.count(text),
      outputTokens: null,
      promptChars: text.length,
      contextMessages: batch.length,
    };
    const startedAt = this.timer();
    try {
      const { vectors, inputTokens } = await this.deps.embedder.embed(batch.map((message) => message.content));
      this.deps.runs.add({ ...baseRun, inputTokens, costUsd: 0, latencyMs: this.timer() - startedAt, status: 'ok', error: null });
      return vectors;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.runs.add({ ...baseRun, inputTokens: null, costUsd: null, latencyMs: this.timer() - startedAt, status: 'error', error: message.slice(0, 500) });
      throw err;
    }
  }
}
