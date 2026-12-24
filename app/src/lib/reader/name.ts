// A second witness for a card's code: the name printed on the card, compared with the name the
// card list has for that code. It does not depend on the digits, so a misread digit ("081" for
// "001") that names another real card is caught when the name line can be read.
//
// The list's names are longer than the print ("Jayce Hammer in Hand Alternate Art" for a card
// that says "Jayce" and "HAMMER IN HAND"), and on foil cards only part of a line is read
// ("MARTIALPA"). So a line confirms a name when it is the beginning of the name or of one of its
// words onwards; it speaks against a name when it is clearly the beginning of ANOTHER card's name.

import { lookalikeCards, twinCards, variantMark, type Card } from '../cards';

export type NameVerdict = 'confirmed' | 'contradicted' | 'unseen';

export interface NameWitness {
	verdict: NameVerdict;
	/** The line that decided it. */
	line: string | null;
	/** For "contradicted": a card whose name the line begins. */
	other: Card | null;
}

/** Letters and digits only, lower case: "Emperor's Divide" -> "emperorsdivide". */
export const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Letters that may be wrong in a line of this length. */
const slack = (length: number) => (length >= 12 ? 2 : length >= 6 ? 1 : 0);

/** Number of single-letter changes between two strings of nearly equal length, up to `max` + 1. */
export function distance(a: string, b: string, max: number): number {
	if (Math.abs(a.length - b.length) > max) return max + 1;
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		let low = i;
		for (let j = 1; j <= b.length; j++) {
			next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
			if (next[j] < low) low = next[j];
		}
		if (low > max) return max + 1;
		row = next;
	}
	return row[b.length];
}

/** The places in a name where a printed line may begin: each word. */
function starts(name: string): string[] {
	const words = name.split(/[^A-Za-z0-9']+/).filter(Boolean);
	return words.map((_, i) => plain(words.slice(i).join('')));
}

/** `line` (plain) is the beginning of `text` (plain), give or take a letter. Shorter than 4 letters says nothing. */
function begins(text: string, line: string): boolean {
	if (line.length < 4) return false;
	const max = slack(line.length);
	if (text.length < line.length - max) return false;
	for (let cut = line.length - max; cut <= Math.min(text.length, line.length + max); cut++) {
		if (distance(text.slice(0, cut), line, max) <= max) return true;
	}
	return false;
}

/**
 * Compares the lines read from the card with the listed name.
 * `list`: all cards, to tell "another card's name" from rules text.
 */
export function nameWitness(lines: string[], card: Card, list: readonly Card[]): NameWitness {
	const texts = lines.map((l) => ({ raw: l, text: plain(l) })).filter((l) => l.text.length >= 4);
	const own = starts(card.name);
	for (const l of texts) {
		if (own.some((s) => begins(s, l.text))) return { verdict: 'confirmed', line: l.raw, other: null };
	}
	// Not confirmed. Does a line begin another card's name, and cover most of its first part?
	const mine = plain(card.name);
	for (const l of texts) {
		if (l.text.length < 6) continue;
		for (const other of otherNames(list)) {
			if (other.plain === mine || !begins(other.plain, l.text)) continue;
			// "Spell" must not speak for "Spellbreaker": the line has to cover the name's first words.
			if (l.text.length >= Math.min(other.first.length, other.plain.length) - slack(l.text.length)) return { verdict: 'contradicted', line: l.raw, other: other.card };
		}
	}
	return { verdict: 'unseen', line: null, other: null };
}

interface Named {
	card: Card;
	plain: string;
	/** Up to the comma, or the first two words: what is printed as the big name. */
	first: string;
}
const cache = new WeakMap<readonly Card[], Named[]>();
function otherNames(list: readonly Card[]): Named[] {
	let names = cache.get(list);
	if (!names) {
		const seen = new Set<string>();
		names = [];
		for (const card of list) {
			const p = plain(card.name);
			if (seen.has(p)) continue;
			seen.add(p);
			const comma = card.name.split(',')[0];
			names.push({ card, plain: p, first: plain(comma !== card.name ? comma : card.name.split(/\s+/).slice(0, 2).join('')) });
		}
		cache.set(list, names);
	}
	return names;
}

/** In "strict", a card with a look-alike code needs every character of its code at least this certain. */
export const STRICT_CHAR = 0.9;

/**
 * The last word on a card that was read: null = take it, otherwise the reason to send it to the
 * reject drawer. `weakest`: certainty of the least certain character of the code.
 * `witness`: what the name on the card says; null if the name was not looked at.
 */
export function secondOpinion(card: Card, weakest: number, witness: NameWitness | null, rules: { strict: boolean }): string | null {
	if (witness?.verdict === 'contradicted') return `the code says "${card.name}", but the card reads "${witness.line}" (${witness.other?.name})`;
	if (!rules.strict || weakest >= STRICT_CHAR) return null;
	// A confirmed name speaks against the look-alikes with another name. Printings that differ only
	// by the mark after the number carry the same name: they are judged by `twinOpinion`.
	const family = new Set(twinCards(card));
	const twins = lookalikeCards(card).filter((c) => (witness?.verdict === 'confirmed' ? !family.has(c) && nameWitness([witness.line ?? ''], c, [c]).verdict === 'confirmed' : true));
	if (!twins.length) return null;
	return `strict: ${twins[0].id.toUpperCase()} looks alike, and neither was every character certain (${weakest.toFixed(2)}) nor the name confirmed`;
}

/** What is known about a card whose code has a twin (same number, other mark after it). */
export interface TwinFacts {
	/** Every twin goes to the same drawer (and, in a full order, the same place) as the card. */
	sameDrawer: boolean;
	/**
	 * What the place after the number showed (mark.ts), agreed by all looks; null: not looked at.
	 * "present" / "absent" only count when they fit the card that was read.
	 */
	mark: 'present' | 'absent' | 'unknown' | null;
	/** For the log: the measurement. */
	note?: string;
}

/**
 * The twin rule. The name is no witness between "039" and "039a", and the reader loses the small
 * mark while being sure of every digit. So:
 *  - twins that go to the same drawer: the card is taken and noted as "one of" them;
 *  - twins that go to different drawers: taken only if the mark's place was positively seen to
 *    hold a mark (card with mark) or to be empty (card without); otherwise refused.
 */
export function twinOpinion(card: Card, facts: TwinFacts): { refuse: string | null; oneOf: Card[] | null } {
	const twins = twinCards(card);
	if (!twins.length) return { refuse: null, oneOf: null };
	const needs = variantMark(card) ? 'present' : 'absent';
	if (facts.mark === needs) return { refuse: null, oneOf: null };
	if (facts.sameDrawer) return { refuse: null, oneOf: [card, ...twins] };
	const names = twins.map((c) => c.id.toUpperCase()).join(', ');
	return { refuse: `twin: ${card.id.toUpperCase()} and ${names} carry the same name and go to different drawers, and the place after the number was not clear${facts.note ? ` (${facts.note})` : facts.mark === null ? ' (not looked at)' : ''}`, oneOf: null };
}
