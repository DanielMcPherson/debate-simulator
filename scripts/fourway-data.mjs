// Compacts SIM_DUMP output from sim-balance.mjs into scripts/data/statement-deltas.json — the
// statement-quality samples the headless 4-way sim (sim-fourway.mjs) draws from.
//
//   SIM_DUMP=/tmp/d.json npx vite-node scripts/sim-balance.mjs expG 80
//   node scripts/fourway-data.mjs /tmp/d.json [more.json …]
//
// Player samples come from debate 9 (rung index 8) — the player's strength right after the
// T2→T3 boundary where CLAUDE.md places the 4-way. Each opponent's samples come from its own rung.
import { readFileSync, writeFileSync } from 'node:fs';

const files = process.argv.slice(2);
if (!files.length) throw new Error('usage: node scripts/fourway-data.mjs dump.json [...]');
const rows = files.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
const PLAYER_RUNG = 8;
const kind = (r) => (r.delta <= 0 ? 'flub' : r.cat === 'attack_opp' ? 'attack' : 'self');
const out = { note: 'deltas toward the speaker, per statement, from scripts/sim-balance.mjs expG', player: { self: [], attack: [], flub: [] }, opponents: {} };
for (const r of rows) {
  const d = Math.round(r.delta * 10) / 10;
  if (r.by === 'player') {
    if (r.rung === PLAYER_RUNG) out.player[kind(r)].push(d);
  } else {
    const o = (out.opponents[r.opp] ??= { self: [], attack: [], flub: [] });
    o[kind(r)].push(d);
  }
}
writeFileSync(new URL('./data/statement-deltas.json', import.meta.url), JSON.stringify(out));
const n = (s) => `self ${s.self.length} attack ${s.attack.length} flub ${s.flub.length}`;
console.log('player', n(out.player));
for (const [id, s] of Object.entries(out.opponents)) console.log(id.padEnd(12), n(s));
