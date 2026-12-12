import type { Role } from '../conversation/types.js';

// What we send to a model: provider-neutral
export interface ChatMessage {
  role: Role;
  content: string;
}

// Optional generation settings. Only the ones that are set are sent to the provider.
export interface GenerateOptions {
  temperature?: number; // 0 = most deterministic (used in experiments)
  maxTokens?: number; // upper limit for the reply length
  seed?: number; // repeatable sampling where the provider supports it
}

// Token counts as reported by the provider (used for cost tracking)
export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface GenerateResult {
  text: string;
  usage: Usage | null; // null when the provider does not report usage
  modelId: string; // the provider's model name
}

// Every provider adapter (OpenAI-compatible, Ollama, Claude, ...) implements this.
export interface ModelProvider {
  readonly id: string; // our own name for it, for example "groq-gpt-oss-20b"
  generate(messages: ChatMessage[], options?: GenerateOptions): Promise<GenerateResult>;
}

// Why a provider call failed, so the orchestrator can explain it to the user:
//   http             - the provider answered with an HTTP error (see `status`, e.g. 429, 401)
//   timeout          - no complete answer within the time limit
//   network          - the server could not be reached
//   invalid_response - the answer was not the expected JSON
//   empty_response   - the answer had no text
//   reply_limit      - no text because the reply token limit was used up (common with reasoning models)
export type ProviderErrorReason = 'http' | 'timeout' | 'network' | 'invalid_response' | 'empty_response' | 'reply_limit';

// Error thrown by provider adapters. `status` is the HTTP status when there was one.
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly providerId: string,
    readonly status: number | null,
    readonly reason: ProviderErrorReason = status === null ? 'network' : 'http',
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}
