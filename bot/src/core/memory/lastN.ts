import { messageItem, type MemoryStrategy, type MessageItem, type SelectInput } from './types.js';

// S1 - last-N: "the newest messages that fit". The strategy offers every stored message,
// newest first; the shared packer stops when the budget is full. So the "N" is not a fixed
// number: it is however many of the newest messages fit into the token budget.
export class LastNStrategy implements MemoryStrategy {
  readonly id = 'last-n';
  readonly label = 'S1';
  readonly description = 'the newest messages that fit into the token budget';

  async select({ history }: SelectInput): Promise<MessageItem[]> {
    return [...history].reverse().map((message) => messageItem(message, 'recent'));
  }
}
