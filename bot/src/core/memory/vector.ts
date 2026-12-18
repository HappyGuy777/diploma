import type { TokenCounter } from '../context/tokenCounter.js';
import type { Message } from '../conversation/types.js';
import type { EmbeddingStore } from '../embeddings/store.js';
import { cosineSimilarity, EmbeddingError, type Embedder } from '../embeddings/types.js';
import type { RunStore } from '../usage/runs.js';
import { messageItem, type MemoryStrategy, type MessageItem, type Ranking, type SelectInput } from './types.js';

export interface VectorStrategyDeps {
  embedder: Embedder;
  store: EmbeddingStore;
  runs: RunStore; // the question's embedding call is recorded like every model call
  tokenCounter: TokenCounter;
  topK: number; // how many similar messages are offered to the packer (models.json "memory.topK")
  timer?: () => number; // milliseconds, replaceable in tests
  runTag?: string; // strategy name in the question's run ("query:<tag>"); default "vector" (S3.5 uses "hybrid")
}

// S3 - vector retrieval: "the stored messages most similar in meaning to the question".
//
//   question → embedding (bge-m3) → cosine similarity with every stored message vector
//   → best first → the top k go to the packer (after the recency window, like every strategy)
//
// Decided 2026-12-13 (docs/decisions.md): single messages (no neighbours), top k from models.json,
// messages in the recency window are not searched (they are sent anyway).
// Messages without a vector yet (indexing still running, Ollama was down) cannot be found:
// that is a real property of S3 and is visible in `!memory -a`.
// The comparison is a plain loop over the chat's vectors: a few milliseconds for thousands of
// messages. A vector index (e.g. sqlite-vec) is future work, only needed for much larger stores.
// If the embedding call fails, the EmbeddingError is thrown; buildMemoryContext then sends only
// the recency window and the run is marked "vector:fallback".
export class VectorStrategy implements MemoryStrategy {
  static readonly ID = 'vector';
  static readonly LABEL = 'S3';
  readonly id = VectorStrategy.ID;
  readonly label = VectorStrategy.LABEL;
  readonly description: string;
  readonly needsQuestion = true;
  private timer: () => number;
  private warnedDims = false;

  constructor(private deps: VectorStrategyDeps) {
    if (!Number.isInteger(deps.topK) || deps.topK < 1) throw new Error('topK must be a whole number of at least 1');
    this.description = `the ${deps.topK} older messages most similar in meaning to your question`;
    this.timer = deps.timer ?? (() => performance.now());
  }

  async select(input: SelectInput): Promise<MessageItem[]> {
    return (await this.rank(input)).selected;
  }

  async rank(input: SelectInput): Promise<Ranking> {
    const { conversationId, history, question } = input;
    if (question === undefined || question.trim() === '') return { ranked: [], selected: [] };

    // Not the recency window: the packer sends those anyway.
    // Careful: slice(0, -0) would be EMPTY, so the window size is subtracted explicitly.
    const searchable = history.slice(0, Math.max(0, history.length - Math.max(0, input.recentWindow)));
    if (searchable.length === 0) return { ranked: [], selected: [] }; // nothing older: no call needed

    const query = await this.embedQuestion(conversationId, question, input.preview === true);
    const model = this.deps.embedder.modelId;
    // The question is a stored message too: keep its vector, so the indexer does not embed it again
    if (input.questionMessageId !== undefined) this.deps.store.saveMessageEmbedding(input.questionMessageId, model, query);

    const vectors = this.deps.store.messageEmbeddings(conversationId, model);
    const scored: { message: Message; score: number }[] = [];
    let otherSize = 0;
    for (const message of searchable) {
      const vector = vectors.get(message.id);
      if (!vector) continue; // not embedded yet
      if (vector.length !== query.length) {
        otherSize += 1; // made by another version of the model: cannot be compared
        continue;
      }
      scored.push({ message, score: cosineSimilarity(query, vector) });
    }
    // Would otherwise be silent: S3 quietly turning into "window only". Said once per start.
    if (otherSize > 0 && !this.warnedDims) {
      this.warnedDims = true;
      console.warn(
        `S3: ${otherSize} stored vector(s) have another size than the question's (${query.length}); the embedding model changed? They are skipped. Delete the old rows from "embeddings" to re-embed them.`,
      );
    }
    // Most similar first; on a tie the newer message wins (it is more likely to be current)
    scored.sort((a, b) => b.score - a.score || b.message.id - a.message.id);

    const ranked = scored.map(({ message, score }) => ({ ...messageItem(message, `similar ${score.toFixed(2)}`), score }));
    return { ranked, selected: ranked.slice(0, this.deps.topK) };
  }

  // One embedding call for the question, recorded as a run (kind "index"), also when it fails.
  // Previews are recorded apart ("preview:vector"), so retrieval statistics count real answers only.
  // S3.5 reuses this ranking with runTag "hybrid", so its calls are counted as its own.
  private async embedQuestion(conversationId: string, question: string, preview: boolean): Promise<Float32Array> {
    const model = this.deps.embedder.modelId;
    const baseRun = {
      conversationId,
      kind: 'index' as const,
      modelId: model,
      providerModel: `ollama/${model}`,
      strategy: `${preview ? 'preview' : 'query'}:${this.deps.runTag ?? VectorStrategy.ID}`, // the question's embedding (not an answer)
      temperature: null,
      estInputTokens: this.deps.tokenCounter.count(question),
      outputTokens: null,
      promptChars: question.length,
      contextMessages: 1,
    };
    const startedAt = this.timer();
    try {
      const { vectors, inputTokens } = await this.deps.embedder.embed([question]);
      const vector = vectors[0];
      if (!vector) throw new EmbeddingError('The embedding server returned no vector', 'invalid_response');
      this.deps.runs.add({ ...baseRun, inputTokens, costUsd: 0, latencyMs: this.timer() - startedAt, status: 'ok', error: null });
      return vector;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.runs.add({ ...baseRun, inputTokens: null, costUsd: null, latencyMs: this.timer() - startedAt, status: 'error', error: message.slice(0, 500) });
      throw err;
    }
  }
}
