import type { Message } from '../conversation/types.js';
import { ContextTooLargeError, packContext, type PackedContext } from '../memory/packer.js';
import type { MemoryStrategy } from '../memory/types.js';
import type { AvailableModel } from '../models/registry.js';
import { memoryConfig, resolveActiveModel, resolveStrategy, type OrchestratorDeps } from './deps.js';

// What the active memory strategy selects from the stored history for one model call:
// the strategy picks items, the shared packer fits them into the budget.
// Used both for real answers (orchestrator) and for the read-only `!memory` preview,
// so the preview always shows exactly what would be sent.
export async function buildMemoryContext(
  deps: OrchestratorDeps,
  strategy: MemoryStrategy,
  history: Message[],
  model: AvailableModel,
  question?: string,
): Promise<PackedContext> {
  const items = await strategy.select(question === undefined ? { history } : { history, question });
  return packContext(history, items, {
    contextWindowTokens: model.config.contextTokens,
    replyReserveTokens: model.config.maxOutputTokens,
    counter: deps.tokenCounter,
    systemPrompt: deps.systemPrompt,
    // Never below 1: the newest message (the user's question) must always be sent, even with S0.
    // models.json is already checked; this also covers callers that build the config in code (eval harness).
    recentWindow: Math.max(1, memoryConfig(deps).recentWindow),
  });
}

const MAX_SHOWN_MESSAGES = 40; // keeps the reply well below Mattermost's post size limit
const MAX_SHOWN_CHARS = 200; // per message

// Text for `!memory`: which stored messages the next model call would receive. Read-only.
export async function memoryPreviewText(deps: OrchestratorDeps, conversationId: string): Promise<string> {
  const history = deps.conversations.getMessages(conversationId);
  const archived = deps.conversations.countArchived(conversationId);
  const activeStrategy = resolveStrategy(deps, conversationId);
  const strategy = `\`${activeStrategy.id}\` (${activeStrategy.label})`;
  const archivedNote =
    archived > 0 ? `\n${archived} archived message(s) from before \`!new\` are stored but never sent to the model.` : '';

  const model = resolveActiveModel(deps, conversationId);
  if (!model) {
    return `**Memory preview** (read-only)\nStrategy: ${strategy}. No model is available, so nothing is sent. Stored messages: ${history.length}.${archivedNote}`;
  }
  const header = `**Memory preview** (read-only)\nStrategy: ${strategy} · Model: \`${model.config.id}\``;

  if (history.length === 0) {
    return `${header}\nMemory is empty: the next message is sent with only the system prompt (see \`!settings\`).${archivedNote}`;
  }

  let context: PackedContext;
  try {
    context = await buildMemoryContext(deps, activeStrategy, history, model);
  } catch (err) {
    if (err instanceof ContextTooLargeError) {
      return `${header}\nNothing fits into the context window of this model: ${err.message}.${archivedNote}`;
    }
    throw err;
  }

  // The stored messages that were selected, in chronological order, numbered by their position in the
  // history (for S1 an unbroken run of the newest; for S3 later, scattered older messages too)
  const sentIds = new Set(context.included.map((item) => item.message.id));
  const numbered = history.map((message, index) => ({ message, number: index + 1 }));
  const sent = numbered.filter(({ message }) => sentIds.has(message.id));
  const sentCount = sent.length;
  const budget = model.config.contextTokens - model.config.maxOutputTokens;
  const shown = sent.slice(-MAX_SHOWN_MESSAGES);
  const hiddenCount = sent.length - shown.length;

  const lines = shown.map(({ message, number }) => {
    const who = message.role === 'assistant' && message.modelId ? `assistant (${message.modelId})` : message.role;
    return `[${number}] ${who}: ${previewOf(message.content)}`;
  });

  return [
    header,
    `Sent with your next message: system prompt + ${sentCount} of ${history.length} stored message(s), about ${context.estimatedTokens} of ${budget} tokens (${model.config.contextTokens} context − ${model.config.maxOutputTokens} reserved for the reply).`,
    context.droppedCount > 0
      ? `${context.droppedCount} older message(s) no longer fit and are not sent (they stay stored).`
      : 'All stored messages fit.',
    'Your next message also needs room, so the oldest messages below may drop out.' + archivedNote,
    hiddenCount > 0 ? `_Showing the newest ${shown.length}; ${hiddenCount} earlier sent message(s) not shown here._` : '',
    // A code block: stored text is shown as plain text, so @mentions and Markdown in it have no effect
    '```text',
    ...lines,
    '```',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

// One line per message, shortened; runs of backticks are replaced so stored text cannot close the code block
function previewOf(content: string): string {
  const oneLine = content.replace(/\s+/g, ' ').trim().replace(/`{3,}/g, "'''");
  const characters = Array.from(oneLine); // whole characters, so an emoji is never cut in half
  return characters.length > MAX_SHOWN_CHARS ? `${characters.slice(0, MAX_SHOWN_CHARS).join('')}…` : oneLine;
}
