import type { TokenCounter } from '../context/tokenCounter.js';
import type { EventStore } from '../conversation/events.js';
import type { DeleteMode, SettingsStore } from '../conversation/settings.js';
import type { ConversationStore } from '../conversation/store.js';
import { createStrategies, DEFAULT_MEMORY_CONFIG, findStrategy, type MemoryConfig } from '../memory/registry.js';
import type { MemoryStrategy } from '../memory/types.js';
import type { MessageIndexer } from '../embeddings/indexer.js';
import type { SessionBuilder } from '../sessions/builder.js';
import type { Summarizer } from '../summaries/summarizer.js';
import type { AvailableModel, ModelRegistry } from '../models/registry.js';
import type { ConversationLimits } from '../usage/limits.js';
import type { RunStore } from '../usage/runs.js';

// Everything the orchestrator and the command handlers need, passed in from outside
// (index.ts or tests). This keeps the core free of Mattermost and lets tests use fakes.
export interface OrchestratorDeps {
  conversations: ConversationStore;
  settings: SettingsStore;
  runs: RunStore;
  events: EventStore;
  models: ModelRegistry;
  tokenCounter: TokenCounter;
  systemPrompt: string;
  defaultTemperature: number;
  defaultDeleteMode: DeleteMode;
  limits: ConversationLimits;
  memory?: MemoryConfig; // default strategy and recency window (models.json); built-in defaults if missing
  strategies?: MemoryStrategy[]; // available strategies; createStrategies() if missing
  indexer?: MessageIndexer; // embeds new messages after each answer (background); missing = no embeddings
  sessions?: SessionBuilder; // groups messages into sessions after each answer (for S5); missing = no sessions
  summarizer?: Summarizer; // writes running summaries (S2, `!summary on`); missing = no summaries
  botVersion?: string; // shown by !start / !help (from bot/package.json)
  clock?: () => Date; // current date and time (daily limits), replaceable in tests
  timer?: () => number; // milliseconds for measuring latency, replaceable in tests
}

// The model chosen for this conversation if it is still usable, otherwise the default
export function resolveActiveModel(deps: OrchestratorDeps, conversationId: string): AvailableModel | undefined {
  const chosenModelId = deps.settings.get(conversationId).modelId;
  const chosenModel = chosenModelId ? deps.models.get(chosenModelId) : undefined;
  if (chosenModel) return chosenModel;
  const defaultId = deps.models.defaultId;
  return defaultId ? deps.models.get(defaultId) : undefined;
}

export function resolveDeleteMode(deps: OrchestratorDeps, conversationId: string): DeleteMode {
  return deps.settings.get(conversationId).deleteMode ?? deps.defaultDeleteMode;
}

export function resolveTemperature(deps: OrchestratorDeps, conversationId: string): number {
  return deps.settings.get(conversationId).temperature ?? deps.defaultTemperature;
}

export function memoryConfig(deps: OrchestratorDeps): MemoryConfig {
  return deps.memory ?? DEFAULT_MEMORY_CONFIG;
}

const BUILT_IN_STRATEGIES = createStrategies();

export function availableStrategies(deps: OrchestratorDeps): readonly MemoryStrategy[] {
  return deps.strategies ?? BUILT_IN_STRATEGIES;
}

// The strategy chosen for this conversation (!strategy) if it still exists, otherwise the default.
// Same pattern as resolveActiveModel: a removed strategy never breaks a chat.
export function resolveStrategy(deps: OrchestratorDeps, conversationId: string): MemoryStrategy {
  const strategies = availableStrategies(deps);
  const chosenId = deps.settings.get(conversationId).strategyId;
  const chosen = chosenId ? findStrategy(strategies, chosenId) : undefined;
  const fallback = findStrategy(strategies, memoryConfig(deps).defaultStrategy) ?? strategies[0];
  const strategy = chosen ?? fallback;
  if (!strategy) throw new Error('No memory strategy is configured');
  return strategy;
}

// Is the running summary sent in this chat? Always with S2; with other strategies only after
// `!summary on`; never without a summarizer.
export function summaryActive(deps: OrchestratorDeps, conversationId: string, strategy: MemoryStrategy): boolean {
  if (!deps.summarizer) return false;
  if (strategy.usesSummary) return true;
  return deps.settings.get(conversationId).summaryEnabled === true;
}

// The model that writes this chat's summary: chosen with `!summary model` (if still available),
// else models.json, else the default model
export function summaryModelId(deps: OrchestratorDeps, conversationId: string): string | null {
  const chosen = deps.settings.get(conversationId).summaryModelId;
  if (chosen !== null && deps.models.get(chosen)) return chosen;
  return memoryConfig(deps).summaryModel ?? deps.models.defaultId ?? null;
}
