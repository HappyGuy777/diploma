// Embeddings: text -> a list of numbers (a vector) that captures its meaning, so texts with
// similar meaning get vectors pointing in a similar direction (high cosine similarity).
// Used by S3 (and later S4/S5) to find stored messages that are relevant to a question.
//
// One fixed embedding model for the whole study (docs/decisions.md): bge-m3 through a local Ollama.

export interface EmbeddingResult {
  vectors: Float32Array[]; // one per input text, same order; all of the same length
  inputTokens: number | null; // tokens the model read in total, if the server reports it
}

export interface Embedder {
  readonly modelId: string; // stored with every vector: vectors of different models must never be compared
  embed(texts: string[]): Promise<EmbeddingResult>;
}

// Why an embedding call failed:
//   too_long         - a text is longer than the model's input limit (never cut silently)
//   unavailable      - the server could not be reached (Ollama not running?)
//   timeout          - no answer within the time limit
//   http             - another HTTP error (see `status`)
//   invalid_response - the answer was not the expected JSON
export type EmbeddingErrorReason = 'too_long' | 'unavailable' | 'timeout' | 'http' | 'invalid_response';

export class EmbeddingError extends Error {
  constructor(
    message: string,
    readonly reason: EmbeddingErrorReason,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'EmbeddingError';
  }
}

// Cosine similarity: 1 = same direction (same meaning), about 0 = unrelated.
// bge-m3 vectors from Ollama already have length 1, but dividing by the lengths keeps this
// correct for any model.
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new Error(`Vectors have different lengths (${a.length} vs ${b.length})`);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  return normA === 0 || normB === 0 ? 0 : dot / Math.sqrt(normA * normB);
}
