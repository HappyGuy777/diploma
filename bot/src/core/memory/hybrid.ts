import type { Message } from '../conversation/types.js';
import type { LexicalIndex } from './lexical.js';
import { messageItem, type MemoryStrategy, type MessageItem, type Ranking, type SelectInput } from './types.js';
import { VectorStrategy, type VectorStrategyDeps } from './vector.js';

export interface HybridStrategyDeps extends Omit<VectorStrategyDeps, 'topK' | 'runTag'> {
  lexical: LexicalIndex;
  rrfK: number; // reciprocal rank fusion constant; small (1-5) keeps the union of both lists (P3)
  maxHits: number; // fused hits offered to the packer; large enough that the budget binds (P8)
  neighbours: number; // radius of the neighbour expansion (0 = none, 1 = successor and predecessor,
  // 2 = also the next-but-one: in a chat with the bot, a user's update usually comes after the bot's reply)
  botWeight: number; // 0..1, weight of the bot's own messages in the fused score (P9); 0 = last in the
  // ranking, not excluded (bot messages can still come in as neighbours)
  lexicalLimit?: number; // keyword hits read from the index (default 100)
}

// S3.5 - hybrid retrieval: "messages similar in meaning OR sharing the question's words, each with its
// neighbours". The strongest retrieval-only baseline for the graph strategies (S4/S5), built after the
// comparison with Graphiti (cosine + BM25). Definition and proofs: docs/research/s3.5-hybrid.md.
//
//   question → vector ranking (as S3, one embedding call)   ┐
//   question → keyword ranking (FTS5 trigram index, BM25)    ┴→ reciprocal rank fusion
//   → for each of the first maxHits hits: the hit and its neighbours up to `neighbours` positions away
//     (nearest first, successor before predecessor) → packer
//
// The neighbours bring the update that follows a well-matching message ("what about the Atlas
// budget?" → "make it 900"), which neither ranking finds by itself (P4, P5).
// Messages not embedded yet can still be found by their words. If the embedding call fails, the
// EmbeddingError is thrown like in S3: only the recency window is sent, run marked "hybrid:fallback".
export class HybridStrategy implements MemoryStrategy {
  static readonly ID = 'hybrid';
  static readonly LABEL = 'S3.5';
  readonly id = HybridStrategy.ID;
  readonly label = HybridStrategy.LABEL;
  readonly description = 'older messages similar in meaning or sharing words with your question, each with its neighbours';
  readonly needsQuestion = true;
  private vector: VectorStrategy;

  constructor(private deps: HybridStrategyDeps) {
    if (!Number.isInteger(deps.rrfK) || deps.rrfK < 0) throw new Error('rrfK must be a whole number of at least 0');
    if (!Number.isInteger(deps.maxHits) || deps.maxHits < 1) throw new Error('maxHits must be a whole number of at least 1');
    if (!Number.isInteger(deps.neighbours) || deps.neighbours < 0) throw new Error('neighbours must be a whole number of at least 0');
    if (!(deps.botWeight >= 0 && deps.botWeight <= 1)) throw new Error('botWeight must be from 0 to 1');
    // The vector half is S3's ranking; its question embedding is recorded as "query:hybrid"
    this.vector = new VectorStrategy({ ...deps, topK: deps.maxHits, runTag: HybridStrategy.ID });
  }

  async select(input: SelectInput): Promise<MessageItem[]> {
    return (await this.rank(input)).selected;
  }

  async rank(input: SelectInput): Promise<Ranking> {
    const { conversationId, history, question } = input;
    if (question === undefined || question.trim() === '') return { ranked: [], selected: [] };
    // Same pool as S3: not the recency window (the packer sends it anyway)
    const searchable = history.slice(0, Math.max(0, history.length - Math.max(0, input.recentWindow)));
    if (searchable.length === 0) return { ranked: [], selected: [] };
    const position = new Map(searchable.map((message, i) => [message.id, i]));

    const byVector = (await this.vector.rank(input)).ranked; // may throw EmbeddingError → fallback
    const byWords = this.deps.lexical
      .search(conversationId, question, this.deps.lexicalLimit ?? 100)
      .filter((hit) => position.has(hit.messageId)); // only the searchable messages (not the window, not archived)

    // Reciprocal rank fusion: F(x) = w(x) · Σ 1 / (k + rank in list); a list without x adds nothing
    type Fused = { message: Message; score: number; vectorRank?: number; lexicalRank?: number };
    const fused = new Map<number, Fused>();
    const add = (message: Message, rank: number, list: 'vectorRank' | 'lexicalRank') => {
      const entry = fused.get(message.id) ?? { message, score: 0 };
      const weight = message.role === 'assistant' ? this.deps.botWeight : 1;
      entry.score += weight / (this.deps.rrfK + rank);
      entry[list] = rank;
      fused.set(message.id, entry);
    };
    byVector.forEach((item, i) => add(item.message, i + 1, 'vectorRank'));
    byWords.forEach((hit, i) => add(searchable[position.get(hit.messageId)!]!, i + 1, 'lexicalRank'));
    // Best first; on a tie the newer message wins (total order: deterministic, P2)
    const order = [...fused.values()].sort((a, b) => b.score - a.score || b.message.id - a.message.id);
    const ranked: MessageItem[] = order.map((entry) => ({
      ...messageItem(entry.message, `hybrid v#${entry.vectorRank ?? '-'} w#${entry.lexicalRank ?? '-'}`),
      score: entry.score,
    }));

    // Expansion: each hit, then its neighbours inside the searchable messages (successor first: an
    // update usually follows the message it refers to). Duplicates are left out here already.
    const selected: MessageItem[] = [];
    const taken = new Set<number>();
    const take = (item: MessageItem) => {
      if (taken.has(item.message.id)) return;
      taken.add(item.message.id);
      selected.push(item);
    };
    for (const hit of ranked.slice(0, this.deps.maxHits)) {
      take(hit);
      const at = position.get(hit.message.id)!;
      for (let d = 1; d <= this.deps.neighbours; d++) {
        for (const neighbour of [searchable[at + d], searchable[at - d]]) {
          if (neighbour) take(messageItem(neighbour, `next to #${hit.message.id}`));
        }
      }
    }
    return { ranked, selected };
  }
}
