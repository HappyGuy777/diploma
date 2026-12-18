import type { DatabaseSync, StatementSync } from 'node:sqlite';

// Keyword search over the stored messages, for S3.5 (hybrid retrieval). The index is the FTS5 table
// "messages_fts" (migration 10, trigram tokenizer): derived data, kept in step by triggers.

export interface LexicalHit {
  messageId: number;
  score: number; // BM25 relevance, higher = better (FTS5's bm25() is negated)
}

export interface LexicalIndex {
  // The best-matching active messages of one conversation, best first (newer first on a tie)
  search(conversationId: string, question: string, limit: number): LexicalHit[];
}

const MAX_QUERY_TOKENS = 16; // a long question is cut: the first 16 distinct words are enough to find a message

// Turns a question into a safe FTS5 query (docs/research/s3.5-hybrid.md, P10):
// - the text is normalised first (NFC, zero-width characters removed), so a word typed with
//   combining marks or an invisible joiner is still one word;
// - words = runs of letters and digits (any script); shorter than 3 characters = skipped
//   (the trigram index cannot match them);
// - each word is cut to its first max(3, ceil(0.6 x length)) characters, so inflected forms match by
//   their stem ("бюджета" → "бюдже", "հանդիպման" → "հանդիպ"; rule p60 of the trigram pilot G-G);
//   numbers are kept whole ("2026" must not find "2025");
// - each part is quoted (a string literal for FTS5) and the parts are joined with OR.
// The question can therefore never add FTS5 operators (NEAR, *, column filters, quotes, AND/NOT):
// it only ever becomes a list of literals. null = nothing to search for.
export function buildLexicalQuery(question: string): string | null {
  const text = question.normalize('NFC').replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').toLowerCase();
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  const parts: string[] = [];
  for (const word of words) {
    const chars = [...word]; // code points, so Armenian and Cyrillic letters count as one each
    if (chars.length < 3) continue;
    const stem = /^\p{N}+$/u.test(word) ? word : chars.slice(0, Math.max(3, Math.ceil(0.6 * chars.length))).join('');
    if (!parts.includes(stem)) parts.push(stem);
    if (parts.length === MAX_QUERY_TOKENS) break;
  }
  if (parts.length === 0) return null;
  // The words cannot contain a quote; doubling quotes anyway keeps the literal safe if the word rule changes
  return parts.map((part) => `"${part.replace(/"/g, '""')}"`).join(' OR ');
}

export class SqliteLexicalIndex implements LexicalIndex {
  private query: StatementSync;

  constructor(db: DatabaseSync) {
    this.query = db.prepare(`
      SELECT m.id AS id, bm25(messages_fts) AS rank
      FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
      WHERE messages_fts MATCH ? AND m.conversation_id = ? AND m.archived_at IS NULL
      ORDER BY rank, m.id DESC
      LIMIT ?
    `);
  }

  search(conversationId: string, question: string, limit: number): LexicalHit[] {
    const match = buildLexicalQuery(question);
    if (match === null || limit < 1) return [];
    const rows = this.query.all(match, conversationId, limit) as { id: number; rank: number }[];
    return rows.map((row) => ({ messageId: row.id, score: -row.rank }));
  }
}
