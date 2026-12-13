import type { MessageAuthor } from '../../core/conversation/types.js';

// Turns a Mattermost user into the core's neutral author.
// Only this adapter knows the "mattermost:" prefix; a Telegram adapter would build "telegram:<id>".
// The user id is stable (usernames can be renamed), so the id is the identity and the name is only a label.
export function toMessageAuthor(userId: string, username?: string): MessageAuthor {
  const ref = `mattermost:${userId}`;
  const name = username?.trim().slice(0, 64); // Mattermost usernames are short; cap anyway
  return name ? { ref, name } : { ref };
}
