// The 4-WAY DEBATE (prototype, 2026-12-27): the player + 3 bot rivals, each with their own
// approval bar. Rules from the CLAUDE.md design pass, with the changes the headless strategy
// sim (scripts/sim-fourway.mjs) pointed to:
//  - Whole-statement turns from an UNCONTESTED supply: a fresh deal of 4-way-only cards each
//    question (src/data/fourwayCards.ts; rivals add a few of their own signature cards),
//    plus always-available NAME CHIPS (each rival, all of them, the voters, yourself).
//    Power-ups are off.
//  - Statements score with the normal scoring engine; the delta is then ROUTED by what each
//    phrase is about: praise and pandering raise you; an attack on a named rival lowers them
//    (and gives you a little); "all of the other candidates" (and a bare "my opponent") hits
//    every rival half as hard. A flop costs you.
//  - SPOTLIGHT: an attack on the current front-runner hits ×1.5 (without it, always praising
//    yourself was as good as careful play — the choices didn't matter).
//  - Faster polls (~10 points per good statement), first to 55% wins on the spot; otherwise
//    the best poll after the last question.
//  - Speaking order each question = by standings, trailing candidates first and the
//    front-runner last (with a rotating seat order, who spoke last decided too many finishes).
// Pure + seeded, like the 1v1 engine.
import type { Card, Category, Opponent } from './types';
import { OPPONENTS, TOPICS, PERIOD, PERIOD_ENABLED, CONNECTORS } from '../data/cards';
import { FW_ATTACKS, FW_BOASTS, FW_ASIDES, FW_FINISHERS, FW_EVERYONE } from '../data/fourwayCards';
import { buildPrivateDeck, makeRng, shuffle, type Rng } from './deck';
import { canAppend, isComplete } from './grammar';
import { scoreStatement, statementParts } from './scoring';
import { renderSentence } from './morphology';
import { plan, voiceIdsFor } from './ai';

export interface FourWayRules {
  start: number; // every bar starts here (%)
  threshold: number; // reach this to win on the spot
  questions: number;
  k: number; // poll points per point of statement delta
  selfMult: number;
  attackMult: number;
  chip: number; // share of an attack's damage the attacker gains
  allShare: number; // an attack on everyone hits each rival this much of a named attack
  allSelf: number;
  spotlight: number; // attacks on the front-runner hit this much harder
  handSize: number;
  dealSize: number;
  /** The deal's make-up: insults, boasts/panders, nasty asides, kind asides (plus one
   *  connector and one finisher). */
  mix: { insults: number; boasts: number; nasty: number; kind: number };
}

export const FOURWAY_RULES: FourWayRules = {
  start: 35,
  threshold: 55, // the sim's 60% rarely finished in 6 questions; 55% ends about a third early
  questions: 6,
  k: 0.25,
  selfMult: 1,
  attackMult: 1,
  chip: 0.25,
  allShare: 0.5,
  allSelf: 0.1,
  spotlight: 1.5,
  handSize: 3, // rivals only: a few of their own signature cards each question
  dealSize: 10,
  mix: { insults: 3, boasts: 3, nasty: 1, kind: 1 },
};

/** The default rematch roster: three opponents beaten earlier in the campaign, one per style. */
export const FOURWAY_ROSTER = ['passer', 'vainwright', 'mudslinger'];

export interface Effect {
  idx: number; // candidate index
  change: number; // poll points (signed)
}

export interface FourWayStatement {
  speaker: number;
  q: number; // the question it answered (0-based)
  text: string;
  line: Card[];
  delta: number; // the normal statement score, toward the speaker
  label: string; // the crowd's reaction label
  effects: Effect[];
  aims: number[]; // candidates the attacks were aimed at
  flop: boolean;
  spotlight: boolean; // an attack hit the front-runner under the spotlight
}

export interface Candidate {
  id: string; // 'player' or an opponent id
  name: string;
  isPlayer: boolean;
  opponent?: Opponent;
  bar: number;
  deck: Card[];
  hand: Card[];
  deal: Card[];
  dealt: string[]; // 4-way card ids already dealt to this candidate this debate (no repeats)
}

export interface FourWayState {
  rules: FourWayRules;
  candidates: Candidate[];
  q: number; // question index (0-based)
  order: number[]; // this question's speaking order (candidate indices)
  turn: number; // index into order
  topicId: string;
  topicLabel: string;
  question: string;
  line: Card[]; // the player's statement in progress
  lineFrom: ('hand' | 'deal' | 'chip')[]; // where each of those cards came from (for Undo)
  lineOrig: Card[]; // each card as it was before aiming (Undo puts this back)
  /** Who the player's own "my opponent" cards are aimed at: a rival's id, or 'all'. */
  aim: string;
  history: FourWayStatement[];
  /** Everyone has answered this question: the UI shows the recap until nextQuestion(). */
  awaitingNext: boolean;
  qStartBars: number[]; // the polls when this question opened (for the recap's changes)
  winner?: number; // candidate index, or -1 for a tie at the top
  byThreshold?: boolean;
  seed: number;
  rngState: number;
}

/** A question's deal, from the 4-way-only cards (src/data/fourwayCards.ts): three insults (so
 *  a named rival can actually be attacked), two boasts or panders, two asides (at least one
 *  nasty), a connector and a finisher, each leaning 4:1 toward the question's topic. Fresh
 *  every question, and nobody else can take them. */
let dealSerial = 0;
const JOINERS = ['c_and', 'c_but', 'c_because', 'c_therefore', 'c_which', 'c_seeing', 'c_plus', 'c_however'];
function dealFor(state: FourWayState, who: Candidate, rng: () => number): Card[] {
  const onTopic = (c: Card) => !!c.topics?.includes(state.topicId);
  const seen = new Set(who.dealt);
  const pick = (pool: Card[], taken: Set<string>): Card | undefined => {
    // Nothing dealt twice in a debate while the pool lasts (connectors are always fair game).
    const fresh = pool.filter((c) => !taken.has(c.id) && (c.role === 'connector' || !seen.has(c.id)));
    const opts = fresh.length ? fresh : pool.filter((c) => !taken.has(c.id));
    if (!opts.length) return undefined;
    const w = opts.map((c) => (onTopic(c) ? 4 : 1));
    let r = rng() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < opts.length; i++) if ((r -= w[i]) < 0) return opts[i];
    return opts[opts.length - 1];
  };
  const connectors = CONNECTORS.filter((c) => JOINERS.includes(c.id));
  const nasty = FW_ASIDES.filter((c) => (c.sentiment ?? 0) < 0);
  const kind = FW_ASIDES.filter((c) => (c.sentiment ?? 0) > 0);
  const m = state.rules.mix;
  const rep = (b: Card[], n: number) => Array.from({ length: n }, () => b);
  const buckets: Card[][] = [...rep(FW_ATTACKS, m.insults), ...rep(FW_BOASTS, m.boasts), ...rep(nasty, m.nasty), ...rep(kind, m.kind), connectors, FW_FINISHERS];
  const taken = new Set<string>();
  const out: Card[] = [];
  for (const b of buckets.slice(0, Math.max(state.rules.dealSize, 0))) {
    const c = pick(b, taken);
    if (!c) continue;
    taken.add(c.id);
    who.dealt.push(c.id);
    out.push({ ...c, id: `${c.id.split('#')[0]}#d${dealSerial++}` });
  }
  return out;
}

/** Cards that are not part of a sentence (power-ups) stay out of the 4-way. */
const content = (cards: Card[]) => cards.filter((c) => c.role !== 'powerup');

function rngOf(state: FourWayState): Rng {
  const r = makeRng(state.rngState);
  return Object.assign(() => {
    const v = r();
    state.rngState = (state.rngState + 0x6d2b79f5) | 0;
    return v;
  }, {});
}

export interface FourWayOptions {
  seed?: number;
  rivals?: string[];
  playerDeck?: Card[]; // the run deck (upgrades applied); defaults to the starting deck
  playerName?: string;
  rules?: Partial<FourWayRules>;
}

export function createFourWay(opts: FourWayOptions = {}): FourWayState {
  const seed = opts.seed ?? Math.floor(Math.random() * 2 ** 31);
  const rules = { ...FOURWAY_RULES, ...opts.rules };
  const rng = makeRng(seed);
  const rivals = (opts.rivals ?? FOURWAY_ROSTER).slice(0, 3);
  const candidates: Candidate[] = [
    {
      id: 'player',
      name: opts.playerName ?? 'The Newcomer',
      isPlayer: true,
      bar: rules.start,
      deck: shuffle(content(opts.playerDeck ?? buildPrivateDeck()), rng),
      hand: [],
      deal: [],
      dealt: [],
    },
    ...rivals.map((id) => {
      const o = OPPONENTS.find((x) => x.id === id);
      if (!o) throw new Error(`unknown opponent ${id}`);
      return {
        id,
        name: o.name,
        isPlayer: false,
        opponent: o,
        bar: rules.start,
        deck: shuffle(content(buildPrivateDeck(o.style, o.id)), rng),
          hand: [],
        deal: [],
        dealt: [],
      };
    }),
  ];
  const state: FourWayState = {
    rules,
    candidates,
    q: 0,
    order: [],
    turn: 0,
    topicId: '',
    topicLabel: '',
    question: '',
    line: [],
    lineFrom: [],
    lineOrig: [],
    aim: 'all',
    history: [],
    awaitingNext: false,
    qStartBars: [],
    seed,
    rngState: Math.floor(rng() * 2 ** 31),
  };
  startQuestion(state);
  return state;
}

function draw(from: Card[], to: Card[], n: number): void {
  while (to.length < n && from.length) to.push(from.shift()!);
}

/** Deal the question: topic, speaking order by standings, hands refilled, fresh private deals. */
function startQuestion(state: FourWayState): void {
  const rng = rngOf(state);
  const t = TOPICS[Math.floor(rng() * TOPICS.length)];
  state.topicId = t.id;
  state.topicLabel = t.label;
  state.question = t.questions[Math.floor(rng() * t.questions.length)];
  for (const c of state.candidates) {
    c.deal = [];
    if (!c.isPlayer) draw(c.deck, c.hand, state.rules.handSize); // the player plays the 4-way cards alone
    c.deal = dealFor(state, c, rng);
  }
  // Trailing candidates speak first, the front-runner last; ties go by a rotating seat order.
  const rot = state.candidates.map((_, i) => (i + state.q) % state.candidates.length);
  state.order = rot.slice().sort((a, b) => state.candidates[a].bar - state.candidates[b].bar);
  state.turn = 0;
  state.qStartBars = state.candidates.map((c) => c.bar);
  state.aim = CHIP_ALL;
  state.line = [];
  state.lineFrom = [];
  state.lineOrig = [];
}

/** Whose turn it is (candidate index), or undefined once the debate is over. */
export function speakerNow(state: FourWayState): number | undefined {
  return state.winner === undefined && !state.awaitingNext ? state.order[state.turn] : undefined;
}

/** After the recap, open the next question. */
export function nextQuestion(state: FourWayState): void {
  if (!state.awaitingNext || state.winner !== undefined) return;
  state.awaitingNext = false;
  state.q += 1;
  startQuestion(state);
}

/** This question's statements so far, in speaking order. */
export function questionStatements(state: FourWayState, q = state.q): FourWayStatement[] {
  return state.history.filter((h) => h.q === q);
}

/** The front-runner: the single highest bar (undefined while tied at the top). */
export function frontRunner(state: FourWayState): number | undefined {
  const bars = state.candidates.map((c) => c.bar);
  const top = Math.max(...bars);
  const at = bars.map((b, i) => (b === top ? i : -1)).filter((i) => i >= 0);
  return at.length === 1 ? at[0] : undefined;
}

// ---------- name chips (virtual NPs: never drawn or used up) ----------
export const CHIP_ALL = 'all';
export function nameChips(state: FourWayState, speaker: number): Card[] {
  const rivals = state.candidates
    .map((c, i) => ({ c, i }))
    .filter(({ i }) => i !== speaker)
    .map(({ c }) => chipFor(c));
  return [
    ...rivals,
    { id: 'fw_all', role: 'np', text: FW_EVERYONE[state.q % FW_EVERYONE.length], side: 'opponent', sentiment: -1, person: 3, number: 'plural', targetId: CHIP_ALL },
    { id: 'fw_voters', role: 'np', text: 'The voters', side: 'audience', sentiment: 2, person: 3, number: 'plural', topics: ['pander'] },
    { id: 'fw_me', role: 'np', text: 'I', side: 'self', sentiment: 1, person: 1, number: 'sing' },
  ];
}
function chipFor(c: Candidate): Card {
  return { id: `fw_name_${c.id}`, role: 'np', text: c.name, side: 'opponent', sentiment: -1, person: 3, number: 'sing', proper: true, targetId: c.id };
}

/** Say who the "my opponent" cards in the player's statement mean: a rival (by id) or
 *  everyone ('all'). Re-aims the cards already in the line, and any added after. */
export function setAim(state: FourWayState, id: string): void {
  if (!(id === CHIP_ALL || state.candidates.some((c, i) => i > 0 && c.id === id))) return;
  state.aim = id;
  const t = aimTarget(state);
  state.line = state.line.map((c, i) => (state.lineFrom[i] === 'chip' ? c : aimCard(state.lineOrig[i] ?? c, t)));
}
/** Does the player's statement hold a "my opponent" card that needs a target? */
export function lineNeedsAim(state: FourWayState): boolean {
  return state.lineOrig.some((c, i) => state.lineFrom[i] !== 'chip' && c.role === 'np' && c.side === 'opponent' && !c.targetId);
}
function aimTarget(state: FourWayState): Candidate | undefined {
  return state.aim === CHIP_ALL ? undefined : state.candidates.find((c) => c.id === state.aim);
}

/** Everything the player can add right now (hand, deal, chips). A "my opponent" card is aimed
 *  as it goes into the line (see setAim). */
export function playerOptions(state: FourWayState): { card: Card; from: 'hand' | 'deal' | 'chip'; orig?: Card }[] {
  const out: { card: Card; from: 'hand' | 'deal' | 'chip'; orig?: Card }[] = [];
  const me = state.candidates[0];
  const t = aimTarget(state);
  for (const card of me.hand) out.push({ card: aimCard(card, t), from: 'hand', orig: card });
  for (const card of me.deal) out.push({ card: aimCard(card, t), from: 'deal', orig: card });
  for (const card of nameChips(state, 0)) out.push({ card, from: 'chip' });
  return out;
}

/** Add a card (by id) to the player's statement. Returns false if it doesn't fit. */
export function playerAdd(state: FourWayState, cardId: string): boolean {
  if (speakerNow(state) !== 0) return false;
  const opt = playerOptions(state).find((o) => o.card.id === cardId);
  if (!opt || !canAppend(state.line, opt.card)) return false;
  const me = state.candidates[0];
  if (opt.from === 'hand') me.hand = me.hand.filter((c) => c.id !== cardId);
  if (opt.from === 'deal') me.deal = me.deal.filter((c) => c.id !== cardId);
  // A chip can be played many times; give each use its own instance id.
  const card = opt.from === 'chip' ? { ...opt.card, id: `${opt.card.id}#${state.line.length}` } : opt.card;
  state.line.push(card);
  state.lineFrom.push(opt.from);
  state.lineOrig.push(opt.orig ?? card);
  return true;
}

/** Take the last card back (uncontested, so changing your mind is free). */
export function playerUndo(state: FourWayState): void {
  const card = state.line.pop();
  const from = state.lineFrom.pop();
  const orig = state.lineOrig.pop();
  if (!card || from === 'chip') return; // chips go back to the row by themselves
  state.candidates[0][from === 'hand' ? 'hand' : 'deal'].push(orig ?? card);
}

export function playerCanEnd(state: FourWayState): boolean {
  return speakerNow(state) === 0 && state.line.length > 0 && isComplete(state.line);
}

/** Deliver the player's statement. */
export function playerEnd(state: FourWayState): FourWayStatement | undefined {
  if (!playerCanEnd(state)) return undefined;
  const line = state.line;
  state.line = [];
  state.lineFrom = [];
  state.lineOrig = [];
  return deliver(state, 0, line);
}

// ---------- bots ----------
export type Intent = { kind: 'self' } | { kind: 'one'; target: number } | { kind: 'all' };

/** The CLAUDE.md target rule: attack-style rivals go after the leader; brag/pander rivals
 *  raise themselves and only attack a rival who is close to winning. A little jitter. */
export function botIntent(state: FourWayState, i: number, rng: () => number): Intent {
  const c = state.candidates[i];
  const r = state.rules;
  const rivals = state.candidates.map((x, j) => ({ x, j })).filter(({ j }) => j !== i);
  const leader = rivals.slice().sort((a, b) => b.x.bar - a.x.bar)[0];
  const reach = r.k * r.selfMult * 40; // about one good statement
  const roll = rng();
  if (roll < 0.12) return { kind: 'one', target: rivals[Math.floor(rng() * rivals.length)].j };
  if (roll < 0.17) return { kind: 'all' };
  if (c.bar + reach >= r.threshold) return { kind: 'self' }; // can win now: go for it
  if (c.opponent?.style === 'attack') return rng() < 0.8 ? { kind: 'one', target: leader.j } : { kind: 'self' };
  const threats = rivals.filter(({ x }) => x.bar + reach >= r.threshold);
  if (threats.length >= 2) return { kind: 'all' };
  if (threats.length === 1) return { kind: 'one', target: threats[0].j };
  return { kind: 'self' };
}

const STYLE_CAT: Record<string, Category> = { brag: 'praise_self', attack: 'attack_opp', pander: 'pander_aud' };

/** Name a rival in a generic "my opponent…" card, wherever the phrase sits ("…backing my
 *  opponent's campaign" → "…backing Mayor Buck Passer's campaign"), so the line reads (and
 *  routes) right. With no target it stays as written and hits everyone. */
export function aimCard(card: Card, target: Candidate | undefined): Card {
  if (card.role !== 'np' || card.side !== 'opponent' || card.targetId) return card;
  if (!target) return { ...card, targetId: CHIP_ALL };
  // "My crooked, do-nothing opponent" → "Mayor Buck Passer, my crooked, do-nothing opponent,"
  const t0 = card.text ?? '';
  const text = /^My .+ opponent$/.test(t0) ? `${target.name}, ${t0[0].toLowerCase()}${t0.slice(1)},` : t0.replace(/\b[Mm]y opponent\b/g, target.name);
  const leads = !!text && text.startsWith(target.name);
  return { ...card, text, targetId: target.id, proper: leads ? true : card.proper };
}

/** A bot builds its whole statement in one go (uncontested supply, so no re-planning). */
export function botStatement(state: FourWayState, i: number, forced?: Intent): Card[] {
  const rng = rngOf(state);
  const c = state.candidates[i];
  const intent = forced ?? botIntent(state, i, rng);
  const target = intent.kind === 'one' ? state.candidates[intent.target] : undefined;
  const chips = nameChips(state, i);
  let avail: Card[] = [...c.hand, ...c.deal];
  if (intent.kind === 'self') avail = avail.filter((x) => !(x.role === 'np' && x.side === 'opponent'));
  else avail = avail.map((x) => aimCard(x, target));
  const chipSet = chips.filter((ch) =>
    intent.kind === 'self' ? ch.side !== 'opponent' : intent.kind === 'all' ? ch.targetId === CHIP_ALL || ch.side !== 'opponent' : ch.targetId === target!.id || ch.side !== 'opponent',
  );
  const items = [
    ...avail.map((card) => ({ card, source: 'hand' as const })),
    ...chipSet.map((card, n) => ({ card: { ...card, id: `${card.id}#b${n}` }, source: 'hand' as const })),
  ];
  if (PERIOD_ENABLED) items.push({ card: PERIOD, source: 'hand' as const });
  const gaffe = rng() < (c.opponent?.gaffeChance ?? 0) * 0.6;
  const opts = { maxExtend: 5, topicId: state.topicId, voiceIds: voiceIdsFor(c.id) };
  const styleCategory = intent.kind === 'self' ? STYLE_CAT[c.opponent?.style ?? 'brag'] : 'attack_opp';
  const best = (gaffe && plan([], items, { ...opts, objective: 'gaffe' })) || plan([], items, { ...opts, styleCategory });
  return best ? best.ext.map((a) => a.card) : [];
}

/** The bot whose turn it is speaks (the UI calls this one statement at a time, for pacing). */
export function botSpeak(state: FourWayState): FourWayStatement | undefined {
  const i = speakerNow(state);
  if (i === undefined || i === 0) return undefined;
  const line = botStatement(state, i);
  const c = state.candidates[i];
  // Spend the cards it used.
  for (const card of line) {
    const k = c.hand.findIndex((h) => h.id === card.id);
    if (k >= 0) c.hand.splice(k, 1);
    else {
      const d = c.deal.findIndex((h) => h.id === card.id);
      if (d >= 0) c.deal.splice(d, 1);
    }
  }
  return deliver(state, i, line);
}

// ---------- scoring + routing ----------
const clamp = (v: number) => Math.max(0, Math.min(100, v));

/** Score a statement and route it into the bars (pure — returns the effects). */
export function routeStatement(state: FourWayState, speaker: number, line: Card[]): Omit<FourWayStatement, 'speaker' | 'line' | 'q'> {
  const r = state.rules;
  const text = line.length ? renderSentence(line) : '(says nothing)';
  if (!line.length) return { text, delta: 0, label: 'Silence', effects: [], aims: [], flop: false, spotlight: false };
  const reaction = scoreStatement(line, { topicId: state.topicId });
  const delta = reaction.delta;
  const n = state.candidates.length;
  const change = new Array<number>(n).fill(0);
  const aims = new Set<number>();
  let spot = false;
  if (delta <= 0) {
    change[speaker] = r.k * delta; // a flop costs you
  } else {
    const parts = statementParts(line).filter((p) => p.delta > 0);
    const total = parts.reduce((s, p) => s + p.delta, 0) || 1;
    const leader = frontRunner(state);
    const idxOf = (id: string) => state.candidates.findIndex((c) => c.id === id);
    for (const p of parts) {
      const pts = r.k * delta * (p.delta / total);
      const targetId = p.category === 'attack_opp' && p.subject?.side === 'opponent' ? p.subject.targetId ?? CHIP_ALL : undefined;
      if (!targetId) {
        change[speaker] += r.selfMult * pts; // praise, pandering, or trashing a shared villain
        continue;
      }
      const hits = targetId === CHIP_ALL ? state.candidates.map((_, j) => j).filter((j) => j !== speaker) : [idxOf(targetId)].filter((j) => j >= 0 && j !== speaker);
      for (const t of hits) {
        aims.add(t);
        const lit = r.spotlight > 1 && t === leader && speaker !== leader;
        if (lit) spot = true;
        const dmg = r.attackMult * pts * (targetId === CHIP_ALL ? r.allShare : 1) * (lit ? r.spotlight : 1);
        change[t] -= dmg;
      }
      change[speaker] += r.attackMult * pts * (targetId === CHIP_ALL ? r.allSelf : r.chip);
    }
  }
  return {
    text,
    delta,
    label: reaction.label,
    effects: change.map((c, idx) => ({ idx, change: Math.round(c * 10) / 10 })).filter((e) => e.change !== 0),
    aims: [...aims],
    flop: delta <= 0,
    spotlight: spot,
  };
}

function deliver(state: FourWayState, speaker: number, line: Card[]): FourWayStatement {
  const res = routeStatement(state, speaker, line);
  for (const e of res.effects) state.candidates[e.idx].bar = clamp(state.candidates[e.idx].bar + e.change);
  const st: FourWayStatement = { speaker, q: state.q, line, ...res };
  state.history.push(st);
  // Spent cards are gone; a crossed line ends the debate on the spot.
  if (state.candidates[speaker].bar >= state.rules.threshold) {
    state.winner = speaker;
    state.byThreshold = true;
    return st;
  }
  state.turn += 1;
  if (state.turn >= state.order.length) {
    if (state.q + 1 >= state.rules.questions) finish(state);
    else state.awaitingNext = true; // everyone has answered: recap, then nextQuestion()
  }
  return st;
}

function finish(state: FourWayState): void {
  const bars = state.candidates.map((c) => c.bar);
  const top = Math.max(...bars);
  const at = bars.map((b, i) => (b === top ? i : -1)).filter((i) => i >= 0);
  state.winner = at.length === 1 ? at[0] : -1;
  state.byThreshold = false;
}

/** Whoever is up speaks once: a bot plans its line; the player's line comes from `playerLine`
 *  (tests + balance checks — the UI uses playerAdd/playerEnd instead). */
export function step(state: FourWayState, playerLine: (s: FourWayState) => Card[] = () => []): FourWayStatement | undefined {
  if (state.awaitingNext) {
    nextQuestion(state);
    return undefined;
  }
  const i = speakerNow(state);
  if (i === undefined) return undefined;
  if (i !== 0) return botSpeak(state);
  const line = playerLine(state);
  const me = state.candidates[0];
  for (const card of line) {
    me.hand = me.hand.filter((c) => c.id !== card.id);
    me.deal = me.deal.filter((c) => c.id !== card.id);
  }
  state.line = [];
  state.lineFrom = [];
  state.lineOrig = [];
  return deliver(state, 0, line);
}

/** Play a whole debate with a simple player policy. */
export function autoPlay(state: FourWayState, playerLine: (s: FourWayState) => Card[]): FourWayState {
  let guard = 0;
  while (state.winner === undefined && guard++ < 200) step(state, playerLine);
  return state;
}
