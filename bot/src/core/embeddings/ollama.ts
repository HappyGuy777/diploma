import { EmbeddingError, type Embedder, type EmbeddingResult } from './types.js';

// Settings from models.json ("embedding" block)
export interface EmbeddingConfig {
  enabled: boolean;
  baseUrl: string; // e.g. http://localhost:11434
  model: string; // e.g. bge-m3
  contextTokens: number; // longest input in tokens (bge-m3: 8192)
  timeoutMs: number;
}

// Shape of Ollama's /api/embed answer (only what we use)
type EmbedResponse = { embeddings?: unknown; prompt_eval_count?: unknown };

// Talks to a local Ollama server (POST /api/embed). Facts checked on 2026-12-13 with Ollama 0.40.22:
// - By default Ollama CUTS long input silently (to 2048 tokens, not the model's 8192).
//   We send truncate:false, so a too-long text is an error instead of a silently shortened vector.
// - The model's full 8192 tokens need both num_ctx and num_batch raised; num_ctx alone is not enough.
// - bge-m3 returns 1024 numbers per text, already of length 1.
export class OllamaEmbedder implements Embedder {
  readonly modelId: string;

  constructor(private config: EmbeddingConfig) {
    this.modelId = config.model;
  }

  async embed(texts: string[]): Promise<EmbeddingResult> {
    if (texts.length === 0) return { vectors: [], inputTokens: 0 };

    const body = {
      model: this.config.model,
      input: texts,
      truncate: false,
      options: { num_ctx: this.config.contextTokens, num_batch: this.config.contextTokens },
    };

    let status: number;
    let responseText: string;
    try {
      const res = await fetch(`${this.config.baseUrl.replace(/\/$/, '')}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      status = res.status;
      responseText = await res.text();
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw timedOut
        ? new EmbeddingError(`Embedding model ${this.modelId} timed out`, 'timeout')
        : new EmbeddingError(`Ollama at ${this.config.baseUrl} could not be reached (is it running?)`, 'unavailable');
    }

    if (status < 200 || status >= 300) {
      const tooLong = status === 400 && /exceeds the context length/i.test(responseText);
      throw new EmbeddingError(
        tooLong
          ? `A text is longer than ${this.config.contextTokens} tokens, the limit of ${this.modelId}`
          : `Ollama returned HTTP ${status}: ${responseText.slice(0, 300)}`,
        tooLong ? 'too_long' : 'http',
        status,
      );
    }

    let data: EmbedResponse;
    try {
      data = JSON.parse(responseText) as EmbedResponse;
    } catch {
      throw new EmbeddingError(`Ollama returned a response that is not JSON: ${responseText.slice(0, 200)}`, 'invalid_response');
    }

    return { vectors: this.readVectors(data.embeddings, texts.length), inputTokens: readCount(data.prompt_eval_count) };
  }

  // One vector per text, all the same length, only finite numbers; otherwise the answer is unusable
  private readVectors(raw: unknown, expected: number): Float32Array[] {
    if (!Array.isArray(raw) || raw.length !== expected) {
      throw new EmbeddingError(`Ollama returned ${Array.isArray(raw) ? raw.length : 'no'} vectors for ${expected} texts`, 'invalid_response');
    }
    const vectors = raw.map((vector) => {
      if (!Array.isArray(vector) || vector.length === 0 || !vector.every((x) => typeof x === 'number' && Number.isFinite(x))) {
        throw new EmbeddingError('Ollama returned a vector that is not a list of numbers', 'invalid_response');
      }
      return Float32Array.from(vector as number[]);
    });
    const dims = vectors[0]?.length;
    if (vectors.some((vector) => vector.length !== dims)) {
      throw new EmbeddingError('Ollama returned vectors of different lengths', 'invalid_response');
    }
    return vectors;
  }
}

function readCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
