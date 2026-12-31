// The order book and the pass number, as the run page keeps them (review 6, findings 4, 5, 12).
import { describe, expect, it } from 'vitest';
import { gathering, places, planPasses, runPasses } from '../sort/passes';
import type { OrderBook } from '../store';
import { cardsOf, expectedFor, forgetPass, moreWords, ownedIds, passSteps, pileCard, pileOrderFor, repeatWords, standingPass } from './orderrun';
import { expectedStack } from './sequence';

const kinds = Array.from({ length: 60 }, (_, i) => `k${String(i).padStart(2, '0')}`);
const plan = planPasses(kinds, [1, 2, 3, 4], false); // 4 drawers, 60 kinds: 3 passes
const place = places(plan);
/** A shuffled stack of 90 cards (some kinds twice), repeatable. */
function stack(seed = 7): string[] {
	let s = seed;
	const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32);
	return Array.from({ length: 90 }, () => kinds[Math.floor(rnd() * kinds.length)]);
}
/** One pass as the machine does it: returns the piles (book) and the gathered stack for the next pass. */
function pass(p: typeof plan, n: number, cards: string[]) {
	const pl = places(p);
	const base = p.drawers.length;
	const piles: string[][] = Array.from({ length: 11 }, () => []);
	for (const id of cards) piles[p.drawers[Math.floor(pl.get(id)! / base ** (n - 1)) % base]].push(id);
	return { piles, next: expectedStack(piles, gathering(p, n).order, p.reversing) };
}

describe('the order book', () => {
	it('piles a card once, also when the same booking comes a second time (reload within the 2 s the log is not stored)', () => {
		let book: OrderBook | null = null;
		book = pileCard(book, 5, 1, 3, 'a', true, { key: '100:1' });
		book = pileCard(book, 5, 1, 3, 'b', true, { key: '101:2' });
		book = pileCard(book, 5, 1, 3, 'b', true, { key: '101:2' });
		expect(book.passes[1][3]).toEqual(['a', 'b']);
		// The same kind again, another card: piled.
		book = pileCard(book, 5, 1, 3, 'b', true, { key: '102:3' });
		expect(book.passes[1][3]).toEqual(['a', 'b', 'b']);
		expect(cardsOf(book, 5, 1)).toBe(3);
		expect(book.doubt).toBeUndefined();
	});
	it('a book of another order run is not continued', () => {
		const old = pileCard(null, 5, 1, 3, 'a', true);
		const fresh = pileCard(old, 6, 1, 2, 'b', true);
		expect(fresh.at).toBe(6);
		expect(cardsOf(fresh, 6, 1)).toBe(1);
		expect(cardsOf(fresh, 5, 1)).toBe(0);
	});
	it('a card counted by hand is in the pile, and the pass is marked: its place in the pile is not known', () => {
		let book = pileCard(null, 5, 1, 3, 'a', true, { key: '1:1' });
		book = pileCard(book, 5, 1, 3, 'x', true, { key: '2:2', byHand: 'a card was counted by hand' });
		expect(book.passes[1][3]).toEqual(['a', 'x']);
		expect(book.doubt?.[1]).toMatch(/by hand/);
		// A count taken back marks the pass too.
		const other = pileCard(pileCard(null, 5, 1, 3, 'a', true), 5, 1, 3, 'a', false);
		expect(other.passes[1][3]).toEqual([]);
		expect(other.doubt?.[1]).toMatch(/taken back/);
	});
});

describe('the stack the next pass must find', () => {
	const first = pass(plan, 1, stack());
	const book: OrderBook = { at: 5, passes: { 1: first.piles } };
	it('is the piles of the pass before in gathering order, and may speak for a card when the book is exact', () => {
		const e = expectedFor(book, 5, 2, plan);
		expect(e.list).toEqual(first.next);
		expect(e.word).toBe(true);
	});
	it('pass 1, or no plan: no list', () => {
		expect(expectedFor(book, 5, 1, plan)).toEqual({ word: false, why: '' });
		expect(expectedFor(book, 5, 2, null).list).toBeUndefined();
	});
	it('a pass the page did not see (skipped, or run elsewhere): no list, and the owner is told why', () => {
		const e = expectedFor(book, 5, 3, plan);
		expect(e.list).toBeUndefined();
		expect(e.why).toMatch(/no record of pass 2/);
		expect(expectedFor(null, 5, 2, plan).why).toMatch(/no record of pass 1/);
		expect(expectedFor(book, 6, 2, plan).why).toMatch(/no record of pass 1/);
	});
	it('more cards of a pass that was begun: no list (their place is not known)', () => {
		const begun: OrderBook = { at: 5, passes: { 1: first.piles, 2: pass(plan, 2, first.next.slice(0, 10)).piles } };
		const e = expectedFor(begun, 5, 2, plan);
		expect(e.list).toBeUndefined();
		expect(e.why).toMatch(/begun already/);
	});
	it('a pass with a card counted by hand: the list still notices a wrong stack, but gives no word for an unsure card', () => {
		const doubted: OrderBook = { at: 5, passes: { 1: first.piles }, doubt: { 1: 'a card was counted by hand' } };
		const e = expectedFor(doubted, 5, 2, plan);
		expect(e.list?.length).toBe(90);
		expect(e.word).toBe(false);
		expect(e.why).toMatch(/counted by hand/);
	});
});

describe('the page owns the pass number', () => {
	it('one main button: the pass that comes next', () => {
		expect(passSteps(1, 3, false)).toMatchObject({ next: 1, label: 'Start pass 1 of 3', more: 0, complete: false });
		// Pass 1 has cards: the next thing is pass 2; more cards of pass 1 are a second, guarded choice.
		expect(passSteps(1, 3, true)).toMatchObject({ next: 2, label: 'Start pass 2 of 3', more: 1 });
		expect(passSteps(2, 3, false)).toMatchObject({ next: 2, more: 0 });
		expect(passSteps(3, 3, true)).toMatchObject({ next: 0, more: 3, complete: true });
	});
	it('"more cards" and "repeat" say what they cost; a repeat with turned piles is refused', () => {
		expect(moreWords(2)).toMatch(/NOT been through pass 2 yet/);
		expect(moreWords(2)).toMatch(/destroys the order/);
		expect(moreWords(1)).toMatch(/reject pile once more/);
		expect(repeatWords(2, false)).toMatchObject({ ok: true });
		expect(repeatWords(2, false).text).toMatch(/ALL cards/);
		expect(repeatWords(2, true)).toMatchObject({ ok: false });
		expect(repeatWords(2, true).text).toMatch(/cannot be repeated/);
	});
	it('a repeated pass forgets what the book noted for it; the page stands where its book stands', () => {
		let book: OrderBook | null = { at: 5, passes: { 1: pass(plan, 1, stack()).piles, 2: pass(plan, 2, stack()).piles }, doubt: { 2: 'x' }, seen: ['2:1:1:a', '1:1:1:a'] };
		expect(standingPass(book, 5)).toBe(2);
		expect(standingPass(book, 6)).toBe(1);
		book = forgetPass(book, 5, 2);
		expect(cardsOf(book, 5, 2)).toBe(0);
		expect(book?.doubt?.[2]).toBeUndefined();
		expect(book?.seen).toEqual(['1:1:1:a']);
		expect(standingPass(book, 5)).toBe(1);
	});
	it('"number only the cards of the session log" counts both printings of a card logged as "one of"', () => {
		const own = ownedIds([{ id: 'ogn-039-298', oneOf: ['ogn-039-298', 'ogn-039a-298'] }, { id: '' }, { id: 'ogn-001-298' }]);
		expect([...own].sort()).toEqual(['ogn-001-298', 'ogn-039-298', 'ogn-039a-298']);
	});
});

describe('the first cards against the pass before, without a book', () => {
	const alarmAt = (p: typeof plan, n: number, cards: string[]) => {
		const check = pileOrderFor(p, places(p), n)!;
		return cards.findIndex((id) => check.see(id));
	};
	for (const reversing of [false, true]) {
		const p = planPasses(kinds, [1, 2, 3, 4], reversing);
		const one = pass(p, 1, stack());
		const two = pass(p, 2, one.next);
		it(`the right stack never raises it (piles ${reversing ? 'turned over' : 'as they fell'})`, () => {
			expect(pileOrderFor(p, places(p), 1)).toBeNull();
			expect(alarmAt(p, 2, one.next)).toBe(-1);
			expect(alarmAt(p, 3, two.next)).toBe(-1);
			// The whole run ends in order (the helper plays the machine as passes.ts does).
			expect(pass(p, 3, two.next).next.map((id) => place.get(id))).toEqual([...runPasses(p, stack()).stack].map((id) => place.get(id)));
		});
		it(`a pass left out is noticed (piles ${reversing ? 'turned over' : 'as they fell'})`, () => {
			// The page stands at pass 3, the stack came out of pass 1.
			expect(alarmAt(p, 3, one.next)).toBeGreaterThan(-1);
		});
		it(`a pass run twice is noticed (piles ${reversing ? 'turned over' : 'as they fell'})`, () => {
			// The page stands at pass 2 ("more cards"), the stack already went through pass 2.
			expect(alarmAt(p, 2, two.next)).toBeGreaterThan(-1);
		});
	}
	it('one or two cards out of place do not raise it', () => {
		const one = pass(plan, 1, stack());
		const moved = [...one.next];
		moved.push(moved.splice(3, 1)[0]); // a card laid aside and put on top
		moved.unshift(moved.splice(70, 1)[0]);
		expect(alarmAt(plan, 2, moved)).toBe(-1);
	});
	it('a card that is not part of the order says nothing', () => {
		const check = pileOrderFor(plan, place, 2)!;
		for (let i = 0; i < 10; i++) expect(check.see('unknown')).toBe(false);
	});
});
