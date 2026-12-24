// Sort planner: which drawer does a card go to?
//
// Pure: no browser, no machine. The machine has ten drawers (the firmware's slots 1..10). One of
// them is the reject drawer. Rule of the house: a card that is not known for certain never goes
// into a sorted drawer. It goes to the reject drawer, or the machine stops (reject drawer 0).
//
// Each mode has a table of rows. A row says "cards like this go to drawer n"; the tables are
// plain data, so the page can show and edit them and keep them in the browser's storage.
import type { Card } from '../cards';

export const DRAWERS = 10;

export type Mode = 'domain' | 'rarity' | 'value' | 'setnum';
export const MODES: { id: Mode; name: string }[] = [
	{ id: 'domain', name: 'Domain / colour' },
	{ id: 'rarity', name: 'Rarity' },
	{ id: 'value', name: 'Value' },
	{ id: 'setnum', name: 'Set and number' }
];

/** One line of a mode's table. `drawer` 0 = reject. */
export interface KeyRow {
	key: string;
	drawer: number;
}

export interface ValueRow {
	/** Cards worth less than this many EUR land here. The last row should be `Infinity`. */
	below: number;
	drawer: number;
}

export interface RangeRow {
	set: string;
	/** Collector numbers, both ends included. */
	from: number;
	to: number;
	drawer: number;
}

export interface Settings {
	/** 1..10, or 0: no reject drawer, the machine stops and the card is taken out by hand. */
	rejectDrawer: number;
	/** Cards per drawer, index 0 = drawer 1. Only used to warn. */
	capacity: number[];
	/** Keys: the six domains, "multi" (two domains), "Colorless", "none" (no domain printed). */
	domain: KeyRow[];
	/** Keys: the rarity names of the card list. */
	rarity: KeyRow[];
	value: {
		rows: ValueRow[];
		/** A card whose foil and non-foil price lie on different sides of a line: 0 = reject. */
		foilUnsure: number;
		/** A card without a price: 0 = reject. */
		noPrice: number;
	};
	setnum: {
		rows: RangeRow[];
		/**
		 * Alternate art, overnumbered, signature and the like share a number with the normal card
		 * or have none in the normal run. true: they follow the ranges by number. false: reject.
		 */
		variantsFollow: boolean;
	};
}

export interface Prices {
	/** Where the prices come from and of which day. */
	source: string;
	date: string;
	/** Card id -> EUR (non-foil). */
	eur: Record<string, number>;
	/** Card id -> EUR as foil, where a foil exists. */
	foil?: Record<string, number>;
}

export interface Plan {
	/** 1..10. 0 only if there is no reject drawer: the machine must stop. */
	drawer: number;
	kind: 'sorted' | 'reject';
	/** For the page and the log: why. */
	reason: string;
	/** The table row that decided, without the card's own numbers. Used to group counts. */
	row: string;
}

export const DOMAINS = ['Fury', 'Calm', 'Mind', 'Body', 'Chaos', 'Order'] as const;
export const RARITIES = ['Common', 'Uncommon', 'Rare', 'Epic', 'Showcase', 'Promo'] as const;
const NUMBERED_VARIANTS = new Set(['normal']);

export function defaultSettings(): Settings {
	return {
		rejectDrawer: 10,
		// As the lanes are drawn: drawers 1 to 4 and 6 to 9 hold 100 cards, 5 and 10 hold 50.
		// Cautious first numbers (an audit's advice); change them on the sort page once the real drawers are known.
		capacity: [80, 80, 80, 80, 40, 80, 80, 80, 80, 40],
		domain: [
			...DOMAINS.map((key, i) => ({ key, drawer: i + 1 })),
			{ key: 'multi', drawer: 7 },
			{ key: 'Colorless', drawer: 8 },
			{ key: 'none', drawer: 9 }
		],
		rarity: RARITIES.map((key, i) => ({ key, drawer: i + 1 })),
		value: {
			rows: [
				{ below: 0.5, drawer: 1 },
				{ below: 1, drawer: 2 },
				{ below: 2, drawer: 3 },
				{ below: 5, drawer: 4 },
				{ below: 10, drawer: 5 },
				{ below: 20, drawer: 6 },
				{ below: 50, drawer: 7 },
				{ below: Infinity, drawer: 8 }
			],
			foilUnsure: 0,
			noPrice: 0
		},
		setnum: { rows: [], variantsFollow: true }
	};
}

function reject(settings: Settings, reason: string, row = reason): Plan {
	return { drawer: settings.rejectDrawer, kind: 'reject', reason, row };
}

/** A row's drawer, or reject if the row says 0 or names the reject drawer. */
function to(settings: Settings, drawer: number, reason: string, row = reason): Plan {
	if (!Number.isInteger(drawer) || drawer < 1 || drawer > DRAWERS) return reject(settings, `${reason}: no drawer set`, row);
	if (drawer === settings.rejectDrawer) return reject(settings, reason, row);
	return { drawer, kind: 'sorted', reason, row };
}

export function domainKey(card: Card): string {
	if (card.domains.length === 0) return 'none';
	if (card.domains.length > 1) return 'multi';
	return card.domains[0];
}

/** Which value row a price falls into; -1 if none. */
export function valueRow(rows: ValueRow[], eur: number): number {
	return rows.findIndex((r) => eur < r.below);
}

/**
 * The drawer for one card. `card` is null when the reader found no code, or a code that is not
 * in the card list: always reject.
 */
export function planCard(card: Card | null, mode: Mode, settings: Settings, prices?: Prices | null): Plan {
	if (!card) return reject(settings, 'not read');

	if (mode === 'domain') {
		const key = domainKey(card);
		const row = settings.domain.find((r) => r.key === key);
		return row ? to(settings, row.drawer, key) : reject(settings, `no row for "${key}"`);
	}

	if (mode === 'rarity') {
		const row = settings.rarity.find((r) => r.key === card.rarity);
		return row ? to(settings, row.drawer, card.rarity) : reject(settings, `no row for "${card.rarity}"`);
	}

	if (mode === 'value') {
		const { rows, foilUnsure, noPrice } = settings.value;
		const eur = prices?.eur[card.id];
		if (eur === undefined || !Number.isFinite(eur)) return to0(settings, noPrice, 'no price');
		const i = valueRow(rows, eur);
		if (i < 0) return reject(settings, `no row for ${eur.toFixed(2)} EUR`);
		// The camera cannot tell foil from non-foil. If that would change the drawer, do not guess.
		const foil = prices?.foil?.[card.id];
		if (foil !== undefined && valueRow(rows, foil) !== i) {
			return to0(settings, foilUnsure, `foil ${foil.toFixed(2)} / plain ${eur.toFixed(2)} EUR`, 'foil or plain decides');
		}
		const row = rows[i];
		const label = Number.isFinite(row.below) ? `under ${row.below} EUR` : `${i ? rows[i - 1].below : 0} EUR and up`;
		return to(settings, row.drawer, `${eur.toFixed(2)} EUR, ${label}`, label);
	}

	// Set and number.
	const { rows, variantsFollow } = settings.setnum;
	if (!NUMBERED_VARIANTS.has(card.variant) && !variantsFollow) return reject(settings, `variant "${card.variant}"`);
	const row = rows.find((r) => r.set === card.set && card.num >= r.from && card.num <= r.to);
	return row
		? to(settings, row.drawer, `${row.set} ${row.from} to ${row.to}`)
		: reject(settings, `${card.set} ${card.num}: outside the ranges of this pass`, 'outside the ranges of this pass');
}

/** Like `to`, but 0 means "reject" by design, not "nothing set". */
function to0(settings: Settings, drawer: number, reason: string, row = reason): Plan {
	return drawer === 0 ? reject(settings, reason, row) : to(settings, drawer, reason, row);
}

// --- set and number: passes ---------------------------------------------------------------------

/** Drawers that can take sorted cards, in order. */
export function sortDrawers(settings: Settings): number[] {
	return Array.from({ length: DRAWERS }, (_, i) => i + 1).filter((d) => d !== settings.rejectDrawer);
}

/** First pass over a mixed pile: one drawer per set, in the order given. Sets beyond the drawers are rejected. */
export function passBySet(setIds: string[], settings: Settings): RangeRow[] {
	const drawers = sortDrawers(settings);
	return setIds.slice(0, drawers.length).map((set, i) => ({ set, from: 0, to: 9999, drawer: drawers[i] }));
}

/**
 * Later pass over one set's pile: numbers `from`..`to` cut into equal ranges, one per drawer.
 * Two passes with nine drawers split a set of up to 81 × the last range's size; a third pass
 * over each drawer's pile gets down to single numbers.
 */
export function passByNumber(set: string, from: number, to: number, settings: Settings): RangeRow[] {
	const drawers = sortDrawers(settings);
	const count = to - from + 1;
	if (count <= 0) return [];
	const n = Math.min(drawers.length, count);
	const rows: RangeRow[] = [];
	for (let i = 0; i < n; i++) {
		const a = from + Math.floor((count * i) / n);
		const b = from + Math.floor((count * (i + 1)) / n) - 1;
		rows.push({ set, from: a, to: b, drawer: drawers[i] });
	}
	return rows;
}

// --- checking and counting ----------------------------------------------------------------------

/** What is wrong with the settings, in words. Empty = fine. */
export function problems(settings: Settings, mode: Mode): string[] {
	const out: string[] = [];
	const okDrawer = (d: number) => Number.isInteger(d) && d >= 0 && d <= DRAWERS;
	if (!okDrawer(settings.rejectDrawer)) out.push('Reject drawer must be 0 (stop) or 1 to 10.');
	if (settings.capacity.length !== DRAWERS) out.push('Capacity needs ten numbers.');
	const rows: { drawer: number }[] =
		mode === 'domain' ? settings.domain : mode === 'rarity' ? settings.rarity : mode === 'value' ? settings.value.rows : settings.setnum.rows;
	if (rows.some((r) => !okDrawer(r.drawer))) out.push('A row names a drawer outside 0 to 10.');
	if (mode === 'value') {
		const lines = settings.value.rows.map((r) => r.below);
		if (lines.some((v, i) => i > 0 && !(v > lines[i - 1]))) out.push('Value lines must rise from row to row.');
		if (lines.length && lines[lines.length - 1] !== Infinity) out.push('The last value row should have no upper line.');
	}
	if (mode === 'setnum') {
		const r = settings.setnum.rows;
		if (!r.length) out.push('No ranges set: every card would be rejected.');
		for (let i = 0; i < r.length; i++) {
			if (r[i].from > r[i].to) out.push(`Range ${i + 1}: "from" is above "to".`);
			for (let j = 0; j < i; j++) {
				if (r[i].set === r[j].set && r[i].from <= r[j].to && r[j].from <= r[i].to) out.push(`Ranges ${j + 1} and ${i + 1} overlap; the upper one wins.`);
			}
		}
	}
	return out;
}

export interface DrawerCount {
	drawer: number;
	count: number;
	capacity: number;
	reject: boolean;
	/** The row labels that feed this drawer, with their counts. */
	parts: { reason: string; count: number }[];
}

/**
 * How many cards of a list fall into each drawer. With the built-in card list this counts
 * printings (one of each), not somebody's collection. Entry 0 of the answer is "machine stops"
 * (only used when there is no reject drawer).
 */
export function countDrawers(list: Card[], mode: Mode, settings: Settings, prices?: Prices | null): DrawerCount[] {
	const out: DrawerCount[] = Array.from({ length: DRAWERS + 1 }, (_, drawer) => ({
		drawer,
		count: 0,
		capacity: drawer ? (settings.capacity[drawer - 1] ?? 0) : 0,
		reject: drawer === settings.rejectDrawer,
		parts: []
	}));
	const parts = new Map<string, { drawer: number; reason: string; count: number }>();
	for (const card of list) {
		const plan = planCard(card, mode, settings, prices);
		out[plan.drawer].count++;
		const reason = plan.row;
		const key = `${plan.drawer}|${reason}`;
		const part = parts.get(key) ?? { drawer: plan.drawer, reason, count: 0 };
		part.count++;
		parts.set(key, part);
	}
	for (const p of parts.values()) out[p.drawer].parts.push({ reason: p.reason, count: p.count });
	return out;
}
