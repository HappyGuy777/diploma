// Reads and checks bot/models.json (models, prices, limits, system prompt; no secrets).
// Kept apart from config.ts so tests can import it without a .env file.
import { readFileSync } from 'node:fs';
import type { ModelConfig, ModelsConfig, ProviderConfig } from './core/models/registry.js';
import type { ConversationLimits } from './core/usage/limits.js';
import { DEFAULT_MEMORY_CONFIG, EMBEDDING_STRATEGY_IDS, STRATEGY_IDS, type MemoryConfig } from './core/memory/registry.js';
import type { EmbeddingConfig } from './core/embeddings/ollama.js';
import { summaryCallTokens } from './core/summaries/summarizer.js';

// ---------- models.json loading with clear error messages ----------

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(obj: Json, key: string, where: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${where}: "${key}" must be a non-empty text`);
  return value;
}

function readNumber(obj: Json, key: string, where: string, min = 0): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    throw new Error(`${where}: "${key}" must be a number >= ${min}`);
  }
  return value;
}

// Optional limit: missing or null = no limit; otherwise a number >= 1
function readOptionalLimit(obj: Json, key: string, where: string): number | null {
  if (obj[key] === undefined || obj[key] === null) return null;
  return readNumber(obj, key, where, 1);
}

// Optional "memory" block; missing keys use the built-in defaults (last-n, 4 recent messages)
function parseMemory(raw: unknown): MemoryConfig {
  if (raw === undefined) return { ...DEFAULT_MEMORY_CONFIG };
  const where = 'models.json "memory"';
  if (!isObject(raw)) throw new Error(`${where} must be an object`);
  const defaultStrategy = raw['defaultStrategy'] === undefined ? DEFAULT_MEMORY_CONFIG.defaultStrategy : readString(raw, 'defaultStrategy', where);
  if (!STRATEGY_IDS.includes(defaultStrategy)) {
    throw new Error(`${where}: "defaultStrategy" must be one of ${STRATEGY_IDS.join(', ')}`);
  }
  const recentWindow = raw['recentWindow'] === undefined ? DEFAULT_MEMORY_CONFIG.recentWindow : readNumber(raw, 'recentWindow', where);
  // At least 1: the newest message is the user's question, and it must always be sent
  if (!Number.isInteger(recentWindow) || recentWindow < 1 || recentWindow > 50) {
    throw new Error(`${where}: "recentWindow" must be a whole number from 1 to 50`);
  }
  const topK = raw['topK'] === undefined ? DEFAULT_MEMORY_CONFIG.topK : readNumber(raw, 'topK', where);
  if (!Number.isInteger(topK) || topK < 1 || topK > 50) {
    throw new Error(`${where}: "topK" must be a whole number from 1 to 50`);
  }
  const sessionGapMinutes =
    raw['sessionGapMinutes'] === undefined ? DEFAULT_MEMORY_CONFIG.sessionGapMinutes : readNumber(raw, 'sessionGapMinutes', where);
  if (!Number.isInteger(sessionGapMinutes) || sessionGapMinutes < 1 || sessionGapMinutes > 1440) {
    throw new Error(`${where}: "sessionGapMinutes" must be a whole number from 1 to 1440 (one day)`);
  }
  const sessionMaxTokens =
    raw['sessionMaxTokens'] === undefined ? DEFAULT_MEMORY_CONFIG.sessionMaxTokens : readNumber(raw, 'sessionMaxTokens', where);
  if (!Number.isInteger(sessionMaxTokens) || sessionMaxTokens < 100 || sessionMaxTokens > 100_000) {
    throw new Error(`${where}: "sessionMaxTokens" must be a whole number from 100 to 100000`);
  }
  const summaryModel = raw['summaryModel'] === undefined || raw['summaryModel'] === null ? null : readString(raw, 'summaryModel', where);
  const summaryChunkTokens =
    raw['summaryChunkTokens'] === undefined ? DEFAULT_MEMORY_CONFIG.summaryChunkTokens : readNumber(raw, 'summaryChunkTokens', where);
  if (!Number.isInteger(summaryChunkTokens) || summaryChunkTokens < 100 || summaryChunkTokens > 20_000) {
    throw new Error(`${where}: "summaryChunkTokens" must be a whole number from 100 to 20000`);
  }
  const summaryMaxTokens =
    raw['summaryMaxTokens'] === undefined ? DEFAULT_MEMORY_CONFIG.summaryMaxTokens : readNumber(raw, 'summaryMaxTokens', where);
  if (!Number.isInteger(summaryMaxTokens) || summaryMaxTokens < 50 || summaryMaxTokens > 4000) {
    throw new Error(`${where}: "summaryMaxTokens" must be a whole number from 50 to 4000`);
  }
  // S3.5 (hybrid retrieval); docs/research/s3.5-hybrid.md explains each value
  const hybridRrfK = raw['hybridRrfK'] === undefined ? DEFAULT_MEMORY_CONFIG.hybridRrfK : readNumber(raw, 'hybridRrfK', where);
  if (!Number.isInteger(hybridRrfK) || hybridRrfK < 0 || hybridRrfK > 100) {
    throw new Error(`${where}: "hybridRrfK" must be a whole number from 0 to 100`);
  }
  const hybridMaxHits = raw['hybridMaxHits'] === undefined ? DEFAULT_MEMORY_CONFIG.hybridMaxHits : readNumber(raw, 'hybridMaxHits', where);
  if (!Number.isInteger(hybridMaxHits) || hybridMaxHits < 1 || hybridMaxHits > 100) {
    throw new Error(`${where}: "hybridMaxHits" must be a whole number from 1 to 100`);
  }
  const hybridNeighbours =
    raw['hybridNeighbours'] === undefined ? DEFAULT_MEMORY_CONFIG.hybridNeighbours : readNumber(raw, 'hybridNeighbours', where);
  if (!Number.isInteger(hybridNeighbours) || hybridNeighbours < 0 || hybridNeighbours > 5) {
    throw new Error(`${where}: "hybridNeighbours" must be a whole number from 0 to 5`);
  }
  const hybridBotWeight =
    raw['hybridBotWeight'] === undefined ? DEFAULT_MEMORY_CONFIG.hybridBotWeight : readNumber(raw, 'hybridBotWeight', where);
  if (!(hybridBotWeight >= 0 && hybridBotWeight <= 1)) {
    throw new Error(`${where}: "hybridBotWeight" must be a number from 0 to 1`);
  }
  return {
    defaultStrategy,
    recentWindow,
    topK,
    sessionGapMinutes,
    sessionMaxTokens,
    summaryModel,
    summaryChunkTokens,
    summaryMaxTokens,
    hybridRrfK,
    hybridMaxHits,
    hybridNeighbours,
    hybridBotWeight,
  };
}

// Optional "embedding" block (local Ollama). Missing = no embeddings.
function parseEmbedding(raw: unknown): EmbeddingConfig | null {
  if (raw === undefined) return null;
  const where = 'models.json "embedding"';
  if (!isObject(raw)) throw new Error(`${where} must be an object`);
  const enabled = raw['enabled'] ?? true;
  if (typeof enabled !== 'boolean') throw new Error(`${where}: "enabled" must be true or false`);
  const baseUrl = readString(raw, 'baseUrl', where);
  if (!/^https?:\/\//.test(baseUrl)) throw new Error(`${where}: "baseUrl" must start with http:// or https://`);
  const contextTokens = readNumber(raw, 'contextTokens', where, 1);
  const timeoutMs = raw['timeoutMs'] === undefined ? 30_000 : readNumber(raw, 'timeoutMs', where, 1000);
  if (!Number.isInteger(contextTokens)) throw new Error(`${where}: "contextTokens" must be a whole number`);
  return { enabled, baseUrl, model: readString(raw, 'model', where), contextTokens, timeoutMs };
}

function parseLimits(raw: unknown): ConversationLimits {
  const where = 'models.json limits';
  if (raw === undefined) return { tokensPerDay: null, usdPerDay: null, warnAtFraction: 0.8 };
  if (!isObject(raw)) throw new Error(`${where} must be an object`);
  const warnAtFraction = raw['warnAtFraction'] === undefined ? 0.8 : readNumber(raw, 'warnAtFraction', where);
  // 0 would warn after every reply; above 1 would never warn before blocking
  if (warnAtFraction <= 0 || warnAtFraction > 1) {
    throw new Error(`${where}: "warnAtFraction" must be above 0 and at most 1`);
  }
  const usdPerDay = raw['usdPerDayPerConversation'];
  if (usdPerDay !== undefined && usdPerDay !== null && (typeof usdPerDay !== 'number' || !(usdPerDay > 0))) {
    throw new Error(`${where}: "usdPerDayPerConversation" must be a positive number or null`);
  }
  return {
    tokensPerDay: readOptionalLimit(raw, 'tokensPerDayPerConversation', where),
    usdPerDay: typeof usdPerDay === 'number' ? usdPerDay : null,
    warnAtFraction,
  };
}

function parseProvider(name: string, raw: unknown): ProviderConfig {
  const where = `models.json providers.${name}`;
  if (!isObject(raw)) throw new Error(`${where} must be an object`);
  const apiKeyEnv = raw['apiKeyEnv'];
  if (apiKeyEnv !== null && (typeof apiKeyEnv !== 'string' || apiKeyEnv === '')) {
    throw new Error(`${where}: "apiKeyEnv" must be an environment variable name or null`);
  }
  const provider: ProviderConfig = { baseUrl: readString(raw, 'baseUrl', where), apiKeyEnv };
  if (raw['timeoutMs'] !== undefined) provider.timeoutMs = readNumber(raw, 'timeoutMs', where, 1);
  return provider;
}

function parseModel(raw: unknown, index: number): ModelConfig {
  const where = `models.json models[${index}]`;
  if (!isObject(raw)) throw new Error(`${where} must be an object`);
  const model: ModelConfig = {
    id: readString(raw, 'id', where),
    provider: readString(raw, 'provider', where),
    model: readString(raw, 'model', where),
    contextTokens: readNumber(raw, 'contextTokens', where, 1),
    maxOutputTokens: readNumber(raw, 'maxOutputTokens', where, 1),
    inputPricePerMTok: readNumber(raw, 'inputPricePerMTok', where),
    outputPricePerMTok: readNumber(raw, 'outputPricePerMTok', where),
    // Optional in the file; a model is used unless "enabled": false
    enabled: raw['enabled'] !== false,
    requestsPerDay: readOptionalLimit(raw, 'requestsPerDay', where),
    tokensPerDay: readOptionalLimit(raw, 'tokensPerDay', where),
  };
  if (typeof raw['notes'] === 'string') model.notes = raw['notes'];
  if (model.maxOutputTokens >= model.contextTokens) {
    throw new Error(`${where}: "maxOutputTokens" must be smaller than "contextTokens"`);
  }
  return model;
}

// Exported separately so tests can check validation without reading a file
export function parseModelsConfig(raw: unknown): ModelsConfig {
  if (!isObject(raw)) throw new Error('models.json must contain a JSON object');
  const where = 'models.json';

  const rawProviders = raw['providers'];
  if (!isObject(rawProviders)) throw new Error(`${where}: "providers" must be an object`);
  const providers: Record<string, ProviderConfig> = {};
  for (const [name, value] of Object.entries(rawProviders)) providers[name] = parseProvider(name, value);

  const rawModels = raw['models'];
  if (!Array.isArray(rawModels)) throw new Error(`${where}: "models" must be a list`);
  const models = rawModels.map(parseModel);
  const ids = new Set<string>();
  for (const m of models) {
    if (ids.has(m.id)) throw new Error(`${where}: model id "${m.id}" is used twice`);
    ids.add(m.id);
  }

  const defaultModel = readString(raw, 'defaultModel', where);
  if (!ids.has(defaultModel)) throw new Error(`${where}: "defaultModel" "${defaultModel}" is not in the models list`);
  const defaultTemperature = readNumber(raw, 'defaultTemperature', where);
  if (defaultTemperature > 2) throw new Error(`${where}: "defaultTemperature" must be between 0 and 2`);

  // Optional; "keep" (archive on !new) unless the file says "delete"
  const rawDeleteMode = raw['defaultDeleteMode'] ?? 'keep';
  if (rawDeleteMode !== 'keep' && rawDeleteMode !== 'delete') {
    throw new Error(`${where}: "defaultDeleteMode" must be "keep" or "delete"`);
  }

  const memory = parseMemory(raw['memory']);
  const embedding = parseEmbedding(raw['embedding']);
  // The summary model must be one of the models, and a summary call (chunk + previous summary +
  // instructions) must fit into its context window
  const summaryModel = models.find((m) => m.id === (memory.summaryModel ?? defaultModel));
  if (!summaryModel) throw new Error(`${where}: "memory.summaryModel" "${memory.summaryModel}" is not in the models list`);
  if (summaryCallTokens({ chunkTokens: memory.summaryChunkTokens, maxTokens: memory.summaryMaxTokens }) > summaryModel.contextTokens - summaryModel.maxOutputTokens) {
    throw new Error(
      `${where}: "memory.summaryChunkTokens" + 2 x "summaryMaxTokens" (+ about 500 for instructions) must fit into the context of "${summaryModel.id}" (${summaryModel.contextTokens} - ${summaryModel.maxOutputTokens} for its reply)`,
    );
  }
  // A default strategy that searches by meaning (S3, S3.5) cannot work without embeddings
  if (EMBEDDING_STRATEGY_IDS.includes(memory.defaultStrategy) && !embedding?.enabled) {
    throw new Error(`${where}: "memory.defaultStrategy" "${memory.defaultStrategy}" needs an enabled "embedding" block`);
  }

  return {
    defaultModel,
    defaultTemperature,
    defaultDeleteMode: rawDeleteMode,
    systemPrompt: readString(raw, 'systemPrompt', where),
    limits: parseLimits(raw['limits']),
    memory,
    embedding,
    providers,
    models,
  };
}

export function loadModelsConfig(path: string): ModelsConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`Cannot read the models file at ${path} (set MODELS_CONFIG in bot/.env or create bot/models.json)`);
  }
  return parseModelsConfig(JSON.parse(text));
}
