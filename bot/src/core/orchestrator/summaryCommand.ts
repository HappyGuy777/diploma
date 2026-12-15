import { memoryConfig, resolveStrategy, summaryActive, summaryModelId, type OrchestratorDeps } from './deps.js';
import { summaryCallTokens } from '../summaries/summarizer.js';
import { startSummaryUpdate } from './memory.js';

const MAX_SHOWN_SUMMARY_CHARS = 1500;

export const SUMMARY_HELP_TEXT = [
  '**`!summary`** - the running summary of older messages (S2 always uses it)',
  '- `!summary` - status and the current summary',
  '- `!summary on` - also send it with the current strategy (e.g. S3 + summary); `!summary off` - stop; `!summary default` - only with S2',
  '- `!summary model <name>` - which model writes this chat\'s summary; `!summary model default` - back to models.json',
].join('\n');

// `!summary [on | off | default | model <name> | model default]`
export function summaryCommand(deps: OrchestratorDeps, conversationId: string, argument: string): string {
  if (!deps.summarizer) return 'Running summaries are not set up in this bot.';
  const [first = '', ...rest] = argument.trim().split(/\s+/);
  const word = first.toLowerCase();
  if (word === '') return statusText(deps, conversationId);
  if (word === 'on' || word === 'off' || word === 'default') return switchText(deps, conversationId, word);
  if (word === 'model') return modelText(deps, conversationId, rest.join(' '));
  return `${word === '-h' || word === '--help' || word === 'help' ? '' : 'Unknown option for `!summary`.\n\n'}${SUMMARY_HELP_TEXT}`;
}

function messageCount(deps: OrchestratorDeps, conversationId: string): number {
  return deps.conversations.getMessages(conversationId).length;
}

function switchText(deps: OrchestratorDeps, conversationId: string, word: 'on' | 'off' | 'default'): string {
  const strategy = resolveStrategy(deps, conversationId);
  const before = summaryActive(deps, conversationId, strategy);
  const previous = deps.settings.get(conversationId).summaryEnabled;
  const next = word === 'default' ? null : word === 'on';
  deps.settings.update(conversationId, { summaryEnabled: next });
  const after = summaryActive(deps, conversationId, strategy);
  if (previous !== next) {
    deps.events.add({
      conversationId,
      type: 'summary_change',
      details: { setting: 'enabled', from: previous, to: next, strategy: strategy.id },
      messageCount: messageCount(deps, conversationId),
    });
  }
  if (after) startSummaryUpdate(deps, conversationId); // catch up on older messages in the background
  const name = `\`${strategy.id}\` (${strategy.label})`;
  if (strategy.usesSummary) {
    return `${name} always sends the running summary; \`!summary on/off\` only matters for other strategies (saved for later).`;
  }
  if (after === before) return `Running summary is already ${after ? 'on' : 'off'} for ${name}.`;
  return after
    ? `Running summary on: ${name} now also gets a summary of the older messages. It is written in the background; see \`!summary\` and \`!memory\`.`
    : `Running summary off: ${name} works without it again. Stored versions are kept.`;
}

function modelText(deps: OrchestratorDeps, conversationId: string, name: string): string {
  const wanted = name.trim();
  if (wanted === '') return `${statusText(deps, conversationId)}\n\nChange it with \`!summary model <name>\` (see \`!model\` for names).`;
  const previous = deps.settings.get(conversationId).summaryModelId;
  if (wanted.toLowerCase() === 'default') {
    deps.settings.update(conversationId, { summaryModelId: null });
  } else {
    const model = deps.models.get(wanted);
    if (!model) {
      const shown = Array.from(wanted.replace(/`/g, "'")).slice(0, 40).join('');
      return `Model \`${shown}\` is not available for summaries. See \`!model\` for the available ones.`;
    }
    // A summary call must fit into the model's context (the same check as for models.json)
    const needed = summaryCallTokens(deps.summarizer!.config);
    const room = model.config.contextTokens - model.config.maxOutputTokens;
    if (needed > room) {
      return `\`${model.config.id}\` is too small for summaries: a summary call needs about ${needed} tokens, it has room for ${room}.`;
    }
    deps.settings.update(conversationId, { summaryModelId: model.config.id });
  }
  const next = deps.settings.get(conversationId).summaryModelId;
  if (previous !== next) {
    deps.events.add({
      conversationId,
      type: 'summary_change',
      details: { setting: 'model', from: previous, to: next },
      messageCount: messageCount(deps, conversationId),
    });
  }
  return `This chat's summaries are now written by \`${summaryModelId(deps, conversationId)}\`${next === null ? ' (default)' : ''}. Earlier versions keep the model that wrote them.`;
}

function statusText(deps: OrchestratorDeps, conversationId: string): string {
  const summarizer = deps.summarizer!;
  const strategy = resolveStrategy(deps, conversationId);
  const settings = deps.settings.get(conversationId);
  const active = summaryActive(deps, conversationId, strategy);
  const history = deps.conversations.getMessages(conversationId);
  const { chunkTokens, maxTokens, recentWindow } = summarizer.config;
  const name = `\`${strategy.id}\` (${strategy.label})`;

  const state = strategy.usesSummary
    ? `on (${name} always uses it)`
    : active
      ? `on (added to ${name} with \`!summary on\`)`
      : `off for ${name} (\`!summary on\` adds it)`;
  const model = `\`${summaryModelId(deps, conversationId) ?? 'none'}\`${settings.summaryModelId === null ? ' (default)' : ''}`;
  const lines = [
    '**Running summary**',
    `- State: ${state}`,
    `- Written by: ${model} (\`!summary model <name>\` changes it)`,
    `- Updated in the background when about ${chunkTokens} tokens of older messages (outside the newest ${recentWindow}) are not covered; target length about ${maxTokens} tokens`,
  ];

  const current = summarizer.current(conversationId, history);
  if (!current) {
    const pendingTokens = history
      .slice(0, Math.max(0, history.length - recentWindow))
      .reduce((sum, m) => sum + deps.tokenCounter.count(m.content), 0);
    lines.push(`- No summary yet for this conversation (older messages now: about ${pendingTokens} of ${chunkTokens} tokens).`);
    return lines.join('\n');
  }
  const position = (id: number) => {
    const index = history.findIndex((m) => m.id === id);
    return index === -1 ? '?' : String(index + 1);
  };
  const versions = summarizer.versions(conversationId, history);
  lines.push(
    `- Current version: ${versions} of this conversation, covers messages [${position(current.firstMessageId)}]-[${position(current.throughMessageId)}], about ${current.estTokens} tokens, written by \`${current.modelId}\` at ${current.createdAt.slice(0, 16).replace('T', ' ')} UTC`,
  );
  // The summary is model-written text from user messages: shown as plain text in a code block
  const text = Array.from(current.content.replace(/`{3,}/g, "'''"));
  const shown = text.length > MAX_SHOWN_SUMMARY_CHARS ? `${text.slice(0, MAX_SHOWN_SUMMARY_CHARS).join('')}…` : text.join('');
  lines.push('```text', shown, '```');
  if (memoryConfig(deps).summaryModel === null && settings.summaryModelId === null) {
    lines.push('_No summary model in models.json: the default chat model writes it._');
  }
  return lines.join('\n');
}
