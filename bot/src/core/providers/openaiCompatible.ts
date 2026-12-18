import {
  ProviderError,
  type ChatMessage,
  type GenerateOptions,
  type GenerateResult,
  type ModelProvider,
  type Usage,
} from './types.js';

export interface OpenAICompatibleOptions {
  id: string;
  baseUrl: string; // for example https://api.example.com/v1
  apiKey: string; // may be empty for local servers
  model: string;
  timeoutMs?: number;
}

// The parts of the response we read; everything is checked at runtime
type ChatCompletionResponse = {
  choices?: { message?: { content?: unknown }; finish_reason?: unknown }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
};

export class OpenAICompatibleProvider implements ModelProvider {
  readonly id: string;

  constructor(private opts: OpenAICompatibleOptions) {
    this.id = opts.id;
  }

  async generate(messages: ChatMessage[], options: GenerateOptions = {}): Promise<GenerateResult> {
    const url = `${this.opts.baseUrl.replace(/\/+$/, '')}/chat/completions`;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.opts.apiKey) headers['Authorization'] = `Bearer ${this.opts.apiKey}`;

    // Only send optional settings that are set, so providers use their own defaults otherwise
    const body: Record<string, unknown> = { model: this.opts.model, messages };
    if (options.temperature !== undefined) body['temperature'] = options.temperature;
    if (options.maxTokens !== undefined) body['max_tokens'] = options.maxTokens;
    if (options.seed !== undefined) body['seed'] = options.seed;

    // The timeout covers the whole exchange: connecting AND downloading the body
    let status: number;
    let responseText: string;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 60_000),
      });
      status = res.status;
      responseText = await res.text();
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new ProviderError(
        `Provider ${this.id} ${timedOut ? 'timed out' : 'could not be reached'}`,
        this.id,
        null,
        timedOut ? 'timeout' : 'network',
      );
    }

    if (status < 200 || status >= 300) {
      // Never include the API key in error messages (some providers echo the key they received)
      throw new ProviderError(
        `Provider ${this.id} returned HTTP ${status}: ${this.redact(responseText).slice(0, 500)}`,
        this.id,
        status,
        'http',
      );
    }

    let data: ChatCompletionResponse;
    try {
      data = JSON.parse(responseText) as ChatCompletionResponse;
    } catch {
      throw new ProviderError(
        `Provider ${this.id} returned a response that is not JSON: ${this.redact(responseText).slice(0, 200)}`,
        this.id,
        null,
        'invalid_response',
      );
    }

    const choice = data.choices?.[0];
    const text = choice?.message?.content;
    if (typeof text !== 'string' || text.trim() === '') {
      // Reasoning models can spend the whole reply budget on hidden reasoning (finish_reason "length")
      const ranOutOfTokens = choice?.finish_reason === 'length';
      throw new ProviderError(
        `Provider ${this.id} returned no message content${ranOutOfTokens ? ' (reply token limit reached)' : ''}`,
        this.id,
        null,
        ranOutOfTokens ? 'reply_limit' : 'empty_response',
      );
    }

    let usage: Usage | null = null;
    const u = data.usage;
    if (u && typeof u.prompt_tokens === 'number' && typeof u.completion_tokens === 'number') {
      usage = { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens };
    }

    return { text, usage, modelId: this.opts.model };
  }

  // Replaces the API key with "[redacted]" wherever it appears in a text that may be logged or stored
  private redact(text: string): string {
    return this.opts.apiKey ? text.split(this.opts.apiKey).join('[redacted]') : text;
  }
}
