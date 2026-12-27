// Headless 4-WAY DEBATE strategy sim — CLAUDE.md "P2 · large — 4-way debate", step 1.
// The kill-switch test for the mode's MACRO layer, before any engine or UI work: do the
// self-raise / attack-one / attack-all choices across a debate make real decisions, or does
// one simple policy flatly win?
//
//   node scripts/sim-fourway.mjs [all|A|B|C|D|E|F|G|H] [games]   (data: scripts/fourway-data.mjs)
//
// Model (the CLAUDE.md design-pass rules, nothing more):
// - Player + 3 bot rivals, independent approval bars starting at START (35%), clamped 0..100.
// - Whole-statement turns: each question, all four speak once; the opening seat rotates.
// - A statement = an intent choice + a quality roll. Quality is SAMPLED from real engine
//   statements (scripts/data/statement-deltas.json, built by fourway-data.mjs from
//   sim-balance expG dumps): the speaker's own flub rate, and its self / attack delta pools.
// - Routing: self (brag/pander) +X·q to you. Attack-one: −Y·q target, +CHIP·Y·q you.
//   Attack-all: −ALL·Y·q each rival, +ALLSELF·Y·q you. A flub (q ≤ 0) costs you K·|q|.
// - Win: first to THRESHOLD (60%) the moment a statement resolves; else highest after Q
//   questions ("fallback"). Power-ups off (v1 rule).
// Rival bots follow the CLAUDE.md target rule: attack-style rivals go after whoever is closest
// to winning; brag/pander rivals self-raise and only attack a rival near the threshold. Each
// has a little jitter.
import { readFileSync } from 'node:fs';

const DATA = JSON.parse(readFileSync(new URL('./data/statement-deltas.json', import.meta.url), 'utf8'));
const STYLE = { pander: 'pander', kissbaby: 'pander', blowhard: 'brag', passer: 'pander', vainwright: 'brag', smearwell: 'attack', mudslinger: 'attack', slander: 'attack', weathervane: 'pander', grandstand: 'brag' };

// ---------- seeded RNG (mulberry32, as in src/engine/deck.ts) ----------
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (arr, rng) => arr[Math.floor(rng() * arr.length)];
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

const BASE = { START: 35, THRESHOLD: 60, Q: 8, K: 0.15, X: 1, Y: 1, CHIP: 0.25, ALL: 0.5, ALLSELF: 0.1, DIMINISH: 0, SPOTLIGHT: 0 };

// ---------- speakers ----------
function speaker(id, quality = 1) {
  const s = id === 'player' ? DATA.player : DATA.opponents[id];
  const n = s.self.length + s.attack.length + s.flub.length;
  const attackPool = s.attack.length >= 20 ? s.attack : s.self.map((d) => d * 0.85); // rarely-attacking styles
  return { id, style: STYLE[id], flubRate: s.flub.length / n, self: s.self, attack: attackPool, flub: s.flub, quality,
    meanSelf: mean(s.self), meanAttack: mean(attackPool) };
}
function roll(sp, intent, rng) {
  if (rng() < sp.flubRate) return pick(sp.flub, rng);
  return pick(intent === 'self' ? sp.self : sp.attack, rng) * sp.quality;
}

// ---------- routing ----------
function apply(bars, me, act, q, C) {
  const clamp = (v) => Math.max(0, Math.min(100, v));
  if (q <= 0) { bars[me] = clamp(bars[me] + C.K * q); return; } // flub: your own statement backfires
  const p = C.K * q;
  // Variant DIMINISH (not in the design pass): self-raises shrink as you near the line, so a
  // leader can't simply sprint — closing the race takes help from tripping rivals.
  const dim = C.DIMINISH ? 1 - C.DIMINISH * Math.max(0, Math.min(1, (bars[me] - C.START) / (C.THRESHOLD - C.START))) : 1;
  // Variant SPOTLIGHT: an attack on the current front-runner (by anyone else) hits harder.
  const top = Math.max(...bars);
  const spot = (t) => (C.SPOTLIGHT && bars[t] === top && bars[me] < top ? C.SPOTLIGHT : 1);
  if (act.kind === 'self') bars[me] = clamp(bars[me] + C.X * p * dim);
  else if (act.kind === 'one') {
    bars[act.target] = clamp(bars[act.target] - C.Y * p * spot(act.target));
    bars[me] = clamp(bars[me] + C.CHIP * C.Y * p);
  } else {
    for (let i = 0; i < bars.length; i++) if (i !== me) bars[i] = clamp(bars[i] - C.ALL * C.Y * p);
    bars[me] = clamp(bars[me] + C.ALLSELF * C.Y * p);
  }
}

// ---------- policies: (ctx) => action ----------
const rivalsOf = (bars, me) => bars.map((b, i) => ({ b, i })).filter((r) => r.i !== me);
const leader = (bars, me) => rivalsOf(bars, me).sort((a, b) => b.b - a.b)[0];
const last = (bars, me) => rivalsOf(bars, me).sort((a, b) => a.b - b.b)[0];
const SELF = { kind: 'self' };
const ALLACT = { kind: 'all' };

const POLICIES = {
  self: () => SELF,
  mobLeader: ({ bars, me }) => ({ kind: 'one', target: leader(bars, me).i }),
  attackAll: () => ALLACT,
  kickLast: ({ bars, me }) => ({ kind: 'one', target: last(bars, me).i }),
  random: ({ bars, me, rng }) => {
    const r = rng();
    if (r < 1 / 3) return SELF;
    if (r < 2 / 3) return ALLACT;
    return { kind: 'one', target: pick(rivalsOf(bars, me), rng).i };
  },
  // Threshold-aware: sprint yourself, but trip any rival within one good statement of winning.
  spoiler: ({ bars, me, C, sps }) => {
    const reach = (i) => C.K * C.X * sps[i].meanSelf * 1.2;
    const threats = rivalsOf(bars, me).filter((r) => r.b + reach(r.i) >= C.THRESHOLD).sort((a, b) => b.b - a.b);
    if (bars[me] + reach(me) >= C.THRESHOLD) return SELF; // you can win now — go for it
    if (threats.length >= 2) return ALLACT;
    if (threats.length === 1) return { kind: 'one', target: threats[0].i };
    return SELF;
  },
  // One-ply expected-value lookahead on a value that rewards the margin over the best rival,
  // crossing the line, and denying rivals who are about to cross.
  greedy: ({ bars, me, C, sps, order, pos }) => {
    const acts = [SELF, ALLACT, ...rivalsOf(bars, me).map((r) => ({ kind: 'one', target: r.i }))];
    const reach = (i) => C.K * C.X * sps[i].meanSelf;
    // how many rivals still speak before my next turn (all three, in a whole round)
    const value = (b) => {
      if (b[me] >= C.THRESHOLD) return 1000;
      let v = b[me] - Math.max(...rivalsOf(b, me).map((r) => r.b));
      for (const r of rivalsOf(b, me)) if (r.b + reach(r.i) >= C.THRESHOLD) v -= 25 + (r.b + reach(r.i) - C.THRESHOLD);
      return v;
    };
    let best = null;
    for (const a of acts) {
      const sp = sps[me];
      const q = (1 - sp.flubRate) * (a.kind === 'self' ? sp.meanSelf : sp.meanAttack);
      const b = bars.slice();
      apply(b, me, a, q, C);
      const v = value(b);
      if (!best || v > best.v) best = { a, v };
    }
    return best.a;
  },
};

// Rival bots: the CLAUDE.md target rule + jitter.
function botPolicy(ctx) {
  const { bars, me, C, sps, rng } = ctx;
  const style = sps[me].style;
  if (rng() < 0.15) return POLICIES.random(ctx); // personality jitter
  if (style === 'attack') return rng() < 0.8 ? POLICIES.mobLeader(ctx) : SELF;
  return POLICIES.spoiler(ctx); // brag/pander: self-raise, attack only near-threshold rivals
}

// ---------- one debate ----------
// `from` resumes mid-debate (for rollouts): bars, the question q, the speaking slot k within
// it, and an optional forced action for that first speaker.
function play(policies, sps, C, seed, from) {
  const rng = typeof seed === 'function' ? seed : makeRng(seed);
  const bars = from ? from.bars.slice() : sps.map(() => C.START);
  const acts = sps.map(() => ({ self: 0, one: 0, all: 0, leader: 0, notLeader: 0 }));
  let forced = from?.act;
  for (let q = from?.q ?? 0; q < C.Q; q++) {
    // Speaking order. rotate = the opening seat rotates; standings = trailing candidates speak
    // first and the front-runner last; leaderFirst = the reverse. (Fixed at the question's start.)
    const rot = sps.map((_, k) => (q + k) % sps.length);
    const ord = !C.ORDER || C.ORDER === 'rotate' ? rot : rot.slice().sort((a, b) => (C.ORDER === 'standings' ? bars[a] - bars[b] : bars[b] - bars[a]));
    for (let k = q === from?.q ? from.k : 0; k < sps.length; k++) {
      const me = from?.ord && q === from.q ? from.ord[k] : ord[k];
      const ctx = { bars, me, C, sps, rng, q, k, ord: from?.ord && q === from.q ? from.ord : ord };
      const act = forced ?? policies[me](ctx);
      forced = undefined;
      acts[me][act.kind]++;
      if (act.kind === 'one') acts[me][act.target === leader(bars, me).i ? 'leader' : 'notLeader']++;
      apply(bars, me, act, roll(sps[me], act.kind === 'self' ? 'self' : 'attack', rng), C);
      if (bars[me] >= C.THRESHOLD) return { winner: me, questions: q + 1, fallback: false, bars, acts };
    }
  }
  const top = Math.max(...bars);
  const tops = bars.map((b, i) => (b === top ? i : -1)).filter((i) => i >= 0);
  return { winner: tops.length === 1 ? tops[0] : -1, questions: C.Q, fallback: true, bars, acts, lastSeat: (C.Q - 1 + sps.length - 1) % sps.length };
}

// The skilled-player upper bound: try every action, play the rest of the debate out ROLLOUTS
// times (bots as usual, this seat continuing with `spoiler`), take the action that wins most.
// If this beats the best simple policy by a wide margin, the choices carry real decisions.
const ROLLOUTS = Number(process.env.ROLLOUTS ?? 40);
POLICIES.lookahead = (ctx) => {
  const { bars, me, C, sps, rng, q, k } = ctx; // ctx.ord: this question's speaking order
  const acts = [SELF, ALLACT, ...rivalsOf(bars, me).map((r) => ({ kind: 'one', target: r.i }))];
  const pols = sps.map((_, i) => (i === me ? POLICIES.spoiler : botPolicy));
  let best = null;
  for (const a of acts) {
    let w = 0;
    for (let r = 0; r < ROLLOUTS; r++) if (play(pols, sps, C, rng, { bars, q, k, act: a, ord: ctx.ord }).winner === me) w++;
    if (!best || w > best.w) best = { a, w };
  }
  return best.a;
};

function series(N, policyOf, idsOf, C, label) {
  let wins = 0, fallback = 0, qsum = 0, ties = 0;
  const actTot = { self: 0, one: 0, all: 0, leader: 0, notLeader: 0 };
  const rivalWins = {};
  for (let g = 0; g < N; g++) {
    const ids = idsOf(g);
    const sps = ids.map((id) => speaker(id));
    const r = play(policyOf(g), sps, C, 7919 * g + 17);
    if (r.winner === 0) wins++;
    else if (r.winner > 0) rivalWins[ids[r.winner]] = (rivalWins[ids[r.winner]] ?? 0) + 1;
    else ties++;
    if (r.fallback) fallback++;
    qsum += r.questions;
    for (const k of Object.keys(actTot)) actTot[k] += r.acts[0][k];
  }
  const n = actTot.self + actTot.one + actTot.all;
  return { label, win: wins / N, fallback: fallback / N, q: qsum / N, ties: ties / N, mix: { self: actTot.self / n, one: actTot.one / n, all: actTot.all / n, tripLeader: actTot.one ? actTot.leader / actTot.one : 0 }, rivalWins };
}

const pct = (x) => `${(x * 100).toFixed(0).padStart(3)}%`;
const row = (r) =>
  `${r.label.padEnd(30)} win ${pct(r.win)}  fallback ${pct(r.fallback)}  qs ${r.q.toFixed(1)}  ` +
  `mix self ${pct(r.mix.self)} one ${pct(r.mix.one)} all ${pct(r.mix.all)}  (attacks on leader ${pct(r.mix.tripLeader)})`;

// ---------- experiments ----------
const [, , exp = 'all', nArg = '4000'] = process.argv;
const N = parseInt(nArg, 10);
const ROSTERS = {
  'rematch (passer/vainwright/mudslinger)': ['passer', 'vainwright', 'mudslinger'],
  'tough (slander/blowhard/weathervane)': ['slander', 'blowhard', 'weathervane'],
};
const PNAMES = Object.keys(POLICIES); // includes lookahead (slow: ~5×24 rollouts per turn)

if (exp === 'A' || exp === 'all') {
  for (const [rname, roster] of Object.entries(ROSTERS)) {
    console.log(`\n=== A. Player policy vs bot field — ${rname} (base constants, N=${N}) ===`);
    for (const p of PNAMES) {
      const r = series(N, () => [POLICIES[p], botPolicy, botPolicy, botPolicy], () => ['player', ...roster], BASE, p);
      console.log(row(r));
    }
    console.log(`  (fair share in a 4-way = 25%)`);
  }
}

if (exp === 'B' || exp === 'all') {
  console.log(`\n=== B. Symmetric tournament — 4 equal-strength seats, random policy mix (N=${N * 5}) ===`);
  // Every seat is the player-strength speaker; each game draws 4 policies at random. A
  // policy's win share (vs the 25% fair share) shows whether one strategy beats the others.
  const pool = ['self', 'mobLeader', 'attackAll', 'kickLast', 'spoiler', 'greedy'];
  const wins = Object.fromEntries(pool.map((p) => [p, 0]));
  const seats = Object.fromEntries(pool.map((p) => [p, 0]));
  const rng = makeRng(99);
  for (let g = 0; g < N * 5; g++) {
    const ps = [0, 1, 2, 3].map(() => pick(pool, rng));
    const r = play(ps.map((p) => POLICIES[p]), ps.map(() => speaker('player')), BASE, 31 * g + 5);
    ps.forEach((p) => seats[p]++);
    if (r.winner >= 0) wins[ps[r.winner]]++;
  }
  for (const p of pool) console.log(`  ${p.padEnd(10)} wins ${pct(wins[p] / seats[p])} of its seats`);
}

if (exp === 'C' || exp === 'all') {
  console.log(`\n=== C. Constant sweep — rematch roster: best vs runner-up player policy (N=${Math.round(N / 2)}) ===`);
  console.log('  Y (attack strength) · CHIP (attacker gain) · ALL (attack-all share)  →  win% per policy');
  const roster = ROSTERS['rematch (passer/vainwright/mudslinger)'];
  const show = ['self', 'mobLeader', 'attackAll', 'spoiler', 'greedy'];
  console.log(`  ${'constants'.padEnd(26)}${show.map((p) => p.padStart(10)).join('')}`);
  for (const Y of [0.6, 1, 1.5, 2])
    for (const CHIP of [0, 0.25, 0.5])
      for (const ALL of [0.35, 0.5]) {
        const C = { ...BASE, Y, CHIP, ALL };
        const res = show.map((p) => series(Math.round(N / 2), () => [POLICIES[p], botPolicy, botPolicy, botPolicy], () => ['player', ...roster], C, p).win);
        const best = Math.max(...res);
        console.log(`  Y ${Y} CHIP ${CHIP} ALL ${ALL}`.padEnd(28) + res.map((w) => (w === best ? `*${pct(w)}` : ` ${pct(w)}`).padStart(10)).join(''));
      }
}

if (exp === 'D' || exp === 'all') {
  console.log(`\n=== D. Length — how many questions until someone hits ${BASE.THRESHOLD}% (greedy player, rematch roster) ===`);
  for (const Q of [5, 6, 8, 10]) {
    for (const START of [35, 40]) {
      const C = { ...BASE, Q, START };
      const r = series(N, () => [POLICIES.greedy, botPolicy, botPolicy, botPolicy], () => ['player', ...ROSTERS['rematch (passer/vainwright/mudslinger)']], C, `Q ${Q} start ${START}%`);
      console.log(row(r));
    }
  }
}

if (exp === 'E' || exp === 'all') {
  console.log(`\n=== E. Statement swing K (points per unit of statement quality) — does the race ever finish? (N=${N}) ===`);
  const roster = ROSTERS['rematch (passer/vainwright/mudslinger)'];
  for (const K of [0.15, 0.2, 0.25, 0.3])
    for (const p of ['self', 'mobLeader', 'greedy', 'lookahead']) {
      const n = p === 'lookahead' ? Math.round(N / 10) : N;
      console.log(row(series(n, () => [POLICIES[p], botPolicy, botPolicy, botPolicy], () => ['player', ...roster], { ...BASE, K }, `K ${K} ${p}`)));
    }
}

if (exp === 'F' || exp === 'all') {
  console.log(`\n=== F. Last word — "highest after Q questions" vs who speaks last (self policy, N=${N}) ===`);
  const roster = ROSTERS['rematch (passer/vainwright/mudslinger)'];
  for (const Q of [5, 6, 7, 8]) {
    const C = { ...BASE, Q };
    const r = series(N, () => [POLICIES.self, botPolicy, botPolicy, botPolicy], () => ['player', ...roster], C, `Q ${Q}`);
    const lastSeat = (Q - 1 + 3) % 4;
    console.log(`${row(r)}  player speaks ${lastSeat === 0 ? 'LAST' : `${['1st', '2nd', '3rd', '4th'][(4 - ((Q - 1) % 4)) % 4]}`} in the final question`);
  }
}

if (exp === 'G' || exp === 'all') {
  console.log(`\n=== G. Rule variants that might give the choices texture (K 0.25, rematch roster, N=${N}) ===`);
  const roster = ROSTERS['rematch (passer/vainwright/mudslinger)'];
  const VARIANTS = {
    'design pass as written': {},
    'diminishing self-raise (½ at the line)': { DIMINISH: 0.5 },
    'diminishing self-raise (¾ at the line)': { DIMINISH: 0.75 },
    'spotlight: leader takes ×1.5': { SPOTLIGHT: 1.5 },
    'diminish ½ + spotlight ×1.5': { DIMINISH: 0.5, SPOTLIGHT: 1.5 },
    'diminish ¾ + spotlight ×1.5': { DIMINISH: 0.75, SPOTLIGHT: 1.5 },
  };
  const show = ['self', 'mobLeader', 'attackAll', 'spoiler', 'greedy', 'lookahead'];
  console.log(`  ${'variant'.padEnd(40)}${show.map((p) => p.padStart(10)).join('')}   fallback(self)`);
  for (const [name, v] of Object.entries(VARIANTS)) {
    const C = { ...BASE, K: 0.25, ...v };
    const res = show.map((p) => series(p === 'lookahead' ? Math.round(N / 8) : N, () => [POLICIES[p], botPolicy, botPolicy, botPolicy], () => ['player', ...roster], C, p));
    const best = Math.max(...res.map((r) => r.win));
    console.log(`  ${name.padEnd(40)}` + res.map((r) => (r.win === best ? `*${pct(r.win)}` : ` ${pct(r.win)}`).padStart(10)).join('') + `   ${pct(res[0].fallback)}`);
  }
}

if (exp === 'H' || exp === 'all') {
  console.log(`\n=== H. Spotlight closer look — strength, threshold, both rosters (K 0.25, N=${N}) ===`);
  for (const [rname, roster] of Object.entries(ROSTERS)) {
    console.log(`-- ${rname} --`);
    for (const [SPOTLIGHT, THRESHOLD] of [[1.25, 60], [1.5, 60], [2, 60], [1.5, 55]]) {
      const C = { ...BASE, K: 0.25, SPOTLIGHT, THRESHOLD };
      for (const p of ['self', 'mobLeader', 'greedy', 'lookahead'])
        console.log(row(series(p === 'lookahead' ? Math.round(N / 8) : N, () => [POLICIES[p], botPolicy, botPolicy, botPolicy], () => ['player', ...roster], C, `spot ×${SPOTLIGHT} line ${THRESHOLD}% ${p}`)));
    }
  }
}

if (exp === 'I' || exp === 'all') {
  console.log(`\n=== I. Speaking order — does any order remove the last-word effect? (K 0.25, spotlight ×1.5, N=${N}) ===`);
  const roster = ROSTERS['rematch (passer/vainwright/mudslinger)'];
  for (const ORDER of ['rotate', 'standings', 'leaderFirst'])
    for (const Q of [5, 6, 7, 8]) {
      const C = { ...BASE, K: 0.25, SPOTLIGHT: 1.5, Q, ORDER };
      const a = series(N, () => [POLICIES.self, botPolicy, botPolicy, botPolicy], () => ['player', ...roster], C, `${ORDER} Q${Q} self`);
      const b = series(Math.round(N / 8), () => [POLICIES.lookahead, botPolicy, botPolicy, botPolicy], () => ['player', ...roster], C, `${ORDER} Q${Q} lookahead`);
      console.log(`  ${ORDER.padEnd(12)} Q${Q}   self ${pct(a.win)} (fallback ${pct(a.fallback)})   lookahead ${pct(b.win)}`);
    }
}
