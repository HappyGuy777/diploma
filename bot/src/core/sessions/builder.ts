import type { TokenCounter } from '../context/tokenCounter.js';
import type { Session, SessionStore } from './store.js';

// Session settings from models.json ("memory" block). Both can be varied as an experiment parameter.
export interface SessionConfig {
  gapMinutes: number; // inactivity gap: a message after a longer pause starts a new session
  maxTokens: number; // size cap: a session that reaches it is closed
}

export interface SessionBuilderDeps {
  store: SessionStore;
  tokenCounter: TokenCounter;
  config: SessionConfig;
  clock?: () => Date; // now, replaceable in tests
}

export interface BuildResult {
  added: number; // messages put into sessions
  opened: number; // sessions started
  closed: number; // sessions closed
}

// The session builder (docs/memory-strategies.md section 6, docs/architecture.md section 5).
// Groups the messages of a conversation into sessions, in message order:
//
//   message ──► is there an open session?
//                 no  → start one
//                 yes → archived at another time than its last message (!new between them)?
//                                                                    → close it ("new"),  start one
//                       pause since its last message > gap?          → close it ("gap"),  start one
//                       this message would make it bigger than cap?  → close it ("size"), start one
//                       otherwise                                    → add the message
//               a session that reaches the cap is closed at once ("size");
//               at the end, an open session whose messages are archived is closed ("new"),
//               and one idle for longer than the gap is closed ("gap").
//
// "Catch-up" design like the indexer: it always adds whatever messages are not in a session yet
// (archived ones too), so a failed answer, a failed build or a restart never loses anything.
// No model is called (no cost, no run). Boundaries and closing times come from the messages'
// own times, so deleting all sessions and building again gives the same sessions (with the same
// gap and cap). Known limit: a single message deleted from the middle of an older session leaves
// the rest of it ungrouped (no command does that; whole conversations are deleted with !new).
// The clock never goes backwards in practice; if it did, a message would just join the open session.
export class SessionBuilder {
  private clock: () => Date;
  private gapMs: number;

  constructor(private deps: SessionBuilderDeps) {
    const { gapMinutes, maxTokens } = deps.config;
    if (!(gapMinutes > 0) || !(maxTokens > 0)) throw new Error('Session gap and size cap must be positive');
    this.clock = deps.clock ?? (() => new Date());
    this.gapMs = gapMinutes * 60_000;
  }

  build(conversationId: string): BuildResult {
    const { store, tokenCounter, config } = this.deps;
    return store.transaction(() => {
      const result: BuildResult = { added: 0, opened: 0, closed: 0 };
      let open = store.openSession(conversationId);
      // When the open session's messages were archived (null = active); messages archived by one
      // !new share one time, so a change of this value is a !new boundary
      let openArchivedAt = open ? store.archivedAt(open.lastMessageId) : null;
      const close = (session: Session, closedAt: string, reason: 'gap' | 'size' | 'new') => {
        store.close(session, closedAt, reason);
        result.closed += 1;
        return null;
      };

      for (const message of store.messagesToAdd(conversationId)) {
        const tokens = tokenCounter.count(message.content);
        if (open) {
          const pause = Date.parse(message.createdAt) - Date.parse(open.endedAt);
          if (message.archivedAt !== openArchivedAt) open = close(open, openArchivedAt ?? message.createdAt, 'new');
          else if (pause > this.gapMs) open = close(open, this.gapEnd(open), 'gap');
          else if (open.estTokens + tokens > config.maxTokens) open = close(open, open.endedAt, 'size');
        }
        if (open) {
          open = store.extend(open, message, tokens);
        } else {
          open = store.create(conversationId, message, tokens);
          result.opened += 1;
        }
        openArchivedAt = message.archivedAt;
        result.added += 1;
        // Full: closed now (a single message above the cap becomes a session of its own)
        if (open.estTokens >= config.maxTokens) open = close(open, open.endedAt, 'size');
      }

      // Archived by !new: that conversation is over, nothing can join it any more
      if (open && openArchivedAt !== null) open = close(open, openArchivedAt, 'new');
      // Idle for longer than the gap: no later message can join it any more
      if (open && this.clock().getTime() - Date.parse(open.endedAt) > this.gapMs) close(open, this.gapEnd(open), 'gap');
      return result;
    });
  }

  // The sessions of a conversation, oldest first (for `!memory` and the analysis)
  list(conversationId: string): Session[] {
    return this.deps.store.list(conversationId);
  }

  get config(): SessionConfig {
    return this.deps.config;
  }

  // Backfill at start: every conversation with messages not in a session yet, or with an open
  // session that may have become idle while the bot was off
  buildAll(): { conversations: number; added: number } {
    const ids = new Set([...this.deps.store.conversationsToBuild(), ...this.deps.store.conversationsWithOpenSession()]);
    let added = 0;
    for (const id of ids) added += this.build(id).added;
    return { conversations: ids.size, added };
  }

  // A session closed by the gap counts as closed when the gap ran out (not when we noticed it),
  // so the closing time does not depend on when the builder happened to run
  private gapEnd(session: Session): string {
    return new Date(Date.parse(session.endedAt) + this.gapMs).toISOString();
  }
}
