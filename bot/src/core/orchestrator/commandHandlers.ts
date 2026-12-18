import { startOfUtcDay } from '../usage/limits.js';
import { moneyReport, requestsReport, tokensReport, usageBreakdownReport, usageReport, USAGE_HELP_TEXT, type UsageReportInput } from '../usage/report.js';
import { COMMANDS_TEXT, parseMemoryArguments, type ParsedCommand } from './commands.js';
import {
  availableStrategies,
  memoryConfig,
  resolveActiveModel,
  resolveDeleteMode,
  resolveStrategy,
  resolveTemperature,
  summaryActive,
  summaryModelId,
  type OrchestratorDeps,
} from './deps.js';
import { MEMORY_HELP_TEXT, memoryPreviewText, startSummaryUpdate } from './memory.js';
import { summaryCommand } from './summaryCommand.js';
import { EMBEDDING_STRATEGY_NAMES, findStrategy } from '../memory/registry.js';

const MIN_TEMPERATURE = 0;
const MAX_TEMPERATURE = 2;

// Executes "!" commands and returns the reply text. Commands never call a model.
export class CommandHandlers {
  constructor(private deps: OrchestratorDeps) {}

  async run(conversationId: string, command: ParsedCommand): Promise<string> {
    switch (command.name) {
      case 'commands':
        return `Bot version ${this.deps.botVersion ?? 'unknown'}\n\n${COMMANDS_TEXT}`;
      case 'memory':
        return this.memoryCommand(conversationId, command.rawArgument);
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
      case 'summary':
        return summaryCommand(this.deps, conversationId, command.argument);
      case 'strategy':
        return this.strategyCommand(conversationId, command.argument);
      case 'usage': {
        // Same option rules as `!memory` (-a/--all, -h/--help, a phone dash counts as --)
        const options = parseMemoryArguments(command.rawArgument, 'usage');
        if ('error' in options) return `${options.error}\n\n${USAGE_HELP_TEXT}`;
        if (options.question !== undefined) return `\`!usage\` takes no text, only options.\n\n${USAGE_HELP_TEXT}`;
        if (options.help) return USAGE_HELP_TEXT;
        return options.all ? usageBreakdownReport(this.reportInput(conversationId)) : usageReport(this.reportInput(conversationId));
      }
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
    // The open session ends here ("new"). Messages not grouped yet (e.g. a failed answer) are grouped
    // too, archived ones included; with "delete" a trigger has already removed the sessions
    try {
      this.deps.sessions?.build(conversationId);
    } catch (err) {
      console.error(`Closing the session of ${conversationId} failed`, err);
    }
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

  // ---------- !memory ----------

  private memoryCommand(conversationId: string, rawArgument: string): Promise<string> | string {
    const parsed = parseMemoryArguments(rawArgument);
    if ('error' in parsed) return `${parsed.error}\n\n${MEMORY_HELP_TEXT}`;
    if (parsed.help) return MEMORY_HELP_TEXT;
    return memoryPreviewText(this.deps, conversationId, {
      ...(parsed.question !== undefined ? { question: parsed.question } : {}),
      ...(parsed.all ? { all: true } : {}),
    });
  }

  // ---------- !strategy ----------

  private strategyCommand(conversationId: string, argument: string): string {
    if (argument === '') return this.strategyList(conversationId);

    const previous = resolveStrategy(this.deps, conversationId);
    const wantsDefault = argument.toLowerCase() === 'default';
    const requested = wantsDefault ? undefined : findStrategy(availableStrategies(this.deps), argument);
    if (!wantsDefault && !requested) {
      // The user's text is echoed back: no backticks (cannot break the formatting), short
      const shown = argument.replace(/`/g, "'").slice(0, 40);
      // A strategy that exists but needs a service this setup does not have (S3 and S3.5 need embeddings)
      const needsEmbeddings = EMBEDDING_STRATEGY_NAMES.includes(argument.trim().toLowerCase());
      const why = needsEmbeddings
        ? `Memory strategy \`${shown}\` is not available: it needs embeddings (an enabled "embedding" block in models.json).`
        : `Unknown memory strategy \`${shown}\`.`;
      return `${why}\n\n${this.strategyList(conversationId)}`;
    }

    // Saving null means "follow the default", like !model default
    this.deps.settings.update(conversationId, { strategyId: requested ? requested.id : null });
    const next = resolveStrategy(this.deps, conversationId);
    if (next.id === previous.id) {
      return wantsDefault
        ? `This chat now follows the default strategy ${this.strategyName(conversationId)}.`
        : `This chat already uses ${this.strategyName(conversationId)}.`;
    }

    // Recorded for research like a model switch: where in the conversation it happened
    this.deps.events.add({
      conversationId,
      type: 'strategy_change',
      details: { from: previous.id, to: next.id },
      messageCount: this.messageCount(conversationId),
    });
    startSummaryUpdate(this.deps, conversationId); // S2: summarize the older messages in the background
    return [
      `Memory strategy switched from \`${previous.id}\` (${previous.label}) to \`${next.id}\` (${next.label}): ${next.description}.`,
      'The stored history is unchanged; only what is sent with your next message changes. See `!memory`.',
    ].join('\n');
  }

  private strategyList(conversationId: string): string {
    const active = resolveStrategy(this.deps, conversationId);
    const defaultId = memoryConfig(this.deps).defaultStrategy;
    const lines = availableStrategies(this.deps).map((strategy) => {
      const markers = [strategy.id === active.id ? 'active' : '', strategy.id === defaultId ? 'default' : ''].filter(
        (marker) => marker !== '',
      );
      const markerText = markers.length > 0 ? ` (${markers.join(', ')})` : '';
      return `- \`${strategy.id}\` ${strategy.label}${markerText}: ${strategy.description}`;
    });
    return [
      '**Memory strategies**',
      ...lines,
      `Every strategy also gets the last ${memoryConfig(this.deps).recentWindow} messages (recency window).`,
      '',
      'Switch with `!strategy <name>` (the id or S-number), go back with `!strategy default`.',
    ].join('\n');
  }

  // " (default)" when the chat follows the default; also says when a saved choice no longer exists
  private strategyDefaultNote(conversationId: string, savedId: string | null): string {
    if (savedId === null) return ' (default)';
    if (resolveStrategy(this.deps, conversationId).id === savedId) return '';
    const shown = savedId.replace(/`/g, "'").slice(0, 40);
    return ` (default; the saved strategy \`${shown}\` no longer exists)`;
  }

  private strategyName(conversationId: string): string {
    const strategy = resolveStrategy(this.deps, conversationId);
    return `\`${strategy.id}\` (${strategy.label})`;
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
      `- Memory strategy: ${this.strategyName(conversationId)}${this.strategyDefaultNote(conversationId, savedSettings.strategyId)}`,
      ...(this.deps.summarizer
        ? [
            `- Running summary: ${summaryActive(this.deps, conversationId, resolveStrategy(this.deps, conversationId)) ? 'on' : 'off'}, written by \`${summaryModelId(this.deps, conversationId) ?? 'none'}\`${savedSettings.summaryModelId === null ? ' (default)' : ''} (see \`!summary\`)`,
          ]
        : []),
      `- Context budget: ${budgetLine}`,
      `- System prompt: "${promptPreview}"`,
      `- Messages in this conversation: ${this.messageCount(conversationId)} (archived earlier: ${this.deps.conversations.countArchived(conversationId)})`,
      `- Delete mode for \`!new\`: ${resolveDeleteMode(this.deps, conversationId)}${savedSettings.deleteMode === null ? ' (default)' : ''}`,
      '- See `!model` for all models and `!usage` for usage and limits.',
    ].join('\n');
  }
}
