import { OpenAICompatibleProvider } from '../providers/openaiCompatible.js';
import type { ModelProvider } from '../providers/types.js';
import type { ConversationLimits } from '../usage/limits.js';
import type { DeleteMode } from '../conversation/settings.js';
import type { MemoryConfig } from '../memory/registry.js';
import type { EmbeddingConfig } from '../embeddings/ollama.js';

// Shapes of models.json. Validation happens in src/config.ts; the core gets plain objects.

export interface ProviderConfig {
  baseUrl: string;
  apiKeyEnv: string | null; // name of the environment variable with the key; null for local servers
  timeoutMs?: number;
}

export interface ModelConfig {
  id: string; // our short name, used in !model and stored with messages and runs
  provider: string; // key in `providers`
  model: string; // the provider's model name
  contextTokens: number; // max tokens we send in one request (prompt + reply)
  maxOutputTokens: number; // reply limit, also reserved in the context budget
  inputPricePerMTok: number; // USD per million input tokens (0 on free tiers)
  outputPricePerMTok: number;
  enabled: boolean; // false = keep the entry in the file but do not use it
  requestsPerDay: number | null; // free-tier quota of the provider for this model (null = unknown/none)
  tokensPerDay: number | null;
  notes?: string;
}

export interface ModelsConfig {
  defaultModel: string;
  defaultTemperature: number;
  defaultDeleteMode: DeleteMode; // what !new does unless a chat chose otherwise with !deletemode
  systemPrompt: string;
  limits: ConversationLimits;
  memory: MemoryConfig; // default memory strategy and recency window
  embedding: EmbeddingConfig | null; // local embedding model (Ollama); null = no embeddings (S3-S5 unavailable)
  providers: Record<string, ProviderConfig>;
  models: ModelConfig[];
}

export interface AvailableModel {
  config: ModelConfig;
  provider: ModelProvider;
}

export interface UnavailableModel {
  config: ModelConfig;
  reason: string;
}

type Env = Record<string, string | undefined>;
export type ProviderFactory = (model: ModelConfig, provider: ProviderConfig, apiKey: string) => ModelProvider;

const defaultFactory: ProviderFactory = (model, provider, apiKey) =>
  new OpenAICompatibleProvider({
    id: model.id,
    baseUrl: provider.baseUrl,
    apiKey,
    model: model.model,
    ...(provider.timeoutMs !== undefined ? { timeoutMs: provider.timeoutMs } : {}),
  });

// Knows which models exist and which can be used right now (their API key is set).
export class ModelRegistry {
  private availableModels = new Map<string, AvailableModel>();
  private unavailableModels: UnavailableModel[] = [];

  constructor(config: ModelsConfig, env: Env, factory: ProviderFactory = defaultFactory) {
    for (const model of config.models) {
      if (!model.enabled) {
        this.unavailableModels.push({ config: model, reason: 'disabled in models.json' });
        continue;
      }
      const provider = config.providers[model.provider];
      if (!provider) {
        this.unavailableModels.push({ config: model, reason: `unknown provider "${model.provider}"` });
        continue;
      }
      const apiKey = provider.apiKeyEnv ? (env[provider.apiKeyEnv] ?? '').trim() : '';
      if (provider.apiKeyEnv && !apiKey) {
        this.unavailableModels.push({ config: model, reason: `${provider.apiKeyEnv} is not set` });
        continue;
      }
      this.availableModels.set(model.id, { config: model, provider: factory(model, provider, apiKey) });
    }
    this.defaultId = this.availableModels.has(config.defaultModel)
      ? config.defaultModel
      : (this.availableModels.keys().next().value ?? null);
  }

  // The configured default if it is usable, otherwise the first usable model, otherwise null
  readonly defaultId: string | null;

  get(id: string): AvailableModel | undefined {
    return this.availableModels.get(id);
  }

  list(): AvailableModel[] {
    return [...this.availableModels.values()];
  }

  unavailable(): UnavailableModel[] {
    return [...this.unavailableModels];
  }
}
