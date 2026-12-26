import type { Card } from './types';
import {
  SUBJECTS,
  OBJECTS,
  COMMON_PRAISE,
  COMMON_INSULTS,
  SIG_BRAG,
  SIG_ATTACK,
  SIG_PANDER,
  SIG_SUBJ_BRAG,
  SIG_SUBJ_ATTACK,
  SIG_SUBJ_PANDER,
  SIG_OBJECTS,
  OPEN_PREDS,
  MODIFIERS,
  CONNECTORS,
  INTENSIFIERS,
  POWERUPS,
  OPPONENT_CARDS,
  findDef,
} from '../data/cards';

// Deck construction + shuffling. Decks are plain Card[] arrays of unique
// instances; a seedable RNG keeps games reproducible (and tests deterministic).

/** A seeded RNG. `state()` reads its internal position: `makeRng(r.state())` resumes the exact
 *  sequence (how a saved game keeps its future deals/gaffe rolls identical after a reload). */
export type Rng = (() => number) & { state?: () => number };

/** mulberry32 — small, fast, seedable PRNG. */
export function makeRng(seed: number): Rng {
  let a = seed >>> 0;
  const rng: Rng = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rng.state = () => a >>> 0;
  return rng;
}

export function shuffle<T>(arr: T[], rng: Rng): T[] {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

let instanceCounter = 0;

/** Make every future instance id sort above `n` — a restored save already holds ids up to its
 *  own counter, and a fresh page load starts this counter at 0, so new deals would collide. */
export function reserveInstanceIds(n: number): void {
  instanceCounter = Math.max(instanceCounter, n + 1);
}

/** Create `count` unique instances of a base card definition. */
export function instances(base: Card, count: number): Card[] {
  const out: Card[] = [];
  for (let i = 0; i < count; i++) {
    out.push({ ...base, id: `${base.id}#${instanceCounter++}` });
  }
  return out;
}

function byId(baseId: string): Card {
  const def = findDef(baseId);
  if (!def) throw new Error(`unknown card: ${baseId}`);
  return def;
}

const each = (cards: Card[], n = 1): Card[] => cards.flatMap((c) => instances(c, n));

/**
 * The shared (contested) deck holds the connective tissue everyone fights over —
 * subjects, objects, connectors, finishers, modifiers, open predicates — plus only
 * the COMMON ("stump speech") predicates. Signature zingers are NOT here.
 */
export function buildSharedDeck(): Card[] {
  return [
    ...each(SUBJECTS),
    ...each(OBJECTS),
    ...each(CONNECTORS, 2), // 2 copies each — so enough land in the pool to chain a long combo sentence
    ...each(INTENSIFIERS, 2), // contested finishers — worth fighting over
    ...each(MODIFIERS), // post-nominal asides — side-agnostic, contested
    ...each(OPEN_PREDS),
    ...each(COMMON_PRAISE),
    ...each(COMMON_INSULTS),
  ];
}

const subs = (...ids: string[]): Card[] => ids.flatMap((id) => instances(byId(id), 1));

/**
 * Private decks are a player's own SIGNATURE zingers (exclusive — never in the
 * shared pool) plus power-ups and a few subjects. An opponent's `style` makes its
 * deck mostly that archetype's signatures; the player (no style) gets a full
 * spread across all three for variety.
 *
 * Passing an `opponentId` that has an authored set in OPPONENT_CARDS makes the deck
 * that CHARACTER's (2026-12): its own voice (signature predicates ×2, its NPs and its
 * one signature finisher) replaces the second archetype's generic zingers, and the
 * style's generic zingers drop to one copy each — so a debate against Mudslinger reads
 * like Mudslinger, not like "the attack deck". The signature sets cover all three
 * intents themselves, which keeps the all-intent coverage the hidden crowd demands.
 */
export function buildPrivateDeck(style?: 'brag' | 'attack' | 'pander', opponentId?: string): Card[] {
  const powerups = each(POWERUPS); // every deck carries the one-shot action cards
  const sig = opponentId ? OPPONENT_CARDS[opponentId] : undefined;
  if (style && sig) {
    // 2026-12-26: their own voice carries the deck — signature predicates ×3, the rest of the
    // set ×2, and NO generic style predicates (those diluted it to ~41–65% of statements).
    // Generic subjects/objects stay as the glue. With the AI's VOICE_BONUS lean this puts
    // signature cards in ~70–90% of statements (scripts/sim-balance.mjs expG, `sig`).
    const own = [...each(sig.filter((c) => c.role === 'predicate'), 3), ...each(sig.filter((c) => c.role !== 'predicate'), 2)];
    switch (style) {
      case 'brag':
        return [...own, ...each(SIG_SUBJ_BRAG), ...subs('s_i', 's_admin', 'o_freedom'), ...powerups];
      case 'attack':
        return [...own, ...each(SIG_SUBJ_ATTACK), ...each(SIG_OBJECTS), ...subs('s_opp', 's_career', 'o_satan'), ...powerups];
      case 'pander':
        return [...own, ...each(SIG_SUBJ_PANDER), ...subs('s_people', 's_families', 'o_freedom'), ...powerups];
    }
  }
  switch (style) {
    case 'brag':
      return [...each(SIG_BRAG, 2), ...each(SIG_PANDER), ...each(SIG_SUBJ_BRAG), ...subs('s_i', 's_admin', 'o_freedom'), ...powerups];
    case 'attack':
      return [...each(SIG_ATTACK, 2), ...each(SIG_BRAG), ...each(SIG_SUBJ_ATTACK), ...each(SIG_OBJECTS), ...subs('s_opp', 's_career', 'o_satan'), ...powerups];
    case 'pander':
      return [...each(SIG_PANDER, 2), ...each(SIG_BRAG), ...each(SIG_SUBJ_PANDER), ...subs('s_people', 's_families', 'o_freedom'), ...powerups];
    default:
      return [
        ...each(SIG_BRAG),
        ...each(SIG_ATTACK),
        ...each(SIG_PANDER),
        ...each(SIG_SUBJ_BRAG),
        ...each(SIG_SUBJ_ATTACK),
        ...each(SIG_SUBJ_PANDER),
        ...each(SIG_OBJECTS),
        ...subs('s_opp', 's_i', 'o_satan', 'o_freedom'),
        ...powerups,
      ];
  }
}

/** Move up to `upTo - target.length` cards from the front of `deck` into `target`. */
export function refill(deck: Card[], target: Card[], upTo: number): void {
  while (target.length < upTo && deck.length > 0) {
    target.push(deck.shift()!);
  }
}
