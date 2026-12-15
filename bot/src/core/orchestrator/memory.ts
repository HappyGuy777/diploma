import type { Message } from '../conversation/types.js';
import { ContextTooLargeError, packContext, type PackedContext } from '../memory/packer.js';
import type { MemoryItem, MemoryStrategy, Ranking, SelectInput, SummaryItem } from '../memory/types.js';
import { EmbeddingError } from '../embeddings/types.js';
import type { AvailableModel } from '../models/registry.js';
import { memoryConfig, resolveActiveModel, resolveStrategy, summaryActive, summaryModelId, type OrchestratorDeps } from './deps.js';

// What the request is about (all optional)
export interface MemoryQuery {
  question?: string; // the text S3-S5 search for
  questionMessageId?: number; // the stored message holding the question (real answers only)
  rankAll?: boolean; // also return the strategy's full ranking (`!memory -a`)
  preview?: boolean; // a `!memory` preview: no answer follows
}

export interface MemoryContext extends PackedContext {
  // Why the strategy could not select (e.g. the embedding server is down); then only the
  // recency window is sent. null = the strategy worked normally.
  fallbackReason: string | null;
  ranking: Ranking | null; // the full ranking, when asked for and the strategy ranks
  summaryActive: boolean; // the running summary is on for this chat (S2 or `!summary on`)
  summary: SummaryItem | null; // the summary version offered (null = off, or none written yet)
}

// The strategy name recorded in the run: "summary" (S2), "vector+summary" (an add-on),
// "<...>:fallback" when the strategy could not search. Experiments group answers by it.
export function runStrategyLabel(strategy: MemoryStrategy, context: MemoryContext): string {
  const withSummary = context.summaryActive && !strategy.usesSummary ? '+summary' : '';
  return `${strategy.id}${withSummary}${context.fallbackReason === null ? '' : ':fallback'}`;
}

// Starts a summary update in the background if the chat uses the summary (after an answer, and
// when a chat switches to S2 or turns the summary on). Never awaited; failures are logged.
export function startSummaryUpdate(deps: OrchestratorDeps, conversationId: string): void {
  const summarizer = deps.summarizer;
  if (!summarizer || !summaryActive(deps, conversationId, resolveStrategy(deps, conversationId))) return;
  const modelId = summaryModelId(deps, conversationId);
  if (!modelId) return;
  void summarizer
    .update(conversationId, modelId)
    .then((result) => {
      if (result.error) console.error(`Summary of ${conversationId} not updated: ${result.error}`);
    })
    .catch((err) => console.error(`Summary of ${conversationId} failed`, err));
}

// What the active memory strategy selects from the stored history for one model call:
// the strategy picks items, the shared packer fits them into the budget.
// Used both for real answers (orchestrator) and for the read-only `!memory` preview,
// so the preview always shows exactly what would be sent.
export async function buildMemoryContext(
  deps: OrchestratorDeps,
  strategy: MemoryStrategy,
  conversationId: string,
  history: Message[],
  model: AvailableModel,
  query: MemoryQuery = {},
): Promise<MemoryContext> {
  // Never below 1: the newest message (the user's question) must always be sent, even with S0.
  // models.json is already checked; this also covers callers that build the config in code (eval harness).
  const recentWindow = Math.max(1, memoryConfig(deps).recentWindow);
  const input: SelectInput = {
    conversationId,
    history,
    recentWindow,
    ...(query.question !== undefined ? { question: query.question } : {}),
    ...(query.questionMessageId !== undefined ? { questionMessageId: query.questionMessageId } : {}),
    ...(query.preview ? { preview: true } : {}),
  };

  // The running summary (S2, or added to another strategy with `!summary on`): offered first after
  // the recency window; S2 then offers only the messages it does not cover
  const withSummary = summaryActive(deps, conversationId, strategy);
  const summary = withSummary ? summaryItemFor(deps, history) : null;
  if (summary) input.summarizedThroughId = summary.throughMessageId;

  let items: MemoryItem[] = [];
  let ranking: Ranking | null = null;
  let fallbackReason: string | null = null;
  try {
    if (query.rankAll && strategy.rank) {
      ranking = await strategy.rank(input); // one embedding call for both
      items = ranking.selected;
    } else {
      items = await strategy.select(input);
    }
  } catch (err) {
    // The embedding server is down (or similar): answer with the recency window only, instead of
    // not answering at all. The caller records it (run strategy "<id>:fallback"), so experiments
    // can leave such answers out. Any other error is a bug and is not hidden.
    if (!(err instanceof EmbeddingError)) throw err;
    fallbackReason = err.message;
  }

  const packed = packContext(history, summary ? [summary, ...items] : items, {
    contextWindowTokens: model.config.contextTokens,
    replyReserveTokens: model.config.maxOutputTokens,
    counter: deps.tokenCounter,
    systemPrompt: deps.systemPrompt,
    recentWindow,
  });
  return { ...packed, fallbackReason, ranking, summaryActive: withSummary, summary };
}

function summaryItemFor(deps: OrchestratorDeps, history: Message[]): SummaryItem | null {
  const version = deps.summarizer?.current(history[0]?.conversationId ?? '', history);
  if (!version) return null;
  return {
    kind: 'summary',
    summaryId: version.id,
    text: version.content,
    firstMessageId: version.firstMessageId,
    throughMessageId: version.throughMessageId,
    modelId: version.modelId,
    sourceMessageIds: history.filter((m) => m.id >= version.firstMessageId && m.id <= version.throughMessageId).map((m) => m.id),
    reason: 'summary',
  };
}

const MAX_SHOWN_MESSAGES = 40; // keeps the reply well below Mattermost's post size limit
const MAX_SHOWN_CHARS = 200; // per message
const MAX_RANKED_SHOWN = 30; // `!memory -a`: candidates listed
const MAX_RANKED_CHARS = 100; // per candidate

export interface PreviewOptions {
  question?: string; // `!memory <question>`: preview the call for this question (S3 searches for it)
  all?: boolean; // `!memory -a`: also list every ranked candidate with its score
}

// Text for `!memory`: which stored messages the next model call would receive. Read-only:
// nothing is stored, nothing is sent to a chat model (S3 does embed the question, recorded as a run).
export async function memoryPreviewText(deps: OrchestratorDeps, conversationId: string, options: PreviewOptions = {}): Promise<string> {
  const stored = deps.conversations.getMessages(conversationId);
  const archived = deps.conversations.countArchived(conversationId);
  const activeStrategy = resolveStrategy(deps, conversationId);
  const addOn = !activeStrategy.usesSummary && summaryActive(deps, conversationId, activeStrategy) ? ' + running summary' : '';
  const strategy = `\`${activeStrategy.id}\` (${activeStrategy.label})${addOn}`;
  const archivedNote =
    archived > 0 ? `\n${archived} archived message(s) from before \`!new\` are stored but never sent to the model.` : '';
  const question = options.question?.trim() ? options.question.trim() : undefined;

  const model = resolveActiveModel(deps, conversationId);
  if (!model) {
    return `**Memory preview** (read-only)\nStrategy: ${strategy}. No model is available, so nothing is sent. Stored messages: ${stored.length}.${archivedNote}`;
  }
  const header = `**Memory preview** (read-only)\nStrategy: ${strategy} · Model: \`${model.config.id}\``;

  if (stored.length === 0 && question === undefined) {
    return `${header}\nMemory is empty: the next message is sent with only the system prompt (see \`!settings\`).${archivedNote}`;
  }

  // With a question the preview is exactly the next real call: the question becomes the newest
  // message (not stored; its id only sorts it last)
  const history = question === undefined ? stored : [...stored, previewQuestion(conversationId, question)];
  let context: MemoryContext;
  try {
    context = await buildMemoryContext(deps, activeStrategy, conversationId, history, model, {
      ...(question !== undefined ? { question } : {}),
      ...(options.all ? { rankAll: true } : {}),
      preview: true,
    });
  } catch (err) {
    if (err instanceof ContextTooLargeError) {
      return `${header}\nNothing fits into the context window of this model: ${err.message}.${archivedNote}`;
    }
    throw err;
  }

  // The selected messages in chronological order, numbered by their position in the history
  // (for S1 an unbroken run of the newest; for S3 also scattered older messages, with their score)
  const reasons = new Map(context.included.flatMap((item) => (item.kind === 'message' ? [[item.message.id, item.reason] as const] : [])));
  const sentSummary = context.included.find((item) => item.kind === 'summary');
  const numberOf = new Map(history.map((message, index) => [message.id, index < stored.length ? String(index + 1) : 'next']));
  const sent = history.filter((message) => reasons.has(message.id));
  const sentStored = sent.filter((message) => message.id !== PREVIEW_QUESTION_ID).length;
  const budget = model.config.contextTokens - model.config.maxOutputTokens;
  const shown = sent.slice(-MAX_SHOWN_MESSAGES);
  const hiddenCount = sent.length - shown.length;

  const lines = shown.map((message) => {
    const reason = reasons.get(message.id);
    const why = reason && reason !== 'recent' ? ` · ${reason}` : '';
    return `[${numberOf.get(message.id)}] ${who(message)}${why}: ${previewOf(message.content, MAX_SHOWN_CHARS)}`;
  });

  // The summary goes first in the block (it is sent right after the system prompt)
  if (sentSummary?.kind === 'summary') {
    const range = `${numberOf.get(sentSummary.firstMessageId) ?? '?'}-${numberOf.get(sentSummary.throughMessageId) ?? '?'}`;
    lines.unshift(`[summary of ${range}] (${sentSummary.modelId}): ${previewOf(sentSummary.text, MAX_SHOWN_CHARS * 2)}`);
  }

  const tokens = `about ${context.estimatedTokens} of ${budget} tokens (${model.config.contextTokens} context − ${model.config.maxOutputTokens} reserved for the reply)`;
  const notSent = stored.length - sentStored;
  const coveredOnly = sentSummary?.kind === 'summary' ? sentSummary.sourceMessageIds.filter((id) => !reasons.has(id)).length : 0;
  const plus = sentSummary ? ' + the running summary' : '';
  return [
    header,
    question === undefined
      ? `Sent with your next message: system prompt${plus} + ${sentStored} of ${stored.length} stored message(s), ${tokens}.`
      : `Sent with this question: system prompt${plus} + the question + ${sentStored} of ${stored.length} stored message(s), ${tokens}.`,
    notSent === 0
      ? 'All stored messages fit.'
      : coveredOnly > 0
        ? `${notSent} stored message(s) are not sent as text; ${coveredOnly} of them are covered by the summary (they all stay stored).`
        : activeStrategy.needsQuestion
          ? `${notSent} stored message(s) are not sent: not selected, or no room left (they stay stored).`
          : `${notSent} older message(s) no longer fit and are not sent (they stay stored).`,
    summaryHint(deps, context, Boolean(sentSummary)),
    question === undefined ? 'Your next message also needs room, so the oldest messages below may drop out.' : '',
    strategyHint(activeStrategy, question, context),
    sessionsLine(deps, conversationId, stored),
    archivedNote.trim(),
    hiddenCount > 0 ? `_Showing the newest ${shown.length}; ${hiddenCount} earlier sent message(s) not shown here._` : '',
    // A code block: stored text is shown as plain text, so @mentions and Markdown in it have no effect
    '```text',
    ...lines,
    '```',
    options.all ? rankingText(activeStrategy, question, context, numberOf) : '',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

export const MEMORY_HELP_TEXT = [
  '**`!memory`** - read-only preview of what the model receives',
  '- `!memory` - what is sent with your next message',
  '- `!memory <question>` - what is sent with this question (S3 searches its older messages for it)',
  '- `!memory -a <question>` (or `--all`) - also every ranked candidate with its similarity score',
  '- `!memory -h` (or `--help`) - this help',
  'Use `--` before a question that starts with `-`, for example `!memory -- -5 degrees?`',
].join('\n');

// About the running summary when it is on but none is sent (not written yet, or no room)
function summaryHint(deps: OrchestratorDeps, context: MemoryContext, sent: boolean): string {
  if (!context.summaryActive || sent) return '';
  if (context.summary) return 'The running summary does not fit into the budget this time.';
  const chunk = deps.summarizer?.config.chunkTokens ?? 0;
  return `Running summary: none yet; it is written in the background once about ${chunk} tokens of older messages are not covered (see \`!summary\`).`;
}

// One line about the sessions of the active history (built for S5; not sent to the model yet)
function sessionsLine(deps: OrchestratorDeps, conversationId: string, stored: Message[]): string {
  if (!deps.sessions || stored.length === 0) return '';
  const firstActiveId = stored[0]!.id;
  const sessions = deps.sessions.list(conversationId).filter((session) => session.firstMessageId >= firstActiveId);
  if (sessions.length === 0) return '';
  const closed = sessions.filter((session) => session.closedAt !== null).length;
  const open = sessions.find((session) => session.closedAt === null);
  const { gapMinutes, maxTokens } = deps.sessions.config;
  const openText = open ? `, 1 open (${open.messageCount} message(s), about ${open.estTokens} tokens)` : '';
  return `Sessions (for S5, not sent yet): ${closed} closed${openText}; a session ends after ${gapMinutes} min of silence, at about ${maxTokens} tokens, or with \`!new\`.`;
}

// The question in a preview is not stored; this id sorts it after every stored message
const PREVIEW_QUESTION_ID = Number.MAX_SAFE_INTEGER;

function previewQuestion(conversationId: string, question: string): Message {
  return { id: PREVIEW_QUESTION_ID, conversationId, role: 'user', content: question, createdAt: new Date(0).toISOString() };
}

const MAX_MODEL_ID_CHARS = 40; // model ids have no length limit; keeps `!memory -a` under the post size limit

function who(message: Message): string {
  if (message.role !== 'assistant' || !message.modelId) return message.role;
  const id = Array.from(message.modelId);
  return `assistant (${id.length > MAX_MODEL_ID_CHARS ? `${id.slice(0, MAX_MODEL_ID_CHARS).join('')}…` : message.modelId})`;
}

// Text from outside (here: an embedding server's error message) shown in normal chat text:
// one line, no backticks, and @ cannot start a mention (a zero-width space follows it)
function plainOneLine(text: string, maxChars: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim().replace(/`/g, "'").replace(/@/g, '@\u200B');
  const characters = Array.from(oneLine);
  return characters.length > maxChars ? `${characters.slice(0, maxChars).join('')}…` : oneLine;
}

// What the user should know about how this strategy picked (or could not pick)
function strategyHint(strategy: MemoryStrategy, question: string | undefined, context: MemoryContext): string {
  if (context.fallbackReason !== null) {
    const reason = plainOneLine(context.fallbackReason, 200);
    return `${strategy.label} could not search (${reason}), so only the recency window would be sent.`;
  }
  if (strategy.needsQuestion && question === undefined) {
    return `${strategy.label} also picks older messages similar to your question, so this shows only the recency window. Try \`!memory <question>\` (\`!memory -h\` for options).`;
  }
  return '';
}

// `!memory -a`: every candidate the strategy ranked, best first, and what happened to it
function rankingText(strategy: MemoryStrategy, question: string | undefined, context: MemoryContext, numberOf: Map<number, string>): string {
  if (!strategy.rank) return `\`-a\` lists the candidates of a search strategy; ${strategy.label} does not rank messages.`;
  if (question === undefined) return '`-a` needs a question: `!memory -a <question>`.';
  if (!context.ranking) return ''; // could not search: strategyHint already says why
  const { ranked, selected } = context.ranking;
  if (ranked.length === 0) return '**Ranking:** no older message to compare yet (messages outside the recency window that have a vector).';

  const sentIds = new Set(context.included.flatMap((item) => (item.kind === 'message' ? [item.message.id] : [])));
  const selectedIds = new Set(selected.map((item) => item.message.id));
  const shown = ranked.slice(0, MAX_RANKED_SHOWN);
  const lines = shown.map((item) => {
    const id = item.message.id;
    const result = sentIds.has(id) ? 'sent' : selectedIds.has(id) ? 'no room' : `not in top ${selected.length}`;
    const score = item.score === undefined ? '    ' : item.score.toFixed(2);
    return `${score} [${numberOf.get(id)}] ${who(item.message)}: ${previewOf(item.message.content, MAX_RANKED_CHARS)} → ${result}`;
  });
  return [
    `**Ranking** (${ranked.length} candidate(s), best first; the recency window is not searched):`,
    '```text',
    ...lines,
    '```',
    ranked.length > shown.length ? `_${ranked.length - shown.length} weaker candidate(s) not shown._` : '',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

// One line per message, shortened; runs of backticks are replaced so stored text cannot close the code block
function previewOf(content: string, maxChars: number): string {
  const oneLine = content.replace(/\s+/g, ' ').trim().replace(/`{3,}/g, "'''");
  const characters = Array.from(oneLine); // whole characters, so an emoji is never cut in half
  return characters.length > maxChars ? `${characters.slice(0, maxChars).join('')}…` : oneLine;
}
