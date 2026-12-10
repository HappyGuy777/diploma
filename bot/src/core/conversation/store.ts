import type { Message, NewMessage } from './types.js';

// The contract for saving and loading conversations.
// The first implementation will use SQLite; keeping an interface lets us
// test the rest of the code without a database and swap storage later.
export interface ConversationStore {
  addMessage(msg: NewMessage): Message;
  // The active history only (archived messages are never sent to a model)
  getMessages(conversationId: string): Message[];
  // Deletes the active history for good; returns how many messages were deleted
  clear(conversationId: string): number;
  // Moves the active history to the archive (kept for research); returns how many were archived
  archive(conversationId: string): number;
  // How many archived messages this conversation has
  countArchived(conversationId: string): number;
}
