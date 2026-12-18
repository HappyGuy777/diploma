// Provider-neutral message format.
// Nothing in src/core may depend on Mattermost or on any AI provider.

export type Role = 'system' | 'user' | 'assistant';

// Who wrote a user message, in a platform-neutral form. The platform adapter builds it;
// the core only stores and compares it (later: `said_by` edges in the event graph, S4).
//   ref:  stable id with a platform prefix, e.g. "mattermost:<user_id>" (later "telegram:<id>").
//         Names can change; the ref does not, so this is what identifies a person.
//   name: human-readable name at the time of the message (e.g. the username), if known.
export interface MessageAuthor {
  ref: string;
  name?: string;
}

// What we pass in when saving a message
export interface NewMessage {
  conversationId: string;
  role: Role;
  content: string;
  modelId?: string; // which model wrote an assistant message (useful later for model switching)
  author?: MessageAuthor; // who wrote a user message; missing for assistant messages and old rows
}

// What we get back from the store
export interface Message extends NewMessage {
  id: number;
  createdAt: string; // ISO 8601 timestamp
}
