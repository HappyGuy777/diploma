// Text commands are plain messages starting with "!" (Mattermost swallows "/" commands).
// They are platform-neutral, so they live in the core: the eval harness can use them too.

export type CommandName =
  | 'commands'
  | 'new'
  | 'deletemode'
  | 'settings'
  | 'temperature'
  | 'model'
  | 'usage'
  | 'tokens'
  | 'requests'
  | 'money'
  | 'memory'
  | 'strategy';

export interface ParsedCommand {
  name: CommandName | 'unknown';
  rawName: string; // what the user typed after "!", lowercased (for the "unknown command" reply)
  argument: string; // everything after the command word, trimmed ('' if nothing)
}

const KNOWN_COMMANDS: readonly CommandName[] = [
  'commands',
  'new',
  'deletemode',
  'settings',
  'temperature',
  'model',
  'usage',
  'tokens',
  'requests',
  'money',
  'memory',
  'strategy',
];

// Other words that mean the same command
const ALIASES: Record<string, CommandName> = {
  help: 'commands',
  start: 'commands',
  models: 'model',
  cost: 'money',
  strategies: 'strategy',
};

// Returns null for normal messages, or the parsed command for "!something ..."
export function parseCommand(text: string): ParsedCommand | null {
  const trimmedText = text.trim();
  if (!trimmedText.startsWith('!')) return null;

  const [firstWord = '', ...rest] = trimmedText.slice(1).split(/\s+/);
  const rawName = firstWord.toLowerCase();
  const aliasTarget = ALIASES[rawName];
  const isKnown = (KNOWN_COMMANDS as readonly string[]).includes(rawName);

  return {
    name: aliasTarget ?? (isKnown ? (rawName as CommandName) : 'unknown'),
    rawName,
    argument: rest.join(' ').trim(),
  };
}

export const COMMANDS_TEXT = [
  '**Commands**',
  '- `!commands` (or `!help`, `!start`) - bot version and this list',
  '- `!new` - start a new conversation; the old messages are archived or deleted (see `!deletemode`)',
  '- `!deletemode` - show what `!new` does; `!deletemode keep` archives old messages (kept for research, never sent to the model), `!deletemode delete` deletes them',
  '- `!memory` - read-only preview: which stored messages the next answer would receive (memory strategy, tokens, what no longer fits)',
  '- `!strategy` - list memory strategies; `!strategy <name>` (e.g. `!strategy none` or `!strategy S1`) switches this chat; `!strategy default` resets',
  '- `!settings` - current model, temperature, memory strategy, system prompt',
  '- `!temperature` - show it; `!temperature 0.3` sets it (0 to 2); `!temperature default` resets it',
  '- `!model` - list models; `!model <name>` switches this chat to another model; `!model default` resets',
  '- `!usage` - all usage numbers and limits',
  '- `!tokens` - tokens used (today and in total)',
  '- `!requests` - requests per model today against the daily quotas',
  '- `!money` - cost today and in total',
].join('\n');
