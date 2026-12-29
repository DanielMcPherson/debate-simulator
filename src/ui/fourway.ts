// The 4-way debate screen (prototype). A self-contained view: main.ts hands it the #app
// element, the player's run deck and portraits, and gets control back through onExit.
// Engine: src/engine/fourway.ts. Rules and why: CLAUDE.md "4-way debate".
import type { Card } from '../engine/types';
import {
  createFourWay,
  playerOptions,
  playerAdd,
  playerUndo,
  playerCanEnd,
  playerEnd,
  botSpeak,
  setAim,
  lineNeedsAim,
  nextQuestion,
  questionStatements,
  speakerNow,
  frontRunner,
  type FourWayState,
  type FourWayStatement,
} from '../engine/fourway';
import { canAppend } from '../engine/grammar';
import { cardLabel, displayWords } from '../engine/morphology';

export interface FourWayMount {
  app: HTMLElement;
  playerDeck: Card[];
  playerName: string;
  playerPortrait?: string;
  portraitOf: (opponentId: string) => string | undefined;
  onExit: () => void;
}

const ROLE: Record<Card['role'], string> = {
  np: 'Noun',
  predicate: 'Verb',
  connector: 'Connector',
  modifier: 'Aside',
  intensifier: 'Finisher',
  powerup: 'Action',
};
const BOT_PAUSE_MS = 1500;
const LABEL: Record<string, string> = {
  cheers: '🎉 Cheers!',
  approve: '👏 Applause',
  neutral: '😐 Shrugs',
  disapprove: '😒 Groans',
  boos: '🍅 Boos!',
  confused: '🤔 Huh?',
  Silence: '🦗 Silence',
};
const pts = (n: number) => (Math.abs(n) < 1 ? Math.abs(n).toFixed(1) : Math.abs(n).toFixed(0));

export function openFourWay(m: FourWayMount): void {
  let state: FourWayState = createFourWay({ playerDeck: m.playerDeck, playerName: m.playerName });
  let screen: 'intro' | 'debate' | 'end' = 'intro';
  let timer: number | undefined;

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const nameOf = (i: number) => (i === 0 ? 'You' : state.candidates[i].name);
  const pic = (i: number) => (i === 0 ? m.playerPortrait : m.portraitOf(state.candidates[i].id));

  function schedule(): void {
    window.clearTimeout(timer);
    if (screen !== 'debate') return;
    if (state.winner !== undefined) {
      screen = 'end';
      render();
      return;
    }
    const now = speakerNow(state);
    if (now === undefined) return; // the question's recap is up; its button moves on
    if (now !== 0) {
      timer = window.setTimeout(() => {
        botSpeak(state);
        render();
        schedule();
      }, BOT_PAUSE_MS);
    }
  }

  function pollsHtml(): string {
    const r = state.rules;
    const lead = frontRunner(state);
    const now = speakerNow(state);
    const rows = state.candidates.map((c, i) => {
      const url = pic(i);
      const face = url ? `<img class="fw-face" src="${url}" alt="">` : `<div class="fw-face">🎤</div>`;
      const pct = Math.round(c.bar);
      const tags = [i === lead ? '<span class="fw-tag spot" title="Front-runner: attacks on them hit 1.5× harder">🔦 front-runner</span>' : '', i === now ? '<span class="fw-tag mic">🎙️ speaking</span>' : ''].join('');
      return `<div class="fw-poll${i === 0 ? ' you' : ''}${i === now ? ' now' : ''}">
        ${face}
        <div class="fw-poll-body">
          <div class="fw-poll-name">${esc(i === 0 ? `You (${state.candidates[0].name})` : c.name)} ${tags}</div>
          <div class="fw-bar"><div class="fw-fill" style="width:${Math.min(100, pct)}%"></div><div class="fw-line" style="left:${r.threshold}%"></div></div>
        </div>
        <div class="fw-pct">${pct}%</div>
      </div>`;
    });
    return `<div class="fw-polls">${rows.join('')}<div class="fw-poll-note">First to ${r.threshold}% wins on the spot. Otherwise the best poll after question ${r.questions} wins.</div></div>`;
  }

  function effectsHtml(s: FourWayStatement): string {
    const parts = s.effects
      .slice()
      .sort((a, b) => (a.idx === s.speaker ? -1 : b.idx === s.speaker ? 1 : a.change - b.change))
      .map((e) => {
        const n = e.idx === 0 ? 'You' : state.candidates[e.idx].name;
        const sign = e.change > 0 ? '+' : '−';
        return `<span class="fw-eff ${e.change > 0 ? 'up' : 'down'}">${esc(n)} ${sign}${pts(e.change)}</span>`;
      });
    if (s.spotlight) parts.push('<span class="fw-eff spot">🔦 hit the front-runner</span>');
    if (s.flop) parts.push('<span class="fw-eff down">it flopped</span>');
    return parts.join(' ');
  }

  function sayHtml(s: FourWayStatement, latest = false): string {
    const aimed = s.aims.length >= state.candidates.length - 1 ? 'everyone' : s.aims.map((a) => esc(nameOf(a))).join(', ');
    const aim = s.aims.length ? `<span class="fw-aim">→ aimed at ${aimed}</span>` : '';
    return `<div class="fw-say${s.speaker === 0 ? ' you' : ''}${latest ? ' latest' : ''}">
      <div class="fw-say-who">${esc(nameOf(s.speaker))} <span class="fw-label">${LABEL[s.label] ?? esc(s.label)}</span> ${aim}</div>
      <div class="fw-say-text">“${esc(s.text)}”</div>
      <div class="fw-effs">${effectsHtml(s)}</div>
    </div>`;
  }

  /** This question's statements so far, in speaking order. */
  function thisQuestionHtml(): string {
    const said = questionStatements(state);
    return said.length ? `<div class="fw-feed">${said.map((x) => sayHtml(x)).join('')}</div>` : '';
  }

  /** Everyone's answer to question q and how the polls moved over it. */
  function recapBody(q: number): string {
    const said = questionStatements(state, q);
    const start = state.qStartBars;
    const rows = state.candidates
      .map((c, i) => ({ c, i, d: c.bar - (start[i] ?? c.bar) }))
      .sort((a, b) => b.c.bar - a.c.bar)
      .map(({ c, i, d }) => {
        const sign = d > 0.05 ? `<span class="fw-eff up">+${pts(d)}</span>` : d < -0.05 ? `<span class="fw-eff down">−${pts(d)}</span>` : '<span class="fw-eff">no change</span>';
        return `<tr${i === 0 ? ' class="you"' : ''}><td>${esc(i === 0 ? 'You' : c.name)}</td><td>${Math.round(start[i] ?? c.bar)}% → <b>${Math.round(c.bar)}%</b></td><td>${sign}</td></tr>`;
      })
      .join('');
    return `<div class="fw-recap-q">“${esc(state.question)}”</div>
      <div class="fw-feed">${said.map((x) => sayHtml(x)).join('')}</div>
      <table class="fw-recap-polls"><tbody>${rows}</tbody></table>`;
  }

  function recapHtml(): string {
    return `<div class="modal-backdrop"><div class="modal fw-intro fw-recap">
      <div class="modal-title" style="color:var(--gold)">Question ${state.q + 1} of ${state.rules.questions}: the results</div>
      ${recapBody(state.q)}
      <button class="action" id="fwNext">Next question ▶</button>
    </div></div>`;
  }

  function cardBtn(c: Card): string {
    const ok = canAppend(state.line, c);
    return `<button class="card hand role-${c.role}" data-fwcard="${esc(c.id)}" ${ok ? '' : 'disabled'}>
      <span class="ctext">${esc(cardLabel(c))}</span><span class="banner">${ROLE[c.role]}</span></button>`;
  }

  function playAreaHtml(): string {
    const now = speakerNow(state);
    if (now !== 0) {
      const who = now === undefined ? '' : esc(state.candidates[now].name);
      return `<div class="fw-wait">💭 ${who} is speaking<span class="tdots"><span>.</span><span>.</span><span>.</span></span></div>`;
    }
    const opts = playerOptions(state);
    const pills = opts
      .filter((o) => o.from === 'chip')
      .map((o) => {
        const ok = canAppend(state.line, o.card);
        const kind = o.card.side === 'opponent' ? 'rival' : 'self';
        return `<button class="fw-pill ${kind}" data-fwcard="${esc(o.card.id)}" ${ok ? '' : 'disabled'}>${esc(o.card.text ?? '')}</button>`;
      })
      .join('');
    const order: Card['role'][] = ['np', 'predicate', 'modifier', 'connector', 'intensifier'];
    const mine = opts
      .filter((o) => o.from !== 'chip')
      .sort((x, y) => order.indexOf(x.card.role) - order.indexOf(y.card.role))
      .map((o) => cardBtn(o.card))
      .join('');
    const words = displayWords(state.line).join(' ').replace(/\s+([.,])/g, '$1').trim();
    const aim = lineNeedsAim(state)
      ? `<div class="fw-aimq">Who is “my opponent”? ${[
          ...state.candidates.slice(1).map((c) => ({ id: c.id, label: c.name })),
          { id: 'all', label: 'All of them (half as hard)' },
        ]
          .map((x) => `<button class="fw-pill rival${state.aim === x.id ? ' on' : ''}" data-fwaim="${x.id}">${esc(x.label)}</button>`)
          .join('')}</div>`
      : '';
    return `<div class="fw-build">
      <div class="fw-line-now">${words ? esc(words) : '<span class="muted">Your turn. Name a rival to attack them, or talk yourself up.</span>'}</div>
      ${aim}
      <div class="fw-pills"><span class="fw-row-label">Talk about</span>${pills}</div>
      <div class="fw-cards">${mine}</div>
      <div class="fw-actions">
        <button class="ghost" id="fwUndo" ${state.line.length ? '' : 'disabled'}>↩ Take back</button>
        <button class="action" id="fwDeliver" ${playerCanEnd(state) ? '' : 'disabled'}>Deliver ▶</button>
      </div>
    </div>`;
  }

  function introHtml(): string {
    const rivals = state.candidates.slice(1).map((c) => esc(c.name)).join(', ');
    return `<div class="modal-backdrop"><div class="modal fw-intro">
      <div class="modal-title" style="color:var(--gold)">🎤 The 4-Way Debate</div>
      <p>A rematch: ${rivals} are back, all on one stage. Everyone has their own poll, starting at ${state.rules.start}%.</p>
      <ul class="fw-rules">
        <li><b>Talk yourself up</b> (praise or pandering) to raise your own poll.</li>
        <li><b>Name a rival</b> to attack them: their poll drops and yours rises a little. When you play a “my opponent” card, you pick which rival it means. “All of them” hits every rival half as hard.</li>
        <li><b>🔦 Spotlight:</b> attacks on the front-runner hit 1.5× harder. So does everyone else's.</li>
        <li><b>First to ${state.rules.threshold}%</b> wins on the spot. Otherwise the best poll after ${state.rules.questions} questions wins. Each question, the trailing candidates speak first and the front-runner last.</li>
        <li><b>New cards, just for this stage:</b> each question deals you a fresh hand of insults, boasts, nasty asides and finishers. Nobody can take them, so build the best line you can, and take a card back if you change your mind. No action cards.</li>
      </ul>
      <p class="muted">A prototype for testing. Nothing here affects your campaign.</p>
      <button class="action" id="fwStart">Take the stage ▶</button>
      <button class="ghost" id="fwExit">Back to the campaign</button>
    </div></div>`;
  }

  function endHtml(): string {
    const w = state.winner ?? -1;
    const won = w === 0;
    const title = w === -1 ? '🤝 A dead heat at the top' : won ? '🏆 You won the 4-way debate!' : `${esc(state.candidates[w].name)} wins the 4-way debate`;
    const how = state.byThreshold ? `${w === 0 ? 'You' : esc(state.candidates[w].name)} reached ${state.rules.threshold}% first.` : `Nobody reached ${state.rules.threshold}%, so the best final poll won.`;
    const standings = state.candidates
      .map((c, i) => ({ c, i }))
      .sort((a, b) => b.c.bar - a.c.bar)
      .map(({ c, i }) => `<li>${esc(i === 0 ? 'You' : c.name)}: ${Math.round(c.bar)}%</li>`)
      .join('');
    return `<div class="modal-backdrop"><div class="modal fw-intro">
      <div class="modal-title" style="color:var(--gold)">${title}</div>
      <p>${how}</p>
      <ol class="fw-rules">${standings}</ol>
      <details class="fw-last"><summary>The last question's answers</summary>${recapBody(state.q)}</details>
      <button class="action" id="fwAgain">Play another 4-way ▶</button>
      <button class="ghost" id="fwExit">Back to the campaign</button>
    </div></div>`;
  }

  function render(): void {
    const qLabel = `Question ${Math.min(state.q + 1, state.rules.questions)} of ${state.rules.questions}`;
    m.app.innerHTML = `
      <div class="title-sub fw-title">🎤 The 4-Way Debate (prototype)</div>
      <div class="fw-wrap">
        ${pollsHtml()}
        <div class="fw-stage">
          <div class="fw-question"><span class="fw-q">${qLabel} · ${esc(state.topicLabel)}</span><div>${esc(state.question)}</div></div>
          ${thisQuestionHtml()}
          ${screen === 'debate' ? playAreaHtml() : ''}
        </div>
        <button class="ghost fw-leave" id="fwExit2">Leave the 4-way debate</button>
      </div>
      ${screen === 'intro' ? introHtml() : ''}
      ${screen === 'end' ? endHtml() : ''}
      ${screen === 'debate' && state.awaitingNext ? recapHtml() : ''}
    `;
    wire();
  }

  function exit(): void {
    window.clearTimeout(timer);
    m.onExit();
  }

  function wire(): void {
    const q = <T extends HTMLElement>(sel: string) => m.app.querySelector<T>(sel);
    q('#fwStart')?.addEventListener('click', () => {
      screen = 'debate';
      render();
      schedule();
    });
    q('#fwAgain')?.addEventListener('click', () => {
      state = createFourWay({ playerDeck: m.playerDeck, playerName: m.playerName });
      screen = 'intro';
      render();
    });
    q('#fwExit')?.addEventListener('click', exit);
    q('#fwExit2')?.addEventListener('click', exit);
    q('#fwNext')?.addEventListener('click', () => {
      nextQuestion(state);
      render();
      schedule();
    });
    q('#fwUndo')?.addEventListener('click', () => {
      playerUndo(state);
      render();
    });
    q('#fwDeliver')?.addEventListener('click', () => {
      playerEnd(state);
      render();
      schedule();
    });
    m.app.querySelectorAll<HTMLButtonElement>('[data-fwaim]').forEach((b) =>
      b.addEventListener('click', () => {
        setAim(state, b.dataset.fwaim!);
        render();
      }),
    );
    m.app.querySelectorAll<HTMLButtonElement>('[data-fwcard]').forEach((b) =>
      b.addEventListener('click', () => {
        if (playerAdd(state, b.dataset.fwcard!)) render();
      }),
    );
  }

  render();
}
