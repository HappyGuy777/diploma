import { ContextTooLargeError } from '../memory/packer.js';
import type { AvailableModel } from '../models/registry.js';
import { ProviderError } from '../providers/types.js';
import { checkLimits, startOfUtcDay, type LimitCheckResult } from '../usage/limits.js';
import { computeCost, nonAsciiShare } from '../usage/runs.js';
import { CommandHandlers } from './commandHandlers.js';
import { parseCommand } from './commands.js';
import { resolveActiveModel, resolveStrategy, resolveTemperature, type OrchestratorDeps } from './deps.js';
import type { MessageAuthor } from '../conversation/types.js';
import { buildMemoryContext, runStrategyLabel, startSummaryUpdate, type MemoryContext } from './memory.js';
import { KeyedQueue } from './queue.js';

export type { OrchestratorDeps } from './deps.js';

// Runs the pipeline for one incoming message and returns the reply text.
// Used by the Mattermost adapter now and by the evaluation harness later.
//
//   message ─► command? ─► CommandHandlers
//          └─► store ─► model + temperature ─► daily limits ─► build context ─► call model
//                    ─► store reply ─► record run ─► warnings near limits
export class Orchestrator {
  private queue = new KeyedQueue();
  private commands: CommandHandlers;
  private clock: () => Date;
  private timer: () => number;

  constructor(private deps: OrchestratorDeps) {
    this.commands = new CommandHandlers(deps);
    this.clock = deps.clock ?? (() => new Date());
    this.timer = deps.timer ?? (() => performance.now());
  }

  // Messages of the same conversation are handled one after another (see KeyedQueue).
  // author: who wrote the message, built by the platform adapter (optional: the eval harness
  // and older callers may not know it; the message is then stored with an unknown author).
  handleMessage(conversationId: string, text: string, author?: MessageAuthor): Promise<string> {
    return this.queue.run(conversationId, () => this.process(conversationId, text, author));
  }

  private async process(conversationId: string, text: string, author: MessageAuthor | undefined): Promise<string> {
    const command = parseCommand(text);
    if (command) return this.commands.run(conversationId, command);
    return this.answer(conversationId, text, author);
  }

  // ---------- normal messages ----------

  private async answer(conversationId: string, userText: string, author: MessageAuthor | undefined): Promise<string> {
    const { conversations, runs } = this.deps;
    const question = conversations.addMessage({ conversationId, role: 'user', content: userText, ...(author ? { author } : {}) });

    const activeModel = resolveActiveModel(this.deps, conversationId);
    if (!activeModel) return this.noModelText();
    const modelConfig = activeModel.config;
    const temperature = resolveTemperature(this.deps, conversationId);

    // Daily limits are checked before calling the model; the user's message stays stored
    const limitsBefore = this.checkDailyLimits(conversationId, activeModel);
    if (!limitsBefore.allowed) {
      return `${limitsBefore.blockedReason}\nYou can switch to another model with \`!model\`, or check \`!usage\`.`;
    }

    // The memory strategy picks what is sent (the same function backs the `!memory` preview)
    const strategy = resolveStrategy(this.deps, conversationId);
    let context: MemoryContext;
    try {
      context = await buildMemoryContext(this.deps, strategy, conversationId, conversations.getMessages(conversationId), activeModel, {
        question: userText,
        questionMessageId: question.id,
      });
    } catch (err) {
      if (err instanceof ContextTooLargeError) {
        return 'Your message is too long for the current model. Please shorten it or start over with `!new`.';
      }
      throw err;
    }

    // The strategy could not search (e.g. Ollama is down): the answer uses only the recency window.
    // Marked in the run, so experiments can leave these answers out.
    if (context.fallbackReason !== null) {
      console.warn(`Memory strategy ${strategy.id} fell back to the recency window: ${context.fallbackReason}`);
    }
    const promptText = context.messages.map((message) => message.content).join('\n');
    const systemMessages = context.messages.filter((message) => message.role === 'system').length;
    const baseRun = {
      conversationId,
      kind: 'answer' as const,
      modelId: modelConfig.id,
      providerModel: modelConfig.model,
      strategy: runStrategyLabel(strategy, context),
      temperature,
      estInputTokens: context.estimatedTokens,
      promptChars: promptText.length,
      promptNonAsciiShare: nonAsciiShare(promptText),
      contextMessages: context.messages.length - systemMessages,
      droppedMessages: context.droppedCount,
    };

    // Only the model call is inside try/catch: a failure in our own code afterwards must not be
    // recorded as a failed model call (it surfaces as a normal error instead).
    const startedAt = this.timer();
    let result;
    try {
      result = await activeModel.provider.generate(context.messages, {
        temperature,
        maxTokens: modelConfig.maxOutputTokens,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      runs.add({
        ...baseRun,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        latencyMs: this.timer() - startedAt,
        status: 'error',
        error: errorMessage.slice(0, 500),
      });
      // The user's message stays stored; it will be part of the context next time.
      return this.friendlyProviderError(modelConfig.id, err);
    }
    const latencyMs = this.timer() - startedAt;
    const replyText = result.text.trim();

    conversations.addMessage({ conversationId, role: 'assistant', content: replyText, modelId: modelConfig.id });
    runs.add({
      ...baseRun,
      inputTokens: result.usage?.inputTokens ?? null,
      outputTokens: result.usage?.outputTokens ?? null,
      costUsd: computeCost(result.usage, {
        inputPerMTok: modelConfig.inputPricePerMTok,
        outputPerMTok: modelConfig.outputPricePerMTok,
      }),
      latencyMs,
      status: 'ok',
      error: null,
    });

    // Memory maintenance. Sessions: quick database work, done now (no model call).
    // Embeddings: in the background, not awaited, so the user never waits for them.
    // Failures are logged and caught up with the next message; they never cost the user the reply.
    this.buildSessions(conversationId);
    this.startIndexing(conversationId);
    startSummaryUpdate(this.deps, conversationId); // only if the chat uses the running summary

    // Check again with this call included: warn when a limit is close, or say that it is now reached
    const limitsAfter = this.checkDailyLimits(conversationId, activeModel);
    const notes = limitsAfter.allowed ? limitsAfter.warnings : [limitsAfter.blockedReason ?? ''];
    return notes.length > 0 ? `${replyText}\n\n_Note: ${notes.join(' ')}_` : replyText;
  }

  private buildSessions(conversationId: string): void {
    try {
      this.deps.sessions?.build(conversationId);
    } catch (err) {
      console.error(`Building sessions for ${conversationId} failed`, err);
    }
  }

  private startIndexing(conversationId: string): void {
    const indexer = this.deps.indexer;
    if (!indexer) return;
    void indexer
      .indexConversation(conversationId)
      .then((result) => {
        if (result.error) console.error(`Indexing ${conversationId} stopped: ${result.error}`);
      })
      .catch((err) => console.error(`Indexing ${conversationId} failed`, err));
  }

  private checkDailyLimits(conversationId: string, activeModel: AvailableModel): LimitCheckResult {
    const startOfToday = startOfUtcDay(this.clock());
    return checkLimits({
      modelId: activeModel.config.id,
      modelQuota: {
        requestsPerDay: activeModel.config.requestsPerDay,
        tokensPerDay: activeModel.config.tokensPerDay,
      },
      modelUsageToday: this.deps.runs.modelTotals(activeModel.config.id, startOfToday),
      conversationLimits: this.deps.limits,
      conversationUsageToday: this.deps.runs.conversationTotals(conversationId, startOfToday),
    });
  }

  // Turns provider failures into short explanations for the user (details are in the runs table and logs)
  private friendlyProviderError(modelId: string, err: unknown): string {
    if (err instanceof ProviderError) {
      switch (err.reason) {
        case 'timeout':
        case 'network':
          return `Model \`${modelId}\` did not respond (timeout or network problem). Please try again.`;
        case 'reply_limit':
          return `Model \`${modelId}\` used up its reply length before writing an answer (reasoning models think first). Try a shorter question, or raise "maxOutputTokens" in models.json.`;
        case 'empty_response':
          return `Model \`${modelId}\` returned an empty answer. Please try again or rephrase.`;
        case 'invalid_response':
          return `Model \`${modelId}\` returned an unexpected response. Please try again later or switch with \`!model\`.`;
        case 'http':
          break; // explained below by status code
      }
      if (err.status === 429) {
        return `Model \`${modelId}\` hit its rate limit (free tiers have per-minute and per-day limits). Please try again later or switch with \`!model\`.`;
      }
      if (err.status === 401 || err.status === 403) {
        return `Model \`${modelId}\` rejected the API key. Check the key in bot/.env and restart the bot.`;
      }
      return `Model \`${modelId}\` returned an error (HTTP ${err.status}). Please try again later or switch with \`!model\`.`;
    }
    console.error('Unexpected error while generating a reply', err);
    return 'Something went wrong while generating the reply. Please try again.';
  }

  private noModelText(): string {
    const missing = this.deps.models
      .unavailable()
      .map((model) => `- \`${model.config.id}\`: ${model.reason}`)
      .join('\n');
    return [
      'No AI model is available yet, so I cannot answer.',
      'Add an API key to bot/.env and restart the bot (see docs/setup-guide.md).',
      missing ? `\nConfigured models:\n${missing}` : '',
    ].join('\n');
  }
}
