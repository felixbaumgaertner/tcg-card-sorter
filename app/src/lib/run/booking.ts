// From the run's entries to the session log: every card the board confirmed is booked once, and
// the board's later word on a booked card (count taken back, another drawer) is followed. This was
// `book()` and `settle()` inside the run page; here it can be tested (review 6, finding 12).

import { twinCards, type Card } from '../cards';
import type { Plan } from '../sort/planner';
import { addRow, moveRow, takeBack, type Inventory, type LogRow } from './inventory';
import type { Entry } from './session';

/** Tells the order book: a card went into a drawer (put) or left it. `key` names the booking. */
export type Pile = (drawer: number, id: string, put: boolean, opts?: { key?: string; byHand?: string }) => void;

const keyOf = (e: Entry) => `${e.time}:${e.card}`;

function rowOf(e: Entry, price: (id: string) => number | null, check: string): LogRow {
	return {
		time: e.time,
		code: e.code ?? '',
		id: e.id ?? '',
		name: e.name ?? '',
		drawer: e.doneSlot!,
		kind: e.looks === 0 ? 'machine' : e.kind,
		price: e.id ? price(e.id) : null,
		ms: e.lookMs,
		check,
		...(e.oneOf ? { oneOf: [...e.oneOf] } : {}),
		...(e.listed ? { listed: e.listed } : {})
	};
}

/**
 * Books what is new in `entries`. `booked` remembers which entry made which row (kept by the
 * caller for the life of the run object). Returns true if the inventory changed.
 */
export function bookEntries(entries: readonly Entry[], booked: Map<Entry, LogRow>, inventory: Inventory, price: (id: string) => number | null, pile: Pile): boolean {
	let changed = false;
	for (const e of entries) {
		let row = booked.get(e);
		// A count the board took back, and the card is counted again (by the board on the owner's word, or by hand from
		// the red list): the old line stays as it is, a new one is written.
		const again = row !== undefined && row.check.includes('count taken back') && e.doneSlot !== null && !e.undone;
		if (again) {
			booked.delete(e);
			row = undefined;
		}
		if (row) {
			// The board's later word on a card that is already in the log.
			if (e.doneSlot === null && e.undone && !row.check.includes('count taken back')) {
				pile(row.drawer, row.id, false);
				takeBack(inventory, row, 'count taken back by the machine: the card slid back onto the platform');
				changed = true;
			} else if (e.doneSlot !== null && e.doneSlot !== row.drawer) {
				if (row.kind === 'sorted') {
					pile(row.drawer, row.id, false, { byHand: 'a card ended in another drawer than the one first counted' });
					pile(e.doneSlot, row.id, true, { byHand: 'a card ended in another drawer than the one first counted' });
				}
				moveRow(inventory, row, e.doneSlot);
				changed = true;
			}
			continue;
		}
		if (e.doneSlot === null) continue;
		// Booked before a reload: its line is in the stored log (unless that was not written in time).
		if (e.stored) {
			const old = inventory.log.findLast((r) => r.time === e.time && r.drawer === e.doneSlot && r.code === (e.code ?? ''));
			if (old) {
				booked.set(e, old);
				continue;
			}
		}
		const fresh = rowOf(e, price, [e.check, e.oneOf ? `one of ${e.oneOf.join(' / ')}: the reader cannot tell them apart (same drawer)` : ''].filter(Boolean).join('; '));
		addRow(inventory, fresh);
		// (the key: after a reload the same booking may come a second time; the pile takes it once)
		if (fresh.kind === 'sorted') pile(fresh.drawer, fresh.id, true, again ? { key: `${keyOf(e)}:again`, byHand: 'a card whose count was taken back was counted again (its place in the pile is not known)' } : { key: keyOf(e) });
		// The row as the caller's state holds it, so that later corrections find it.
		const kept = inventory.log.at(-1);
		if (kept) booked.set(e, kept);
		changed = true;
	}
	return changed;
}

/**
 * A card of a run that is already put away, and the board took its count back afterwards (`card undone`
 * after a new run was started here): its row leaves that run's list. The row is found in the stored
 * log (the run's own `booked` map is gone with the run). Returns true if the inventory changed.
 */
export function takeBackPast(entry: Entry, booked: Map<Entry, LogRow>, inventory: Inventory, pile: Pile): boolean {
	if (booked.has(entry)) return false;
	const row = inventory.log.findLast((r) => r.time === entry.time && r.drawer === entry.sent && r.code === (entry.code ?? '') && !r.check.includes('count taken back'));
	if (!row) return false;
	pile(row.drawer, row.id, false);
	takeBack(inventory, row, 'count taken back after the run ended: a sensor read the card again');
	booked.set(entry, row);
	return true;
}

/**
 * The owner found a red-list card in its drawer ("It lies in drawer N: count it"). It goes into
 * the log AND into the order book: the pile holds it, so the next pass's list must hold it too.
 * Where in the pile it lies nobody knows, so that pass's piles are marked as not exactly known.
 */
export function bookByHand(entry: Entry, booked: Map<Entry, LogRow>, inventory: Inventory, price: (id: string) => number | null, pile: Pile): boolean {
	const old = booked.get(entry);
	const again = old !== undefined && old.check.includes('count taken back') && !entry.undone;
	if (again) booked.delete(entry);
	if (booked.has(entry) || entry.doneSlot === null) return false;
	addRow(inventory, { ...rowOf(entry, price, 'found in the drawer by hand (red list)'), kind: entry.kind });
	const kept = inventory.log.at(-1);
	if (!kept || kept.time !== entry.time) return false;
	booked.set(entry, kept);
	if (kept.kind === 'sorted' && kept.id) pile(kept.drawer, kept.id, true, { key: again ? `${keyOf(entry)}:again` : keyOf(entry), byHand: 'a card was counted by hand (its place in the pile is not known)' });
	return true;
}

/**
 * Every twin of the card ("039" / "039a") goes to the same drawer, so the reader need not tell
 * them apart. In a full order two printings are two places in every pass: never the same.
 */
export function sameDrawer(card: Card, planFor: (card: Card) => Plan, fullOrder: boolean): boolean {
	const mine = planFor(card);
	return twinCards(card).every((twin) => {
		const other = planFor(twin);
		if (other.drawer !== mine.drawer || other.kind !== mine.kind) return false;
		return !(fullOrder && mine.kind === 'sorted');
	});
}
