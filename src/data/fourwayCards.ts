// Cards written for the 4-WAY DEBATE only (2026-12-29, Daniel after his first plays: "use the
// 4-way debate as a chance to make new funny statements that haven't been available in the main
// game"). Nobody can steal a card here, so the fun is "what's the best statement I can assemble
// from these" — long, aimed lines like "Mayor Buck Passer, who I can tell you smells far worse in
// person than you would imagine, will destroy this great nation and would sell your children to a
// foreign sweatshop."
//
// The player's 4-way hand is dealt fresh from these each question (no campaign deck); rivals get
// a few of their own signature cards on top. Rival NAMES and the "everyone else" subject come from
// the name buttons (src/engine/fourway.ts nameChips), so this file holds no subjects of its own
// except the rotating "everyone else" wordings. Not in ALL/REWARDS: they never reach the 1v1 game.
import type { Card } from '../engine/types';

type Extra = { topics?: string[]; ceiling?: number };

/** A predicate that conjugates ("smell" → "smells"/"smell"). */
const pc = (id: string, lead: string, post: string, sentiment: number, e: Extra = {}): Card => ({
  id, role: 'predicate', lead, post, sentiment, topics: e.topics, ceiling: e.ceiling,
});
/** A predicate used verbatim for every subject (modal phrasings: "will…", "would…"). */
const pi = (id: string, text: string, sentiment: number, e: Extra = {}): Card => ({
  id, role: 'predicate', text, invariant: true, sentiment, topics: e.topics, ceiling: e.ceiling,
});
/** An aside written out in full, pronoun included ("who…", or an appositive "as crooked a…"). */
const aside = (id: string, text: string, sentiment: number, e: Extra = {}): Card => ({
  id, role: 'modifier', text, invariant: true, sentiment, topics: e.topics, ceiling: e.ceiling,
});
/** An aside whose verb agrees with the name it follows ("who has…" / "who have…"). */
const md = (id: string, lead: string, post: string, sentiment: number, e: Extra & { pre?: string } = {}): Card => ({
  id, role: 'modifier', lead, post, pre: e.pre, sentiment, rel: 'who', topics: e.topics, ceiling: e.ceiling,
});
const fin = (id: string, text: string, factor: number): Card => ({ id, role: 'intensifier', text, factor });

/** Insults: aim them with a rival's name (or "everyone else"). */
export const FW_ATTACKS: Card[] = [
  pi('fw_a_destroy', 'will destroy this great nation', -3, { topics: ['freedom'] }),
  pi('fw_a_sweatshop', 'would sell your children to a foreign sweatshop', -4, { topics: ['children'], ceiling: 4 }),
  pi('fw_a_houseplant', 'would lose a debate to a houseplant', -3, { topics: ['jackass'] }),
  pi('fw_a_map', "couldn't find this state on a map of this state", -3, { topics: ['record'] }),
  pc('fw_a_water', 'be', 'only here for the free bottled water', -2, { topics: ['opponent'] }),
  pc('fw_a_spokelast', 'agree', 'with whoever spoke last', -2, { topics: ['opponent'] }),
  pc('fw_a_sandwich', 'think', 'a filibuster is a kind of sandwich', -2, { topics: ['record'] }),
  pc('fw_a_tuesday', 'vote', 'against Tuesday', -2, { topics: ['jackass'] }),
  pc('fw_a_cereal', 'have', 'been reading answers off the back of a cereal box', -3, { topics: ['record'] }),
  pi('fw_a_tollbooth', 'would put a toll booth on the Fourth of July', -3, { topics: ['freedom'] }),
  pc('fw_a_cat', 'want', "to tax your grandmother's cat", -3, { topics: ['economy'] }),
  pi('fw_a_coupon', 'would trade our veterans for a coupon book', -4, { topics: ['security'], ceiling: 4 }),
  pc('fw_a_podium', 'be', 'the reason this debate needed a fourth podium', -2, { topics: ['opponent'] }),
  pc('fw_a_cart', 'have', 'never once returned a shopping cart', -3, { topics: ['jackass'] }),
  pi('fw_a_cutout', 'would guard the border with a cardboard cutout', -3, { topics: ['security'] }),
  pc('fw_a_deficit', 'keep', 'a framed photo of the deficit on the nightstand', -2, { topics: ['economy'] }),
  pc('fw_a_bakesale', 'cheat', 'at the church bake sale', -3, { topics: ['pander'] }),
  pi('fw_a_recess', 'will cancel recess, forever', -3, { topics: ['children'] }),
  pc('fw_a_garage', 'smell', 'faintly of a parking garage', -2, { topics: ['jackass'] }),
  pi('fw_a_minimum', 'would raise the minimum wage to eleven cents', -3, { topics: ['economy'] }),
  // second batch (2026-12-29, Daniel: "more cards… so we aren't repeating the same ones as much")
  pi('fw_a_liberty', 'would sell the Statue of Liberty for parts', -3, { topics: ['freedom'] }),
  pc('fw_a_ringtone', 'want', 'to replace the national anthem with a ringtone', -3, { topics: ['freedom'] }),
  pi('fw_a_billofrights', 'would lose the receipt for the Bill of Rights', -3, { topics: ['freedom'] }),
  pc('fw_a_parking', 'have', 'never once paid for parking', -2, { topics: ['economy'] }),
  pc('fw_a_seating', 'think', 'the economy is a kind of airline seating', -3, { topics: ['economy'] }),
  pi('fw_a_scratchoff', 'would invest your pension in scratch-off tickets', -3, { topics: ['economy'] }),
  pc('fw_a_sockdrawer', 'keep', "the nation's credit card in a sock drawer", -2, { topics: ['economy'] }),
  pi('fw_a_frontdoor', 'would leave the front door of this country wide open', -3, { topics: ['security'] }),
  pc('fw_a_memo', 'want', 'to defend the coastline with a strongly worded memo', -3, { topics: ['security'] }),
  pc('fw_a_raccoon', 'have', 'lost two fistfights to the same raccoon', -3, { topics: ['security'] }),
  pi('fw_a_vending', 'would replace every school library with a vending machine', -3, { topics: ['children'] }),
  pc('fw_a_homework', 'want', 'to make homework mandatory on Christmas morning', -3, { topics: ['children'] }),
  pc('fw_a_bedtime', 'have', 'never read a bedtime story without skipping pages', -2, { topics: ['children'] }),
  pc('fw_a_booksale', 'be', 'banned from every library book sale in the state', -3, { topics: ['record'] }),
  pc('fw_a_sunrise', 'take', 'credit for the sunrise', -2, { topics: ['record'] }),
  pc('fw_a_flipflop', 'have', 'flip-flopped more times than a beach sandal', -3, { topics: ['record'] }),
  pc('fw_a_replyall', 'be', 'the human version of a reply-all email', -3, { topics: ['jackass'] }),
  pc('fw_a_clap', 'clap', 'when the plane lands', -2, { topics: ['jackass'] }),
  pc('fw_a_movies', 'talk', 'all the way through movies', -2, { topics: ['jackass'] }),
  pc('fw_a_mirror', 'have', 'been practicing that smile in a mirror since noon', -2, { topics: ['opponent'] }),
  pc('fw_a_owes', 'be', 'standing at that podium like it owes them money', -2, { topics: ['opponent'] }),
  pi('fw_a_wallet', 'would shake your hand and then check for your wallet', -3, { topics: ['opponent'] }),
  pc('fw_a_lookdown', 'look', 'down on every hardworking family in this room', -3, { topics: ['pander'] }),
  pc('fw_a_waiter', 'have', 'never once said thank you to a waiter', -3, { topics: ['pander'] }),
];

/** Boasts and panders: for "I" (boasts) or "The voters" (panders). */
export const FW_BOASTS: Card[] = [
  pc('fw_b_adult', 'be', 'the only adult on this stage', 3, { topics: ['record'] }),
  pi('fw_b_last', 'will be the last one standing tonight', 3, { topics: ['opponent'] }),
  pc('fw_b_constitution', 'be', 'the only one up here who has actually read the Constitution', 3, { topics: ['freedom'] }),
  pi('fw_b_budget', 'will balance the budget with one hand and pet a puppy with the other', 3, { topics: ['economy'] }),
  pi('fw_b_safe', 'will keep this country safe from all three of these people', 3, { topics: ['security'] }),
  pc('fw_b_deserve', 'deserve', 'a better choice than these three', 3, { topics: ['pander'] }),
  pi('fw_b_playground', 'will put a playground in every county', 3, { topics: ['children'] }),
  pc('fw_b_smarter', 'be', 'smarter than everyone else on this stage combined', 2, { topics: ['jackass'] }),
  pi('fw_b_scandals', 'can name every one of their scandals from memory', 2, { topics: ['opponent'] }),
  pc('fw_b_backbone', 'be', 'the backbone of this great nation', 3, { topics: ['pander'] }),
  pc('fw_b_compass', 'be', 'the only candidate up here with a working moral compass', 3, { topics: ['opponent'] }),
  pi('fw_b_pushups', 'will make the economy so strong it does push-ups', 3, { topics: ['economy'] }),
  pi('fw_b_pothole', 'will fill every pothole in this great land, personally', 2, { topics: ['economy'] }),
  pi('fw_b_pie', "will guard this country like it's the last slice of pie", 3, { topics: ['security'] }),
  pc('fw_b_staring', 'have', 'never lost a staring contest with a foreign power', 3, { topics: ['security'] }),
  pi('fw_b_story', 'will read every child in America a bedtime story, personally', 3, { topics: ['children'] }),
  pc('fw_b_rolemodel', 'be', 'a role model to every kid with a library card', 2, { topics: ['children'] }),
  pi('fw_b_grill', 'will defend your freedom to grill on any day of the week', 3, { topics: ['freedom'] }),
  pc('fw_b_pocket', 'carry', 'a pocket copy of the Bill of Rights at all times', 2, { topics: ['freedom'] }),
  pc('fw_b_clean', 'have', 'a record cleaner than a hospital floor', 3, { topics: ['record'] }),
  pi('fw_b_footnotes', 'will be remembered long after these three are footnotes', 3, { topics: ['record'] }),
  pc('fw_b_likes', 'deserve', 'a leader who actually likes them', 3, { topics: ['pander'] }),
  pc('fw_b_smartlooking', 'be', 'smarter and better looking than any poll suggests', 3, { topics: ['pander'] }),
  pc('fw_b_tunedin', 'be', 'the only reason anyone tuned in tonight', 2, { topics: ['jackass'] }),
];

/** Asides: the nasty ones dress up a rival's name; the kind ones flatter you or the voters. */
export const FW_ASIDES: Card[] = [
  md('fw_m_smell', 'smell', 'far worse in person than you would imagine', -3, { pre: 'I can tell you' }),
  aside('fw_m_crooked', 'as crooked a politician as ever walked the earth', -3),
  md('fw_m_nodding', 'have', 'been nodding off since the opening statement', -2),
  aside('fw_m_phonebook', 'whose podium is standing on a phone book', -2),
  aside('fw_m_anthem', 'who checked their phone during the national anthem', -2, { topics: ['freedom'] }),
  aside('fw_m_hand', "who wrote tonight's answers on their own hand and still got them wrong", -3, { topics: ['record'] }),
  aside('fw_m_cactus', "a person I wouldn't trust to water a cactus", -2),
  md('fw_m_indicted', 'be', 'the most likely person on this stage to be indicted', -3, { topics: ['jackass'] }),
  aside('fw_m_prepared', 'who, unlike these three, actually showed up prepared', 3),
  aside('fw_m_stoop', 'who would never stoop to their level', 2),
  md('fw_m_teleprompter', 'need', 'a teleprompter to order lunch', -3),
  aside('fw_m_staff', 'whose own campaign staff is quietly rooting for me', -3),
  md('fw_m_pricetag', 'be', 'still wearing the price tag on that jacket', -2),
  aside('fw_m_trophy', 'a human participation trophy', -2),
  md('fw_m_shirts', 'have', 'sweated through two shirts since the first question', -2),
  aside('fw_m_ribbon', "who I'm told cried at a ribbon cutting", -2),
  md('fw_m_tornado', 'change', 'positions faster than a lawn chair in a tornado', -3, { topics: ['record'] }),
  aside('fw_m_conflict', 'a walking conflict of interest', -3, { topics: ['economy'] }),
  md('fw_m_promises', 'keep', 'every promise made on this stage tonight', 3),
  aside('fw_m_friend', 'a lifelong friend to every voter in this room', 2, { topics: ['pander'] }),
  md('fw_m_snacks', 'bring', 'snacks for the whole press corps', 2),
  md('fw_m_thankyou', 'write', 'thank-you notes by hand', 2, { pre: 'still' }),
  aside('fw_m_born', 'born ready for this job', 3, { topics: ['record'] }),
];

export const FW_FINISHERS: Card[] = [
  fin('fw_x_three', "and that's three for three", 1.4),
  fin('fw_x_history', "and that's going straight into the history books", 1.4),
  fin('fw_x_warm', "and I'm not even warmed up yet", 1.4),
  fin('fw_x_writedown', 'Write that down, all three of you', 1.5),
  fin('fw_x_podiums', 'and every other podium up here knows it', 1.5),
  fin('fw_x_quote', 'and you can quote me on that', 1.4),
  fin('fw_x_move', 'Your move, everybody', 1.4),
  fin('fw_x_nodding', 'and the moderator is nodding', 1.4),
  fin('fw_x_tape', 'Check the tape', 1.4),
  fin('fw_x_faces', "and I'd say it to all three of their faces", 1.5),
  fin('fw_x_micdrop', 'Mic drop, times three', 1.5),
  fin('fw_x_allnight', "and I'll be here all night", 1.4),
];

/** "Everyone else on stage", worded fresh each question (the all-rivals name button). */
export const FW_EVERYONE: string[] = [
  'All of the other idiots on this stage',
  'The three stooges standing next to me',
  'Every other clown behind a podium tonight',
  'My so-called rivals',
  'The rest of this sorry lineup',
  'The other candidates up here',
  'The other three people pretending to be candidates',
  'Everyone on this stage except me',
  'This whole sad sideshow to my left',
  'The rest of these so-called leaders',
];

export const FW_CARDS: Card[] = [...FW_ATTACKS, ...FW_BOASTS, ...FW_ASIDES, ...FW_FINISHERS];
