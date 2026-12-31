// From the run's entries to the session log and the order book (was book() / settle() in the run page).
import { describe, expect, it } from 'vitest';
import { cards, twinCards, type Card } from '../cards';
import type { Plan } from '../sort/planner';
import type { OrderBook } from '../store';
import { bookByHand, bookEntries, sameDrawer, type Pile } from './booking';
import { emptyDrawers, emptyInventory, undoEmptied, type LogRow } from './inventory';
import { pileCard } from './orderrun';
import type { Entry } from './session';

let clock = 1000;
const entry = (card: number, over: Partial<Entry> = {}): Entry => ({ card, time: clock++, code: `OGN 0${card}/298`, id: `ogn-0${card}-298`, name: `Card ${card}`, sent: 3, kind: 'sorted', reason: 'test', lookMs: 100, looks: 1, doneSlot: 3, machineMs: 900, mismatch: false, check: null, ...over });
const price = () => 1.5;
function desk() {
	const inventory = emptyInventory();
	const booked = new Map<Entry, LogRow>();
	let book: OrderBook | null = null;
	const pile: Pile = (drawer, id, put, opts) => (book = pileCard(book, 1, 1, drawer, id, put, opts));
	return { inventory, booked, pile, book: () => book };
}

describe('booking', () => {
	it('books every confirmed card once, however often it is asked', () => {
		const d = desk();
		const entries = [entry(40), entry(41), entry(42, { doneSlot: null })];
		expect(bookEntries(entries, d.booked, d.inventory, price, d.pile)).toBe(true);
		expect(bookEntries(entries, d.booked, d.inventory, price, d.pile)).toBe(false);
		expect(d.inventory.log.map((r) => r.id)).toEqual(['ogn-040-298', 'ogn-041-298']);
		expect(d.inventory.drawers[3].length).toBe(2);
		expect(d.book()?.passes[1][3]).toEqual(['ogn-040-298', 'ogn-041-298']);
		// The third card is confirmed later.
		entries[2].doneSlot = 3;
		expect(bookEntries(entries, d.booked, d.inventory, price, d.pile)).toBe(true);
		expect(d.inventory.drawers[3].length).toBe(3);
	});
	it('a count the board takes back leaves the drawer and the pile, and the pass is marked', () => {
		const d = desk();
		const entries = [entry(40), entry(41)];
		bookEntries(entries, d.booked, d.inventory, price, d.pile);
		entries[1].doneSlot = null;
		entries[1].undone = true;
		expect(bookEntries(entries, d.booked, d.inventory, price, d.pile)).toBe(true);
		expect(d.inventory.drawers[3].length).toBe(1);
		expect(d.inventory.log[1].check).toMatch(/count taken back/);
		expect(d.book()?.passes[1][3]).toEqual(['ogn-040-298']);
		expect(d.book()?.doubt?.[1]).toBeTruthy();
		// Asked again: nothing more happens.
		expect(bookEntries(entries, d.booked, d.inventory, price, d.pile)).toBe(false);
	});
	it('after a reload: a card whose row is in the stored log is not booked again', () => {
		const d = desk();
		const first = [entry(40), entry(41)];
		bookEntries(first, d.booked, d.inventory, price, d.pile);
		// The page is loaded anew: new entry objects (marked stored), a new `booked`, the stored log and book.
		const again = first.map((e) => ({ ...e, stored: true }));
		const booked = new Map<Entry, LogRow>();
		expect(bookEntries(again, booked, d.inventory, price, d.pile)).toBe(false);
		expect(d.inventory.log.length).toBe(2);
		expect(booked.size).toBe(2);
	});
	it('after a reload within the 2 s the log was not stored: the row is added again, the pile is NOT (review 6, 4d)', () => {
		const d = desk();
		const first = [entry(40), entry(41)];
		bookEntries(first, d.booked, d.inventory, price, d.pile);
		// The stored log lacks the last row; the order book (stored at once) has both cards.
		const stale = emptyInventory();
		stale.log.push(d.inventory.log[0]);
		stale.drawers[3].push(0);
		const again = first.map((e) => ({ ...e, stored: true }));
		expect(bookEntries(again, new Map(), stale, price, d.pile)).toBe(true);
		expect(stale.log.length).toBe(2);
		expect(d.book()?.passes[1][3]).toEqual(['ogn-040-298', 'ogn-041-298']);
	});
	it('a card of the red list that the owner found in its drawer goes into the log AND the order book (review 6, 4a)', () => {
		const d = desk();
		bookEntries([entry(40)], d.booked, d.inventory, price, d.pile);
		const red = entry(41, { doneSlot: 3 }); // settleDoubt(entry, true) has set the drawer
		expect(bookByHand(red, d.booked, d.inventory, price, d.pile)).toBe(true);
		expect(bookByHand(red, d.booked, d.inventory, price, d.pile)).toBe(false);
		expect(d.inventory.drawers[3].length).toBe(2);
		expect(d.inventory.log[1].check).toMatch(/by hand/);
		expect(d.book()?.passes[1][3]).toEqual(['ogn-040-298', 'ogn-041-298']);
		// Its place in the pile is not known: the next pass's list gives no word (orderrun.test).
		expect(d.book()?.doubt?.[1]).toMatch(/by hand/);
	});
});

describe('twins and the same drawer', () => {
	const withTwin = cards.find((c) => twinCards(c).length > 0)!;
	const to = (drawer: number, kind: Plan['kind'] = 'sorted') => (): Plan => ({ drawer, kind, reason: '', row: '' });
	it('same drawer for every printing: the reader need not tell them apart, except in a full order', () => {
		expect(sameDrawer(withTwin, to(4), false)).toBe(true);
		expect(sameDrawer(withTwin, to(4), true)).toBe(false);
		// Both rejected in a full order (not part of it): the same pile.
		expect(sameDrawer(withTwin, to(10, 'reject'), true)).toBe(true);
	});
	it('different drawers: they must be told apart', () => {
		const twin = twinCards(withTwin)[0];
		const plan = (c: Card): Plan => ({ drawer: c === twin ? 5 : 4, kind: 'sorted', reason: '', row: '' });
		expect(sameDrawer(withTwin, plan, false)).toBe(false);
	});
});

describe('an emptied drawer can be taken back', () => {
	it('one drawer: the cards lie in it again, under a card that fell since; the "emptied" mark is gone', () => {
		const d = desk();
		bookEntries([entry(40), entry(41), entry(42, { doneSlot: 5, sent: 5 })], d.booked, d.inventory, price, d.pile);
		const undo = emptyDrawers(d.inventory, [3], 99);
		expect(d.inventory.drawers[3]).toEqual([]);
		expect(d.inventory.emptied?.length).toBe(1);
		// A card falls into drawer 3 before the owner notices the mis-tap.
		bookEntries([entry(43)], d.booked, d.inventory, price, d.pile);
		undoEmptied(d.inventory, undo);
		expect(d.inventory.drawers[3]).toEqual([0, 1, 3]);
		expect(d.inventory.emptied).toEqual([]);
		expect(d.inventory.drawers[5]).toEqual([2]);
		// A second undo changes nothing.
		undoEmptied(d.inventory, undo);
		expect(d.inventory.drawers[3]).toEqual([0, 1, 3]);
	});
	it('all drawers at once', () => {
		const d = desk();
		bookEntries([entry(40), entry(41, { doneSlot: 7, sent: 7 })], d.booked, d.inventory, price, d.pile);
		const undo = emptyDrawers(d.inventory, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect(d.inventory.drawers.flat()).toEqual([]);
		undoEmptied(d.inventory, undo);
		expect(d.inventory.drawers[3]).toEqual([0]);
		expect(d.inventory.drawers[7]).toEqual([1]);
		expect(d.inventory.emptied).toEqual([]);
	});
});
