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
  | 'strategy'
  | 'summary';

export interface ParsedCommand {
  name: CommandName | 'unknown';
  rawName: string; // what the user typed after "!", lowercased (for the "unknown command" reply)
  argument: string; // everything after the command word, trimmed ('' if nothing)
  rawArgument: string; // the same with the user's own spacing and line breaks (for `!memory <question>`)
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
  'summary',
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
    rawArgument: trimmedText.slice(1 + firstWord.length).trim(),
  };
}

export const COMMANDS_TEXT = [
  '**Commands**',
  '- `!commands` (or `!help`, `!start`) - bot version and this list',
  '- `!new` - start a new conversation; the old messages are archived or deleted (see `!deletemode`)',
  '- `!deletemode` - show what `!new` does; `!deletemode keep` archives old messages (kept for research, never sent to the model), `!deletemode delete` deletes them',
  '- `!memory` - read-only preview: which stored messages the next answer would receive (memory strategy, tokens, what no longer fits); `!memory <question>` previews it for a question, `!memory -a <question>` also shows every ranked candidate, `!memory -h` explains the options',
  '- `!strategy` - list memory strategies; `!strategy <name>` (e.g. `!strategy none` or `!strategy S1`) switches this chat; `!strategy default` resets',
  '- `!summary` - the running summary (S2); `!summary on/off` adds it to another strategy; `!summary model <name>` chooses who writes it',
  '- `!settings` - current model, temperature, memory strategy, system prompt',
  '- `!temperature` - show it; `!temperature 0.3` sets it (0 to 2); `!temperature default` resets it',
  '- `!model` - list models; `!model <name>` switches this chat to another model; `!model default` resets',
  '- `!usage` - all usage numbers and limits; `!usage -a` - what the tokens were spent on (answers, summaries, embeddings)',
  '- `!tokens` - tokens used (today and in total)',
  '- `!requests` - requests per model today against the daily quotas',
  '- `!money` - cost today and in total',
].join('\n');

// `!memory` options (also used by `!usage`), Linux style: `-a`/`--all`, `-h`/`--help`, `--` ends the options.
// Everything after the options is the question, kept exactly as typed (line breaks too), so the
// preview embeds the same text as the real message would. Phone keyboards often turn "--" into
// a dash ("—" or "–"): "—all", "—help" and a lone "—" count as their "--" forms; any other word
// starting with such a dash is the start of the question.
export type MemoryArguments = { help: boolean; all: boolean; question?: string } | { error: string };

export function parseMemoryArguments(rawArgument: string, commandName = 'memory'): MemoryArguments {
  let all = false;
  let help = false;
  let rest = rawArgument.trim();
  for (;;) {
    const word = /^\S+/.exec(rest)?.[0];
    if (word === undefined) break;
    const dashed = /^[—–]/.test(word) ? `--${word.slice(1)}` : word;
    const option = ['--', '--all', '--help'].includes(dashed) ? dashed : word;
    if (!option.startsWith('-')) break;
    rest = rest.slice(word.length).trim();
    if (option === '--') break;
    if (option === '-a' || option === '--all') all = true;
    else if (option === '-h' || option === '--help') help = true;
    else {
      const shown = Array.from(option.replace(/`/g, "'")).slice(0, 20).join(''); // whole characters
      return { error: `Unknown option \`${shown}\` for \`!${commandName}\`.` };
    }
  }
  return { help, all, ...(rest !== '' ? { question: rest } : {}) };
}
