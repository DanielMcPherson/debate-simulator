import { describe, it, expect } from 'vitest';
import {
  createFourWay,
  routeStatement,
  nameChips,
  playerOptions,
  playerAdd,
  playerUndo,
  playerCanEnd,
  playerEnd,
  speakerNow,
  frontRunner,
  botStatement,
  autoPlay,
  step,
  nextQuestion,
  questionStatements,
  setAim,
  aimCard,
  lineNeedsAim,
  FOURWAY_RULES,
  type FourWayState,
} from '../src/engine/fourway';
import { findDef, ALL, REWARDS } from '../src/data/cards';
import { FW_CARDS, FW_ATTACKS, FW_BOASTS, FW_ASIDES } from '../src/data/fourwayCards';
import { isComplete } from '../src/engine/grammar';
import { plan } from '../src/engine/ai';
import type { Card } from '../src/engine/types';

const card = (id: string): Card => {
  const c = findDef(id);
  if (!c) throw new Error(`no card ${id}`);
  return c;
};
const chip = (s: FourWayState, speaker: number, targetId: string) => nameChips(s, speaker).find((c) => c.targetId === targetId)!;
const change = (r: ReturnType<typeof routeStatement>, idx: number) => r.effects.find((e) => e.idx === idx)?.change ?? 0;

describe('4-way debate — setup', () => {
  it('seats the player and three rivals at the starting poll, ordered by standings', () => {
    const s = createFourWay({ seed: 1 });
    expect(s.candidates.map((c) => c.id)).toEqual(['player', 'passer', 'vainwright', 'mudslinger']);
    expect(s.candidates.every((c) => c.bar === FOURWAY_RULES.start)).toBe(true);
    expect(s.order.slice().sort()).toEqual([0, 1, 2, 3]);
    for (const c of s.candidates) expect(c.hand.length + c.deal.length).toBeGreaterThan(0);
    // No action cards in the 4-way (v1 rule).
    for (const c of s.candidates) expect([...c.hand, ...c.deal, ...c.deck].some((x) => x.role === 'powerup')).toBe(false);
  });

  it('offers a name chip for each rival, everyone, the voters and yourself', () => {
    const s = createFourWay({ seed: 2 });
    const ids = nameChips(s, 0).map((c) => c.targetId ?? c.id);
    expect(ids).toEqual(['passer', 'vainwright', 'mudslinger', 'all', 'fw_voters', 'fw_me']);
    expect(nameChips(s, 1).some((c) => c.targetId === 'passer')).toBe(false); // nobody names themselves
  });
});

describe('4-way debate — routing', () => {
  it('praise raises only the speaker', () => {
    const s = createFourWay({ seed: 3 });
    const r = routeStatement(s, 0, [card('s_i'), card('p_deliver')]);
    expect(change(r, 0)).toBeGreaterThan(0);
    expect(r.effects.filter((e) => e.idx !== 0)).toEqual([]);
  });

  it('an attack on a named rival lowers that rival and gives the attacker a little', () => {
    const s = createFourWay({ seed: 4 });
    const r = routeStatement(s, 0, [chip(s, 0, 'vainwright'), card('p_kick_pup')]);
    expect(change(r, 2)).toBeLessThan(0);
    expect(change(r, 0)).toBeGreaterThan(0);
    expect(change(r, 0)).toBeLessThan(-change(r, 2));
    expect(change(r, 1)).toBe(0);
    expect(r.aims).toEqual([2]);
  });

  it('"all of the other candidates" and a bare "my opponent" hit every rival, half as hard', () => {
    const s = createFourWay({ seed: 5 });
    const named = routeStatement(s, 0, [chip(s, 0, 'passer'), card('p_kick_pup')]);
    const all = routeStatement(s, 0, [chip(s, 0, 'all'), card('p_kick_pup')]);
    const generic = routeStatement(s, 0, [card('s_opp'), card('p_kick_pup')]);
    for (const r of [all, generic]) for (const i of [1, 2, 3]) expect(change(r, i)).toBeLessThan(0);
    expect(Math.abs(change(all, 1))).toBeLessThan(Math.abs(change(named, 1)));
  });

  it('a "my opponent" card names the rival it is aimed at, wherever the phrase sits', () => {
    const s = createFourWay({ seed: 9 });
    const passer = s.candidates[1];
    const backers: Card = { id: 'x_backers', role: 'np', text: "The malignant buffoons backing my opponent's campaign", side: 'opponent', sentiment: -1, person: 3, number: 'plural' };
    expect(aimCard(backers, passer).text).toBe("The malignant buffoons backing Mayor Buck Passer's campaign");
    expect(aimCard(card('s_opp'), passer).text).toBe('Mayor Buck Passer');
    expect(aimCard({ ...backers, text: 'My crooked, do-nothing opponent' }, passer).text).toBe('Mayor Buck Passer, my crooked, do-nothing opponent,');
    expect(aimCard(card('s_opp'), undefined).targetId).toBe('all');
  });

  it("the player's aim decides who their \"my opponent\" cards hit", () => {
    const s = createFourWay({ seed: 10 });
    while (speakerNow(s) !== 0) step(s);
    const me = s.candidates[0];
    me.hand = [{ ...card('s_opp'), id: 's_opp#t1' }, { ...card('p_kick_pup'), id: 'p_kick_pup#t2' }];
    me.deal = [];
    setAim(s, 'vainwright');
    expect(playerOptions(s).find((o) => o.card.id === 's_opp#t1')!.card.text).toBe('Lt. Gov. Chip Vainwright');
    expect(playerAdd(s, 's_opp#t1')).toBe(true);
    playerUndo(s); // Undo hands back the card as it was, so a new aim renames it again
    expect(me.hand.find((c) => c.id === 's_opp#t1')!.text).toBe('My opponent');
    playerAdd(s, 's_opp#t1');
    playerAdd(s, 'p_kick_pup#t2');
    const st = playerEnd(s)!;
    expect(st.text).toMatch(/^Lt\. Gov\. Chip Vainwright kicks puppies/);
    expect(st.aims).toEqual([2]);
  });

  it('naming who "my opponent" is re-aims the cards already in the statement', () => {
    const s = createFourWay({ seed: 13 });
    while (speakerNow(s) !== 0) step(s);
    const me = s.candidates[0];
    me.hand = [{ ...card('s_opp'), id: 's_opp#u1' }, { ...card('p_kick_pup'), id: 'p_kick_pup#u2' }];
    playerAdd(s, 's_opp#u1');
    expect(lineNeedsAim(s)).toBe(true);
    setAim(s, 'mudslinger');
    expect(s.line[0].text).toBe('D.A. Sal Mudslinger');
    setAim(s, 'all');
    expect(s.line[0].text).toBe('My opponent');
  });

  it('the 4-way cards are their own set: every line they make is grammatical, and none leak into the 1v1 game', () => {
    const s = createFourWay({ seed: 14 });
    const ids = new Set([...ALL, ...REWARDS].map((c) => c.id));
    expect(FW_CARDS.some((c) => ids.has(c.id))).toBe(false);
    for (const target of ['passer', 'all']) {
      for (const a of FW_ATTACKS) {
        for (const m of [undefined, ...FW_ASIDES]) {
          const line = [chip(s, 0, target), ...(m ? [m] : []), a];
          expect(isComplete(line), `${m?.id} ${a.id}`).toBe(true);
          const text = routeStatement(s, 0, line).text;
          expect(text, text).not.toMatch(/,\s*,|\s{2}|,\./);
        }
      }
    }
    for (const b of FW_BOASTS) {
      const line = [nameChips(s, 0).find((c) => c.id === 'fw_me')!, b];
      expect(change(routeStatement(s, 0, line), 0), b.id).toBeGreaterThan(0);
    }
    // a plural "everyone else" agrees with a conjugating aside
    expect(routeStatement(s, 0, [chip(s, 0, 'all'), FW_ASIDES.find((c) => c.id === 'fw_m_nodding')!, FW_ATTACKS[0]]).text).toMatch(/who have been nodding off/);
  });

  it('the player is dealt only 4-way cards, fresh each question; rivals keep a few of their own', () => {
    const s = createFourWay({ seed: 15 });
    expect(s.candidates[0].hand).toEqual([]);
    const fw = new Set(FW_CARDS.map((c) => c.id));
    expect(s.candidates[0].deal.filter((c) => !fw.has(c.id.split('#')[0])).every((c) => c.role === 'connector')).toBe(true);
    expect(s.candidates[0].deal.length).toBe(FOURWAY_RULES.dealSize);
    expect(s.candidates[1].hand.length).toBe(FOURWAY_RULES.handSize);
  });

  it('nothing is dealt twice to the player in one debate while the set lasts', () => {
    const s = createFourWay({ seed: 16 });
    const ids: string[] = [];
    for (let q = 0; q < FOURWAY_RULES.questions && s.winner === undefined; q++) {
      ids.push(...s.candidates[0].deal.filter((c) => c.role !== 'connector').map((c) => c.id.split('#')[0]));
      while (!s.awaitingNext && s.winner === undefined) step(s);
      nextQuestion(s);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('a plural "everyone else" never reads "has" or "is"', () => {
    const s = createFourWay({ seed: 17 });
    const all = chip(s, 0, 'all');
    for (const a of FW_ATTACKS) expect(routeStatement(s, 0, [all, a]).text, a.id).not.toMatch(new RegExp(`^${all.text} (has|is) `));
  });

  it('every question deals insults (to attack with) and leans toward the topic', () => {
    let topical = 0, total = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const s = createFourWay({ seed });
      const deal = s.candidates[0].deal;
      expect(deal.filter((c) => c.role === 'predicate' && !c.open && (c.sentiment ?? 0) < 0).length).toBeGreaterThanOrEqual(2);
      topical += deal.filter((c) => c.topics?.includes(s.topicId)).length;
      total += deal.length;
    }
    expect(topical / total).toBeGreaterThan(0.2);
  });

  it('attacks on the front-runner hit harder (spotlight)', () => {
    const s = createFourWay({ seed: 6 });
    const line = [chip(s, 0, 'passer'), card('p_kick_pup')];
    const plain = routeStatement(s, 0, line);
    s.candidates[1].bar = 50; // Passer leads
    expect(frontRunner(s)).toBe(1);
    const lit = routeStatement(s, 0, line);
    expect(lit.spotlight).toBe(true);
    expect(change(lit, 1)).toBeCloseTo(change(plain, 1) * FOURWAY_RULES.spotlight, 0);
  });

  it('a flop costs only the speaker', () => {
    const s = createFourWay({ seed: 7 });
    const r = routeStatement(s, 0, [card('s_i'), card('p_eat_babies')]);
    expect(r.flop).toBe(true);
    expect(change(r, 0)).toBeLessThan(0);
    expect(r.effects.length).toBe(1);
  });
});

describe('4-way debate — turns', () => {
  it("the player builds from their hand, deal and chips, can take a card back, and delivers", () => {
    const s = createFourWay({ seed: 8 });
    while (speakerNow(s) !== 0) step(s);
    const before = playerOptions(s).filter((o) => o.from !== 'chip').length;
    expect(playerAdd(s, nameChips(s, 0).find((c) => c.id === 'fw_me')!.id)).toBe(true);
    playerUndo(s);
    expect(s.line.length).toBe(0);
    // Build any complete line with the planner, then deliver it card by card.
    const items = playerOptions(s).map((o) => ({ card: o.card, source: 'hand' as const }));
    const best = plan([], items, { maxExtend: 4 })!;
    for (const a of best.ext) expect(playerAdd(s, a.card.id)).toBe(true);
    expect(playerCanEnd(s)).toBe(true);
    const st = playerEnd(s)!;
    expect(st.speaker).toBe(0);
    expect(playerOptions(s).filter((o) => o.from !== 'chip').length).toBeLessThanOrEqual(before);
  });

  it('bots name the rival they attack', () => {
    for (let seed = 1; seed < 40; seed++) {
      const s = createFourWay({ seed });
      s.candidates[0].bar = 52; // the player leads: Mudslinger (attack style) goes after them
      const line = botStatement(s, 3);
      const aimed = line.filter((c) => c.role === 'np' && c.side === 'opponent');
      if (aimed.length) {
        expect(aimed.every((c) => c.targetId)).toBe(true);
        return;
      }
    }
    throw new Error('Mudslinger never attacked anyone');
  });

  it('a whole debate finishes, deterministically for a seed', () => {
    const greedy = (s: FourWayState) => {
      const items = playerOptions(s).map((o, n) => ({ card: o.from === 'chip' ? { ...o.card, id: `${o.card.id}#t${n}` } : o.card, source: 'hand' as const }));
      return plan([], items, { maxExtend: 4, topicId: s.topicId })?.ext.map((a) => a.card) ?? [];
    };
    const a = autoPlay(createFourWay({ seed: 11 }), greedy);
    const b = autoPlay(createFourWay({ seed: 11 }), greedy);
    expect(a.winner).toBeDefined();
    expect(a.history.map((h) => h.text)).toEqual(b.history.map((h) => h.text));
    expect(a.q).toBeLessThanOrEqual(FOURWAY_RULES.questions);
    if (a.byThreshold) expect(a.candidates[a.winner!].bar).toBeGreaterThanOrEqual(FOURWAY_RULES.threshold);
  });

  it('each question opens with the trailing candidates and ends with the front-runner', () => {
    const s = createFourWay({ seed: 12 });
    s.candidates[2].bar = 42; // short of the line, so nobody wins during question 1
    s.candidates[0].bar = 20;
    for (let k = 0; k < 4; k++) step(s); // the player passes
    // Everyone has answered: the debate waits on the recap, then question 2 is ordered from the bars.
    expect(s.awaitingNext).toBe(true);
    expect(speakerNow(s)).toBeUndefined();
    expect(questionStatements(s, 0).length).toBe(4);
    nextQuestion(s);
    expect(s.q).toBe(1);
    expect(s.qStartBars).toEqual(s.candidates.map((c) => c.bar));
    const bars = s.order.map((i) => s.candidates[i].bar);
    expect(bars).toEqual(bars.slice().sort((x, y) => x - y));
  });
});

