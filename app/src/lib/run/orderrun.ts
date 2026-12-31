// The full order in several passes, as far as the page must keep book of it: what each pass put
// into each drawer (the order book), the stack the next pass must therefore find, which pass comes
// next, and a check of the first cards that needs no book. All of it was inside the run page;
// here it is pure and tested (review 6, findings 4, 5 and 12).

import { drawerInPass, gathering, type PassPlan } from '../sort/passes';
import type { OrderBook } from '../store';
import type { LogRow } from './inventory';
import { expectedStack } from './sequence';

const emptyPiles = () => Array.from({ length: 11 }, () => [] as string[]);

/** How many cards the book holds for a pass. */
export function cardsOf(book: OrderBook | null, at: number | undefined, pass: number): number {
	if (!book || book.at !== at) return 0;
	return (book.passes[pass] ?? []).reduce((n, p) => n + p.length, 0);
}

/**
 * A card fell into a drawer (put) or its count was taken back. `key` names the booking
 * ("time:card"): the same booking arriving twice (after a reload within the 2 s the log is not
 * yet stored) is piled once. A count taken back, or a card counted by hand (`byHand`), means the
 * pile is not known card by card any more: `doubt` says so for that pass.
 */
export function pileCard(book: OrderBook | null, at: number, pass: number, drawer: number, id: string, put: boolean, opts: { key?: string; byHand?: string } = {}): OrderBook {
	const out = book && book.at === at ? book : { at, passes: {} };
	if (!id || pass < 1 || !(drawer >= 1 && drawer <= 10)) return out;
	const piles = (out.passes[pass] ??= emptyPiles());
	if (put) {
		if (opts.key) {
			const key = `${pass}:${opts.key}:${id}`;
			if (out.seen?.includes(key)) return out;
			out.seen = [...(out.seen ?? []), key].slice(-12);
		}
		piles[drawer].push(id);
		if (opts.byHand) (out.doubt ??= {})[pass] = opts.byHand;
	} else {
		const n = piles[drawer].lastIndexOf(id);
		if (n >= 0) piles[drawer].splice(n, 1);
		// Taken back from the middle or the end, and the card goes somewhere by hand.
		(out.doubt ??= {})[pass] = opts.byHand ?? 'a count was taken back in that pass';
	}
	return out;
}

export interface Expected {
	/** The stack this pass must find, first fed first; undefined: no check. */
	list?: string[];
	/** The list may speak for an unsure card (only if the book of the pass before is exact). */
	word: boolean;
	/** Why there is no list, or no word; for the owner. */
	why: string;
}

/** Pass 2 and later: the stack as the pass before built it, if the page saw all of that pass. */
export function expectedFor(book: OrderBook | null, at: number | undefined, pass: number, plan: PassPlan | null): Expected {
	if (pass < 2 || !plan || at === undefined) return { word: false, why: '' };
	if (!book || book.at !== at) return { word: false, why: `This page holds no record of pass ${pass - 1} (it was run elsewhere, or the page's memory was cleared).` };
	const before = book.passes[pass - 1];
	if (!before || !before.some((p) => p.length)) return { word: false, why: `This page holds no record of pass ${pass - 1}: it saw no card of it.` };
	// More cards of a pass that was begun: their place in the list is not known.
	if (cardsOf(book, at, pass) > 0) return { word: false, why: `Pass ${pass} was begun already: the place of these cards in the stack is not known.` };
	const list = expectedStack(before, gathering(plan, pass - 1).order, plan.reversing);
	const doubt = book.doubt?.[pass - 1];
	return { list: list.length ? list : undefined, word: !doubt, why: doubt ? `In pass ${pass - 1} ${doubt}: the stack list is used to notice a wrong stack, not to name a card.` : '' };
}

/** What the owner can do next in a full order. */
export interface PassSteps {
	/** The pass that the main button starts, and its label. 0: nothing to start (the order is complete). */
	next: number;
	label: string;
	/** "More cards of pass N": the pass has cards and more of the SAME stack are to come. */
	more: number;
	/** The last pass has run. */
	complete: boolean;
}

/** `pass`: the pass the page stands at (1..passes); `begun`: the book holds cards of it. */
export function passSteps(pass: number, passes: number, begun: boolean): PassSteps {
	if (pass < 1) return { next: 1, label: 'Start pass 1', more: 0, complete: false };
	if (!begun) return { next: pass, label: `Start pass ${pass} of ${passes}`, more: 0, complete: false };
	if (pass >= passes) return { next: 0, label: '', more: pass, complete: true };
	return { next: pass + 1, label: `Start pass ${pass + 1} of ${passes}`, more: pass, complete: false };
}

/** What the owner must read before more cards go through a pass that was begun. */
export function moreWords(pass: number): string {
	return (
		`More cards of pass ${pass}?\n\n` +
		`Only for cards that have NOT been through pass ${pass} yet: the rest of the stack that did not fit into the feeder${pass === 1 ? ', or the reject pile once more' : ''}.\n\n` +
		`If the cards in the feeder are the piles you gathered after pass ${pass}, press Cancel and start pass ${pass + 1}: run twice, a pass ${pass === 1 ? 'costs time and, with piles turned over, the order' : 'destroys the order'}.`
	);
}

/** What the owner must read before a pass is run again from its beginning. Null: it cannot be done. */
export function repeatWords(pass: number, reversing: boolean): { ok: boolean; text: string } {
	if (reversing)
		return {
			ok: false,
			text: `With "piles are turned over" a pass cannot be repeated: every run of a pass turns the piles once, and one turn too many leaves the whole order the wrong way round. Begin a new full order with pass 1 instead.`
		};
	return {
		ok: true,
		text:
			`Repeat pass ${pass} from its beginning?\n\n` +
			`Only if ALL cards are in the feeder again as they came out of pass ${pass} (gathered as the page said) or as they went into it. ` +
			`The page forgets what it noted for pass ${pass}; the stack check of pass ${pass + 1} then knows only this repeat.\n\n` +
			'If only some of the cards go through again, the order is lost: begin a new full order with pass 1 instead.'
	};
}

/** The ids a session log names, for "number only the cards of the session log": a twin logged as "one of" counts with all its printings. */
export function ownedIds(log: readonly Pick<LogRow, 'id' | 'oneOf'>[]): Set<string> {
	const own = new Set<string>();
	for (const row of log) {
		if (row.id) own.add(row.id);
		for (const id of row.oneOf ?? []) if (id) own.add(id);
	}
	return own;
}

/**
 * A check of the stack that needs no book: the stack of pass p was built by pass p-1, pile on
 * pile in the gathering order, so the drawer each card had in pass p-1 can only go one way through
 * that order. A stack that went through another pass last (a pass skipped, or run twice) jumps
 * back and forth. Cards read with certainty only.
 */
export class PileOrder {
	private rank = new Map<number, number>();
	private last = -1;
	private down = 0;
	/** `limit` steps back over the whole pass raise the alarm (one card out of place makes one). */
	constructor(
		private drawerBefore: (id: string) => number,
		order: readonly number[],
		private limit = 3
	) {
		order.forEach((d, i) => this.rank.set(d, i));
	}
	/** True: the stack does not look like the one the pass before built. */
	see(id: string): boolean {
		const r = this.rank.get(this.drawerBefore(id));
		if (r === undefined) return false; // not part of the order: says nothing
		if (r < this.last) this.down++;
		this.last = r;
		return this.down >= this.limit;
	}
}

/** The pile check for pass `pass` of a plan (null in pass 1: any stack is right there). */
export function pileOrderFor(plan: PassPlan, place: Map<string, number>, pass: number): PileOrder | null {
	if (pass < 2 || pass > plan.passes) return null;
	return new PileOrder((id) => drawerInPass(plan, place, id, pass - 1), gathering(plan, pass - 1).order);
}

/** The pass the book stands at: the highest pass it holds cards of (1 if none). For coming back to the passes after "by the tables". */
export function standingPass(book: OrderBook | null, at: number | undefined): number {
	if (!book || book.at !== at) return 1;
	let top = 1;
	for (const [p, piles] of Object.entries(book.passes)) if (piles.some((x) => x.length)) top = Math.max(top, Number(p));
	return top;
}

/** A pass is to be run again from its beginning: what the book noted for it is forgotten. */
export function forgetPass(book: OrderBook | null, at: number | undefined, pass: number): OrderBook | null {
	if (!book || book.at !== at) return book;
	delete book.passes[pass];
	if (book.doubt) delete book.doubt[pass];
	book.seen = (book.seen ?? []).filter((k) => !k.startsWith(`${pass}:`));
	return book;
}

/** The book of the order run `at` holds a card of any pass: the order is under way. */
export function orderBegun(book: OrderBook | null, at: number | undefined): boolean {
	if (!book || at === undefined || book.at !== at) return false;
	return Object.values(book.passes).some((piles) => piles.some((p) => p.length > 0));
}

/**
 * A short mark of a numbering (the card ids in their order). Pass 1 of a full order stores it;
 * a later pass is not started with another numbering (the piles would be built by one order and
 * joined by another).
 */
export function numberingMark(ids: readonly string[] | null): string {
	if (!ids) return '';
	let h = 2166136261;
	for (const id of ids) {
		for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
		h = Math.imul(h ^ 10, 16777619);
	}
	return `${ids.length}:${(h >>> 0).toString(36)}`;
}

/** '' or why the numbering must not be changed now. */
export function numberingLock(o: { setnum: boolean; running: boolean; begun: boolean }): string {
	if (!o.setnum) return '';
	if (o.running) return 'The numbering cannot be changed while a run is going or paused.';
	if (o.begun) return 'The numbering is fixed: cards of this full order already went through a pass. To number anew, begin a new full order with pass 1 ("A pass went wrong").';
	return '';
}
