import { startOfUtcDay } from '../usage/limits.js';
import { moneyReport, requestsReport, tokensReport, usageReport, type UsageReportInput } from '../usage/report.js';
import { COMMANDS_TEXT, type ParsedCommand } from './commands.js';
import {
  MEMORY_STRATEGY,
  resolveActiveModel,
  resolveDeleteMode,
  resolveTemperature,
  type OrchestratorDeps,
} from './deps.js';
import { memoryPreviewText } from './memory.js';

const MIN_TEMPERATURE = 0;
const MAX_TEMPERATURE = 2;

// Executes "!" commands and returns the reply text. Commands never call a model.
export class CommandHandlers {
  constructor(private deps: OrchestratorDeps) {}

  run(conversationId: string, command: ParsedCommand): string {
    switch (command.name) {
      case 'commands':
        return `Bot version ${this.deps.botVersion ?? 'unknown'}\n\n${COMMANDS_TEXT}`;
      case 'memory':
        return memoryPreviewText(this.deps, conversationId);
      case 'new':
        return this.newConversation(conversationId);
      case 'deletemode':
        return this.deleteModeCommand(conversationId, command.argument);
      case 'settings':
        return this.settingsText(conversationId);
      case 'temperature':
        return this.temperatureCommand(conversationId, command.argument);
      case 'model':
        return this.modelCommand(conversationId, command.argument);
      case 'usage':
        return usageReport(this.reportInput(conversationId));
      case 'tokens':
        return tokensReport(this.reportInput(conversationId));
      case 'requests':
        return requestsReport(this.reportInput(conversationId));
      case 'money':
        return moneyReport(this.reportInput(conversationId));
      case 'unknown':
        return `Unknown command \`!${command.rawName}\`.\n\n${COMMANDS_TEXT}`;
    }
  }

  private messageCount(conversationId: string): number {
    return this.deps.conversations.getMessages(conversationId).length;
  }

  private reportInput(conversationId: string): UsageReportInput {
    const now = (this.deps.clock ?? (() => new Date()))();
    return {
      conversationId,
      runs: this.deps.runs,
      models: this.deps.models,
      limits: this.deps.limits,
      startOfToday: startOfUtcDay(now),
    };
  }

  // ---------- !new ----------

  private newConversation(conversationId: string): string {
    // Settings (model, temperature, delete mode), runs and events are always kept.
    // The active history is archived ("keep", default) or deleted ("delete"), depending on !deletemode.
    const mode = resolveDeleteMode(this.deps, conversationId);
    const affectedMessages =
      mode === 'delete' ? this.deps.conversations.clear(conversationId) : this.deps.conversations.archive(conversationId);
    this.deps.events.add({
      conversationId,
      type: 'conversation_reset',
      details: { mode, messages: affectedMessages },
      messageCount: 0,
    });
    const what =
      mode === 'delete'
        ? `${affectedMessages} old message(s) deleted`
        : `${affectedMessages} old message(s) archived (kept for research, not sent to the model)`;
    return `Started a new conversation. ${what}.`;
  }

  // ---------- !deletemode ----------

  private deleteModeCommand(conversationId: string, argument: string): string {
    const requested = argument.toLowerCase();
    if (requested === '') {
      const isDefault = this.deps.settings.get(conversationId).deleteMode === null;
      return `${this.deleteModeDescription(resolveDeleteMode(this.deps, conversationId))}${isDefault ? ' (default)' : ''}\nChange it with \`!deletemode keep\`, \`!deletemode delete\` or \`!deletemode default\`.`;
    }
    if (requested !== 'keep' && requested !== 'delete' && requested !== 'default') {
      return 'Use `!deletemode keep`, `!deletemode delete` or `!deletemode default`.';
    }
    this.deps.settings.update(conversationId, { deleteMode: requested === 'default' ? null : requested });
    // Messages archived earlier are not touched by changing the mode
    return `${this.deleteModeDescription(resolveDeleteMode(this.deps, conversationId))} Messages archived earlier are not affected.`;
  }

  private deleteModeDescription(mode: 'keep' | 'delete'): string {
    return mode === 'keep'
      ? 'Delete mode: **keep**. `!new` archives the old messages (stored for research, never sent to the model again).'
      : 'Delete mode: **delete**. `!new` deletes the old messages for good.';
  }

  // ---------- !model ----------

  private modelCommand(conversationId: string, argument: string): string {
    if (argument === '') return this.modelList(conversationId);

    const previousModelId = resolveActiveModel(this.deps, conversationId)?.config.id ?? null;
    const wantsDefault = argument.toLowerCase() === 'default';
    const requestedModelId = wantsDefault ? this.deps.models.defaultId : argument;

    if (!wantsDefault) {
      const unavailable = this.deps.models.unavailable().find((model) => model.config.id === argument);
      if (unavailable) return `Model \`${argument}\` is not available: ${unavailable.reason}.`;
      if (!this.deps.models.get(argument)) {
        return `Unknown model \`${argument}\`.\n\n${this.modelList(conversationId)}`;
      }
    }

    // Saving null means "follow the default", so a later change of the default applies here too
    this.deps.settings.update(conversationId, { modelId: wantsDefault ? null : argument });

    if (requestedModelId === previousModelId) {
      return `This chat already uses \`${requestedModelId ?? 'no model'}\`.`;
    }

    // Record the switch for research: where in the conversation it happened and from/to which model
    this.deps.events.add({
      conversationId,
      type: 'model_switch',
      details: { from: previousModelId, to: requestedModelId },
      messageCount: this.messageCount(conversationId),
    });

    const newModel = requestedModelId ? this.deps.models.get(requestedModelId) : undefined;
    const budgetNote = newModel
      ? ` Context budget: ${newModel.config.contextTokens} tokens (${newModel.config.maxOutputTokens} reserved for the reply).`
      : '';
    return `Switched this chat from \`${previousModelId ?? 'none'}\` to \`${requestedModelId ?? 'none'}\`. The history is kept and will be sent to the new model.${budgetNote}`;
  }

  private modelList(conversationId: string): string {
    const activeModelId = resolveActiveModel(this.deps, conversationId)?.config.id;
    const available = this.deps.models.list().map(({ config }) => {
      const markers = [
        config.id === activeModelId ? 'active' : '',
        config.id === this.deps.models.defaultId ? 'default' : '',
      ].filter((marker) => marker !== '');
      const markerText = markers.length > 0 ? ` (${markers.join(', ')})` : '';
      return `- \`${config.id}\`${markerText}: ${config.provider} · ${config.model} · ${config.contextTokens} tokens`;
    });
    const unavailable = this.deps.models
      .unavailable()
      .map(({ config, reason }) => `- \`${config.id}\`: ${reason}`);
    return [
      '**Models**',
      ...(available.length > 0 ? available : ['- none available']),
      ...(unavailable.length > 0 ? ['', '**Not available**', ...unavailable] : []),
      '',
      'Switch with `!model <name>`, go back with `!model default`.',
    ].join('\n');
  }

  // ---------- !temperature ----------

  private temperatureCommand(conversationId: string, argument: string): string {
    const previousTemperature = resolveTemperature(this.deps, conversationId);

    if (argument === '') {
      const isDefault = this.deps.settings.get(conversationId).temperature === null;
      return `Temperature is ${previousTemperature}${isDefault ? ' (default)' : ''}.`;
    }

    let newSetting: number | null;
    if (argument.toLowerCase() === 'default') {
      newSetting = null;
    } else {
      // Plain decimal numbers only ("0.3" or "0,3"); Number() alone would also accept "0x1" or "1e0"
      const isPlainNumber = /^\d+([.,]\d+)?$/.test(argument);
      const requested = isPlainNumber ? Number(argument.replace(',', '.')) : Number.NaN;
      if (!Number.isFinite(requested) || requested < MIN_TEMPERATURE || requested > MAX_TEMPERATURE) {
        return `Temperature must be a number from ${MIN_TEMPERATURE} to ${MAX_TEMPERATURE}, for example \`!temperature 0.3\`.`;
      }
      newSetting = requested;
    }

    this.deps.settings.update(conversationId, { temperature: newSetting });
    const newTemperature = resolveTemperature(this.deps, conversationId);
    if (newTemperature !== previousTemperature) {
      this.deps.events.add({
        conversationId,
        type: 'temperature_change',
        details: { from: previousTemperature, to: newTemperature },
        messageCount: this.messageCount(conversationId),
      });
    }
    return newSetting === null
      ? `Temperature reset to the default (${this.deps.defaultTemperature}).`
      : `Temperature set to ${newSetting}. Lower is more focused and repeatable, higher is more varied.`;
  }

  // ---------- !settings ----------

  private settingsText(conversationId: string): string {
    const activeModel = resolveActiveModel(this.deps, conversationId);
    const savedSettings = this.deps.settings.get(conversationId);
    const promptPreview =
      this.deps.systemPrompt.length > 120 ? `${this.deps.systemPrompt.slice(0, 120)}...` : this.deps.systemPrompt;

    const modelLine = activeModel
      ? `\`${activeModel.config.id}\` (${activeModel.config.provider} · ${activeModel.config.model})` +
        (savedSettings.modelId ? '' : ' (default)')
      : 'none available';
    const budgetLine = activeModel
      ? `${activeModel.config.contextTokens} tokens per request, ${activeModel.config.maxOutputTokens} reserved for the reply`
      : '-';

    return [
      '**Current settings**',
      `- Model: ${modelLine}`,
      `- Temperature: ${resolveTemperature(this.deps, conversationId)}${savedSettings.temperature === null ? ' (default)' : ''}`,
      `- Memory strategy: ${MEMORY_STRATEGY}`,
      `- Context budget: ${budgetLine}`,
      `- System prompt: "${promptPreview}"`,
      `- Messages in this conversation: ${this.messageCount(conversationId)} (archived earlier: ${this.deps.conversations.countArchived(conversationId)})`,
      `- Delete mode for \`!new\`: ${resolveDeleteMode(this.deps, conversationId)}${savedSettings.deleteMode === null ? ' (default)' : ''}`,
      '- See `!model` for all models and `!usage` for usage and limits.',
    ].join('\n');
  }
}
