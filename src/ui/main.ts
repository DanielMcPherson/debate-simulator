import './style.css';
import type { Card, Category, GameState, Move, Reaction, Relic } from '../engine/types';
import { createGame, applyMove, canEnd, nextQuestion, saveGame, loadGame, canAppeal, appealStatement, type GameSnapshot } from '../engine/game';
import { buildPrivateDeck } from '../engine/deck';
import { aiTurn } from '../engine/ai';
import { displayWords, cardLabel, renderSentence } from '../engine/morphology';
import { createJournal, summarize, describeEntry, type JournalSummary } from './journal';
import { toggleStar, keepTopLines, HALL_KEY, HALL_MAX, type Star } from './hall';
import { isNameOfTheGame } from './nameOfTheGame';
import { speakStatement, stopSpeaking, voiceMuted, setVoiceMuted } from './speech';
import { isComplete, canAppend } from '../engine/grammar';
import { openFourWay } from './fourway';
import { LADDER, TIER_NAMES, OPPONENT_BANTER, REWARDS, RELICS, findRelic, OPPONENTS, PERIOD, PERIOD_ENABLED, UNDER_OATH, upgradeOf, resolveTier } from '../data/cards';

const app = document.getElementById('app')!;
// The opponent visibly "thinks" before each pick (the pause is the tell that a turn is
// happening at all — instant plays made their whole side ignorable, iPad playtest).
const AI_THINK = 1050; // while you're both building (card-by-card alternation)
const AI_THINK_SOLO = 420; // once you've ended — don't drag their solo finish

let aiThinking = false;
let resolving = false; // a statement's resolution animation is playing — lock input
// --- card-play staging (mini sibling of the resolution juice): the played card glows in its
// row, whisks toward its speaker's podium, then its words flash onto the teleprompter one at a
// time. State is applied FIRST; this only animates the transition. Click to fast-forward.
let playFxBusy = false; // a play animation is running — swallow input, defer driveAI
let playFxSkip = false; // the player clicked to fast-forward the current play FX
let playFxMark: { side: 'you' | 'them'; cardIdx: number } | null = null; // card whose words flash
const PLAY_FX = { hold: 340, grab: 520, whisk: 240, word: 95, settle: 200 }; // ms pacing knobs
// Q1 tutorial: the AI's first pool grab is THE teachable moment for the contested pool —
// surface a one-time lesson in the coaching panel right after it happens.
let grabLessonShown = false;
let grabLessonPending = false; // lesson is up until the player next plays a card
let fxHoldSummary = false; // hold the round-summary panel until the resolving FX finishes
let pendingQuestionCard = false; // show the "next question" card modal before the player acts
let fxSkip = false; // the player clicked to fast-forward the current resolution FX
// A statement's score/chips are held until BOTH speakers have finished the exchange, so the
// first speaker's readout doesn't grow their podium and shove the cards down while the second
// player is still building. `pendingFx` is the first finisher awaiting the other; `fxShownSides`
// gates which podiums currently reveal their score (populated as each side animates at the end).
let pendingFx: 'you' | 'them' | null = null;
const fxShownSides = new Set<'you' | 'them'>();
const FX_STEP = 150; // ms between each phrase/chip reveal
let pendingTypo: string | null = null; // a Teleprompter Typo awaiting its target card
let pendingHotMic: string | null = null; // a Hot Mic awaiting the card to steal
// Sabotage MODALS queue so none is silently overwritten before you dismiss it (a Hot Mic steal
// followed by a Typo used to clobber the steal's modal — you'd never see the theft). Each new
// player-victim sabotage is enqueued; the modal shows the head, and dismissing pops it.
type Sabotage = NonNullable<GameState['lastSabotage']>;
let sabotageQueue: Sabotage[] = [];
let seenSabotage: Sabotage | undefined; // the last game.lastSabotage already enqueued (dedup)

// --- campaign run (Slay-the-Spire-style ladder) ---
function freshRun() {
  return {
    rung: 0,
    bonus: [] as Card[],
    character: null as string | null,
    removed: [] as string[],
    upgrades: {} as Record<string, number>, // original base id → tier (Punch Up the Zingers)
    relics: [] as string[], // passive relic ids (RELICS in cards.ts) — win-gated like bonus
    startedAt: Date.now(), // identifies the run (Hall of Fame star keys)
    starred: [] as Star[], // lines starred THIS run — the end-of-run greatest hits
    topLines: [] as Star[], // the run's best-scoring player lines (greatest-hits fallback)
  };
}
let run = freshRun(); // rung + earned cards + candidate + cuts + upgrades + relics + this run's lines
type RunScreen = 'tutorial' | 'select' | 'map' | 'result' | 'reward' | 'awardhint' | 'consultant' | 'upgradereveal' | 'defeat' | 'victory';
let runScreen: RunScreen | null = null;
// TEMPORARY test cheat (Daniel, 2026-12-24): unlock every rung on the campaign map so any
// opponent can be tried without climbing the ladder. Toggled from the map (persisted in
// localStorage) or by opening the page with #unlock. Remove before a public release.
const UNLOCK_KEY = 'mokp.unlockAll';
let unlockAll = (() => {
  try {
    return localStorage.getItem(UNLOCK_KEY) === '1' || location.hash === '#unlock';
  } catch {
    return location.hash === '#unlock';
  }
})();
function setUnlockAll(on: boolean): void {
  unlockAll = on;
  try {
    localStorage.setItem(UNLOCK_KEY, on ? '1' : '0');
  } catch {
    /* no storage — stays on for this visit only */
  }
}
let abandonArmedAt = 0; // "Abandon Run" needs a second tap within ABANDON_CONFIRM_MS
const ABANDON_CONFIRM_MS = 4000;
let awardHintSeen = false; // one-time-ever: after the FIRST card award, teach the player to hunt for more

// Debate Consultant — a between-debate deck-refinement waypoint offering a MENU of services,
// each exactly ONE deck-building axis (clean split, 2026-07): Trim the Stump Speech (cut `cut`
// cards, nothing back), New Talking Points (draft `newCards`), or Punch Up the Zingers (upgrade
// `upgrades` cards to their next authored tier — see UPGRADES in cards.ts). The per-service
// counts are FLAT across visits — escalation lives ENTIRELY in `picks` (1 → 2 → all 3).
// Tuning principle (Daniel, 2026-07): the numbers exist to make every option TEMPTING, not to
// price them against their true value or steer the player toward the optimal pick — so the
// least-sexy service (trim) wears the biggest number and the strongest-per-unit one (targeted
// upgrades) the smallest, and no asymmetric progression signals a designer's thumb on the
// scale. If playtest wants more late power, bump all three numbers uniformly. Skip forfeits
// the visit's remaining picks. Gated to three rungs so early decks stay default; the last
// visit is boss prep.
type ConsultantService = 'menu' | 'trim' | 'upgrade';
type ServiceKey = 'trim' | 'newcards' | 'upgrade';
const CONSULTANT_WAYPOINTS: Record<number, { picks: number; cut: number; newCards: number; upgrades: number }> = {
  // Keyed by the rung ABOUT to be played (post-increment). 10-rung ladder (2026-12): one visit
  // mid-tier-1, one at each tier boundary's boss prep, and the final-boss prep gets all three.
  2: { picks: 1, cut: 5, newCards: 3, upgrades: 2 }, // before debate 3
  4: { picks: 2, cut: 5, newCards: 3, upgrades: 2 }, // before debate 5 — start of The Primary
  7: { picks: 2, cut: 5, newCards: 3, upgrades: 2 }, // before debate 8 — tier-2 boss prep
  9: { picks: 3, cut: 5, newCards: 3, upgrades: 2 }, // before debate 10 — final-boss prep
};
type ConsultantVisit = { picks: number; cut: number; newCards: number; upgrades: number; service: ConsultantService; picksLeft: number; used: Set<ServiceKey> };
let consultant: ConsultantVisit | null = null;
let consultantSel = new Set<string>(); // ORIGINAL base ids selected to cut/upgrade this session

// Winning THIS rung (0-indexed, checked pre-increment in checkDebateEnd — so 7 = debate 8, the
// tier-2 boss) unlocks the scripted Under Oath award: the guaranteed boss-cracker for the last
// two debates. Re-point this at the 4-way debate's prize if/when that mid-ladder event ships.
const UNDER_OATH_RUNG = 7;

// Winning THESE rungs adds a scripted relic offer to the reward queue: pick 1 of 2 passive
// relics (RELICS in cards.ts) — a run-defining edge, deliberately SCARCE (one per run for
// now; if playtest wants a second waypoint, keep the pick count uniform — tune-for-temptation).
// Disjoint from UNDER_OATH_RUNG. 10-rung ladder: after the tier-1 boss, so the endorsement
// shapes the whole Primary.
const RELIC_RUNGS = new Set([3]); // after winning debate 4 (checked pre-increment)
const RELIC_OFFER_COUNT = 2;

// The player's selectable candidates (cosmetic for now — portrait + name; art in src/ui/art/portraits).
const PLAYER_CHARACTERS = [
  { id: 'maverick', name: 'The Maverick', tagline: 'A rough-edged outsider who tells it like it is.' },
  { id: 'stateswoman', name: 'The Stateswoman', tagline: 'Polished, commanding, three steps ahead.' },
  { id: 'veteran', name: 'The Veteran', tagline: 'A trusted old hand with a steady reputation.' },
];
// A queued reward offer. The modal renders the head of the queue; the queue lets a single win
// (base reward + several achievements) OR a single big play (multiple mid-debate awards) chain
// into a series of draft dialogs. `rewardMode` decides what happens when the queue drains.
type AwardSpec = { title: string; body: string }; // a headline; choices are rolled at display time
// `upgrade` (sometimes on the base win offer): a "Punch up a random card" gamble replacing one of
// the 3 choices — the target stays hidden until picked, then a before→after reveal shows it.
type UpgradeOffer = { origId: string; from: Card; to: Card };
// `relics` (a scripted endorsement offer): pick ONE passive relic instead of a card.
type RewardOffer = AwardSpec & { choices: Card[]; upgrade?: UpgradeOffer; relics?: Relic[] };
let rewardQueue: RewardOffer[] = [];
type RewardMode = 'post' | 'mid' | 'consultant';
let rewardMode: RewardMode = 'post';
let upgradeReveal: UpgradeOffer | null = null; // showing the before→after of a picked random upgrade
const UPGRADE_OFFER_CHANCE = 0.3; // how often the win draft carries the mystery-upgrade tile
// Mid-debate award headlines earned by the just-resolved statement, shown after its FX at the
// round-summary pause — or folded into the win draft if the statement also ended the debate.
// Choices are rolled (deduped vs owned + the rest of the series) only when actually shown.
let pendingMid: AwardSpec[] = [];
let aiMaxExtend = LADDER[0].maxExtend;

// --- card-award tracking (player-only). The master throttle is the WIN-GATE: a loss runs
// newRun() which wipes run.bonus, so an award only persists if the player wins that debate. ---
// Self-sabotage / big-combo thresholds — tunable. A self-sabotage award only fires if the
// statement tanks the player hard enough (commit, or get the damage and no card).
const BIG_COMBO_DELTA = 40; // a true ceiling-break (post-headliners)
const HEEL_TURN_DELTA = -15; // an audience insult must really hurt you
const GAFFE_DELTA = -12; // a self-own (gets the ×1.6 blunder mult)
const FLATTERY_DELTA = -10; // complimenting the opponent (boost_opp has NO ×1.6 mult, so a lower bar)
const COMEBACK_BAR = -40; // down at least this far, then win → Comeback Kid
function freshDebateStats() {
  return { statements: 0, onTopic: 0, offTopic: 0, attackStmts: 0, bragStmts: 0, panderStmts: 0, worstBar: 0 };
}
let debateStats = freshDebateStats(); // reset each debate in startDebate()
let midAwardsFired = new Set<string>(); // mid-debate award ids already granted this debate (≤1 each)

function startDebate(): GameState {
  const rung = LADDER[run.rung];
  aiMaxExtend = rung.maxExtend;
  runScreen = null;
  rewardQueue = [];
  rewardMode = 'post';
  pendingMid = [];
  debateStats = freshDebateStats();
  midAwardsFired = new Set();
  pendingTypo = null;
  pendingHotMic = null;
  sabotageQueue = [];
  seenSabotage = undefined;
  aiThinking = false;
  resetRoundFx();
  // Up to 8 questions, ending early at the ±100 landslide.
  return createGame({
    seed: (Date.now() & 0xffff) || 1,
    maxRounds: 8,
    opponentId: rung.opponentId,
    aiDeckBoost: rung.deckBoost, // late-ladder opponent deck quality (LadderRung)
    aiUpgradeSteps: rung.upgradeSteps,
    playerBonus: run.bonus,
    removedCards: run.removed, // cards cut at a Debate Consultant waypoint
    upgrades: run.upgrades, // cards punched up at a Debate Consultant waypoint
    relics: run.relics, // passive relics (the post-debate-3 endorsement pick)
    tutorial: run.rung === 0, // first debate: guaranteed combo-friendly Q1 hand + simple opponent
  });
}

let game = startDebate();

/** Test unlock: move the run to any rung. A jump forward tops the deck up to about the reward
 *  count a real climb would have earned by then (~1.5 per win, the sim-balance player model),
 *  so a late opponent is judged against a plausible deck rather than the starting one. */
function jumpToRung(i: number): void {
  if (!unlockAll || !LADDER[i]) return;
  run.rung = i;
  const target = Math.round(i * 1.5);
  const owned = new Set(run.bonus.map((c) => c.id));
  const pool = REWARDS.filter((c) => !owned.has(c.id) && c.role !== 'powerup');
  while (run.bonus.length < target && pool.length) run.bonus.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  // What a real climb would also hold by now: Under Oath (won debate UNDER_OATH_RUNG+1)…
  if (i > UNDER_OATH_RUNG && !run.bonus.some((c) => c.id === UNDER_OATH.id)) run.bonus.push(UNDER_OATH);
  // …the endorsement (one relic, rolled at random since there's no pick screen on a jump)…
  const relicsDue = [...RELIC_RUNGS].filter((r) => i > r).length;
  while (run.relics.length < relicsDue) {
    const pool2 = RELICS.filter((x) => !run.relics.includes(x.id));
    if (!pool2.length) break;
    run.relics.push(pool2[Math.floor(Math.random() * pool2.length)].id);
  }
  // …and the Punch Ups from each Consultant visit already passed (one Punch Up per visit).
  const wantUps = Object.entries(CONSULTANT_WAYPOINTS)
    .filter(([w]) => Number(w) <= i)
    .reduce((n, [, wp]) => n + wp.upgrades, 0);
  let haveUps = Object.values(run.upgrades).reduce((n, t) => n + t, 0);
  while (haveUps < wantUps) {
    const ups = playerDeckDefs().filter((d) => d.def.role !== 'powerup' && upgradeOf(d.def.id));
    if (!ups.length) break;
    const pick = ups[Math.floor(Math.random() * ups.length)];
    run.upgrades[pick.origId] = (run.upgrades[pick.origId] ?? 0) + 1;
    haveUps++;
  }
  consultant = null;
  consultantSel = new Set();
  jlog('note', { text: `test unlock: jumped to debate ${i + 1} (${run.bonus.length} cards, ${haveUps} punch-ups, ${run.relics.length} endorsement)`, ...jwhere() });
  game = startDebate();
  runScreen = 'map';
  render();
}

/** The 4-way debate prototype (src/ui/fourway.ts): a rematch on one stage, with the run's
 *  current deck (upgrades applied). Nothing in it touches the run; leaving returns here. */
function startFourWay(): void {
  const ch = PLAYER_CHARACTERS.find((c) => c.id === run.character);
  fourWayActive = true;
  openFourWay({
    app,
    playerDeck: playerDeckDefs().map((d, n) => ({ ...d.def, id: `${d.def.id}#fw${n}` })),
    playerName: ch?.name ?? 'The Newcomer',
    playerPortrait: ch ? PORTRAITS[`./art/portraits/player-${ch.id}-confident.webp`] : undefined,
    portraitOf: (id) => PORTRAITS[`./art/portraits/${id}-confident.webp`],
    onExit: () => {
      fourWayActive = false;
      if (location.hash === '#fourway') history.replaceState(null, '', location.pathname + location.search);
      render();
    },
  });
}

function newRun(): void {
  run = freshRun();
  consultant = null;
  consultantSel = new Set();
  tutorialIntroSeen = false; // show the welcome modal again on a fresh run
  tutorialSkipped = false; // a fresh run gets the gated tutorial back (skip is per-run)
  grabLessonShown = false; // …and the contested-pool lesson fires again
  grabLessonPending = false;
  lastHintText = null;
  pendingQuestionCard = false;
  game = startDebate();
  runScreen = 'tutorial'; // tutorial → choose candidate → campaign map → debate 1
  render();
}

// --- playtest journal (see journal.ts): a week-long on-device record, read + exported from a
// hidden screen (tap the title 5×, or open the page with #journal). Never cleared by new runs.
const journal = createJournal((() => {
  try {
    return localStorage;
  } catch {
    return null;
  }
})());
function jlog(t: string, data: Record<string, unknown> = {}): void {
  journal.log(t, data);
}
/** Where-are-we fields for journal entries. */
function jwhere(): Record<string, unknown> {
  return { debate: run.rung + 1, q: game.round, screen: runScreen ?? (game.awaitingNext ? 'summary' : 'playing') };
}
// Statement pacing: when the current question began, when the player last got the turn, and
// the longest they sat on a single decision this statement (a confusion signal).
let questionStartAt = Date.now();
let turnGivenAt = Date.now();
let maxPauseMs = 0;
function markQuestionStart(): void {
  questionStartAt = turnGivenAt = Date.now();
  maxPauseMs = 0;
}
/** Journal a just-resolved statement (either speaker). */
function jlogStatement(side: 'you' | 'them'): void {
  const p = side === 'you' ? game.player : game.ai;
  const r = p.lastReaction;
  if (!r) return;
  jlog('stmt', {
    key: starKey(side), // joins with 'star' entries
    by: side,
    debate: run.rung + 1,
    q: game.round,
    topic: game.topic?.id,
    text: renderSentence(p.line),
    cards: p.line.map((c) => c.id.split('#')[0]),
    delta: Math.round(r.delta * 10) / 10,
    label: r.label,
    grammatical: r.grammatical,
    ...(r.runOn ? { runOn: true } : {}),
    ...(r.offTopic ? { offTopic: true } : {}),
    ...(r.rambling ? { rambling: true } : {}),
    ...(r.audienceInsulted ? { audienceInsulted: true } : {}),
    phrases: r.breakdown?.map((h) => h.category),
    combos: r.comboChips?.map((c) => c.kind),
    finisher: p.line.some((c) => c.role === 'intensifier'),
    bar: Math.round(game.bar),
    ...(side === 'you' ? { secs: Math.round((Date.now() - questionStartAt) / 1000), maxPauseSecs: Math.round(maxPauseMs / 1000) } : {}),
  });
}

// --- Hall of Fame (see hall.ts): ☆ on the round summary saves a line to this run's greatest
// hits AND the device's all-time wall; every star is journaled for scoring analysis.
function starKey(side: 'you' | 'them'): string {
  return `${run.startedAt}-${run.rung + 1}-${game.round}-${side}`;
}
function playerName(): string {
  return PLAYER_CHARACTERS.find((c) => c.id === run.character)?.name ?? 'You';
}
/** The just-resolved statement of `side` as a Star (undefined if they haven't spoken). */
function makeStar(side: 'you' | 'them'): Star | undefined {
  const p = side === 'you' ? game.player : game.ai;
  if (!p.lastReaction || !p.line.length) return undefined;
  const who = journal.tester();
  return {
    key: starKey(side),
    text: renderSentence(p.line),
    by: side,
    speaker: side === 'you' ? playerName() : game.opponent?.name ?? 'Your opponent',
    opponent: game.opponent?.name ?? '',
    delta: Math.round(p.lastReaction.delta * 10) / 10,
    label: p.lastReaction.label,
    debate: run.rung + 1,
    q: game.round,
    at: Date.now(),
    ...(who ? { who } : {}),
  };
}
function loadHall(): Star[] {
  try {
    return JSON.parse(localStorage.getItem(HALL_KEY) ?? '[]');
  } catch {
    return [];
  }
}
function saveHall(list: Star[]): void {
  try {
    localStorage.setItem(HALL_KEY, JSON.stringify(list.slice(-HALL_MAX)));
  } catch {
    /* storage full / private browsing — the star still counts for this run */
  }
}
function toggleStarFor(side: 'you' | 'them'): void {
  const st = makeStar(side);
  if (!st) return;
  const [starred, on] = toggleStar(run.starred, st);
  run.starred = starred;
  saveHall(toggleStar(loadHall(), st)[0]);
  const p = side === 'you' ? game.player : game.ai;
  jlog('star', { on, ...st, cards: p.line.map((c) => c.id.split('#')[0]), phrases: p.lastReaction?.breakdown?.map((h) => h.category), combos: p.lastReaction?.comboChips?.map((c) => c.kind) });
  render();
}
/** The ☆ buttons for the statements just judged (round summary + the debate-winning panel). */
function starRowHtml(): string {
  const btn = (side: 'you' | 'them', whose: string) => {
    if (!makeStar(side)) return '';
    const on = run.starred.some((s) => s.key === starKey(side));
    return `<button class="star-btn${on ? ' on' : ''}" data-star="${side}">${on ? `★ Saved ${whose} line` : `☆ Save ${whose} line`}</button>`;
  };
  const row = btn('you', 'your') + btn('them', 'their');
  return row ? `<div class="star-row">${row}</div>` : '';
}
// --- "Demand a recount" (appealStatement in game.ts): one per debate, on the round summary.
// The verdict copy is picked per round so a re-render doesn't reshuffle it.
const APPEAL_VERDICTS: Record<NonNullable<GameState['lastAppeal']>['outcome'], string[]> = {
  overturned: [
    'Recount finds 3,000 of your ballots in the back of a Denny’s!',
    'The judges review the tape. You were robbed!',
    'A sharp-eyed clerk spots the error. The crowd was wrong!',
  ],
  upheld: [
    'The judges squint, shrug, and let the result stand.',
    'Recount complete. Same result. Nobody is happy.',
    'The judges agree you had a point — then lose the paperwork.',
  ],
  sympathy: [
    'The judges don’t buy it — but one of them just likes you.',
    'Frivolous. Yet oddly charming. The judge gives you a pity point.',
  ],
  backfire: [
    'The judges are not amused. Fined for a frivolous appeal!',
    'The recount confirms it: it really was that bad. Now it’s worse.',
    'The judges replay your statement for everyone. Again. Slowly.',
  ],
};
function appealHtml(): string {
  const a = game.lastAppeal;
  if (a && a.round === game.round) {
    const lines = APPEAL_VERDICTS[a.outcome];
    const good = a.change > 0;
    const num = a.change ? ` <b>${good ? '+' : ''}${a.change}</b>` : '';
    return `<div class="appeal-verdict ${good ? 'good' : a.change < 0 ? 'bad' : ''}">⚖️ ${lines[game.round % lines.length]}${num}</div>`;
  }
  if (!canAppeal(game)) return '';
  const left = game.appealsLeft ?? 0;
  return `<div class="appeal-row"><button class="ghost appeal-btn" id="appeal">⚖️ Demand a recount</button>
    <span class="appeal-sub">Robbed? ${left} per debate — the judges may disagree.</span></div>`;
}
function doAppeal(): void {
  const r = appealStatement(game);
  if (!r) return;
  const rx = game.player.lastReaction;
  jlog('appeal', {
    key: starKey('you'), // joins with the statement's 'stmt' entry
    ...r,
    text: renderSentence(game.player.line),
    cards: game.player.line.map((c) => c.id.split('#')[0]),
    label: rx?.label,
    grammatical: rx?.grammatical,
    runOn: rx?.runOn,
    offTopic: rx?.offTopic,
    rambling: rx?.rambling,
    theirDelta: game.ai.lastReaction?.delta, // "should have beaten theirs" — compare
    bar: Math.round(game.bar),
    debate: run.rung + 1,
  });
  if (game.winner) checkDebateEnd(); // a recount can clinch (or blow) a landslide
  render();
}

function quoteHtml(st: Star, showMeta = false): string {
  const vs = st.by === 'you' ? ` vs ${esc(st.opponent)}` : ''; // an opponent's own line needn't name them twice
  const meta = showMeta ? ` · debate ${st.debate}${vs}${st.who ? ` · ${esc(st.who)}` : ''} · ${new Date(st.at).toLocaleDateString()}` : '';
  return `<figure class="hof-quote ${st.by}"><blockquote>“${esc(st.text)}”</blockquote><figcaption>— ${esc(st.speaker)}${meta}</figcaption></figure>`;
}
/** End-of-run greatest hits: the lines starred this run, else its top-scoring ones. */
function greatestHitsHtml(): string {
  const [title, lines] = run.starred.length ? ['⭐ Your greatest hits', run.starred] : ['Your top-scoring lines', run.topLines];
  return lines.length ? `<div class="hof-hits"><h4>${title}</h4>${lines.map((st) => quoteHtml(st)).join('')}</div>` : '';
}

// --- save / resume: the whole run (including the debate in progress) is written to
// localStorage on every render, so an iPad Safari tab reload / app switch drops the player
// back exactly where they were. Saving mid-debate (not just between debates) also means a
// reload can't be used to re-roll a losing debate or a reward draft. Pure FX/animation state
// is NOT saved; resumeAfterRestore() re-derives what the interrupted animation would have done.
const SAVE_KEY = 'mokp.run';
const SAVE_VERSION = 2; // 2: the 10-rung ladder (a v1 save's rung index means a different opponent) // bump when the saved shape changes — an old save is then discarded
interface RunSave {
  v: number;
  run: typeof run;
  runScreen: RunScreen | null;
  awardHintSeen: boolean;
  tutorialIntroSeen: boolean;
  tutorialSkipped: boolean;
  grabLessonShown: boolean;
  grabLessonPending: boolean;
  pendingQuestionCard: boolean;
  consultant: (Omit<ConsultantVisit, 'used'> & { used: ServiceKey[] }) | null;
  consultantSel: string[];
  rewardQueue: RewardOffer[];
  rewardMode: RewardMode;
  upgradeReveal: UpgradeOffer | null;
  pendingMid: AwardSpec[];
  debateStats: typeof debateStats;
  midAwardsFired: string[];
  pendingFx: 'you' | 'them' | null;
  sabotageQueue: Sabotage[];
  game: GameSnapshot;
}

function saveRun(): void {
  const save: RunSave = {
    v: SAVE_VERSION,
    run,
    runScreen,
    awardHintSeen,
    tutorialIntroSeen,
    tutorialSkipped,
    grabLessonShown,
    grabLessonPending,
    pendingQuestionCard,
    consultant: consultant && { ...consultant, used: [...consultant.used] },
    consultantSel: [...consultantSel],
    rewardQueue,
    rewardMode,
    upgradeReveal,
    pendingMid,
    debateStats,
    midAwardsFired: [...midAwardsFired],
    pendingFx,
    sabotageQueue,
    game: saveGame(game),
  };
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
  } catch {
    // Private browsing / storage full — the game still plays, it just won't survive a reload.
  }
}

/** Load a saved run into the module state. False (and a fresh start) if there's none, it's from
 *  an older save version, or it fails to parse. */
function restoreRun(): boolean {
  let save: RunSave;
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    save = JSON.parse(raw);
    if (save.v !== SAVE_VERSION || !save.game?.state) return false;
    game = loadGame(save.game);
  } catch {
    return false;
  }
  run = { ...freshRun(), ...save.run }; // older saves predate the Hall of Fame fields
  runScreen = save.runScreen;
  awardHintSeen = save.awardHintSeen;
  tutorialIntroSeen = save.tutorialIntroSeen;
  tutorialSkipped = save.tutorialSkipped;
  grabLessonShown = save.grabLessonShown;
  grabLessonPending = save.grabLessonPending;
  pendingQuestionCard = save.pendingQuestionCard;
  consultant = save.consultant && { ...save.consultant, used: new Set(save.consultant.used) };
  consultantSel = new Set(save.consultantSel);
  rewardQueue = save.rewardQueue;
  rewardMode = save.rewardMode;
  upgradeReveal = save.upgradeReveal;
  pendingMid = save.pendingMid;
  debateStats = save.debateStats;
  midAwardsFired = new Set(save.midAwardsFired);
  pendingFx = save.pendingFx;
  sabotageQueue = save.sabotageQueue ?? [];
  seenSabotage = game.lastSabotage; // already queued before the reload (or dismissed) — don't re-pop
  aiMaxExtend = LADDER[run.rung]?.maxExtend ?? LADDER[0].maxExtend;
  // Both statements are in (or the debate is over): the podium readouts were showing.
  fxShownSides.clear();
  if (game.awaitingNext || game.winner) {
    fxShownSides.add('you');
    fxShownSides.add('them');
  }
  return true;
}

/** After a restore, finish whatever the reload interrupted: the end screen (normally set after
 *  the final FX), a mid-debate award draft (normally shown after the round FX), or the AI's turn. */
function resumeAfterRestore(): void {
  if (runScreen) return; // a modal/run screen was up — it carries on from its own buttons
  if (game.winner) {
    checkDebateEnd();
    render();
    return;
  }
  if (maybeShowMidAwards()) return;
  if (!pendingQuestionCard) driveAI();
}

/** Download the current debate's structured event log as JSON (works on github.io —
 * a user-clicked Blob download; the browser can't auto-write files). */
function downloadDebugLog(): void {
  const payload = {
    exported: new Date().toISOString(),
    debate: run.rung + 1,
    opponent: game.opponent?.id,
    earnedCards: run.bonus.map((c) => c.id),
    upgrades: run.upgrades,
    question: game.round,
    bar: Math.round(game.bar),
    winner: game.winner,
    events: game.events,
    humanLog: game.log,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `debate-log-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Draw `n` distinct reward cards, skipping any id in `exclude` (cards the player already owns,
 *  or already offered earlier in the same series — so you can't be offered or stack duplicates).
 *  Falls back to the full pool if exclusions would leave too few — avoids an empty draft. */
function pickRewards(n: number, exclude: Set<string> = new Set()): Card[] {
  let pool = REWARDS.filter((c) => !exclude.has(c.id));
  if (pool.length < n) pool = [...REWARDS]; // pool nearly exhausted — relax rather than show < n
  const out: Card[] = [];
  for (let i = 0; i < n && pool.length > 0; i++) {
    out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  }
  return out;
}

/** Roll a series of draft offers, threading an exclusion set so no card is offered twice across
 *  the series and no already-owned card is re-offered. */
function rollSeries(specs: AwardSpec[]): RewardOffer[] {
  const exclude = new Set(run.bonus.map((c) => c.id));
  return specs.map((s) => {
    const choices = pickRewards(3, exclude);
    choices.forEach((c) => exclude.add(c.id));
    return { title: s.title, body: s.body, choices };
  });
}

/** The player's current deck for the Debate Consultant UIs: the default private deck (1 copy of
 *  each) + earned bonus cards, minus anything already cut, each resolved to its CURRENT upgrade
 *  tier for display. `origId` is the as-authored base id — the key that `run.removed`,
 *  `run.upgrades`, and `consultantSel` all use, even when the face shows an upgraded card. */
function playerDeckDefs(): { def: Card; origId: string }[] {
  const base = buildPrivateDeck(undefined).map((c) => ({ ...c, id: c.id.split('#')[0] }));
  return [...base, ...run.bonus]
    .filter((c) => !run.removed.includes(c.id))
    .map((c) => ({ def: resolveTier(c.id, run.upgrades[c.id] ?? 0) ?? c, origId: c.id }));
}

/** The reward headline for a debate win — flavored by how decisive it was. */
function debateWinPrompt(): { title: string; body: string } {
  const youSupport = Math.round((game.bar + 100) / 2);
  const name = game.opponent?.name ?? 'your opponent';
  if (youSupport >= 72) return { title: '🏆 Great Debate Performance!', body: `You wiped the floor with ${name}. Choose a card.` };
  if (youSupport >= 60) return { title: '🏆 Debate Winner!', body: `You came out clearly ahead of ${name}. Choose a card.` };
  return { title: '🏆 Debate Winner!', body: `You barely squeaked by, but you defeated ${name}. Choose a card.` };
}

/** Your approval % from the bar. While the debate is LIVE, cap at 99/1 so a bar of ~99 rounding
 *  up to 100/0 doesn't read as a knockout that hasn't happened (the landslide win needs a true
 *  bar of ±100). At an actual win, show the real value. */
function approvalPct(): number {
  const p = Math.round((game.bar + 100) / 2);
  return game.winner ? p : Math.min(99, Math.max(1, p));
}

/** Post-debate achievements that this won debate qualifies for (each → one extra draft).
 *  They STACK — a legendary win can chain several. Streaks are mutually exclusive. */
function postAwardSpecs(): AwardSpec[] {
  const s = debateStats;
  const out: AwardSpec[] = [];
  if (game.bar >= 100) out.push({ title: '🥊 Complete Knockout!', body: 'You drove the crowd to a total landslide. Choose a card.' });
  if (s.statements > 0 && s.onTopic === s.statements)
    out.push({ title: '✅ "You answered all the questions, Joe!"', body: 'On-topic every single time. Choose a card.' });
  if (s.statements > 0 && s.offTopic === s.statements)
    out.push({ title: '🎩 Artful Dodger', body: 'You ducked the question every single time — masterful. Choose a card.' });
  if (s.statements > 0 && s.attackStmts === 0)
    out.push({ title: '🕊️ Mr. Nice Guy', body: 'You won without a single attack on your opponent. Choose a card.' });
  if (s.worstBar <= COMEBACK_BAR) out.push({ title: '🔥 Comeback Kid', body: 'You were way down, then clawed all the way back. Choose a card.' });
  return out;
}

/** When a debate ends, set up the reward / victory / defeat screen (once). */
function checkDebateEnd(): void {
  if (!game.winner || runScreen) return;
  jlog('end', { debate: run.rung + 1, opponent: game.opponent?.id, result: game.winner, bar: Math.round(game.bar), q: game.round });
  if (game.winner === 'player') {
    if (run.rung >= LADDER.length - 1) {
      runScreen = 'victory'; // winning the final rung ends the run — no draft
      return;
    }
    // Announce the win in the summary area; the reward draft (a queue: base win reward + any
    // achievements + any pending mid-debate awards) comes after, via #toReward → 'reward'.
    rewardMode = 'post';
    rewardQueue = rollSeries([debateWinPrompt(), ...postAwardSpecs(), ...pendingMid]);
    pendingMid = [];
    // Sometimes the base win offer gambles one of its choices on "upgrade a random card".
    if (Math.random() < UPGRADE_OFFER_CHANCE) {
      const upgradeable = playerDeckDefs().filter(({ def }) => upgradeOf(def.id));
      if (upgradeable.length) {
        const pick = upgradeable[Math.floor(Math.random() * upgradeable.length)];
        rewardQueue[0].upgrade = { origId: pick.origId, from: pick.def, to: upgradeOf(pick.def.id)! };
        rewardQueue[0].choices.splice(Math.floor(Math.random() * rewardQueue[0].choices.length), 1);
      }
    }
    // The scripted pre-boss story award: winning debate 4 (rung is PRE-increment here —
    // finishRewards bumps it after the queue drains) unlocks Under Oath, guaranteed, so
    // every player holds the boss-cracker for the last two debates. Unshifted AFTER the
    // upgrade-gamble block above, which mutates rewardQueue[0] and splices a choice out —
    // running first, it could delete the lone Under Oath tile. (A loss wipes bonus AND
    // rung together, so re-earning it on the next run is automatic; the guard only stops
    // a double grant within one run.)
    if (run.rung === UNDER_OATH_RUNG && !run.bonus.some((c) => c.id === UNDER_OATH.id)) {
      rewardQueue.unshift({
        title: '⚖️ Special card unlocked!',
        body: `<b>Under Oath</b> — played on a question, your opponent <b>cannot lie</b>: they take the stage and confess to the worst of it. You're going to need it!`,
        choices: [UNDER_OATH],
      });
    }
    // The scripted relic endorsement: pick 1 of 2 passive relics. Unshifted AFTER the
    // upgrade-gamble block for the same reason as Under Oath (it mutates rewardQueue[0]).
    // Rolled from the unowned pool; skipped if somehow fewer than the offer remain.
    if (RELIC_RUNGS.has(run.rung)) {
      const pool = RELICS.filter((r) => !run.relics.includes(r.id));
      const offer: Relic[] = [];
      while (offer.length < RELIC_OFFER_COUNT && pool.length) {
        offer.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
      }
      if (offer.length === RELIC_OFFER_COUNT) {
        rewardQueue.unshift({
          title: '🏅 Endorsement earned!',
          body: 'Powerful backers want a piece of you. Accept ONE endorsement — its edge is yours for the rest of the run.',
          choices: [],
          relics: offer,
        });
      }
    }
    runScreen = 'result';
  } else {
    runScreen = 'defeat'; // a loss or tie ends the run
  }
}

/** Tally a resolved PLAYER statement into the per-debate stats (drives post-debate achievements). */
function recordPlayerStatement(r: Reaction): void {
  const s = debateStats;
  s.statements++;
  if (r.offTopic) s.offTopic++;
  else if (r.grammatical) s.onTopic++; // a confused line is neither — it breaks both streaks
  const has = (cat: Category) => !!r.breakdown?.some((h) => h.category === cat);
  if (has('attack_opp')) s.attackStmts++;
  if (has('praise_self')) s.bragStmts++;
  if (has('pander_aud')) s.panderStmts++;
}

/** Track the lowest the bar ever fell (for Comeback Kid). Call after any resolution. */
function trackBar(): void {
  debateStats.worstBar = Math.min(debateStats.worstBar, game.bar);
}

/** Evaluate mid-debate awards for a just-resolved PLAYER statement; queue any newly earned ones
 *  in `pendingMid` (≤1 of each type per debate). Shown after the statement's FX. */
function evalMidAwards(r: Reaction): void {
  const fire = (id: string, title: string, body: string) => {
    if (midAwardsFired.has(id)) return;
    midAwardsFired.add(id);
    pendingMid.push({ title, body });
    jlog('award', { title, ...jwhere() });
  };
  const has = (cat: Category) => !!r.breakdown?.some((h) => h.category === cat);
  if (game.player.hand.filter((c) => c.role !== 'powerup').length === 0)
    fire('wholehand', '🃏 Played your whole hand!', 'You emptied your hand into one statement. Choose a card.');
  if (r.delta >= BIG_COMBO_DELTA) fire('bigcombo', '⚡ Massive combo!', 'That statement brought the house down. Choose a card.');
  if (r.audienceInsulted && r.delta <= HEEL_TURN_DELTA)
    fire('heelturn', '😈 Massive Heel Turn!', 'You savaged the very voters you need — bold. Take a card and climb back.');
  if (has('self_own') && r.delta <= GAFFE_DELTA) fire('gaffe', '🤡 Giant Gaffe!', 'A historic self-own. Choose a card and recover.');
  if (has('boost_opp') && r.delta <= FLATTERY_DELTA)
    fire('flattery', '🤝 Questionable Flattery', 'You talked up your own opponent — strange strategy. Choose a card.');
  // Easter egg: the statement is the game's namesake — "My opponent kicks puppies", with any
  // flavor of "…opponent" subject, optional asides and a finisher (see nameOfTheGame.ts).
  if (isNameOfTheGame(game.player.line, r.grammatical))
    fire('nameofthegame', '🎯 That’s the Name of the Game!', 'You said the magic words. The crowd knows a classic when they hear it — choose a card.');
}

/** Show any pending mid-debate awards (after the round FX, only if the debate continues).
 *  Returns true if the reward modal is now showing (the caller should not resume the AI). */
function maybeShowMidAwards(): boolean {
  if (game.winner || runScreen || !pendingMid.length) return false;
  rewardQueue = rollSeries(pendingMid);
  pendingMid = [];
  rewardMode = 'mid';
  runScreen = 'reward';
  render();
  return true;
}

/** After the reward queue (and the one-time hint) drains: a post-debate draft advances the rung
 *  (and may open the Debate Consultant); a mid-debate draft resumes the current debate; a
 *  consultant draft finishes the refinement and heads to the next debate. */
function finishRewards(): void {
  if (rewardMode === 'mid') {
    runScreen = null; // back to the held round summary; the debate continues
    render();
    return;
  }
  if (rewardMode === 'consultant') {
    // A drained consultant draft = New Talking Points finished; back to the menu or on to
    // the next debate, depending on picks left.
    consultantServiceDone('newcards');
    return;
  }
  // post: a debate win — advance the rung, then maybe open the Consultant before the map.
  run.rung += 1;
  const wp = CONSULTANT_WAYPOINTS[run.rung];
  if (wp) {
    consultant = { ...wp, service: 'menu', picksLeft: wp.picks, used: new Set() };
    consultantSel = new Set();
    runScreen = 'consultant'; // refine the deck; startDebate is deferred until the visit ends
  } else {
    game = startDebate();
    runScreen = 'map'; // show the ladder + next opponent before the next debate
  }
  render();
}

/** A consultant service just finished: spend the pick, then back to the menu (if picks remain)
 *  or on to the next debate. All three services funnel through here, so mid-visit changes are
 *  live for the next service — playerDeckDefs() rebuilds from run.removed/bonus/upgrades, so a
 *  just-drafted card can be punched up in the same visit. */
function consultantServiceDone(key: ServiceKey): void {
  if (!consultant) return;
  consultant.used.add(key);
  consultant.picksLeft -= 1;
  consultantSel = new Set();
  if (consultant.picksLeft > 0) {
    consultant.service = 'menu';
    runScreen = 'consultant';
  } else {
    consultant = null;
    game = startDebate(); // rebuild with the refined deck
    runScreen = 'map';
  }
  render();
}

/** Commit the selected cuts ("Trim the Stump Speech") — a pure thinning, nothing back. */
function consultantConfirmCuts(): void {
  if (!consultant || consultantSel.size !== consultant.cut) return;
  jlog('consultant', { service: 'trim', cards: [...consultantSel], ...jwhere() });
  run.removed.push(...consultantSel);
  consultantServiceDone('trim');
}

/** Consultant "New Talking Points": a draft-only service — straight to the reward modal.
 *  Each offer guarantees ≥1 card with an authored upgrade chain (material worth investing
 *  in — feeds Punch Up, and distinguishes the service from the plain win draft). */
function consultantNewTalkingPoints(): void {
  if (!consultant) return;
  rewardMode = 'consultant';
  rewardQueue = rollSeries(
    Array.from({ length: consultant.newCards }, () => ({
      title: '🗣️ New Talking Points',
      body: 'Your consultant hands you material worth investing in. Draft a card.',
    })),
  );
  const offered = new Set(rewardQueue.flatMap((o) => o.choices.map((c) => c.id)));
  for (const offer of rewardQueue) {
    if (offer.choices.some((c) => upgradeOf(c.id))) continue;
    const pool = REWARDS.filter((c) => upgradeOf(c.id) && !offered.has(c.id) && !run.bonus.some((b) => b.id === c.id));
    if (!pool.length) continue; // every upgradeable reward is owned/offered — leave the roll as-is
    const swap = pool[Math.floor(Math.random() * pool.length)];
    offer.choices[Math.floor(Math.random() * offer.choices.length)] = swap;
    offered.add(swap.id);
  }
  runScreen = 'reward';
  render();
}

/** Commit the selected upgrades ("Punch Up the Zingers"). */
function consultantConfirmUpgrades(): void {
  if (!consultant || consultantSel.size !== consultant.upgrades) return;
  jlog('consultant', { service: 'upgrade', cards: [...consultantSel], ...jwhere() });
  for (const id of consultantSel) run.upgrades[id] = (run.upgrades[id] ?? 0) + 1;
  consultantServiceDone('upgrade');
}

/** Leave the Consultant — forfeit any remaining picks, on to the next debate. (Changes from
 *  already-completed services this visit are kept; startDebate rebuilds from run.*.) */
function consultantSkip(): void {
  jlog('consultant', { service: 'skip', ...jwhere() });
  consultant = null;
  consultantSel = new Set();
  game = startDebate();
  runScreen = 'map';
  render();
}

function partialText(line: Card[]): string {
  // Collapse the space before a period card so an in-progress line reads "…jackass."
  return displayWords(line).join(' ').replace(/\s+\./g, '.').trim();
}

/** In-progress line with the just-played card's words wrapped in `.nw` spans — playCardFx
 * flashes them in one at a time. Unstyled until `.lit`, plain again once it's removed. */
function stagedSpeechHtml(line: Card[], cardIdx: number): string {
  const words = displayWords(line).map((w, i) =>
    i === cardIdx && w ? w.split(' ').map((x) => `<span class="nw">${x}</span>`).join(' ') : w,
  );
  return words.join(' ').replace(/\s+\./g, '.').trim();
}

/** Index of the opponent's last SPOKEN word (skips a trailing period) — what Typo replaces. */
function oppLastContentIdx(): number {
  const line = game.ai.line;
  for (let i = line.length - 1; i >= 0; i--) if (line[i].role !== 'connector') return i;
  return -1;
}
function oppLastWord(): string {
  const i = oppLastContentIdx();
  return i < 0 ? '' : displayWords(game.ai.line)[i] || '';
}

/** The opponent's in-progress line; while a Typo is armed, highlight the word it'll replace. */
function oppSpeechHtml(): string {
  const line = game.ai.line;
  if (!line.length) return '<span style="color:var(--muted)">…</span>';
  if (playFxMark?.side === 'them') return stagedSpeechHtml(line, playFxMark.cardIdx);
  if (!pendingTypo) return partialText(line) || '<span style="color:var(--muted)">…</span>';
  const ci = oppLastContentIdx();
  const words = displayWords(line).map((w, i) => (i === ci && w ? `<span class="typo-target-word">${w}</span>` : w));
  return words.join(' ').replace(/\s+\./g, '.').trim();
}

// Opponent portrait caricatures keyed `${opponentId}-${mood}.webp`. import.meta.glob gives
// Vite-hashed URLs that resolve in dev AND the GitHub Pages build. Missing art → undefined
// (opponents without portraits yet just show a nameplate).
const PORTRAITS = import.meta.glob('./art/portraits/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

type Mood = 'confident' | 'nervous' | 'embarrassed';
/** The opponent's read on the room — picks which portrait expression to show. */
function oppMood(): Mood {
  const r = game.ai.lastReaction;
  // delta is signed toward the speaker — a booed/confused/self-own line reads as just-gaffed.
  if (r && (r.label === 'boos' || r.label === 'confused' || r.delta < -4)) return 'embarrassed';
  if (game.bar > 12) return 'nervous'; // bar is signed toward the player → opponent is behind
  return 'confident';
}
const MOOD_LABEL: Record<Mood, string> = {
  confident: 'Riding high',
  nervous: 'Getting rattled',
  embarrassed: 'Mortified — just gaffed',
};

/** Portrait image URL for a side (player = chosen candidate, confident; opponent = current mood). */
function portraitUrl(side: 'you' | 'them'): string | undefined {
  if (side === 'you') {
    const ch = PLAYER_CHARACTERS.find((c) => c.id === run.character);
    return ch ? PORTRAITS[`./art/portraits/player-${ch.id}-confident.webp`] : undefined;
  }
  return game.opponent ? PORTRAITS[`./art/portraits/${game.opponent.id}-${oppMood()}.webp`] : undefined;
}

/** In-character one-liners for the question card, varied by who's ahead (deterministic per question). */
function questionCommentary(): { you: string; opp: string } {
  const bar = game.bar; // + = player ahead
  const nick = (game.opponent?.name ?? 'Opponent').split(' ').pop();
  const youAhead = ['I’ve got the room — keep the momentum.', 'The crowd’s with me. Don’t let up now.', 'Pulling ahead. Stay sharp.'];
  const youEven = ['Neck and neck — this one counts.', 'Anyone’s game. Let’s win this room.', 'Dead heat. Time to land a big one.'];
  const they = { she: 'She’s', he: 'He’s', they: 'They’re' }[game.opponent?.pronoun ?? 'they'];
  const youBehind = [`${they} slightly ahead, but I can make a comeback.`, 'Down, not out — time to turn it around.', 'Okay. Claw it back, one zinger at a time.'];
  const oppCocky = [`You’ve got this, ${nick}! Keep telling them what they want to hear!`, 'Too easy. This amateur doesn’t stand a chance.', 'Keep flailing, kid. The crowd loves ME.'];
  const oppEven = ['Game on. May the biggest liar win.', `Turn on the charm, ${nick}. Don’t blow it.`, 'Time to say absolutely nothing, beautifully.'];
  const oppWorried = ['I’m slipping — time to play dirty.', `How is this clown winning? Dig deep, ${nick}.`, 'Pull it together. The polls are tightening.'];
  const you = bar > 8 ? youAhead : bar < -8 ? youBehind : youEven;
  const own = game.opponent ? OPPONENT_BANTER[game.opponent.id] : undefined; // in-character lines
  const opp = bar < -8 ? own?.cocky ?? oppCocky : bar > 8 ? own?.worried ?? oppWorried : own?.even ?? oppEven; // player behind ⇒ opponent is cocky
  const i = Math.abs(Math.round(bar) + game.round * 3); // stable per question, varies across the debate
  return { you: you[i % you.length], opp: opp[i % opp.length] };
}

/** The between-questions card: the new question front-and-center + a bit of caricature banter. */
function questionCardHtml(): string {
  const c = questionCommentary();
  const face = (side: 'you' | 'them', fallback: string) => {
    const url = portraitUrl(side);
    return url ? `<img class="qm-face" src="${url}" alt="">` : `<div class="qm-face placeholder">${fallback}</div>`;
  };
  return `<div class="modal-backdrop"><div class="modal question-modal">
    <div class="qm-meta">Question ${game.round} of ${game.maxRounds} &nbsp;·&nbsp; ${game.topic?.label ?? ''}</div>
    <div class="qm-question">“${game.question ?? ''}”</div>
    <div class="qm-banter">
      <div class="qm-side"><div class="qm-bubble you">${c.you}</div>${face('you', '🎤')}<div class="qm-name you">You</div></div>
      <div class="qm-side"><div class="qm-bubble them">${c.opp}</div>${face('them', '🎙️')}<div class="qm-name them">${game.opponent?.name ?? 'Opponent'}</div></div>
    </div>
    <button class="action" id="questionGo">Let’s debate ▶</button>
  </div></div>`;
}

/** A podium header: a portrait (or placeholder) + role label, name, and mood. */
// Portrait and meta are now separate so the podium can place the portrait as a tall
// left column with the name/approval + speech bubble stacked to its right (broadcast look).
function portraitPic(side: 'you' | 'them'): string {
  if (side === 'you') {
    // Player shows ONE flattering portrait, no mood-switching: the comical opponent faces stay
    // consistent across moods, but the flattering player faces don't, so we keep just "confident".
    // (Player mood art still exists — player-<id>-{nervous,embarrassed}.webp — if we re-enable later.)
    const ch = PLAYER_CHARACTERS.find((c) => c.id === run.character);
    const url = ch ? PORTRAITS[`./art/portraits/player-${ch.id}-confident.webp`] : undefined;
    return url
      ? `<img class="portrait" src="${url}" alt="${ch?.name ?? 'You'}">`
      : '<div class="portrait placeholder">🎤</div>';
  }
  const id = game.opponent?.id;
  const mood = oppMood();
  const url = id ? PORTRAITS[`./art/portraits/${id}-${mood}.webp`] : undefined;
  return url
    ? `<img class="portrait" src="${url}" alt="${game.opponent?.name ?? 'Opponent'}">`
    : '<div class="portrait placeholder">🎙️</div>';
}

function podiumMeta(side: 'you' | 'them'): string {
  // Audience support % lives here (near the portrait/mood), not in a separate line.
  const youSupport = approvalPct();
  const support = side === 'you' ? youSupport : 100 - youSupport;
  const supportHtml = `<div class="support ${side}">${support}% approval</div>`;
  if (side === 'you') {
    const ch = PLAYER_CHARACTERS.find((c) => c.id === run.character);
    // Passive relic badges — the persistent "what edges do I hold" display (tooltip = rules text).
    const relics = run.relics
      .map(findRelic)
      .filter((r): r is Relic => !!r)
      .map((r) => `<span class="relic-badge" title="${r.name} — ${r.blurb}">${r.icon}</span>`)
      .join('');
    const relicRow = relics ? `<div class="relic-row">${relics}</div>` : '';
    return `<div class="pmeta"><div class="who">You</div>${ch ? `<div class="name">${ch.name}</div>` : ''}${relicRow}${supportHtml}</div>`;
  }
  const id = game.opponent?.id;
  const mood = oppMood();
  const hasArt = !!(id && PORTRAITS[`./art/portraits/${id}-${mood}.webp`]);
  return `<div class="pmeta">
      <div class="who">Opponent</div>
      <div class="name">${game.opponent?.name ?? 'Opponent'}</div>
      <div class="mood them">${hasArt ? MOOD_LABEL[mood] : game.opponent?.blurb ?? ''}</div>
      ${supportHtml}
    </div>`;
}

function reactionClass(r?: Reaction): string {
  if (!r) return '';
  if (r.label === 'cheers' || r.label === 'approve') return 'good';
  if (r.label === 'neutral') return '';
  return 'bad';
}

/** A flowing, candidate-attributed reaction blurb for the round-summary panel.
 * `you` picks 2nd person ("You") vs the opponent's name + "They". The dodge/insult/
 * ramble flags are read from the engine's reaction detail (stable marker strings in
 * scoring.ts), so the panel can re-narrate them without 2nd-person POV bleeding onto
 * the opponent. */
function panelReaction(r: Reaction | undefined, you: boolean, name: string, pronoun = 'they'): string {
  if (!r) return '';
  // Run-on: two complete thoughts crammed together with no connector — its own coaching line.
  if (r.runOn) {
    const subj = you ? 'your' : `${name}’s`;
    return `The crowd is confused by ${subj} rambling statement — make one clear point, or use “and” to chain multiple thoughts.`;
  }
  const Who = you ? 'You' : name; // sentence-start subject (named, so never ambiguous)
  const Sm = you ? 'You' : pronoun.charAt(0).toUpperCase() + pronoun.slice(1); // follow-on subject (She/He/They)
  const who = you ? 'you' : name; // object of "for / on / against / by"
  const mag = Math.abs(r.delta).toFixed(1);
  const cls = reactionClass(r); // 'good' | 'bad' | ''
  // Statement-level flags now come straight off the reaction (no fragile detail-string parsing).
  const dodged = !!r.offTopic;
  const insulted = !!r.audienceInsulted;
  const rambled = !!r.rambling;
  // Target-named cores (who the crowd is reacting to) so each line is self-explanatory.
  const cored: Record<Reaction['label'], string> = {
    cheers: `the crowd roars in approval for ${who}`,
    approve: `the audience nods along with ${who}`,
    neutral: `the crowd gives ${who} only a polite, muted reaction`,
    disapprove: `the room turns against ${who}`,
    boos: `boos rain down on ${who}`,
    confused: `the crowd is left confused by ${who}`,
  };
  // Target-less version, used when the candidate is already named as the sentence subject.
  const bare: Record<Reaction['label'], string> = {
    cheers: 'the crowd roars in approval',
    approve: 'the audience nods along',
    neutral: 'the crowd gives only a polite, muted reaction',
    disapprove: 'the room turns sour',
    boos: 'boos rain down',
    confused: 'the crowd is left confused',
  };
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const out: string[] = [];
  if (dodged && cls === 'good') {
    // "You dodged the question, but the crowd roars in approval." — named subject up front.
    out.push(`${Who} dodged the question, but ${bare[r.label]}.`);
  } else {
    out.push(cap(cored[r.label]) + '.');
    if (insulted) out.push(`${Sm} insulted the crowd — no amount of pandering wins them back.`);
    if (dodged) out.push(`${Sm} ${insulted ? 'also ' : ''}dodged the question.`);
  }
  if (rambled) out.push('The crowd starts to nod off.');
  out.push(cls === 'good' ? `+${mag}.` : cls === 'bad' ? `${mag} lost.` : `${r.delta >= 0 ? '+' : ''}${r.delta}.`);
  return out.join(' ');
}

/** A round-level crowd headline for the summary panel — varies by how BOTH statements
 * landed, so the panel doesn't read "The crowd has reacted" every single time. Deterministic
 * per round (derived from the deltas + question number) so it's stable across re-renders. */
function roundHeadline(p?: Reaction, o?: Reaction): string {
  const pd = p?.delta ?? 0; // toward you
  const od = o?.delta ?? 0; // toward the opponent
  const opp = game.opponent?.name ?? 'your opponent';
  let bucket: string[];
  if (pd >= 8 && od >= 8)
    bucket = ['Both land big — the crowd is electrified!', 'A barn-burner — the audience is on its feet.', 'The crowd roars for both of you.'];
  else if (pd >= 4 && pd - od >= 6)
    bucket = ['The crowd swings toward you.', 'You’re winning over the room.', 'The momentum is yours.'];
  else if (od >= 4 && od - pd >= 6)
    bucket = [`The crowd swings toward ${opp}.`, `${opp} is winning over the room.`, `The momentum shifts to ${opp}.`];
  else if (pd <= 2 && od <= 2)
    bucket = ['The crowd is becoming restless.', 'The audience grows impatient.', 'A bored murmur ripples through the hall.'];
  else bucket = ['Audience reaction is mixed.', 'The crowd is split.', 'A muddled round — the room can’t decide.'];
  const seed = Math.abs(Math.round(pd * 10) * 31 + Math.round(od * 10) * 17 + (game.round ?? 0) * 7);
  return `📊 ${bucket[seed % bucket.length]}`;
}

// Qualitative per-phrase labels for the resolution readout — what the play WAS, no numbers.
const CAT_TAG: Record<Category, { label: string; kind: string } | null> = {
  attack_opp: { label: 'ATTACK', kind: 'attack' },
  praise_self: { label: 'BRAG', kind: 'brag' },
  pander_aud: { label: 'PANDER', kind: 'pander' },
  self_own: { label: 'GAFFE', kind: 'blunder' },
  insult_aud: { label: 'INSULT', kind: 'blunder' },
  boost_opp: { label: 'BLUNDER', kind: 'blunder' },
  neutral: null,
};
const COMBO_BLURB: Record<'and' | 'logic' | 'but', string> = { and: 'COMBO!', logic: 'CHAIN!', but: 'PIVOT!' };

/** A JUDGED line rendered word-by-word: each landed phrase glows by category (no
 * layout-shifting overlays), combo connectors become colored chips, and a finisher is
 * gold. The animated *labels* live in the strip below (fxStripHtml), never over the text. */
function judgedSpeechHtml(line: Card[], r: Reaction): string {
  const words = displayWords(line);
  const n = words.length;
  // Confused/ungrammatical line: mark the span where parsing broke so the FX can flash
  // it red under a big "WHAT??" stamp. Reverts to plain text once the FX ends (like the
  // grammatical path) — markup is transient, clean to screenshot.
  if (!r.grammatical) {
    const [s, e] = r.confusedSpan ?? [-1, -1];
    let h = '';
    for (let i = 0; i < n; i++) {
      const w = words[i];
      if (!w) continue;
      const bad = i >= s && i <= e;
      const startsPunct = /^[.,]/.test(w);
      h += (h && !startsPunct ? ' ' : '') + `<span class="w${bad ? ' confused' : ''}">${w}</span>`;
    }
    h += `<span class="fx-stamp">${r.runOn ? 'RUN-ON?!' : 'WHAT??'}</span>`;
    return /[.!?]\s*$/.test(words.filter(Boolean).join('')) ? h : h + '.';
  }
  const cat: (string | undefined)[] = new Array(n); // per-word phrase kind (for the glow)
  const hitOf: (number | undefined)[] = new Array(n); // breakdown index — syncs the word pulse to its chip
  (r.breakdown ?? []).forEach((h, hi) => {
    const meta = CAT_TAG[h.category];
    if (!meta) return;
    const [s, e] = h.span ?? [h.tokenIdx, h.tokenIdx];
    for (let i = Math.max(0, s); i <= Math.min(n - 1, e); i++) {
      cat[i] = meta.kind;
      hitOf[i] = hi;
    }
  });
  const chipKind: (string | undefined)[] = new Array(n);
  for (const c of r.comboChips ?? []) chipKind[c.tokenIdx] = c.kind;

  let html = '';
  for (let i = 0; i < n; i++) {
    const w = words[i];
    if (!w) continue;
    const classes = ['w'];
    if (cat[i]) classes.push('hit', `cat-${cat[i]}`);
    if (chipKind[i]) classes.push('wchip', `kind-${chipKind[i]}`);
    if (line[i]?.role === 'intensifier') classes.push('finisher'); // teach: finishers stand out (they multiply)
    const data = hitOf[i] !== undefined ? ` data-hit="${hitOf[i]}"` : '';
    const startsPunct = /^[.,]/.test(w);
    html += (html && !startsPunct ? ' ' : '') + `<span class="${classes.join(' ')}"${data}>${w}</span>`;
  }
  // Ensure a closing period the way renderSentence does.
  return /[.!?]\s*$/.test(words.filter(Boolean).join('')) ? html : html + '.';
}

/** The animated readout strip BELOW the statement: a chip per landed phrase, the combo,
 * the finisher, and any flags — popped in sequence by playResolutionFx. Never overlaps text. */
function fxStripHtml(r: Reaction | undefined, line: Card[]): string {
  if (!r) return '';
  const chips: string[] = [];
  if (r.grammatical) {
    (r.breakdown ?? []).forEach((h, hi) => {
      const meta = CAT_TAG[h.category];
      if (meta) chips.push(`<span class="fx-chip cat-${meta.kind}" data-hit="${hi}">${meta.label}</span>`);
    });
    if (r.combo) {
      const cnt = (r.comboChips?.length ?? 1) > 1 ? ` ×${r.comboChips!.length}` : '';
      chips.push(`<span class="fx-chip combo kind-${r.combo.kind}">⚡ ${COMBO_BLURB[r.combo.kind]}${cnt}</span>`);
    }
    if (line.some((c) => c.role === 'intensifier')) chips.push(`<span class="fx-chip finisher">⭐ FINISHER</span>`);
    if (r.offTopic) chips.push(`<span class="fx-chip flag offtopic">⌖ OFF TOPIC</span>`);
    if (r.rambling) chips.push(`<span class="fx-chip flag ramble">💤 RAMBLING</span>`);
  } else if (r.confusedSpan) {
    // The "WHAT??"/"RUN-ON!" chip lights the broken span (see playResolutionFx).
    chips.push(`<span class="fx-chip flag confused" data-confused="1">❓ ${r.runOn ? 'RUN-ON!' : 'WHAT??'}</span>`);
  }
  return chips.length ? `<div class="fx-strip">${chips.join('')}</div>` : '';
}

/** The animated count-up score for a resolved statement (the ONE number shown). */
function tallyHtml(r?: Reaction): string {
  if (!r || !r.grammatical) return '';
  const cls = r.delta > 0 ? 'pos' : r.delta < 0 ? 'neg' : 'zero';
  return `<div class="fx-tally ${cls}" data-delta="${r.delta}">${fmtDelta(r.delta)}</div>`;
}
function fmtDelta(d: number): string {
  return `${d > 0 ? '+' : ''}${d.toFixed(1)}`;
}

/** A done speaker shows their JUDGED line (animatable); otherwise the in-progress text. */
function speechHtml(side: 'you' | 'them'): string {
  const p = side === 'you' ? game.player : game.ai;
  // Animate the judged line for both a grammatical statement and a confused one that has a
  // pinpointed bad span (so the "WHAT??" highlight can play); a merely-unfinished line falls through.
  if (p.done && p.lastReaction && (p.lastReaction.grammatical || p.lastReaction.confusedSpan))
    return judgedSpeechHtml(p.line, p.lastReaction);
  if (side === 'them') return oppSpeechHtml();
  if (playFxMark?.side === 'you') return stagedSpeechHtml(game.player.line, playFxMark.cardIdx);
  return partialText(game.player.line) || '<span style="color:var(--muted)">…</span>';
}

function canPlay(): boolean {
  return game.turn === 'player' && !game.player.done && !game.winner;
}

/** Does this card help answer the current question's topic? */
function onTopic(c: Card): boolean {
  return !!game.topic && !!c.topics?.includes(game.topic.id);
}

type TutorialStep = { roles: Card['role'][]; text: string; end?: boolean };
let currentHint: TutorialStep | null = null; // set each render; drives the first-question hints
let tutorialIntroSeen = false; // the "Tap a subject…" welcome modal has been dismissed
let tutorialSkipped = false; // "Skip tutorial" pressed — hints AND gating off, freeform Q1
let lastHintText: string | null = null; // last shown hint text — to pop the banner only when it changes

/** The onboarding hint for the FIRST question of the first debate only: walks the player
 * through subject → verb → connector → subject → verb → finisher → End. Returns the card
 * role(s) to glow + the instruction (and whether to glow the End button). Null = no hint. */
function tutorialStep(): TutorialStep | null {
  if (tutorialSkipped) return null; // player opted out — no hints, no gating
  if (run.rung !== 0 || game.round !== 1) return null; // first question of the first debate only
  if (game.winner || game.awaitingNext || resolving) return null;
  if (game.turn !== 'player' || game.player.done) return null; // only while you're building
  const line = game.player.line;
  const step = ((): TutorialStep => {
    if (line.length === 0) return { roles: ['np'], text: 'Tap a subject card to start your statement.' };
    const last = line[line.length - 1];
    if (last.role === 'connector') return { roles: ['np'], text: 'Now tap a subject to begin your next point.' };
    if (!isComplete(line)) {
      // An open verb from the hand ("wants to destroy ___") needs an OBJECT next, not another
      // verb — with gating, mis-hinting here would soft-lock the tutorial.
      if (last.role === 'predicate' && last.open)
        return { roles: ['np'], text: 'That verb needs a target — tap a noun to finish the thought.' };
      return {
        roles: ['predicate'],
        // Reassure about agreement — a playtester thought a plural subject couldn't take "is".
        text: 'Tap a verb to say something about them. Don’t worry about plurals — “is/are” auto-matches the subject.',
      };
    }
    const hasConn = line.some((c) => c.role === 'connector' && c.conj !== 'period');
    if (!hasConn) return { roles: ['connector'], text: 'Tap “and” to chain a second point — combos score big!' };
    const finisher = [...game.pool, ...game.player.hand].some((c) => c.role === 'intensifier' && canAppend(line, c));
    if (finisher) return { roles: ['intensifier'], text: 'Play a Finisher to end strong — or tap End Statement.', end: true };
    return { roles: [], text: 'Tap End Statement to lock in your combo!', end: true };
  })();
  // Gating safety net: hints now DISABLE off-script cards, so if no playable card of the hinted
  // role actually exists (contested pool — the AI may have taken it), fall back to ending the
  // statement rather than pointing at nothing. An empty line can't end, so drop the hint entirely
  // (advisory-off beats a dead board; ensureHandHasOpener makes this branch near-unreachable).
  let final = step;
  if (step.roles.length > 0 && !step.end) {
    const playable = [...game.pool, ...game.player.hand].some(
      (c) => step.roles.includes(c.role) && canAppend(line, c),
    );
    if (!playable) {
      if (line.length === 0) return null;
      final = { roles: [], text: 'Tap End Statement to deliver it!', end: true };
    }
  }
  // One-time contested-pool lesson, taught the moment it just HAPPENED (the AI's first grab)
  // rather than as upfront rules text. Cleared when the player next plays a card.
  if (grabLessonPending) {
    const opp = game.opponent?.name ?? 'Your opponent';
    final = {
      ...final,
      text: `👀 See that? ${opp} grabbed a card from the SHARED POOL — anything there is first come, first served. Your HAND below is yours alone. ${final.text}`,
    };
  }
  return final;
}

// Player-facing grammatical-function labels (the real engine roles, no invented words).
// "Noun" (not "Subject") because an np plays as subject OR object.
const ROLE_LABEL: Record<Card['role'], string> = {
  np: 'Noun',
  predicate: 'Verb',
  connector: 'Connector',
  modifier: 'Aside',
  intensifier: 'Finisher',
  powerup: 'Action',
};
// On-topic glow is a DEBUG aid now (catches mislabeled `topics`), hidden in normal play.
// Re-enable by loading the page with ?debug.
const DEBUG = new URLSearchParams(location.search).has('debug');

/** A card's face: the phrase + a grammatical-role banner. No scoring numbers on cards.
 * `hint` puts a pointing-hand on the role banner during the first-question tutorial.
 * An upgraded card (Punch Up the Zingers) wears a small +/++ chip — every card surface
 * (hand, pool, reward modal, consultant grids) funnels through here. */
function cardFace(c: Card, hint = false): string {
  const hand = hint ? '<span class="hint-hand">👉</span>' : '';
  const tier = c.tier ? `<span class="tier-badge">${'+'.repeat(c.tier)}</span>` : '';
  return `${tier}<span class="ctext">${cardLabel(c)}</span><span class="banner">${hand}${ROLE_LABEL[c.role]}</span>`;
}

// A flickable card rail: a side label badge, a scrollable card row (keeps its #id +
// .cards hooks), prev/next chevrons, and a pagination-dots strip filled by setupRails().
function carousel(id: 'pool' | 'hand' | 'opphand', label: string, inner: string, title = ''): string {
  const plain = label.split('<')[0].trim(); // label may carry a .rail-sub span — aria wants just the name
  return `<div class="carousel">
    <span class="rail-label"${title ? ` title="${title}"` : ''}>${label}</span>
    <button class="rail-arrow prev" data-rail="${id}" aria-label="Scroll ${plain} left">‹</button>
    <div class="cards" id="${id}">${inner}</div>
    <button class="rail-arrow next" data-rail="${id}" aria-label="Scroll ${plain} right">›</button>
    <div class="rail-dots" data-dots="${id}" aria-hidden="true"></div>
  </div>`;
}

// The first-question tutorial instruction, rendered as a panel filling the spare space in the
// hand row (Q1 hand is ≤4 cards, no power-ups) — so the coaching lives INSIDE the established
// play area instead of adding a banner that grows the visible region.
function tutHintHtml(): string {
  if (!currentHint || !tutorialIntroSeen) return '';
  return `<div class="tut-hint"><span>👉 ${currentHint.text}</span><button class="tut-skip" id="tutSkip">Skip tutorial ✕</button></div>`;
}

function cardHtml(c: Card, source: 'pool' | 'hand'): string {
  if (c.role === 'powerup') {
    const isTypo = c.effect === 'typo';
    // Typo needs a live opponent statement to jam; Forgot needs one with a card to drop.
    const noTypoTarget = isTypo && (game.ai.done || game.ai.line.length === 0); // needs a last word to replace
    const noForgotTarget = c.effect === 'forgot' && (game.ai.done || game.ai.line.length === 0);
    // Under Oath compels the opponent's UPCOMING statement — dead once they've resolved
    // this question (deliberately NO empty-line condition: valid before they speak).
    const noOathTarget = c.effect === 'oath' && (game.ai.done || !!game.ai.underOath);
    const disabled = !canPlay() || noTypoTarget || noForgotTarget || noOathTarget ? 'disabled' : '';
    const sel = pendingTypo === c.id || pendingHotMic === c.id ? ' selecting' : '';
    // fx-<effect> gives each power-up its own color so they aren't all "the purple card".
    return `<button class="card power fx-${c.effect}${sel}" data-id="${c.id}" data-power="1" data-effect="${c.effect}" ${disabled}>${cardFace(c)}</button>`;
  }
  // While choosing a Typo target, sentence cards become jam targets (still full faces).
  if (pendingTypo) {
    return `<button class="card ${source} role-${c.role} target" data-id="${c.id}" data-from="${source}">${cardFace(c)}</button>`;
  }
  const isIntens = c.role === 'intensifier';
  // A finisher is an END move: playable only when your line is already a complete
  // sentence (so appending it is grammatical). It then banks the bonus and ends your turn.
  const canFinish = isIntens && canAppend(game.player.line, c);
  const disabled = !canPlay() || (isIntens && !canFinish) ? 'disabled' : '';
  const hinted = !!currentHint && currentHint.roles.includes(c.role);
  // Q1 tutorial gating: while a hint is up, off-script cards are dimmed and refuse to play —
  // the advisory glow alone wasn't binding (iPad playtest: two nouns in a row derailed the
  // walkthrough). NOT the `disabled` attr: the button must still receive the click so the
  // handler can shake "no" instead of silently ignoring the tap.
  const gated = !!currentHint && tutorialIntroSeen && !hinted;
  const cls = `card ${source} role-${c.role}${DEBUG && onTopic(c) ? ' ontopic' : ''}${hinted ? ' hint' : ''}${gated ? ' gated' : ''}`;
  return `<button class="${cls}" data-id="${c.id}" data-from="${source}" ${gated ? 'aria-disabled="true"' : disabled}>${cardFace(c, hinted)}</button>`;
}

/** Render an opponent's-hand card: a steal target during a Hot Mic, else read-only intel. */
function oppCardHtml(c: Card): string {
  if (pendingHotMic) {
    const tint = c.role === 'powerup' ? `power fx-${c.effect}` : `role-${c.role}`;
    return `<button class="card ${tint} target" data-id="${c.id}" data-from="oppHand">${cardFace(c)}</button>`;
  }
  return `<span class="oppcard">${cardLabel(c)}</span>`;
}

// Phrased to make the SUBJECT unambiguous (who's doing/receiving what).
const CROWD_LABEL: Record<string, string> = {
  praise_self: 'you talking yourself up',
  attack_opp: 'you attacking your opponent',
  pander_aud: 'being pandered to',
};

function opponentName(id: string): string {
  return OPPONENTS.find((o) => o.id === id)?.name ?? id;
}

function opponentBlurb(id: string): string {
  return OPPONENTS.find((o) => o.id === id)?.blurb ?? '';
}

/** Difficulty by ladder position (1..6 filled stars) — overall toughness, not just
 * planning depth (which plateaus), so the rising challenge reads clearly. */
function difficultyStars(rung: number): string {
  const filled = Math.max(1, Math.min(LADDER.length, rung + 1));
  return '★'.repeat(filled) + '☆'.repeat(LADDER.length - filled);
}

/** The Slay-the-Spire-style ladder: a straight line of opponents you climb. */
function ladderHtml(): string {
  return LADDER.map((rung, i) => {
    // A tier header opens each Punch-Out-style tier (City Hall → The Primary → The General).
    const header = i === 0 || LADDER[i - 1].tier !== rung.tier ? `<div class="tier-head">Tier ${rung.tier}: ${TIER_NAMES[rung.tier]}</div>` : '';
    const status = i < run.rung ? 'done' : i === run.rung ? 'current' : 'locked';
    const icon = status === 'done' ? '✓' : status === 'current' ? '▶' : '🔒';
    const crown = i === LADDER.length - 1 ? ' 👑' : '';
    // Hide the character read for opponents you haven't reached yet (a little mystery).
    const blurb = status === 'locked' && !unlockAll ? '' : `<span class="rung-blurb">${opponentBlurb(rung.opponentId)}</span>`;
    const jump = unlockAll && i !== run.rung ? `<button class="rung-jump" data-jump="${i}">Play</button>` : '';
    const boss = i < LADDER.length - 1 && LADDER[i + 1].tier !== rung.tier ? ' <span class="rung-boss">BOSS</span>' : '';
    return `${header}<div class="rung ${status}">
        <span class="rung-icon">${icon}</span>
        <span class="rung-name">Debate ${i + 1}: ${opponentName(rung.opponentId)}${crown}${boss}${blurb}</span>
        <span class="rung-diff" title="difficulty">${difficultyStars(i)}</span>${jump}
      </div>`;
  }).join('');
}

const TUTORIAL_BODY = `
  <div class="howto">
    <div class="howto-title">How to win a debate</div>
    <ul>
      <li>Form a political statement one card at a time.</li>
      <li><b>Brag</b> on yourself, <b>pander</b> to the audience, and <b>tear down</b> your
        opponent:</li>
    </ul>
    <div class="howto-examples">
      <p>“My freedom-hating opponent kicks puppies and secretly eats babies.”</p>
      <p>“My plan, which many say is the best plan ever, will fix absolutely everything.”</p>
      <p>“The great and proud people of this great nation should be proud of how great and proud they are.”</p>
    </div>
    <ul>
      <li>Hit <b>End Statement</b> when you like your line. The audience meter shows who's
        winning over the crowd.</li>
    </ul>
    <div class="howto-foot">Win debates! Build your deck of sound bites, wild promises, and
      attack lines! Try to debate your way to the top! 🦅</div>
  </div>`;

function runModalHtml(): string {
  if (runScreen === 'tutorial') {
    return `<div class="modal-backdrop"><div class="modal map-modal">
      <div class="modal-title" style="color:var(--gold);text-align:center">🏛️ My Opponent Kicks Puppies 🏛️</div>
      <div class="title-sub">A Debate Simulator</div>
      ${TUTORIAL_BODY}
      <button class="action" id="beginTutorial">Got it — pick my candidate ▶</button>
    </div></div>`;
  }
  if (runScreen === 'select') {
    const cards = PLAYER_CHARACTERS.map((c) => {
      const url = PORTRAITS[`./art/portraits/player-${c.id}-confident.webp`];
      const pic = url ? `<img class="char-portrait" src="${url}" alt="${c.name}">` : '<div class="char-portrait"></div>';
      return `<button class="char-card" data-char="${c.id}">${pic}
        <div class="char-name">${c.name}</div>
        <div class="char-tag">${c.tagline}</div></button>`;
    }).join('');
    return `<div class="modal-backdrop"><div class="modal select-modal">
      <div class="modal-title" style="color:var(--gold)">🎙️ Choose Your Candidate</div>
      <p>Who are you on the campaign trail? (Looks only, for now — pick whoever you'd vote for.)</p>
      <div class="char-grid">${cards}</div>
    </div></div>`;
  }
  if (runScreen === 'map') {
    const first = run.rung === 0 && run.bonus.length === 0;
    const title = first ? '🏛️ Welcome to the Campaign Trail' : '🏛️ The Campaign Trail';
    const lead = first
      ? `<p>You're a candidate clawing your way to the nomination through ${LADDER.length}
         televised debates of rising difficulty. Beat each opponent to earn a card and advance.</p>`
      : `<p>You won! On to debate ${run.rung + 1} of ${LADDER.length} — your earned cards come with you.</p>`;
    return `<div class="modal-backdrop"><div class="modal map-modal">
      <div class="modal-title" style="color:var(--gold)">${title}</div>
      ${lead}
      <div class="ladder">${ladderHtml()}</div>
      <button class="action" id="beginDebate">Begin Debate ${run.rung + 1}: ${opponentName(LADDER[run.rung].opponentId)} ▶</button>
      ${loadHall().length ? '<button class="ghost" id="hallOpen">🏆 Hall of Fame</button>' : ''}
      <button class="ghost" id="fourWayOpen">🎤 Try the 4-way debate (prototype)</button>
      <button class="ghost" id="unlockToggle">${unlockAll ? '🔒 Turn off test unlock' : '🔓 Test: unlock every debate'}</button>
    </div></div>`;
  }
  if (runScreen === 'reward') {
    const head = rewardQueue[0] ?? { title: '🏆 A Reward!', body: 'Choose a card.', choices: [] };
    const choices = head.choices
      .map((c) => {
        // Power-ups need the "power" + per-effect classes for the dark action-card background
        // (matching the in-hand renderer); other roles use their grammatical-role tint.
        const cls = c.role === 'powerup' ? `power fx-${c.effect}` : `role-${c.role}`;
        return `<button class="card reward ${cls}" data-reward="${c.id}">${cardFace(c)}</button>`;
      })
      .join('');
    // The mystery-upgrade gamble tile (target hidden until picked — that's the fun).
    const upgradeTile = head.upgrade
      ? `<button class="card reward upgrade-mystery" data-upgradepick="1">
          <span class="ctext">⚡ Punch up a random card in your deck</span><span class="banner">Upgrade</span>
        </button>`
      : '';
    // Relic tiles (the scripted endorsement offer): passive, not cards — no cardFace.
    const relicTiles = (head.relics ?? [])
      .map(
        (r) => `<button class="card reward relic-tile" data-relicpick="${r.id}">
          <span class="relic-icon">${r.icon}</span>
          <span class="relic-name">${r.name}</span>
          <span class="ctext">${r.blurb}</span><span class="banner">Endorsement</span>
        </button>`,
      )
      .join('');
    const more = rewardQueue.length > 1 ? `<div class="reward-more">+${rewardQueue.length - 1} more reward${rewardQueue.length > 2 ? 's' : ''} to come…</div>` : '';
    return `<div class="modal-backdrop"><div class="modal reward-modal">
      <div class="modal-title" style="color:var(--gold)">${head.title}</div>
      <p>${head.body}</p>
      <div class="cards" style="margin-top:8px">${choices}${upgradeTile}${relicTiles}</div>
      ${more}
    </div></div>`;
  }
  if (runScreen === 'awardhint') {
    return `<div class="modal-backdrop"><div class="modal">
      <div class="modal-title" style="color:var(--gold)">🎁 You earned a card!</div>
      <p><b>Hint:</b> Try to find all the ways to earn cards. There are lots of them. Some are very risky!</p>
      <button class="action" id="awardHintGot">Got it ▶</button>
    </div></div>`;
  }
  if (runScreen === 'consultant' && consultant) {
    const plural = (n: number) => (n === 1 ? '' : 's');
    if (consultant.service === 'menu') {
      const { picks, picksLeft, used } = consultant;
      const midVisit = picksLeft < picks;
      const choose =
        picks === 1
          ? 'Choose one way to improve your deck.'
          : midVisit
            ? `Choose <b>${picksLeft}</b> more way${plural(picksLeft)} to improve your deck.`
            : picksLeft >= 3
              ? 'Today, every service is on the house.'
              : `Choose <b>${picksLeft}</b> ways to improve your deck.`;
      const greeting = midVisit ? `<b>"What's next?"</b>` : `<b>"So, what are we working on today?"</b> Work with an expert to sharpen your message.`;
      const svc = (key: ServiceKey, title: string, desc: string) =>
        used.has(key)
          ? `<button class="consultant-service" disabled>
              <span class="svc-title">${title} ✓</span><span class="svc-desc">${desc}</span>
            </button>`
          : `<button class="consultant-service" data-service="${key}">
              <span class="svc-title">${title}</span><span class="svc-desc">${desc}</span>
            </button>`;
      return `<div class="modal-backdrop"><div class="modal consultant-modal">
        <div class="modal-title" style="color:var(--gold)">🎩 Debate Consultant</div>
        <p>${greeting} ${choose}</p>
        <div class="consultant-menu">
          ${svc(
            'trim',
            '✂️ Trim the Stump Speech',
            `Cut <b>${consultant.cut}</b> weak cards from your deck. Less filler means your
             best lines show up more often.`,
          )}
          ${svc(
            'newcards',
            '🗣️ New Talking Points',
            `Add <b>${consultant.newCards}</b> new card${plural(consultant.newCards)} to your deck.
             No trade-in required.`,
          )}
          ${svc(
            'upgrade',
            '⚡ Punch Up the Zingers',
            `Upgrade <b>${consultant.upgrades}</b> card${plural(consultant.upgrades)} to stronger
             versions. Same argument, sharper delivery.`,
          )}
        </div>
        <div class="consultant-actions">
          <button class="ghost" id="consultantSkip">${midVisit ? "That's enough — on to the next debate" : 'Skip — keep my deck'}</button>
        </div>
      </div></div>`;
    }
    if (consultant.service === 'trim') {
      const need = consultant.cut;
      const sel = consultantSel.size;
      const cards = playerDeckDefs()
        // Under Oath is exempt from trimming (a bend of the cut-anything rule): the trim
        // waypoint fires right after the scripted "you're going to need it!" award, and
        // letting the player cut the boss key there is a trap, not agency.
        .filter(({ origId }) => origId !== UNDER_OATH.id)
        .map(({ def, origId }) => {
          const cutting = consultantSel.has(origId) ? ' cutting' : '';
          const cls = def.role === 'powerup' ? `power fx-${def.effect}` : `role-${def.role}`;
          return `<button class="card consultant-card ${cls}${cutting}" data-cut="${origId}">${cardFace(def)}</button>`;
        })
        .join('');
      return `<div class="modal-backdrop"><div class="modal consultant-modal">
        <div class="modal-title" style="color:var(--gold)">✂️ Trim the Stump Speech</div>
        <p>Cut <b>${need}</b> card${plural(need)} from your deck — less filler means your best
        lines show up more often.</p>
        <div class="consultant-count">Select ${sel} / ${need}</div>
        <div class="cards consultant-grid">${cards}</div>
        <div class="consultant-actions">
          <button class="action" id="consultantConfirm" ${sel === need ? '' : 'disabled'}>✂️ Cut ${need} card${plural(need)}</button>
          <button class="ghost" id="consultantBack">◀ Back</button>
        </div>
      </div></div>`;
    }
    // service === 'upgrade' — Punch Up the Zingers. Only cards WITH an authored next tier
    // appear (not every card upgrades; per Daniel, the dialog shows just the upgrade paths).
    const need = consultant.upgrades;
    const sel = consultantSel.size;
    const cards = playerDeckDefs()
      .flatMap(({ def, origId }) => {
        const next = upgradeOf(def.id);
        if (!next) return [];
        const cls = def.role === 'powerup' ? `power fx-${def.effect}` : `role-${def.role}`;
        const upgrading = consultantSel.has(origId) ? ' upgrading' : '';
        return `<button class="card consultant-card upgradeable ${cls}${upgrading}" data-upg="${origId}">
          ${cardFace(def)}<span class="upg-preview">⚡ "${cardLabel(next)}"</span>
        </button>`;
      })
      .join('');
    return `<div class="modal-backdrop"><div class="modal consultant-modal">
      <div class="modal-title" style="color:var(--gold)">⚡ Punch Up the Zingers</div>
      <p>Pick <b>${need}</b> card${plural(need)} to rewrite into the sharper version shown on each card.
      Upgrade the same card at the next visit to punch it up even further.</p>
      <div class="consultant-count">Select ${sel} / ${need}</div>
      <div class="cards consultant-grid">${cards}</div>
      <div class="consultant-actions">
        <button class="action" id="upgradeConfirm" ${sel === need ? '' : 'disabled'}>Select ${need} card${plural(need)} to punch up</button>
        <button class="ghost" id="consultantBack">◀ Back</button>
      </div>
    </div></div>`;
  }
  if (runScreen === 'upgradereveal' && upgradeReveal) {
    const { from, to } = upgradeReveal;
    return `<div class="modal-backdrop"><div class="modal reward-modal">
      <div class="modal-title" style="color:var(--gold)">⚡ Punched Up!</div>
      <p>Your consultant took a red pen to one of your lines:</p>
      <div class="upgrade-reveal">
        <div class="card reward role-${from.role}">${cardFace(from)}</div>
        <div class="upgrade-arrow">⚡</div>
        <div class="card reward role-${to.role}">${cardFace(to)}</div>
      </div>
      <button class="action" id="upgradeRevealGo">Beautiful ▶</button>
    </div></div>`;
  }
  if (runScreen === 'victory') {
    return `<div class="modal-backdrop"><div class="modal">
      <div class="modal-title" style="color:var(--gold)">🎉 You won the whole campaign!</div>
      <p>You bested all ${LADDER.length} opponents — the nomination is yours.</p>
      ${greatestHitsHtml()}
      <button class="action" id="newrun">Start a new run</button>
      <button class="ghost" id="dumplogEnd"><span class="btn-ico">🐞</span>Download this debate's log</button>
    </div></div>`;
  }
  if (runScreen === 'defeat') {
    return `<div class="modal-backdrop"><div class="modal">
      <div class="modal-title">${game.opponent?.name ?? 'Your opponent'} beat you.</div>
      <p>Your run ends at debate ${run.rung + 1} of ${LADDER.length}. Your earned cards are lost —
      start a fresh run with the default deck.</p>
      ${greatestHitsHtml()}
      <button class="action" id="newrun">Start a new run</button>
      <button class="ghost" id="dumplogEnd"><span class="btn-ico">🐞</span>Download this debate's log</button>
    </div></div>`;
  }
  return '';
}

function bannerHtml(): string {
  if (!game.winner) return '';
  if (game.winner === 'player') return `<div class="banner win">🏆 You won the debate!</div>`;
  if (game.winner === 'ai') return `<div class="banner lose">${game.opponent?.name ?? 'Your opponent'} won the debate.</div>`;
  return `<div class="banner tie">The debate ends in a dead heat.</div>`;
}

/** Every state change funnels through render() — so it's also where the run is auto-saved. */
let fourWayActive = false; // the 4-way prototype owns #app while it's open
function render(): void {
  if (fourWayActive) return;
  renderView();
  saveRun();
}

function renderView(): void {
  currentHint = tutorialStep(); // first-question onboarding hints (glow + banner)
  // A one-time welcome modal kicks off the very first turn; the banner takes over after "Got it!".
  const showTutorialIntro = !!currentHint && !tutorialIntroSeen && !runScreen;
  const needle = ((100 - game.bar) / 200) * 100; // 0..100 left%; You favored → left (matches podiums)
  // Whose turn is it right now? The speaker "on the mic" gets a podium glow + mic chip while a
  // question is live (done-speakers and between-question panels get none).
  const activeSide =
    !game.winner && !game.awaitingNext && !fxHoldSummary && !runScreen
      ? game.turn === 'player' && !game.player.done
        ? 'you'
        : game.turn === 'ai' && !game.ai.done
        ? 'them'
        : null
      : null;
  // Zero-sum 1v1: bar (-100..+100, signed toward player) shown as audience-support % that sums to 100.
  const youSupport = approvalPct();
  // The card area shows a centered panel (not cards) between questions and at a debate win.
  const showPanel = game.awaitingNext || runScreen === 'result' || fxHoldSummary;
  const endOk = canPlay() && canEnd(game);
  // The free period is offered wherever the grammar allows a new clause to open —
  // but only once per statement (you get a single period; chain conjunctions for more).
  const periodOk = PERIOD_ENABLED && canPlay() && !pendingTypo && !pendingHotMic && !game.player.usedPeriod && canAppend(game.player.line, PERIOD);

  // Enqueue each newly-seen sabotage aimed at the player (deduped by object identity), so a burst
  // of sabotages each gets its own must-dismiss modal instead of overwriting one slot.
  if (game.lastSabotage && game.lastSabotage !== seenSabotage) {
    seenSabotage = game.lastSabotage;
    if (game.lastSabotage.victim === 'player') sabotageQueue.push(game.lastSabotage);
  }
  const sabModal = sabotageQueue[0]; // the sabotage the player must acknowledge next
  const sabotaged = !!game.lastSabotage && game.lastSabotage.victim === 'player';
  // The MODAL walks through the queue (head); the inline banner lingers on the latest sabotage.
  // Suppress the modal once the debate is decided — a defeat/result/reward screen takes over, and
  // stacking the sabotage modal on top of those was the "multiple dialogs when I lose" bug.
  const showSabotageModal = !!sabModal && !game.winner;
  const oppName = game.opponent?.name ?? 'Your opponent';
  const isForgot = game.lastSabotage?.kind === 'forgot';
  const isHotMic = game.lastSabotage?.kind === 'hotmic';
  const sabotage = !sabotaged
    ? ''
    : isHotMic
    ? `<div class="sabotage">🎙️ ${oppName} caught you on a hot mic and swiped “<b>${game.lastSabotage!.text}</b>” out of your hand!</div>`
    : isForgot
    ? `<div class="sabotage">⚠️ ${oppName} rattled you — you forgot “<b>${game.lastSabotage!.text}</b>” and it dropped off your statement! Keep building to finish your thought — or End with what's left.</div>`
    : `<div class="sabotage">⚠️ ${oppName} hit the teleprompter — your last word is now “<b>${game.lastSabotage!.text}</b>”! Spin it forward — tack on another sentence to recover (a “but …” helps most) — or End and cut your losses.</div>`;

  // A loud, unmistakable mode banner while a Typo is armed (the word it'll replace
  // is also highlighted on the opponent's podium).
  const typoBanner = pendingTypo
    ? `<div class="typo-banner">🎤 <b>TELEPROMPTER TYPO ARMED.</b> Click one of <b>your</b> cards (pool or hand) to put it in ${oppName}'s mouth — it <b>replaces their last word</b>${oppLastWord() ? ` (the highlighted “<b>${oppLastWord()}</b>”)` : ''}. &nbsp; <i>Click the Typo card again to cancel.</i></div>`
    : '';

  const notes: string[] = [];
  // (Hot Mic steal is now a modal dialog — see below — so no inline note needed.)
  if (game.player.nextMultiplier) notes.push('👏 Soundbite armed — your next statement scores ×1.5.');
  if (game.player.knowsCrowd && game.crowd) {
    notes.push(`🕵️ Your plant reports: this crowd loves <b>${CROWD_LABEL[game.crowd.loves] ?? 'a good show'}</b>.`);
  }
  if (game.ai.underOath && !game.ai.done) {
    notes.push(`⚖️ <b>${oppName} is under oath</b> — this question, they cannot lie.`);
  }
  const finisherNote = notes.map((n) => `<div class="held">${n}</div>`).join('');

  app.innerHTML = `
    <h1><span class="tstar">✦</span>🏛️ MY OPPONENT KICKS PUPPIES 🏛️<span class="tstar">✦</span></h1>
    <div class="title-sub">A Debate Simulator</div>
    <button id="voicetoggle" class="voice-toggle${voiceMuted() ? ' off' : ''}" aria-pressed="${!voiceMuted()}"
      title="Toggle statement narration">${voiceMuted() ? '🔇 SOUND OFF' : '🔊 SOUND ON'}</button>
    ${runScreen === 'result' || fxHoldSummary ? '' : bannerHtml()}
    <div class="scorebar-wrap">
      <div class="crowd" aria-hidden="true"></div>
      <div class="scorebar-labels">
        <span class="you">◀ You</span>
        <span class="score-meta">Debate ${run.rung + 1} / ${LADDER.length}</span>
        <span class="them">Opponent ▶</span>
      </div>
      <div class="scorebar"><div class="needle" style="left:${needle}%"></div></div>
    </div>

    <div class="stage">
      <div class="podium you${activeSide === 'you' ? ' active' : ''}">
        ${portraitPic('you')}
        <div class="pbody">
          ${podiumMeta('you')}
          <div class="speech">${speechHtml('you')}</div>
          ${fxShownSides.has('you') ? fxStripHtml(game.player.lastReaction, game.player.line) : ''}
          ${fxShownSides.has('you') ? tallyHtml(game.player.lastReaction) : ''}
        </div>
      </div>
      <div class="podium them${activeSide === 'them' ? ' active' : ''}${pendingTypo ? ' typo-target' : ''}">
        ${portraitPic('them')}
        <div class="pbody">
          ${podiumMeta('them')}
          <div class="speech">${speechHtml('them')}</div>
          ${
            aiThinking && !game.ai.done && !game.winner
              ? `<div class="ai-thinking">💭 ${oppName} is thinking<span class="tdots"><span>.</span><span>.</span><span>.</span></span></div>`
              : ''
          }
          ${fxShownSides.has('them') ? fxStripHtml(game.ai.lastReaction, game.ai.line) : ''}
          ${fxShownSides.has('them') ? tallyHtml(game.ai.lastReaction) : ''}
        </div>
      </div>
    </div>

    <div class="question-pill"><span class="qstar">✦</span><span class="q-num">Question ${game.round}/${game.maxRounds}</span><span class="q-topic">${game.topic?.label ?? '—'}</span> — “${game.question ?? ''}”<span class="qstar">✦</span></div>

    ${
      runScreen === 'result'
        ? `<div class="round-summary">
            <div class="rs-title">🏆 You beat ${game.opponent?.name ?? 'your opponent'}!</div>
            <div class="rs-standing"><span class="you">You ${youSupport}%</span> &nbsp;·&nbsp; <span class="them">${100 - youSupport}% ${game.opponent?.name ?? 'Opponent'}</span></div>
            <div class="rs-progress">Debate ${run.rung + 1} of ${LADDER.length} won</div>
            ${starRowHtml()}
            <button class="action" id="toReward">Choose your reward ▶</button>
          </div>`
        : fxHoldSummary
        ? `<div class="round-summary holding"><div class="rs-title">📊 The votes are coming in…</div></div>`
        : game.awaitingNext
        ? `<div class="round-summary">
            <div class="rs-title">${roundHeadline(game.player.lastReaction, game.ai.lastReaction)}</div>
            <div class="rs-reactions">
              ${game.player.lastReaction ? `<p class="${reactionClass(game.player.lastReaction)}">${panelReaction(game.player.lastReaction, true, 'You')}</p>` : ''}
              ${game.ai.lastReaction ? `<p class="${reactionClass(game.ai.lastReaction)}">${panelReaction(game.ai.lastReaction, false, game.opponent?.name ?? 'Your opponent', game.opponent?.pronoun)}</p>` : ''}
            </div>
            <div class="rs-standing"><span class="you">You ${youSupport}%</span> &nbsp;·&nbsp; <span class="them">${100 - youSupport}% ${game.opponent?.name ?? 'Opponent'}</span></div>
            ${
              run.rung === 0 && game.round === 1 && !tutorialSkipped
                ? // Closing beat: the gated walkthrough taught ONE canonical build — don't let it
                  // read as a fixed card order (the game is freeform; the grammar judges the result).
                  '<div class="rs-tutnote">🎓 That was one way to build a statement — from here on, mix it up however you like.</div>'
                : ''
            }
            ${game.round >= game.maxRounds ? '<div class="rs-progress">Final question complete — tallying the debate…</div>' : ''}
            ${starRowHtml()}
            ${appealHtml()}
            <button class="action" id="next">Next Question ▶</button>
          </div>`
        : `${carousel(
            'pool',
            `Shared Pool<span class="rail-sub">⚔️ first come, first served</span>${DEBUG ? ' <span class="ontopic-key">✓ on topic</span>' : ''}`,
            game.pool.map((c) => cardHtml(c, 'pool')).join('') || '<span class="rail-empty">(pool empty)</span>',
            'Contested with your opponent — no refill this question',
          )}
          ${carousel(
            'hand',
            'Your Hand<span class="rail-sub">🔒 only you can play these</span>',
            (game.player.hand.map((c) => cardHtml(c, 'hand')).join('') || '<span class="rail-empty">(hand empty)</span>') +
              tutHintHtml(), // Q1 tutorial coaching fills the hand row's spare space
            'Private — no refill this question',
          )}`
    }

    ${typoBanner}
    ${sabotage}
    ${finisherNote}

    ${
      showTutorialIntro
        ? `<div class="modal-backdrop"><div class="modal tutorial-modal">
            <div class="modal-title">👋 Your turn to speak!</div>
            <p>Tap a <b>subject</b> card to start your statement.</p>
            <button class="action" id="tutorialGotIt">Got it!</button>
            <button class="ghost tut-skip-modal" id="tutorialSkip">Skip tutorial</button>
          </div></div>`
        : pendingQuestionCard && !game.winner && !runScreen
        ? questionCardHtml()
        : ''
    }

    ${
      pendingHotMic
        ? `<div class="modal-backdrop"><div class="modal hotmic-modal">
            <div class="modal-title" style="color:#ff7ad6">🎙️ Hot Mic — Steal a Card</div>
            <p>Grab a card from ${game.opponent?.name ?? 'the opponent'}'s hand and add it to your own:</p>
            <div class="cards steal-grid">${game.ai.hand.map(oppCardHtml).join('') || '<span style="color:var(--muted)">(their hand is empty)</span>'}</div>
            <button class="ghost" id="cancelHotMic">Cancel</button>
          </div></div>`
        : ''
    }

    ${
      showPanel
        ? ''
        : `<div class="controls">
      <button class="action${currentHint?.end ? ' hint' : ''}" id="end" ${endOk ? '' : 'disabled'}><span class="btn-ico">🎤</span>${currentHint?.end ? '👉 ' : ''}End Statement</button>
      ${PERIOD_ENABLED ? `<button class="ghost" id="period" ${periodOk ? '' : 'disabled'} title="${game.player.usedPeriod ? 'Already used your one period this statement — chain a connector to keep going.' : 'Free, once per statement — finish this sentence and start a new one. No combo bonus; use a connector for that.'}">Add “.” (new sentence)${game.player.usedPeriod ? ' — used' : ''}</button>` : ''}
      <button class="ghost danger" id="restart"><span class="btn-ico">🏛️</span>Abandon Run</button>
      <button class="ghost" id="dumplog" title="Download a JSON event log of this debate for bug analysis"><span class="btn-ico">🐞</span>Debug</button>
    </div>`
    }

    ${
      showSabotageModal
        ? sabModal!.kind === 'hotmic'
          ? `<div class="modal-backdrop"><div class="modal">
            <div class="modal-title">🎙️ Caught on a hot mic!</div>
            <p>${oppName} caught you on a hot mic and swiped “<b>${sabModal!.text}</b>”
            right out of your hand — and got a peek at the rest of it.</p>
            <p>Nothing to be done about it now. Make the cards you've still got count.</p>
            <button class="action" id="ackSabotage">Got it — continue</button>
          </div></div>`
          : sabModal!.kind === 'forgot'
          ? `<div class="modal-backdrop"><div class="modal">
            <div class="modal-title">🧠 You forgot your line!</div>
            <p>${oppName} used <b>Forgot My Line</b> to knock “<b>${sabModal!.text}</b>”
            off the end of your statement. It now reads:</p>
            <p class="modal-quote">“${partialText(game.player.line) || '…'}”</p>
            <p>Pick up where you left off and finish the thought — or End with what's left.</p>
            <button class="action" id="ackSabotage">Got it — continue</button>
          </div></div>`
          : `<div class="modal-backdrop"><div class="modal">
            <div class="modal-title">⚠️ You've been sabotaged!</div>
            <p>${oppName} hit the teleprompter — your last word got swapped to
            “<b>${sabModal!.text}</b>”. Your statement now reads:</p>
            <p class="modal-quote">“${partialText(game.player.line) || '…'}”</p>
            <p>You can spin it forward — add another sentence to recover (a “<b>but …</b>”
            helps most), or End and cut your losses.</p>
            <button class="action" id="ackSabotage">Got it — continue</button>
          </div></div>`
        : ''
    }

    ${runModalHtml()}
  `;

  // Pop the in-hand hint panel to grab attention whenever its text changes (i.e. the player just
  // played a card and the next step updated). rAF runs after the synchronous render chain,
  // so it lands on the final element even when render() is called twice in a tick.
  if (currentHint && tutorialIntroSeen && currentHint.text !== lastHintText) {
    lastHintText = currentHint.text;
    requestAnimationFrame(() => {
      app.querySelector('.tut-hint')?.classList.add('pop');
      // The bigger pool scrolls horizontally, so the card the hint points at may be off-screen.
      // Bring the hinted card (or the End button) into view so the 👉 is never hidden.
      const target =
        app.querySelector<HTMLElement>('.card.hint') ?? app.querySelector<HTMLElement>('#end.hint');
      target?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    });
  } else if (!currentHint) {
    lastHintText = null; // reset so it pops fresh next time it appears
  }

  app.querySelectorAll<HTMLButtonElement>('.card').forEach((btn) => {
    btn.addEventListener('click', () => {
      // While a play animation runs, the pointerdown already fast-forwarded it — swallow the
      // click itself so a stale (pre-render) button can't dispatch a second move.
      if (playFxBusy) return;
      // Debate Consultant: toggle a card for cutting (capped at the cut count). Update the DOM in
      // place rather than re-render() — a full render rebuilds innerHTML and scrolls the grid to top.
      if (btn.dataset.cut) {
        const id = btn.dataset.cut;
        if (consultantSel.has(id)) consultantSel.delete(id);
        else if (consultant && consultantSel.size < consultant.cut) consultantSel.add(id);
        const need = consultant?.cut ?? 0;
        btn.classList.toggle('cutting', consultantSel.has(id));
        const countEl = app.querySelector('.consultant-count');
        if (countEl) countEl.textContent = `Select ${consultantSel.size} / ${need}`;
        const confirm = app.querySelector<HTMLButtonElement>('#consultantConfirm');
        if (confirm) confirm.disabled = consultantSel.size !== need;
        return;
      }
      // Debate Consultant: toggle a card for upgrading (same in-place DOM update as cutting).
      if (btn.dataset.upg) {
        const id = btn.dataset.upg;
        if (consultantSel.has(id)) consultantSel.delete(id);
        else if (consultant && consultantSel.size < consultant.upgrades) consultantSel.add(id);
        const need = consultant?.upgrades ?? 0;
        btn.classList.toggle('upgrading', consultantSel.has(id));
        const countEl = app.querySelector('.consultant-count');
        if (countEl) countEl.textContent = `Select ${consultantSel.size} / ${need}`;
        const confirm = app.querySelector<HTMLButtonElement>('#upgradeConfirm');
        if (confirm) confirm.disabled = consultantSel.size !== need;
        return;
      }
      // Picking the mystery-upgrade gamble: apply it, then reveal what got punched up.
      if (btn.dataset.upgradepick) {
        const up = rewardQueue[0]?.upgrade;
        if (up) {
          jlog('pick', { offer: rewardQueue[0].title, pick: `mystery upgrade → ${cardLabel(up.to)}`, ...jwhere() });
          run.upgrades[up.origId] = (run.upgrades[up.origId] ?? 0) + 1;
          upgradeReveal = up;
          rewardQueue.shift();
          runScreen = 'upgradereveal'; // Continue resumes the reward-queue drain
          render();
        }
        return;
      }
      // Picking a relic from the scripted endorsement offer. Skips the awardhint
      // interception — that modal teaches CARD hunting, and a relic isn't one.
      if (btn.dataset.relicpick) {
        const relic = rewardQueue[0]?.relics?.find((r) => r.id === btn.dataset.relicpick);
        if (relic) {
          jlog('pick', { offer: rewardQueue[0].title, pick: `endorsement ${relic.name}`, choices: rewardQueue[0].relics?.map((r) => r.name), ...jwhere() });
          run.relics.push(relic.id); // takes effect next createGame (wiped on a loss — the win-gate)
          rewardQueue.shift();
          if (rewardQueue.length) render();
          else finishRewards();
        }
        return;
      }
      // Picking a reward card (a win draft, a stacked achievement, or a mid-debate award).
      if (btn.dataset.reward) {
        // Resolve from the OFFER, not the REWARDS catalog — scripted offers (Under Oath)
        // grant cards that deliberately live outside REWARDS.
        const card = rewardQueue[0]?.choices.find((c) => c.id === btn.dataset.reward);
        if (card) {
          jlog('pick', { offer: rewardQueue[0].title, pick: cardLabel(card), choices: rewardQueue[0].choices.map(cardLabel), ...jwhere() });
          run.bonus.push(card); // carried into future debates (wiped on a loss — the win-gate)
          if (rewardMode === 'mid') {
            // Also drop a live copy into the current deck so it's drawable the rest of this debate.
            game.player.deck.push({ ...card, priv: true });
          }
          rewardQueue.shift();
          if (rewardQueue.length) {
            render(); // chain to the next offer in the series
          } else if (!awardHintSeen) {
            awardHintSeen = true; // first card ever — teach achievement-hunting before continuing
            runScreen = 'awardhint';
            render();
          } else {
            finishRewards(); // drained: advance the rung (post) or resume the debate (mid)
          }
        }
        return;
      }
      // Q1 tutorial gating: an off-script card shakes "no" and re-pops the coaching hint
      // instead of playing (a silent dead button reads as a bug on touch).
      if (btn.classList.contains('gated')) {
        btn.classList.remove('shake');
        void btn.offsetWidth; // restart the animation on rapid re-taps
        btn.classList.add('shake');
        const hint = app.querySelector('.tut-hint');
        hint?.classList.remove('pop');
        requestAnimationFrame(() => hint?.classList.add('pop'));
        return;
      }
      const id = btn.dataset.id!;
      // Choosing a card to steal for a pending Hot Mic.
      if (pendingHotMic) {
        if (btn.dataset.power) {
          pendingHotMic = null; // clicking a power-up cancels
          render();
          return;
        }
        if (btn.dataset.from === 'oppHand') {
          const hm = pendingHotMic;
          pendingHotMic = null;
          playerMove({ kind: 'power', cardId: hm, targetFrom: 'oppHand', targetCardId: id });
          return;
        }
        return; // ignore other clicks while choosing what to steal
      }
      // Choosing a target for a pending Teleprompter Typo.
      if (pendingTypo) {
        if (btn.dataset.power) {
          pendingTypo = null; // clicking a power-up cancels targeting
          render();
          return;
        }
        const from = btn.dataset.from as 'pool' | 'hand';
        const typoId = pendingTypo;
        pendingTypo = null;
        playerMove({ kind: 'power', cardId: typoId, targetFrom: from, targetCardId: id });
        return;
      }
      if (btn.dataset.power) {
        if (btn.dataset.effect === 'typo') {
          pendingTypo = id; // enter target-selection mode
          render();
          return;
        }
        if (btn.dataset.effect === 'hotmic') {
          pendingHotMic = id; // reveal their hand and pick a card to steal
          render();
          return;
        }
        playerMove({ kind: 'power', cardId: id });
        return;
      }
      const from = btn.dataset.from as 'pool' | 'hand';
      playerMove({ kind: 'take', from, cardId: id });
    });
  });
  app.querySelector<HTMLButtonElement>('#end')?.addEventListener('click', () => {
    pendingTypo = null;
    pendingHotMic = null;
    playerMove({ kind: 'end' });
  });
  app.querySelector<HTMLButtonElement>('#voicetoggle')?.addEventListener('click', (e) => {
    setVoiceMuted(!voiceMuted());
    if (voiceMuted()) stopSpeaking(); // silence the statement being read right now, too
    // Update in place — no re-render mid-FX. (Muted resolutions fall back to the classic
    // chip-by-chip timing automatically: speakStatement returns a non-live handle.)
    const btn = e.currentTarget as HTMLButtonElement;
    btn.textContent = voiceMuted() ? '🔇 SOUND OFF' : '🔊 SOUND ON';
    btn.classList.toggle('off', voiceMuted());
    btn.setAttribute('aria-pressed', String(!voiceMuted()));
  });
  app.querySelector<HTMLButtonElement>('#ackSabotage')?.addEventListener('click', () => {
    sabotageQueue.shift(); // dismiss this one; the next queued sabotage (if any) shows, banner stays
    render();
  });
  app.querySelector<HTMLButtonElement>('#period')?.addEventListener('click', () => {
    pendingTypo = null;
    pendingHotMic = null;
    playerMove({ kind: 'take', from: 'period', cardId: PERIOD.id });
  });
  app.querySelector<HTMLButtonElement>('#next')?.addEventListener('click', () => {
    if (!game.awaitingNext || resolving) return; // let the resolution FX finish first
    pendingTypo = null;
    pendingHotMic = null;
    nextQuestion(game);
    resetRoundFx(); // fresh round — clear the deferred-score bookkeeping
    pendingQuestionCard = true; // show the next-question card before play resumes
    render();
    // driveAI deferred until the card is dismissed (even questions open on the AI's turn)
  });
  app.querySelector<HTMLButtonElement>('#questionGo')?.addEventListener('click', () => {
    pendingQuestionCard = false; // dismiss the question card and start the round
    markQuestionStart();
    render();
    driveAI();
  });
  app.querySelector<HTMLButtonElement>('#tutorialGotIt')?.addEventListener('click', () => {
    tutorialIntroSeen = true; // dismiss the welcome modal; the hint banner takes over
    render();
  });
  app.querySelector<HTMLButtonElement>('#tutorialSkip')?.addEventListener('click', () => {
    jlog('tutorialSkip', jwhere());
    tutorialSkipped = true; // opt out from the welcome modal — freeform Q1, no hints/gating
    tutorialIntroSeen = true;
    render();
  });
  app.querySelector<HTMLButtonElement>('#tutSkip')?.addEventListener('click', () => {
    jlog('tutorialSkip', jwhere());
    tutorialSkipped = true; // opt out mid-walkthrough — hints and gating vanish
    render();
  });
  app.querySelector<HTMLButtonElement>('#cancelHotMic')?.addEventListener('click', () => {
    pendingHotMic = null; // dismiss the steal dialog without taking a card
    render();
  });
  app.querySelector<HTMLButtonElement>('#toReward')?.addEventListener('click', () => {
    runScreen = 'reward'; // win acknowledged — now show the card draft
    render();
  });
  app.querySelector<HTMLButtonElement>('#awardHintGot')?.addEventListener('click', finishRewards);
  app.querySelector<HTMLButtonElement>('#upgradeRevealGo')?.addEventListener('click', () => {
    // Resume the reward-queue drain exactly like a card pick would.
    upgradeReveal = null;
    if (rewardQueue.length) {
      runScreen = 'reward';
      render();
    } else if (!awardHintSeen) {
      awardHintSeen = true;
      runScreen = 'awardhint';
      render();
    } else {
      finishRewards();
    }
  });
  app.querySelector<HTMLButtonElement>('#consultantConfirm')?.addEventListener('click', consultantConfirmCuts);
  app.querySelector<HTMLButtonElement>('#upgradeConfirm')?.addEventListener('click', consultantConfirmUpgrades);
  app.querySelector<HTMLButtonElement>('#consultantSkip')?.addEventListener('click', consultantSkip);
  app.querySelectorAll<HTMLButtonElement>('.consultant-service').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!consultant) return;
      const svc = btn.dataset.service;
      consultantSel = new Set();
      if (svc === 'newcards') {
        consultantNewTalkingPoints(); // no sub-screen — straight to the draft
        return;
      }
      consultant.service = svc === 'upgrade' ? 'upgrade' : 'trim';
      render();
    });
  });
  app.querySelector<HTMLButtonElement>('#consultantBack')?.addEventListener('click', () => {
    if (!consultant) return;
    consultant.service = 'menu';
    consultantSel = new Set();
    render();
  });
  app.querySelector<HTMLButtonElement>('#restart')?.addEventListener('click', (e) => {
    // Runs now survive reloads, so a stray tap here is the only way to lose one — confirm it.
    // A second tap within a few seconds confirms (in-page, not window.confirm: sandboxed
    // embeds such as a hosted preview page silently refuse native dialogs).
    if (Date.now() - abandonArmedAt > ABANDON_CONFIRM_MS) {
      abandonArmedAt = Date.now();
      const btn = e.currentTarget as HTMLButtonElement;
      const label = btn.textContent;
      btn.textContent = 'Tap again to abandon the run';
      window.setTimeout(() => {
        if (btn.isConnected) btn.textContent = label;
      }, ABANDON_CONFIRM_MS);
      return;
    }
    abandonArmedAt = 0;
    jlog('abandon', { ...jwhere(), bar: Math.round(game.bar) });
    newRun();
  });
  app.querySelector<HTMLButtonElement>('#dumplog')?.addEventListener('click', downloadDebugLog);
  app.querySelector<HTMLButtonElement>('#dumplogEnd')?.addEventListener('click', downloadDebugLog);
  app.querySelector<HTMLButtonElement>('#newrun')?.addEventListener('click', newRun);
  app.querySelector<HTMLButtonElement>('#beginTutorial')?.addEventListener('click', () => {
    runScreen = 'select'; // tutorial dismissed — choose a candidate, then the ladder
    render();
  });
  app.querySelectorAll<HTMLButtonElement>('.char-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      run.character = btn.dataset.char ?? null;
      jlog('run', { character: run.character });
      runScreen = 'map'; // candidate chosen — on to the campaign ladder
      render();
    });
  });
  app.querySelectorAll<HTMLButtonElement>('[data-star]').forEach((b) =>
    b.addEventListener('click', () => toggleStarFor(b.dataset.star as 'you' | 'them')),
  );
  app.querySelector<HTMLButtonElement>('#hallOpen')?.addEventListener('click', openHall);
  app.querySelector<HTMLButtonElement>('#appeal')?.addEventListener('click', doAppeal);
  app.querySelector<HTMLButtonElement>('#fourWayOpen')?.addEventListener('click', startFourWay);
  app.querySelector<HTMLButtonElement>('#unlockToggle')?.addEventListener('click', () => {
    setUnlockAll(!unlockAll);
    render();
  });
  app.querySelectorAll<HTMLButtonElement>('[data-jump]').forEach((b) =>
    b.addEventListener('click', () => jumpToRung(Number(b.dataset.jump))),
  );
  app.querySelector<HTMLButtonElement>('#beginDebate')?.addEventListener('click', () => {
    runScreen = null; // dismiss the map and step onto the debate stage
    jlog('debate', {
      debate: run.rung + 1,
      opponent: game.opponent?.id,
      crowdLoves: game.crowd?.loves, // hidden from the player — here for analysis
      earnedCards: run.bonus.length,
      relics: run.relics,
    });
    markQuestionStart();
    // Open with the question card — except the tutorial's Q1, which has its own welcome modal.
    pendingQuestionCard = !(run.rung === 0 && game.round === 1);
    render();
    if (!pendingQuestionCard) driveAI(); // (debate 1 opens player-first, but stay robust if that changes)
  });

  wireCarousels();
}

// --- flickable card rails: chevrons scroll the row; dots reflect/seek scroll position.
// Arrows + dots auto-hide when a row doesn't overflow. Touch/trackpad swipe works natively
// on the .cards overflow-x; this adds the desktop affordance + a "there's more" cue.
function updateRail(car: HTMLElement): void {
  const cards = car.querySelector<HTMLElement>('.cards');
  const dots = car.querySelector<HTMLElement>('.rail-dots');
  const prev = car.querySelector<HTMLButtonElement>('.rail-arrow.prev');
  const next = car.querySelector<HTMLButtonElement>('.rail-arrow.next');
  if (!cards) return;
  const overflow = cards.scrollWidth - cards.clientWidth;
  const has = overflow > 4;
  car.classList.toggle('has-overflow', has);
  // pages by viewport width; dots are a coarse position cue, not an exact card count
  const pages = has ? Math.max(2, Math.ceil(cards.scrollWidth / cards.clientWidth)) : 0;
  if (dots && dots.childElementCount !== pages) {
    dots.innerHTML = Array.from({ length: pages }, () => '<span class="dot"></span>').join('');
  }
  const cur = pages ? Math.round((cards.scrollLeft / overflow) * (pages - 1)) : 0;
  dots?.querySelectorAll('.dot').forEach((d, i) => d.classList.toggle('on', i === cur));
  const atStart = cards.scrollLeft <= 2;
  const atEnd = cards.scrollLeft >= overflow - 2;
  cards.classList.toggle('at-start', has && atStart); // fade only the far edge that has more
  cards.classList.toggle('at-end', has && atEnd);
  if (prev) prev.disabled = atStart;
  if (next) next.disabled = atEnd;
}

let railResizeWired = false;
function wireCarousels(): void {
  app.querySelectorAll<HTMLElement>('.carousel').forEach((car) => {
    const cards = car.querySelector<HTMLElement>('.cards');
    if (!cards) return;
    const step = (dir: number) => cards.scrollBy({ left: dir * cards.clientWidth * 0.8, behavior: 'smooth' });
    car.querySelector<HTMLButtonElement>('.rail-arrow.prev')?.addEventListener('click', () => step(-1));
    car.querySelector<HTMLButtonElement>('.rail-arrow.next')?.addEventListener('click', () => step(1));
    cards.addEventListener('scroll', () => updateRail(car), { passive: true }); // dies with the node on re-render
    updateRail(car);
  });
  // Recompute overflow/dots on viewport changes (no re-render, so no rebinding).
  if (!railResizeWired) {
    railResizeWired = true;
    window.addEventListener('resize', () => app.querySelectorAll<HTMLElement>('.carousel').forEach(updateRail));
  }
}

function fxWait(ms: number): Promise<void> {
  return new Promise((res) => (fxSkip ? res() : window.setTimeout(res, ms)));
}

/** The resolution juice, driven by the narration when it's audible: the narrator reads the
 * judged line, each spoken word-group brightens as it's read, and the grading chips pop ON the
 * words as you hear them; whatever narration didn't anchor (flag chips, muted runs, failed
 * clips) lands in sequence after. Then the count-up + flourish. Pure presentation — no engine
 * state. Click anywhere to fast-forward (cuts the voice too). */
async function playResolutionFx(side: 'you' | 'them', r: Reaction): Promise<void> {
  const podium = app.querySelector<HTMLElement>(`.podium.${side}`);
  const speech = podium?.querySelector<HTMLElement>('.speech');
  if (!podium || !speech) return;
  resolving = true;
  fxSkip = false;
  const line = (side === 'you' ? game.player : game.ai).line;

  // Word span per line index: judgedSpeechHtml emits one `.w` span per NON-EMPTY display word,
  // in order — walk displayWords to map card positions onto those spans.
  const spans = [...speech.querySelectorAll<HTMLElement>('.w')];
  const spanFor: (HTMLElement | undefined)[] = [];
  {
    const words = displayWords(line);
    let si = 0;
    words.forEach((w, i) => (spanFor[i] = w ? spans[si++] : undefined));
  }

  // `fx-show` turns word markup ON only for the duration of the FX — removed at the end so the
  // statement reverts to a single color + font (clean to screenshot/share).
  const strip = podium.querySelector<HTMLElement>('.fx-strip');
  strip?.classList.add('fx-running');
  speech.classList.add('fx-show', 'fx-dim'); // words start dim, brighten as they're spoken/graded
  const chips = strip ? [...strip.querySelectorAll<HTMLElement>('.fx-chip')] : [];

  // Each chip's anchor = the line index whose narration should pop it (phrase chips on their
  // phrase's first word, the combo on its junction, the finisher on the finisher). Flag chips
  // (off-topic / rambling / WHAT??) have no anchor and land after the narration.
  const chipAnchor = new Map<HTMLElement, number>();
  for (const chip of chips) {
    const hi = chip.getAttribute('data-hit');
    if (hi !== null) {
      const h = (r.breakdown ?? [])[Number(hi)];
      if (h) chipAnchor.set(chip, h.span?.[0] ?? h.tokenIdx);
    } else if (chip.classList.contains('combo')) {
      const first = Math.min(...(r.comboChips ?? []).map((c) => c.tokenIdx));
      if (Number.isFinite(first)) chipAnchor.set(chip, first);
    } else if (chip.classList.contains('finisher')) {
      const idx = line.findIndex((c) => c.role === 'intensifier');
      if (idx >= 0) chipAnchor.set(chip, idx);
    }
  }
  const fired = new Set<HTMLElement>();
  const fireChip = (chip: HTMLElement) => {
    if (fired.has(chip)) return;
    fired.add(chip);
    chip.classList.add('show');
    const hi = chip.getAttribute('data-hit');
    if (hi !== null) speech.querySelectorAll<HTMLElement>(`[data-hit="${hi}"]`).forEach((w) => w.classList.add('lit'));
    else if (chip.classList.contains('confused')) {
      speech.querySelectorAll<HTMLElement>('.w.confused').forEach((w) => w.classList.add('lit'));
      speech.querySelector<HTMLElement>('.fx-stamp')?.classList.add('show'); // big "WHAT??" pops over the line
    } else if (chip.classList.contains('combo')) speech.querySelectorAll<HTMLElement>('.w.wchip').forEach((w) => w.classList.add('lit'));
    else if (chip.classList.contains('finisher')) speech.querySelectorAll<HTMLElement>('.w.finisher').forEach((w) => w.classList.add('lit'));
  };

  // The narration drives the show: as each card's clip starts, its words brighten and any chip
  // anchored at (or before — clips can be skipped) that position pops.
  const voice = speakStatement(line, (i) => {
    if (fxSkip) return;
    spanFor[i]?.classList.add('lit');
    for (const [chip, anchor] of chipAnchor) if (anchor <= i) fireChip(chip);
  });
  // Click anywhere to fast-forward — but ARM it only after a grace period, so the click that
  // ended the turn (or a reflexive click toward the Next button when you finish second) doesn't
  // instantly skip the animation. (That was the "player FX sometimes doesn't play" bug.)
  let skipArmed = false;
  const armTimer = window.setTimeout(() => (skipArmed = true), 500);
  const skip = (e: Event) => {
    // The mute button must not double as a fast-forward (this fires on document CAPTURE, so the
    // button can't stopPropagation its way out — exempt it here).
    if ((e.target as HTMLElement | null)?.closest?.('.voice-toggle')) return;
    if (skipArmed) {
      fxSkip = true;
      voice.stop();
    }
  };
  document.addEventListener('pointerdown', skip, true);

  await fxWait(160);
  if (voice.live) await voice.done;
  // Whatever the narration didn't pop — flag chips, everything on a muted/skipped run — lands
  // in the classic chip-by-chip sequence.
  for (const chip of chips) {
    if (fired.has(chip)) continue;
    fireChip(chip);
    await fxWait(FX_STEP);
  }

  // The one number on screen: count it up from zero as the needle settles.
  const tally = podium.querySelector<HTMLElement>('.fx-tally');
  if (tally) {
    const target = r.delta;
    const steps = 12;
    for (let i = 1; i <= steps && !fxSkip; i++) {
      tally.textContent = fmtDelta((target * i) / steps);
      await fxWait(26);
    }
    tally.textContent = fmtDelta(target);
    tally.classList.add('pop');
  }

  flourish(side, r);
  await fxWait(fxSkip ? 0 : 240);

  window.clearTimeout(armTimer);
  document.removeEventListener('pointerdown', skip, true);
  speech.classList.remove('fx-show', 'fx-dim'); // statement returns to plain, single-color text
  strip?.classList.remove('fx-running');
  resolving = false;
}

/** Screen shake + a flash, scaled to the swing — celebratory for a win, a thud for a bomb. */
function flourish(side: 'you' | 'them', r: Reaction): void {
  const stage = app.querySelector<HTMLElement>('.stage');
  const mag = Math.abs(r.delta);
  if (!stage || mag < 4) return;
  const cls = mag >= 12 ? 'fx-shake-lg' : 'fx-shake-sm';
  const tone = r.delta > 0 ? (side === 'you' ? 'fx-cheer' : '') : 'fx-boo';
  stage.classList.add(cls);
  if (tone) stage.classList.add(tone);
  window.setTimeout(() => stage.classList.remove('fx-shake-lg', 'fx-shake-sm', 'fx-cheer', 'fx-boo'), 700);
}

// Clear the deferred-FX bookkeeping at the start of a fresh round / debate.
function resetRoundFx(): void {
  pendingFx = null;
  fxShownSides.clear();
}

// Both speakers have finished (or the debate just ended): reveal + animate the earlier speaker
// first, then the one who just finished, then show the round summary. Deferring the first
// speaker's readout to here is what keeps the podiums compact while the second player builds.
async function playRoundFx(secondSide: 'you' | 'them'): Promise<void> {
  const order: ('you' | 'them')[] =
    pendingFx && pendingFx !== secondSide ? [pendingFx, secondSide] : [secondSide];
  pendingFx = null;
  // Hold the round-summary panel (show the "votes coming in" placeholder) while we animate — for a
  // normal round AND a debate-ending one. Deferring the end screen (checkDebateEnd, below) until the
  // FX finishes is what keeps the defeat/result screen from sitting OVER the animation (the flicker).
  if (!runScreen) fxHoldSummary = true;
  for (const side of order) {
    const r = side === 'you' ? game.player.lastReaction : game.ai.lastReaction;
    if (!r) continue;
    fxShownSides.add(side); // reveal THIS podium's score (chips stay hidden until the FX pops them)
    render();
    await playResolutionFx(side, r);
  }
  // Animation done — NOW decide the end screen (win → 'result', loss/tie → 'defeat'), so it appears
  // exactly once, after the FX, instead of flickering behind it.
  checkDebateEnd();
  fxHoldSummary = false;
  render(); // reveal the round summary / result / defeat now that both have animated
}

function pWait(ms: number): Promise<void> {
  return new Promise((res) => (playFxSkip ? res() : window.setTimeout(res, ms)));
}

/** Stage a just-played card: glow it in its row (the AI's pool grab wears a TAKEN! stamp —
 * the contested-pool lesson made visible), whisk it toward its speaker's podium, then flash
 * its words onto the teleprompter one at a time. The move is ALREADY applied — phases 1–2
 * animate the stale pre-render DOM (where the card still sits), phase 3 renders the new state
 * with the appended words marked. Any tap fast-forwards. */
async function playCardFx(side: 'you' | 'them', cardId: string, cardIdx: number): Promise<void> {
  playFxBusy = true;
  playFxSkip = false;
  const skip = () => (playFxSkip = true);
  document.addEventListener('pointerdown', skip, true);
  const btn = app.querySelector<HTMLElement>(`.card[data-id="${cardId}"]`);
  if (btn && !playFxSkip) {
    // AI hand plays have no visible button (their hand is hidden) — they skip to the word flash.
    btn.classList.add('played', side === 'them' ? 'by-them' : 'by-you');
    await pWait(side === 'them' ? PLAY_FX.grab : PLAY_FX.hold); // linger on the grab so the theft reads
    btn.classList.add('whisk');
    await pWait(PLAY_FX.whisk);
  }
  playFxMark = { side, cardIdx };
  render();
  const words = [...app.querySelectorAll<HTMLElement>(`.podium.${side} .speech .nw`)];
  for (const w of words) {
    w.classList.add('lit');
    await pWait(PLAY_FX.word);
  }
  await pWait(PLAY_FX.settle);
  playFxMark = null;
  // No re-render needed: an unlit `.nw` span is unstyled, so the line reads as plain text again.
  app.querySelectorAll<HTMLElement>(`.podium.${side} .speech .nw`).forEach((w) => w.classList.remove('lit'));
  document.removeEventListener('pointerdown', skip, true);
  playFxBusy = false;
}

async function playerMove(move: Move): Promise<void> {
  if (game.winner || game.awaitingNext || game.turn !== 'player' || aiThinking || resolving || playFxBusy) return;
  const wasSpeaking = !game.player.done;
  maxPauseMs = Math.max(maxPauseMs, Date.now() - turnGivenAt);
  if (move.kind === 'power') jlog('power', { by: 'you', effect: game.player.hand.find((c) => c.id === move.cardId)?.effect, ...jwhere() });
  applyMove(game, move);
  if (move.kind === 'take') grabLessonPending = false; // played on — the pool lesson has been read
  // Resolved (done flipped true) covers ending the turn AND playing a finisher (a `take`, not `end`).
  const justResolved = wasSpeaking && game.player.done && !!game.player.lastReaction;
  if (justResolved) {
    recordPlayerStatement(game.player.lastReaction!); // tally for post-debate achievements
    jlogStatement('you');
    const st = makeStar('you');
    if (st) run.topLines = keepTopLines(run.topLines, st);
    evalMidAwards(game.player.lastReaction!); // queue any mid-debate awards (shown after the FX)
    trackBar();
  }
  // (game.winner is set by the engine in applyMove; the END SCREEN is deferred to playRoundFx so it
  // doesn't sit over the resolution animation — that was the post-loss flicker.)
  if (justResolved && (game.ai.done || game.awaitingNext || game.winner)) {
    if (!runScreen) fxHoldSummary = true; // hold the panel so the card area doesn't flash before the FX
    render();
    await playRoundFx('you'); // player finished the exchange (or won outright) → animate, then reveal
    if (maybeShowMidAwards()) return; // mid-debate draft is showing — driveAI resumes after it drains
  } else {
    if (justResolved) pendingFx = 'you'; // finished first → wait for the opponent before scoring
    // A non-resolving take (a finisher take resolves — the resolution FX owns that moment)
    // gets the staged play: highlight → whisk → words flash onto your teleprompter.
    if (move.kind === 'take' && move.from !== 'period' && !game.player.done && !game.winner) {
      await playCardFx('you', move.cardId, game.player.line.length - 1);
    } else {
      render();
    }
  }
  driveAI();
}

function driveAI(): void {
  if (game.winner || game.awaitingNext || game.turn !== 'ai' || game.ai.done || resolving) {
    aiThinking = false;
    return;
  }
  aiThinking = true;
  render();
  window.setTimeout(async () => {
    const wasAiSpeaking = !game.ai.done;
    const move = aiTurn(game, { maxExtend: aiMaxExtend }); // difficulty rises up the ladder
    if (move.kind === 'power') jlog('power', { by: 'them', effect: game.ai.hand.find((c) => c.id === move.cardId)?.effect, ...jwhere() });
    applyMove(game, move);
    aiThinking = false;
    turnGivenAt = Date.now();
    const justResolved = wasAiSpeaking && game.ai.done && !!game.ai.lastReaction;
    if (justResolved) jlogStatement('them');
    if (justResolved) trackBar(); // the bar may bottom out right after the AI speaks (Comeback Kid)
    // (end screen deferred to playRoundFx so it doesn't flicker behind the resolution animation)
    if (justResolved && (game.player.done || game.awaitingNext || game.winner)) {
      if (!runScreen) fxHoldSummary = true; // hold the panel so the card area doesn't flash before the FX
      render();
      await playRoundFx('them'); // AI finished the exchange → animate, then reveal the end screen
      if (maybeShowMidAwards()) return; // mid-debate awards earned this round (player spoke first)
    } else {
      if (justResolved) pendingFx = 'them'; // finished first → hold its score until the player ends
      if (move.kind === 'take' && move.from !== 'period' && !game.ai.done && !game.winner) {
        // Q1 tutorial: the AI's FIRST pool grab is the teachable moment for the contested
        // pool — queue the one-time lesson for the player's next coaching-panel step.
        if (move.from === 'pool' && run.rung === 0 && game.round === 1 && !tutorialSkipped && !grabLessonShown) {
          grabLessonShown = true;
          grabLessonPending = true;
        }
        await playCardFx('them', move.cardId, game.ai.line.length - 1);
      } else {
        render();
      }
    }
    driveAI(); // keep going if the AI still holds the turn (player already ended)
  }, game.player.done ? AI_THINK_SOLO : AI_THINK);
}

// A gilded broadcast frame hugging the viewport edge, with corner flourishes. Injected ONCE
// (outside #app, so render()'s innerHTML churn never touches it); pointer-events:none, below modals.
const CORNER_SVG = `<svg viewBox="0 0 48 48" aria-hidden="true">
  <g fill="none" stroke="#e8c069" stroke-linecap="round">
    <path d="M4 22 L4 4 L22 4" stroke-width="2"/>
    <path d="M11 26 Q11 11 26 11" stroke-width="1.4" opacity="0.7"/>
  </g>
  <circle cx="4" cy="4" r="2.4" fill="#e8c069"/>
</svg>`;
const broadcastFrame = document.createElement('div');
broadcastFrame.className = 'broadcast-frame';
broadcastFrame.setAttribute('aria-hidden', 'true');
broadcastFrame.innerHTML = ['tl', 'tr', 'bl', 'br'].map((c) => `<span class="corner ${c}">${CORNER_SVG}</span>`).join('');
document.body.appendChild(broadcastFrame);

// --- the hidden playtest-journal screen. Its own element OUTSIDE #app, so the game's render()
// churn (AI turns keep playing behind it) never wipes a half-typed note.
const esc = (t: string) => t.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
const journalEl = document.createElement('div');
document.body.appendChild(journalEl);
let journalMsg = '';

function journalFileName(): string {
  return `puppies-playtest-${new Date().toISOString().slice(0, 10)}.json`;
}
function journalJson(): string {
  return JSON.stringify({ exported: new Date().toISOString(), summary: summarize(journal.entries()), entries: journal.entries() }, null, 1);
}

function openJournal(): void {
  const entries = journal.entries();
  const sm = summarize(entries);
  const pct = (n: number) => (sm.statements ? `${Math.round((100 * n) / sm.statements)}%` : '—');
  const day = (t?: number) => (t ? new Date(t).toLocaleString() : '—');
  const lines = (xs: JournalSummary['best']) =>
    xs.length ? xs.map((b) => `<li><b>${b.delta > 0 ? '+' : ''}${b.delta}</b> ${b.who ? `<i>${esc(b.who)}</i> ` : ''}“${esc(b.text)}”</li>`).join('') : '<li>—</li>';
  journalEl.innerHTML = `<div class="modal-backdrop journal-screen"><div class="modal">
    <div class="modal-title">📓 Playtest journal</div>
    <p class="j-meta">${sm.entries} entries · ${day(sm.from)} → ${day(sm.to)} · ${Math.round(journal.sizeChars() / 1024)} KB</p>
    <div class="j-stats">
      <span>Sessions <b>${sm.sessions}</b></span><span>Runs <b>${sm.runs}</b></span>
      <span>Debates <b>${sm.debates}</b></span><span>Won/lost <b>${sm.won}/${sm.lost}</b></span>
      <span>Furthest <b>debate ${sm.furthestDebate || '—'}</b></span><span>Statements <b>${sm.statements}</b></span>
      <span>Confused <b>${pct(sm.confused)}</b></span><span>Run-ons <b>${pct(sm.runOns)}</b></span>
      <span>Off-topic <b>${pct(sm.offTopic)}</b></span><span>Avg score <b>${sm.avgDelta.toFixed(1)}</b></span>
      <span>Avg time/statement <b>${Math.round(sm.avgSecs)}s</b></span>
      <span>Stars <b>${sm.stars}</b></span><span>Recounts won/asked <b>${sm.appealsWon}/${sm.appeals}</b></span>
    </div>
    <label class="j-row">Now playing: <input id="jTester" value="${esc(journal.tester())}" placeholder="tester's name (optional)" autocomplete="off"></label>
    <div class="j-row"><textarea id="jNote" rows="2" placeholder="Add a note — what did they laugh at, where did they get stuck?"></textarea>
      <button class="ghost" id="jAddNote">Add note</button></div>
    <div class="j-actions">
      <button class="action" id="jShare">Share…</button>
      <button class="ghost" id="jCopy">Copy</button>
      <button class="ghost danger" id="jClear">Clear journal</button>
      <button class="ghost" id="jClose">Close</button>
    </div>
    ${journalMsg ? `<p class="j-msg">${esc(journalMsg)}</p>` : ''}
    <div class="j-scroll">
      <h4>Best lines</h4><ol>${lines(sm.best)}</ol>
      ${sm.worst.length ? `<h4>Worst lines</h4><ol>${lines(sm.worst)}</ol>` : ''}
      <h4>Recent activity</h4>
      <ul class="j-recent">${entries.slice(-60).reverse().map((e) => `<li><span>${new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span> ${esc(describeEntry(e))}</li>`).join('') || '<li>Nothing yet.</li>'}</ul>
    </div>
  </div></div>`;
  const $ = <T extends HTMLElement>(id: string) => journalEl.querySelector<T>(`#${id}`)!;
  const refresh = (msg = '') => {
    journalMsg = msg;
    openJournal();
  };
  $('jTester').addEventListener('change', (e) => journal.setTester((e.target as HTMLInputElement).value.trim()));
  $('jAddNote').addEventListener('click', () => {
    const text = $<HTMLTextAreaElement>('jNote').value.trim();
    if (!text) return;
    jlog('note', { text, ...jwhere() });
    refresh('Note added.');
  });
  $('jShare').addEventListener('click', async () => {
    const json = journalJson();
    const file = new File([json], journalFileName(), { type: 'application/json' });
    try {
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: 'Playtest journal' });
      else if (navigator.share) await navigator.share({ title: 'Playtest journal', text: json });
      else {
        const a = document.createElement('a'); // desktop fallback: a plain download
        a.href = URL.createObjectURL(file);
        a.download = file.name;
        a.click();
        URL.revokeObjectURL(a.href);
      }
      refresh('Shared.');
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') refresh('Share failed — try Copy instead.');
    }
  });
  $('jCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(journalJson());
      refresh('Copied the whole journal — paste it into a note, email or message.');
    } catch {
      refresh('Copy failed — try Share instead.');
    }
  });
  $('jClear').addEventListener('click', () => {
    if (!confirm(`Permanently erase all ${entries.length} journal entries? Share a copy first if you want to keep them.`)) return;
    journal.clear();
    refresh('Journal cleared.');
  });
  $('jClose').addEventListener('click', () => {
    journalMsg = '';
    journalEl.innerHTML = '';
    if (location.hash === '#journal') history.replaceState(null, '', location.pathname + location.search);
  });
}

/** The all-time wall: every line starred on this device, newest first. */
function openHall(): void {
  const all = loadHall().slice().reverse();
  journalEl.innerHTML = `<div class="modal-backdrop journal-screen hall-screen"><div class="modal">
    <div class="modal-title" style="color:var(--gold)">🏆 Hall of Fame</div>
    <p class="j-meta">${all.length} line${all.length === 1 ? '' : 's'} starred on this device</p>
    <div class="j-scroll">${all.map((st) => quoteHtml(st, true)).join('') || '<p>Nothing starred yet.</p>'}</div>
    <div class="j-actions"><button class="action" id="hallClose">Close</button></div>
  </div></div>`;
  journalEl.querySelector('#hallClose')!.addEventListener('click', () => (journalEl.innerHTML = ''));
}

// Hidden entrance: tap the game title 5 times within 3 seconds (on any screen that shows it).
let titleTaps: number[] = [];
app.addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('h1')) return;
  const now = Date.now();
  titleTaps = [...titleTaps.filter((t) => now - t < 3000), now];
  if (titleTaps.length >= 5) {
    titleTaps = [];
    openJournal();
  }
});

// Where people stop: note every time the page is hidden (app switch, lock, tab close).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') jlog('hide', jwhere());
});

// Resume a saved run if there is one; otherwise open on the tutorial, then the campaign map.
const resumed = restoreRun();
if (!resumed) runScreen = 'tutorial';
jlog('open', { resumed, ...jwhere(), ua: navigator.userAgent });
markQuestionStart();
render();
if (resumed) resumeAfterRestore();
if (location.hash === '#journal') openJournal();
if (location.hash === '#fourway') startFourWay();
