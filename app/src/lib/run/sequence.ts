// Full order, pass 2 and later: the page booked every card of the pass before, drawer by drawer,
// in the order they fell. Gathered as the page says, the stack of this pass is therefore known
// card by card. That list is a second witness beside the reader:
//
//  - a card the reader is not sure of, but whose evidence singles out exactly the expected card
//    among its neighbours in the list, is taken (instead of going to the reject drawer);
//  - sure reads that do not fit the list several times in a row mean the stack was not put
//    together as the page said: the run pauses and says so, instead of ending in disorder.
//
// The list never names a drawer by itself. A card is taken on its word only if
//  - the last `inStep` cards were all read with certainty AND were exactly the expected ones,
//  - the evidence of this card fits the expected card and no other card expected within
//    `near` places (so a list shifted by a missing or an extra card cannot make it fit),
//  - not more than `chain` such cards came in a row.
// In every other case nothing changes: the card is treated as without this file.
//
// Pure: no reader, no machine.

export interface SequenceRules {
	/** So many sure reads in a row must have matched before the list's word counts. */
	inStep: number;
	/** Cards that may be missing before the expected one (laid aside, fell out), and the neighbourhood that the evidence must rule out. */
	near: number;
	/** At most so many cards in a row are taken on the list's word. */
	chain: number;
	/** So many sure reads in a row that fit nowhere near: the stack is not the expected one. */
	strikes: number;
}

export const defaultSequence: SequenceRules = { inStep: 4, near: 3, chain: 2, strikes: 3 };

export type Seen =
	/** A sure read of the expected card (or of one a few places on: cards were missing). */
	| { kind: 'match'; skipped: number }
	/** The card of the place before, seen again (announced again after a pause). */
	| { kind: 'again' }
	/** A sure read that fits nowhere near. `lost`: so many in a row that the stack cannot be the expected one. */
	| { kind: 'miss'; lost: boolean; expected: string | null };

export class Sequence {
	/** Place in the list of the card that comes next. */
	at = 0;
	/** Sure reads in a row that matched exactly. */
	run = 0;
	/** Cards in a row taken on the list's word. */
	taken = 0;
	private missed = 0;
	/** Cards were taken on the list's word since the last sure read: the sure reads count anew. */
	private fresh = false;
	/** The card before this one was taken on the list's word. */
	private lastTaken = false;
	/** A word of the list that a later sure read showed to be wrong (the id that was given away), or null. */
	wrongWord: string | null = null;
	/** Switched off for the rest of the pass (after "lost", or by the owner). */
	off = false;
	/** Counters for the page. */
	stats = { matched: 0, skipped: 0, again: 0, missed: 0, taken: 0, blind: 0 };

	constructor(
		readonly list: readonly string[],
		readonly rules: SequenceRules = defaultSequence
	) {}

	/** The card expected next, or null (list at its end, or switched off). */
	get expected(): string | null {
		return this.off ? null : (this.list[this.at] ?? null);
	}

	/** May the list's word count for the next card? */
	get trusted(): boolean {
		return !this.off && this.run >= this.rules.inStep && this.taken < this.rules.chain && this.at < this.list.length;
	}

	/** The different cards expected within `near` places of the next one (the next one first). */
	neighbours(): string[] {
		if (this.off) return [];
		const out: string[] = [];
		const add = (id: string | undefined) => {
			if (id !== undefined && !out.includes(id)) out.push(id);
		};
		add(this.list[this.at]);
		for (let k = 1; k <= this.rules.near; k++) {
			add(this.list[this.at - k]);
			add(this.list[this.at + k]);
		}
		return out;
	}

	/** The reader was sure: this card lies on the platform. */
	sure(id: string): Seen {
		if (this.off) return { kind: 'miss', lost: false, expected: null };
		this.taken = 0;
		if (this.fresh) this.run = 0;
		this.fresh = false;
		const wasTaken = this.lastTaken;
		this.lastTaken = false;
		if (wasTaken && this.at > 0 && this.list[this.at - 1] === id) {
			// The expected card arrives AFTER it was "taken": the card taken before was another one.
			this.run = 0;
			this.missed++;
			this.stats.missed++;
			this.wrongWord = id;
			const lost = this.missed >= this.rules.strikes;
			if (lost) this.off = true;
			return { kind: 'miss', lost, expected: this.list[this.at] ?? null };
		}
		if (this.list[this.at] === id) {
			this.at++;
			this.run++;
			this.missed = 0;
			this.stats.matched++;
			return { kind: 'match', skipped: 0 };
		}
		// The card before, announced again (after a pause the board shows the same card under a new number).
		// If the card before was taken on the list's word, this sure read says that word was wrong:
		// another card went to its drawer. That is a miss, not "again".
		if (this.at > 0 && this.list[this.at - 1] === id) {
			this.run = 0;
			this.missed = 0;
			this.stats.again++;
			return { kind: 'again' };
		}
		for (let k = 1; k <= this.rules.near; k++) {
			if (this.list[this.at + k] === id) {
				this.at += k + 1;
				this.run = 0;
				this.missed = 0;
				this.stats.skipped += k;
				this.stats.matched++;
				return { kind: 'match', skipped: k };
			}
		}
		// Fits nowhere near: an extra card, or the stack is another one. The place stays.
		const expected = this.list[this.at] ?? null;
		this.run = 0;
		this.missed++;
		this.stats.missed++;
		const lost = this.missed >= this.rules.strikes;
		if (lost) this.off = true;
		return { kind: 'miss', lost, expected };
	}

	/**
	 * The reader was not sure, and the evidence (see the caller) singles out `id` among `neighbours()`.
	 * True: take the card as `id`. False: no word from the list; call `blind()` when the card is gone.
	 */
	take(id: string | null): boolean {
		if (id === null || !this.trusted || this.list[this.at] !== id) return false;
		this.at++;
		this.taken++;
		// "The last `inStep` cards were read with certainty": a card taken on the list's word was not.
		// Up to `chain` cards may follow each other; after them the count of sure reads begins at 0 again.
		this.fresh = true;
		this.stats.taken++;
		this.lastTaken = true;
		return true;
	}

	/** A card went through that nobody could name (unread, lay wrong, laid aside). */
	blind(): void {
		if (this.off) return;
		this.at++;
		this.run = 0;
		this.taken = 0;
		this.lastTaken = false;
		this.stats.blind++;
	}

	/** The card of the last `sure`/`take`/`blind` did not leave after all (count taken back, card put aside by hand is the same place: no change). */
	switchOff(): void {
		this.off = true;
	}
}

/**
 * The stack of a pass, bottom (fed first) to top, from what the pass before booked.
 * `piles[d]`: the card ids of drawer d in the order they fell (part-piles of an emptied drawer
 * joined, the earlier part first). `order`: the gathering order of the pass before; `turned`:
 * each pile is turned over.
 */
export function expectedStack(piles: readonly (readonly string[])[], order: readonly number[], turned: boolean): string[] {
	return order.flatMap((d) => (turned ? [...(piles[d] ?? [])].reverse() : [...(piles[d] ?? [])]));
}
