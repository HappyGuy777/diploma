import { buildContext, ContextTooLargeError, type BuiltContext } from '../context/builder.js';
import type { Message } from '../conversation/types.js';
import type { AvailableModel } from '../models/registry.js';
import { MEMORY_STRATEGY, resolveActiveModel, type OrchestratorDeps } from './deps.js';

// What the active memory strategy selects from the stored history for one model call.
// Used both for real answers (orchestrator) and for the read-only `!memory` preview,
// so the preview always shows exactly what would be sent.
export function buildMemoryContext(deps: OrchestratorDeps, history: Message[], model: AvailableModel): BuiltContext {
  // Strategy "last-n" (S1): newest messages that fit, keeping room for the reply
  return buildContext(history, {
    contextWindowTokens: model.config.contextTokens,
    replyReserveTokens: model.config.maxOutputTokens,
    counter: deps.tokenCounter,
    systemPrompt: deps.systemPrompt,
  });
}

// Short names used in the thesis (docs/memory-strategies.md)
const STRATEGY_LABELS: Record<string, string> = { 'last-n': 'S1' };

const MAX_SHOWN_MESSAGES = 40; // keeps the reply well below Mattermost's post size limit
const MAX_SHOWN_CHARS = 200; // per message

// Text for `!memory`: which stored messages the next model call would receive. Read-only.
export function memoryPreviewText(deps: OrchestratorDeps, conversationId: string): string {
  const history = deps.conversations.getMessages(conversationId);
  const archived = deps.conversations.countArchived(conversationId);
  const label = STRATEGY_LABELS[MEMORY_STRATEGY];
  const strategy = `\`${MEMORY_STRATEGY}\`${label ? ` (${label})` : ''}`;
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

  let context: BuiltContext;
  try {
    context = buildMemoryContext(deps, history, model);
  } catch (err) {
    if (err instanceof ContextTooLargeError) {
      return `${header}\nNothing fits into the context window of this model: ${err.message}.${archivedNote}`;
    }
    throw err;
  }

  // The history messages that were selected are the newest ones, in order (see buildContext)
  const sentCount = history.length - context.droppedCount;
  const sent = history.slice(context.droppedCount);
  const budget = model.config.contextTokens - model.config.maxOutputTokens;
  const shown = sent.slice(-MAX_SHOWN_MESSAGES);
  const hiddenCount = sent.length - shown.length;

  const lines = shown.map((message, index) => {
    const number = context.droppedCount + hiddenCount + index + 1;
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
