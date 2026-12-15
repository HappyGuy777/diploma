import { messageItem, type MemoryStrategy, type MessageItem, type SelectInput } from './types.js';

// S2 - running summary: "a summary of the older messages + the newest messages that fit" (S1).
// The summary itself is added by buildMemoryContext (the same code adds it to other strategies when
// a chat turns it on with `!summary on`); this strategy only offers the messages the summary does
// NOT cover yet, newest first, so nothing is sent twice. Until a first summary exists, it is S1.
// The summary is written in the background by the Summarizer (core/summaries/).
export class SummaryStrategy implements MemoryStrategy {
  static readonly ID = 'summary';
  static readonly LABEL = 'S2';
  readonly id = SummaryStrategy.ID;
  readonly label = SummaryStrategy.LABEL;
  readonly description = 'a running summary of the older messages + the newest messages that fit';
  readonly usesSummary = true;

  async select({ history, summarizedThroughId }: SelectInput): Promise<MessageItem[]> {
    const newer = summarizedThroughId === undefined ? history : history.filter((m) => m.id > summarizedThroughId);
    return [...newer].reverse().map((message) => messageItem(message, 'recent'));
  }
}
