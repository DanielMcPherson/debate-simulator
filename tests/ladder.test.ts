import { describe, it, expect } from 'vitest';
import { LADDER, OPPONENTS, OPPONENT_CARDS, OPPONENT_CARD_DEFS, ALL, REWARDS, findDef } from '../src/data/cards';
import { buildPrivateDeck, buildSharedDeck } from '../src/engine/deck';
import { createGame } from '../src/engine/game';
import { plan, voiceIdsFor } from '../src/engine/ai';
import type { Card } from '../src/engine/types';

const PORTRAITS = Object.keys(import.meta.glob('../src/ui/art/portraits/*.webp'));
const base = (id: string) => id.split('#')[0];
const sigIds = new Set(OPPONENT_CARD_DEFS.map((c) => c.id));

describe('the 10-rung tiered ladder', () => {
  it('has 10 rungs over 3 tiers, each a known opponent, never repeated', () => {
    expect(LADDER).toHaveLength(10);
    expect(new Set(LADDER.map((r) => r.tier))).toEqual(new Set([1, 2, 3]));
    for (const r of LADDER) expect(OPPONENTS.some((o) => o.id === r.opponentId), r.opponentId).toBe(true);
    expect(new Set(LADDER.map((r) => r.opponentId)).size).toBe(LADDER.length);
    // tiers are contiguous and in order
    const tiers = LADDER.map((r) => r.tier);
    expect(tiers).toEqual([...tiers].sort());
  });

  it('every rung opponent has all three portrait moods', () => {
    for (const r of LADDER)
      for (const mood of ['confident', 'nervous', 'embarrassed'])
        expect(PORTRAITS, `${r.opponentId}-${mood}`).toContain(`../src/ui/art/portraits/${r.opponentId}-${mood}.webp`);
  });
});

describe('opponent signature cards', () => {
  it('every ladder opponent has a set covering brag/pander, attack, and one finisher', () => {
    for (const r of LADDER) {
      const set = OPPONENT_CARDS[r.opponentId];
      expect(set, r.opponentId).toBeDefined();
      const preds = set.filter((c) => c.role === 'predicate');
      expect(preds.some((c) => (c.sentiment ?? 0) > 0), `${r.opponentId} positive`).toBe(true);
      expect(preds.some((c) => (c.sentiment ?? 0) < 0), `${r.opponentId} attack`).toBe(true);
      expect(set.filter((c) => c.role === 'intensifier'), `${r.opponentId} finisher`).toHaveLength(1);
      // attacks answer both attack topics, like every insult
      for (const c of preds.filter((p) => (p.sentiment ?? 0) < 0)) expect(c.topics).toEqual(expect.arrayContaining(['jackass', 'opponent']));
    }
  });

  it('ids are unique and resolvable, but never leak into ALL, REWARDS, the pool or the player deck', () => {
    expect(sigIds.size).toBe(OPPONENT_CARD_DEFS.length);
    for (const c of OPPONENT_CARD_DEFS) {
      expect(findDef(c.id)?.id).toBe(c.id);
      expect(ALL.some((a) => a.id === c.id), `${c.id} collides with ALL`).toBe(false);
    }
    const leak = (cards: Card[]) => cards.filter((c) => sigIds.has(base(c.id)));
    expect(leak(REWARDS)).toEqual([]);
    expect(leak(buildSharedDeck())).toEqual([]);
    expect(leak(buildPrivateDeck())).toEqual([]);
    for (const style of ['brag', 'attack', 'pander'] as const) expect(leak(buildPrivateDeck(style))).toEqual([]);
  });

  it("an opponent's deck carries ITS set and nobody else's", () => {
    for (const o of OPPONENTS) {
      const deck = buildPrivateDeck(o.style, o.id).map((c) => base(c.id));
      const mine = new Set((OPPONENT_CARDS[o.id] ?? []).map((c) => c.id));
      for (const id of mine) expect(deck, `${o.id} missing ${id}`).toContain(id);
      expect(deck.filter((id) => sigIds.has(id) && !mine.has(id)), `${o.id} has foreign cards`).toEqual([]);
    }
  });

  it("an opponent's own voice carries its deck: every predicate it holds is a signature one", () => {
    for (const o of OPPONENTS) {
      if (!OPPONENT_CARDS[o.id]) continue;
      const deck = buildPrivateDeck(o.style, o.id);
      const preds = deck.filter((c) => c.role === 'predicate');
      expect(preds.length, o.id).toBeGreaterThan(0);
      expect(preds.every((c) => sigIds.has(base(c.id))), `${o.id} holds a generic predicate`).toBe(true);
    }
  });

  it('the AI planner leans toward a line that uses its own signature card', () => {
    const own = OPPONENT_CARDS.mudslinger.find((c) => c.role === 'predicate')!;
    const generic = findDef('p_kick_pup')!;
    const subj = findDef('s_opp')!;
    const avail = [subj, own, generic].map((card) => ({ card, source: 'hand' as const }));
    const voiced = plan([], avail, { maxExtend: 2, voiceIds: voiceIdsFor('mudslinger'), voiceBonus: 1000 });
    expect(voiced!.ext.map((a) => a.card.id)).toContain(own.id);
    expect(voiceIdsFor('nobody')).toBeUndefined();
  });

  it('a game against an opponent deals that opponent its signature cards', () => {
    const g = createGame({ seed: 5, opponentId: 'mudslinger' });
    const all = [...g.ai.deck, ...g.ai.hand].map((c) => base(c.id));
    expect(all.filter((id) => id.startsWith('ms_')).length).toBeGreaterThanOrEqual(OPPONENT_CARDS.mudslinger.length);
    expect([...g.player.deck, ...g.player.hand].some((c) => sigIds.has(base(c.id)))).toBe(false);
  });
});

describe('opponent deck quality (deckBoost / upgradeSteps)', () => {
  const aiCards = (g: ReturnType<typeof createGame>) => [...g.ai.deck, ...g.ai.hand];
  it('deckBoost shuffles style-appropriate reward cards into the AI deck, deterministically', () => {
    const rewardIds = new Set(REWARDS.map((c) => c.id));
    const plain = aiCards(createGame({ seed: 9, opponentId: 'slander' })).filter((c) => rewardIds.has(base(c.id)));
    const boosted = aiCards(createGame({ seed: 9, opponentId: 'slander', aiDeckBoost: 6 })).filter((c) => rewardIds.has(base(c.id)));
    expect(plain).toHaveLength(0);
    expect(boosted).toHaveLength(6);
    for (const c of boosted) {
      expect(c.role).not.toBe('powerup');
      if (c.role === 'predicate' || c.role === 'modifier') expect(c.sentiment ?? 0).toBeLessThan(0); // an attacker gets attacks
      if (c.role === 'np') expect(c.side).toBe('opponent');
    }
    const again = aiCards(createGame({ seed: 9, opponentId: 'slander', aiDeckBoost: 6 })).map((c) => base(c.id)).sort();
    expect(again).toEqual(aiCards(createGame({ seed: 9, opponentId: 'slander', aiDeckBoost: 6 })).map((c) => base(c.id)).sort());
  });

  it('upgradeSteps upgrade the AI deck (tier-marked cards appear), and never touch the player', () => {
    const g = createGame({ seed: 3, opponentId: 'grandstand', aiUpgradeSteps: 4 });
    expect(aiCards(g).some((c) => (c.tier ?? 0) > 0)).toBe(true);
    expect([...g.player.deck, ...g.player.hand].some((c) => (c.tier ?? 0) > 0)).toBe(false);
  });
});
