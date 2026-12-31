// Evidence for "this is the card the list expects" when the reader alone is not sure (see
// run/sequence.ts). Two kinds, both from pictures the reader already took:
//  - the code line as far as it was read: every character read with certainty must be the
//    expected card's, and most characters must have been read with certainty;
//  - the name band: a line begins the expected card's name.
// The evidence counts only if it fits the expected card and rules out every other card expected
// within a few places. Printings that differ only by the mark after the number ("039" / "039a")
// cannot be ruled out this way, and the list itself may carry such a mix-up from the pass before:
// for a card that has a twin in the card list the answer is always no.
//
// Pure.
import { lookalikeCards, twinCards, type Card } from '../cards';
import { nameWitness } from './name';
import type { Line } from './reader';

/** A character counts as read with certainty from here on (the Strict limit). */
export const SURE = 0.9;
/** At least this share of the code's characters must be read with certainty. */
export const SURE_SHARE = 0.6;

/** What is printed before the slash, without separators: "OGN039A", "SFDR02A", "OGN302*". */
export function codeHead(card: Card): string {
	const [set, number] = card.id.split('-');
	return (set + (number ?? '')).toUpperCase();
}

/** Does a line read from the code strip speak for this card? */
export function codeFits(line: Pick<Line, 'text' | 'scores'>, card: Card): 'fits' | 'against' | 'open' {
	const want = codeHead(card);
	const seen: { ch: string; score: number }[] = [];
	for (let i = 0; i < line.text.length; i++) {
		const ch = line.text[i].toUpperCase();
		if (/[A-Z0-9*]/.test(ch)) seen.push({ ch, score: line.scores[i] ?? 0 });
	}
	if (seen.length < want.length || want.length < 5) return 'open';
	// Only a line that looks like a code: three letters, then a digit soon. Other print in the strip says nothing.
	if (!seen.slice(0, 3).every((c) => /[A-Z]/.test(c.ch)) || !seen.slice(3, 8).some((c) => /[0-9]/.test(c.ch))) return 'open';
	let sure = 0;
	for (let i = 0; i < want.length; i++) {
		if (seen[i].score < SURE) continue;
		if (seen[i].ch !== want[i]) return 'against';
		sure++;
	}
	// What follows the number: a mark the card does not have, read with certainty.
	const next = seen[want.length];
	if (next && next.score >= SURE && /[A-Z*]/.test(next.ch)) return 'against';
	return sure >= Math.ceil(want.length * SURE_SHARE) ? 'fits' : 'open';
}

export interface Evidence {
	/** Lines of the code strip(s), as read (also those below the reader's limits). */
	code: Pick<Line, 'text' | 'scores'>[];
	/** Lines of the name band; null: not read. */
	name: string[] | null;
	/** The reader's own reading, refused only for want of certainty (Strict, twin rule). */
	weak?: Card | null;
}

/**
 * `neighbours[0]` is the expected card, the others are expected within a few places.
 * `stack`: ids of every card the stack is expected to hold. Returns the expected card if the
 * evidence fits it and rules out all the others; otherwise null with the reason.
 */
export function singleOut(neighbours: readonly Card[], evidence: Evidence, all: readonly Card[], stack: ReadonlySet<string>): { card: Card | null; why: string } {
	const want = neighbours[0];
	if (!want) return { card: null, why: 'nothing expected' };
	// Twins cannot be told apart by weak evidence, and the reader loses the mark while sure of the rest.
	// If the pass before took "228*" for "228", the list says "228" here and would confirm the mistake
	// (measured: scripts/sweep/listword.ts). So the list never speaks for a card that has a twin.
	const twin = twinCards(want)[0];
	if (twin) return { card: null, why: `it has a twin (${twin.id.toUpperCase()}${stack.has(twin.id) ? ', also in this stack' : ''}): the list cannot tell them apart` };
	const fit = (c: Card) => {
		let verdict: 'fits' | 'against' | 'open' = 'open';
		for (const line of evidence.code) {
			const v = codeFits(line, c);
			if (v === 'against') return 'against';
			if (v === 'fits') verdict = 'fits';
		}
		return verdict;
	};
	const named = (c: Card) => (evidence.name ? nameWitness(evidence.name, c, all).verdict : 'unseen');
	const code = fit(want);
	const name = named(want);
	if (code === 'against') return { card: null, why: 'a character read with certainty is not the expected card\'s' };
	if (name === 'contradicted') return { card: null, why: 'the name band reads another card\'s name' };
	if (evidence.weak && evidence.weak.id !== want.id) return { card: null, why: `the reader's own reading is ${evidence.weak.id.toUpperCase()}` };
	const own = evidence.weak?.id === want.id;
	// A card the LIST does not have at this place can lie here all the same (counted by hand from
	// the red list, a hidden double of the pass before, a card put into a drawer by hand). Two kinds
	// of such a card would pass as the expected one, so both must be ruled out by the code line,
	// wherever they are expected or not:
	//  - a look-alike of the expected card (one digit the reader mixes up),
	//  - a printing in another set that carries the same name (and often the same number).
	for (const other of lookalikeCards(want)) {
		// (another card, another name: a name band that reads the expected name and not the other's rules it out too)
		if (name === 'confirmed' && named(other) !== 'confirmed') continue;
		if (fit(other) !== 'against') return { card: null, why: `${other.id.toUpperCase()} looks alike and is not ruled out by a character read with certainty` };
	}
	const sameName = all.filter((c) => c.id !== want.id && c.name === want.name && !twinCards(want).includes(c));
	for (const other of sameName) {
		if (fit(other) !== 'against') return { card: null, why: `${other.id.toUpperCase()} carries the same name and is not ruled out by the code` };
	}
	if (!own && code !== 'fits' && name !== 'confirmed') return { card: null, why: 'neither the code nor the name speaks for the expected card' };
	for (const other of neighbours.slice(1)) {
		if (other.id === want.id) continue;
		// The reader's own full reading: only a card it mixes up with this one could lie here instead.
		if (own && !lookalikeCards(want).includes(other) && !twinCards(want).includes(other)) continue;
		if (fit(other) === 'against') continue;
		if (name === 'confirmed' && named(other) !== 'confirmed') continue;
		return { card: null, why: `${other.id.toUpperCase()} is expected close by and is not ruled out` };
	}
	return { card: want, why: own ? 'the reader read it, without full certainty' : code === 'fits' && name === 'confirmed' ? 'code and name fit' : code === 'fits' ? 'the code fits as far as it was read' : 'the name fits' };
}
