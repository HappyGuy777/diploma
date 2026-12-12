import type { TokenCounter } from '../context/tokenCounter.js';
import type { EventStore } from '../conversation/events.js';
import type { DeleteMode, SettingsStore } from '../conversation/settings.js';
import type { ConversationStore } from '../conversation/store.js';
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
  botVersion?: string; // shown by !start / !help (from bot/package.json)
  clock?: () => Date; // current date and time (daily limits), replaceable in tests
  timer?: () => number; // milliseconds for measuring latency, replaceable in tests
}

// The only memory strategy that exists so far. Recorded in every run so later
// experiments can compare strategies.
export const MEMORY_STRATEGY = 'last-n';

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
