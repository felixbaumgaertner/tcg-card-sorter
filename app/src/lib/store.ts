// What the pages keep in the browser between visits: the sort tables and the dock's set-up.
// Nothing leaves the device.
import { CARD, PLATFORM, type Dock, type GeometrySettings, defaultGeometry } from './reader/geometry';
import { defaultDock, type DockSettings } from './reader/dock';
import { defaultSettings, type Mode, type Settings } from './sort/planner';

function read<T>(key: string): T | null {
	try {
		const text = localStorage.getItem(key);
		return text ? (JSON.parse(text) as T) : null;
	} catch {
		return null;
	}
}

// --- sort tables --------------------------------------------------------------------------------

const SORT_KEY = 'sort-settings-v1';

/** JSON has no "infinity"; the open-ended value row is stored as null. */
export function loadSort(): { mode: Mode; settings: Settings } {
	const saved = read<{ mode: Mode; settings: Settings }>(SORT_KEY);
	const fresh = defaultSettings();
	if (!saved?.settings) return { mode: 'domain', settings: fresh };
	const settings = { ...fresh, ...saved.settings };
	settings.value = { ...fresh.value, ...saved.settings.value };
	settings.value.rows = settings.value.rows.map((r) => ({ ...r, below: r.below ?? Infinity }));
	settings.setnum = { ...fresh.setnum, ...saved.settings.setnum };
	return { mode: saved.mode ?? 'domain', settings };
}

export function saveSort(mode: Mode, settings: Settings): void {
	localStorage.setItem(SORT_KEY, JSON.stringify({ mode, settings }));
}

// --- dock set-up --------------------------------------------------------------------------------

const DOCK_KEY = 'dock-setup-v1';

export interface DockSetup {
	/** Platform mm to picture pixels, for a picture of `width` × `height`. */
	toPicture: number[];
	width: number;
	height: number;
	pxPerMm: number;
	/** Colour of the empty platform, if it was taken. */
	empty: [number, number, number] | null;
	dock: DockSettings;
	geometry: GeometrySettings;
	/** The camera's zoom at set-up. The run sets it again: another zoom moves every strip. */
	zoom?: number | null;
}

export function loadDock(): DockSetup | null {
	const saved = read<DockSetup>(DOCK_KEY);
	if (!saved?.toPicture || saved.toPicture.length !== 9) return null;
	return { ...saved, dock: { ...defaultDock, ...saved.dock }, geometry: { ...defaultGeometry, ...saved.geometry } };
}

export function saveDock(setup: DockSetup): void {
	// `known` is a function and stays out.
	const { known: _known, ...dock } = setup.dock;
	localStorage.setItem(DOCK_KEY, JSON.stringify({ ...setup, dock }));
}

/** The dock for a camera picture of this size. */
export function dockFor(setup: DockSetup, width: number, height: number): Dock {
	const sx = width / setup.width;
	const sy = height / setup.height;
	const m = setup.toPicture;
	return { platform: PLATFORM, card: CARD, toPicture: [m[0] * sx, m[1] * sx, m[2] * sx, m[3] * sy, m[4] * sy, m[5] * sy, m[6], m[7], m[8]] };
}

// --- full order by set and number (several passes) -------------------------------------------------

export interface OrderSetup {
	/** Sets in the wanted order. */
	sets: string[];
	/** The piles are turned over (or otherwise fed in reverse) between passes. */
	reversing: boolean;
	/**
	 * Card ids in the wanted order, fixed before pass 1: those of a session log, or the whole list
	 * as it was then. It must not change between passes, also not through a new card list.
	 * Null: nothing fixed yet; pass 1 fixes the whole list.
	 */
	frozen: string[] | null;
	/** What `frozen` holds. */
	frozenFrom?: 'log' | 'list';
	/**
	 * A full-order run is under way: what pass 1 was started with. The reject drawer (it decides
	 * which drawers sort) and "piles are turned over" must stay as they were until the last pass.
	 */
	/** `mark`: the numbering pass 1 was started with (orderrun.ts numberingMark). */
	fixed?: { reject: number; reversing: boolean; at: number; mark?: string } | null;
}

/** What each pass of the full-order run put into each drawer, in the order the cards fell (ids). */
export interface OrderBook {
	/** `fixed.at` of the order run it belongs to. */
	at: number;
	/** passes[p][drawer]: ids, first fallen first. Part-piles of an emptied drawer follow each other. */
	passes: Record<number, string[][]>;
	/** doubt[p]: why the piles of pass p are not known card by card (a card counted by hand, a count taken back). The list of pass p+1 then gives no word for an unsure card. */
	doubt?: Record<number, string>;
	/** The cards piled last ("pass:time:id"): a card booked again after a reload is not piled twice. */
	seen?: string[];
}
const BOOK_KEY = 'order-book-v1';
export function loadOrderBook(): OrderBook | null {
	const saved = read<OrderBook>(BOOK_KEY);
	return saved && typeof saved.at === 'number' && saved.passes && typeof saved.passes === 'object' ? saved : null;
}
export function saveOrderBook(book: OrderBook | null): void {
	try {
		if (book) localStorage.setItem(BOOK_KEY, JSON.stringify(book));
		else localStorage.removeItem(BOOK_KEY);
	} catch {
		/* storage full: the next pass runs without the list of this one */
	}
}

const ORDER_KEY = 'order-setup-v1';

export function loadOrder(allSets: string[]): OrderSetup {
	try {
		const saved = JSON.parse(localStorage.getItem(ORDER_KEY) ?? 'null') as OrderSetup | null;
		if (saved && Array.isArray(saved.sets)) {
			const sets = saved.sets.filter((s) => allSets.includes(s));
			if (sets.length) return { sets, reversing: !!saved.reversing, frozen: Array.isArray(saved.frozen) && saved.frozen.length ? saved.frozen : null, frozenFrom: saved.frozenFrom ?? 'log', fixed: saved.fixed && typeof saved.fixed.at === 'number' ? { reject: Number(saved.fixed.reject), reversing: !!saved.fixed.reversing, at: saved.fixed.at } : null };
		}
	} catch {
		/* defaults */
	}
	return { sets: [...allSets], reversing: false, frozen: null };
}

export function saveOrder(setup: OrderSetup): void {
	localStorage.setItem(ORDER_KEY, JSON.stringify(setup));
}

// --- the run's own settings ---------------------------------------------------------------------

export interface RunSetup {
	onFault: 'stop' | 'reject';
	/** Two looks, cut differently, must name the same card. */
	twice: boolean;
	/** The name printed on the card is read once per card and must not speak for another card. */
	nameCheck: boolean;
	/** A card with a look-alike code in the list needs every character read with certainty, or its name confirmed. */
	strict: boolean;
	/** Pass of the full order that is being run (0 = the sort tables). Kept: a reload must not go back to 0. */
	orderPass: number;
	/** Pass 2+: an unsure card may be taken on the word of the stack list. Off unless the owner switches it on. */
	listWord: boolean;
}

const RUN_KEY = 'run-setup-v1';
export const defaultRunSetup: RunSetup = { onFault: 'stop', twice: true, nameCheck: true, strict: true, orderPass: 0, listWord: false };

export function loadRun(): RunSetup {
	const saved = read<Partial<RunSetup>>(RUN_KEY);
	const setup = { ...defaultRunSetup, ...(saved ?? {}) };
	if (!Number.isInteger(setup.orderPass) || setup.orderPass < 0) setup.orderPass = 0;
	return setup;
}

export function saveRun(setup: RunSetup): void {
	try {
		localStorage.setItem(RUN_KEY, JSON.stringify(setup));
	} catch {
		/* storage full: the settings of this visit still apply */
	}
}
