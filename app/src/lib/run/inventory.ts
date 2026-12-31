// What the machine has put where: a log of every card dropped, and from it what lies in each
// drawer right now, how full it is and what it is worth. Pure; the page keeps it in the
// browser's storage so it survives a reload in mid-session.

export interface LogRow {
	/** Clock time, ms since 1970. */
	time: number;
	/** Code as read, e.g. "VEN 088a/166". Empty if the card was not read. */
	code: string;
	/** Card id in the card list; empty if unknown. */
	id: string;
	name: string;
	drawer: number;
	/** "sorted", "reject", or "machine" for a card the board rejected by itself. */
	kind: string;
	/** EUR, or null if no price is known. */
	price: number | null;
	/** Time the look took, ms. */
	ms: number;
	/** The board's CHECK line, if it flagged this card (it may lie in a neighbour drawer). */
	check: string;
	/** Twins ("039" / "039a") the reader could not tell apart: the card is one of these ids. `id` is the one that was read. */
	oneOf?: string[];
	/** Taken although the reader was not sure, because the stack built in the pass before expected this card: the evidence that fitted. */
	listed?: string;
}

export interface Inventory {
	/** Every card of the session, oldest first. Emptying a drawer does not remove rows here. */
	log: LogRow[];
	/** drawers[1..10]: indexes into `log` of the cards that lie in each drawer now. */
	drawers: number[][];
	/** Every time a drawer was emptied: when, which, how many cards it held. */
	emptied?: { time: number; drawer: number; cards: number }[];
}

export const emptyInventory = (): Inventory => ({ log: [], drawers: Array.from({ length: 11 }, () => []) });

export function addRow(inv: Inventory, row: LogRow): void {
	if (!Number.isInteger(row.drawer) || row.drawer < 1 || row.drawer > 10) return;
	inv.log.push(row);
	inv.drawers[row.drawer].push(inv.log.length - 1);
}

/** The drawer was taken out and emptied. The log keeps its cards. */
export function emptyDrawer(inv: Inventory, drawer: number, time = Date.now()): void {
	if (!(drawer >= 1 && drawer <= 10)) return;
	if (inv.drawers[drawer].length) (inv.emptied ??= []).push({ time, drawer, cards: inv.drawers[drawer].length });
	inv.drawers[drawer] = [];
}

/** A booked card turned out to lie in another drawer (the board's later word): the row follows. */
/** What `emptyDrawers` took out, for taking the tap back. */
export interface Emptied {
	rows: Record<number, number[]>;
	marks: number;
}

/** Several drawers emptied at one tap; returns what is needed to undo it. */
export function emptyDrawers(inv: Inventory, drawers: number[], time = Date.now()): Emptied {
	const rows: Record<number, number[]> = {};
	const before = inv.emptied?.length ?? 0;
	for (const d of drawers) {
		if (!(d >= 1 && d <= 10)) continue;
		rows[d] = [...inv.drawers[d]];
		emptyDrawer(inv, d, time);
	}
	return { rows, marks: (inv.emptied?.length ?? 0) - before };
}

/** The tap was a mistake: the cards lie in the drawers again, under any card that fell since. */
export function undoEmptied(inv: Inventory, undo: Emptied): void {
	for (const [d, rows] of Object.entries(undo.rows)) inv.drawers[Number(d)] = [...rows, ...inv.drawers[Number(d)].filter((n) => !rows.includes(n))];
	if (undo.marks > 0 && inv.emptied) inv.emptied.splice(Math.max(0, inv.emptied.length - undo.marks), undo.marks);
	undo.rows = {};
	undo.marks = 0;
}

export function moveRow(inv: Inventory, row: LogRow, drawer: number): void {
	const n = inv.log.indexOf(row);
	if (n < 0 || !(drawer >= 1 && drawer <= 10)) return;
	const from = inv.drawers[row.drawer]?.indexOf(n) ?? -1;
	// Only a card that still lies in its drawer moves; one emptied out with it stays a line of the log.
	if (from >= 0) {
		inv.drawers[row.drawer].splice(from, 1);
		inv.drawers[drawer].push(n);
	}
	row.drawer = drawer;
}

/** A booked card is not in its drawer after all (the board took its count back). The log keeps the line, marked. */
export function takeBack(inv: Inventory, row: LogRow, note: string): void {
	const n = inv.log.indexOf(row);
	if (n < 0) return;
	const at = inv.drawers[row.drawer]?.indexOf(n) ?? -1;
	if (at >= 0) inv.drawers[row.drawer].splice(at, 1);
	row.check = row.check ? `${row.check}; ${note}` : note;
	row.price = null;
}

export interface DrawerState {
	drawer: number;
	count: number;
	capacity: number;
	/** 0 = fine, 1 = nearly full (90 % and up), 2 = full. */
	level: 0 | 1 | 2;
	/** Sum of the known prices, EUR. */
	value: number;
	/** Cards without a price. */
	unpriced: number;
	/** Cards the board flagged (rule R2) in this drawer or aimed at a neighbour. */
	flagged: number;
}

export function drawerStates(inv: Inventory, capacity: number[]): DrawerState[] {
	return Array.from({ length: 10 }, (_, i) => {
		const drawer = i + 1;
		const rows = inv.drawers[drawer].map((n) => inv.log[n]);
		const cap = capacity[i] ?? 0;
		const count = rows.length;
		return {
			drawer,
			count,
			capacity: cap,
			level: cap > 0 && count >= cap ? 2 : cap > 0 && count >= Math.floor(cap * 0.9) ? 1 : 0,
			value: Math.round(rows.reduce((sum, r) => sum + (r.price ?? 0), 0) * 100) / 100,
			unpriced: rows.filter((r) => r.price === null).length,
			flagged: rows.filter((r) => r.check).length
		};
	});
}

export function isFull(inv: Inventory, capacity: number[], drawer: number): boolean {
	const cap = capacity[drawer - 1] ?? 0;
	return cap > 0 && inv.drawers[drawer].length >= cap;
}

export interface Pile {
	id: string;
	code: string;
	name: string;
	count: number;
	price: number | null;
	total: number;
}

/** What is in a drawer: one line per card kind, most valuable first; unread cards as one line. */
export function drawerContents(inv: Inventory, drawer: number): Pile[] {
	const piles = new Map<string, Pile>();
	for (const n of inv.drawers[drawer] ?? []) {
		const r = inv.log[n];
		const key = r.id || r.code || '?';
		const pile = piles.get(key) ?? { id: r.id, code: r.code, name: r.name || (r.code ? 'not in the card list' : 'not read'), count: 0, price: r.price, total: 0 };
		pile.count++;
		pile.total = Math.round((pile.total + (r.price ?? 0)) * 100) / 100;
		piles.set(key, pile);
	}
	return [...piles.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

const cell = (v: string | number | null): string => {
	const text = v === null ? '' : String(v);
	return /[",\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** The log as a CSV file: time, code, name, drawer, price, ms and a few more. */
export function toCsv(log: LogRow[]): string {
	const head = ['time', 'code', 'name', 'drawer', 'price_eur', 'look_ms', 'kind', 'card_id', 'check', 'one_of', 'taken_on_list'];
	const lines = log.map((r) =>
		[new Date(r.time).toISOString(), r.code, r.name, r.drawer, r.price === null ? null : r.price.toFixed(2), Math.round(r.ms), r.kind, r.id, r.check, (r.oneOf ?? []).join(' '), r.listed ?? ''].map(cell).join(',')
	);
	return [head.join(','), ...lines].join('\n') + '\n';
}

export function totalValue(inv: Inventory): number {
	return Math.round(inv.drawers.flat().reduce((sum, n) => sum + (inv.log[n].price ?? 0), 0) * 100) / 100;
}
