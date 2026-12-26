import { describe, it, expect } from 'vitest';
import { renderSentence, displayWords, tidyCommas } from '../src/engine/morphology';
import { findDef, PERIOD } from '../src/data/cards';
import type { Card } from '../src/engine/types';

function cards(...ids: string[]): Card[] {
  return ids.map((id) => {
    if (id === 'c_period') return PERIOD;
    const c = findDef(id);
    if (!c) throw new Error(`no card ${id}`);
    return c;
  });
}

describe('comma tidy-up across cards', () => {
  it('no doubled comma when an aside follows a name that ends in a comma', () => {
    const s = renderSentence(cards('ms_opp', 'm_ugly', 'p_kick_pup'));
    expect(s).toBe('My opponent, bless their heart, who is ugly, just very ugly, kicks puppies.');
    expect(s).not.toMatch(/,\s*,/);
  });

  it('no doubled comma when one aside follows another', () => {
    const s = renderSentence(cards('s_opp', 'm_ugly', 'm_crook', 'p_kick_pup'));
    expect(s).not.toMatch(/,\s*,/);
    expect(s).toMatch(/just very ugly, who is as crooked/);
  });

  it('drops a comma inside a closing quote at the end of the sentence', () => {
    expect(renderSentence(cards('s_i', 'p_bed_with', 'pp_opp'))).toBe(
      'I am in bed with my opponent, described on card four as "the bad one".',
    );
  });

  it('drops that comma before a sentence-ending finisher too', () => {
    const s = renderSentence(cards('s_i', 'p_bed_with', 'pp_opp', 'vs_x_noquestions'));
    expect(s).toMatch(/"the bad one"\. No further questions/);
  });

  it('keeps the quoted comma when the sentence carries on', () => {
    const s = renderSentence(cards('pp_opp', 'p_kick_pup'));
    expect(s).toBe('My opponent, described on card four as "the bad one," kicks puppies.');
  });

  it('keeps the comma before a flowing "and" finisher', () => {
    const s = renderSentence(cards('ms_opp', 'm_ugly', 'p_kick_pup', 'x_guarantee'));
    expect(s).toMatch(/kicks puppies, and I personally guarantee it\.$/);
    expect(s).not.toMatch(/,\s*,/);
  });

  it('display words never put two commas side by side (what the live line shows)', () => {
    const words = displayWords(cards('ms_opp', 'm_ugly', 'p_kick_pup', 'c_period', 's_opp', 'p_kick_pup'));
    expect(words.join(' ')).not.toMatch(/,\s*,/);
    expect(words.join(' ')).not.toMatch(/,\s*\./);
  });

  it('tidyCommas handles bare word lists', () => {
    const w = ['Hi,', ', who', 'there,"', '. Done,'];
    tidyCommas(w);
    expect(w).toEqual(['Hi,', 'who', 'there"', '. Done']);
  });
});
