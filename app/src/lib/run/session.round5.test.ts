// Round 5 (app/REVIEW.txt "ROUND 5"): the suspected S1 to S5, the store across a reload (R5-1),
// the run number in `count:`/`sorter:` lines, and the invariant of the lists as a property test
// with lost, doubled, late and reordered lines, board restarts and page reloads.
import { writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardById, cards } from '../cards';
import type { MachineLink } from '../link/link';
import { MockMachine } from '../link/mock';
import { defaultSettings, planCard } from '../sort/planner';
import { defaultRun, SortRun, type Entry, type Look } from './session';

const epic = cardById('rad-154')!; // drawer 4 by rarity
const seen = (): Look => ({ code: epic.id, card: epic, faults: [], ms: 50 });
const plan = (card: Parameters<typeof planCard>[0]) => planCard(card, 'rarity', defaultSettings());
const slots = (...n: number[]) => `slots ${Array.from({ length: 10 }, (_, i) => n[i] ?? 0).join(' ')}`;

class Wire implements MachineLink {
	readonly name = 'wire';
	onLine: ((line: string) => void) | null = null;
	onClose: ((why: string) => void) | null = null;
	sent: string[] = [];
	async open() {}
	async close() {}
	async reconnect() {}
	async send(line: string) {
		this.sent.push(line);
	}
	says(line: string) {
		this.onLine?.(line);
	}
	cut() {
		this.onClose?.('Bluetooth connection lost');
	}
}

describe('round 5: suspected cases', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const fresh = (settings = {}) => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan }, { ...defaultRun, ...settings });
		return { wire, sorter };
	};
	const listed = (s: SortRun) => s.summary().perDrawer.reduce((a, b) => a + b, 0) + s.doubts.length;

	it('S1: after a board restart (card numbers begin anew) the old open card is not booked by the new numbers', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		for (let n = 1; n <= 4; n++) {
			wire.says(`card ready ${n}`);
			await go(10);
			wire.says(`card done ${n} slot 4 | 1900 ms | ${n} so far`);
		}
		wire.says('card ready 5');
		await go(10);
		expect(wire.sent.at(-1)).toBe('to 4 5');
		// The board restarts (the link drops with it) and something else runs on it (BOOT demo, USB)
		// before the page saw "idle".
		wire.cut();
		sorter.reconnected();
		wire.says('paired');
		await go(10);
		wire.says(`count: 0 done, last card 0 slot 0, ${slots()}`);
		wire.says('sorter: asking, card number 1, 0 sorted, 0 rejected, 0 flagged, 0 pauses');
		await go(10);
		expect(sorter.state).toBe('idle');
		wire.says('card ready 1');
		wire.says('card done 1 slot 2 | 1900 ms | 1 so far');
		wire.says(`count: 5 done, last card 5 slot 2, ${slots(0, 5)}`);
		await go(10);
		expect(sorter.summary().perDrawer[2]).toBe(0);
		expect(sorter.summary().perDrawer[4]).toBe(4);
		expect(sorter.doubts.map((e) => e.card)).toEqual([5]); // card 5 of the old run: look by hand
	});

	it('S2: plain Resume after "did not leave": the card may have fallen by itself, so it goes to the red list', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): The card did not leave the platform. Gate is open and the platform tilted: take the card out from the top, put it back on the stack, then 'resume'.");
		await go(10);
		expect(sorter.doubts.length).toBe(0); // the owner may still say "it fell: count it"
		await sorter.resume();
		expect(sorter.doubts.map((e) => e.card)).toEqual([1]);
		expect(listed(sorter)).toBe(1);
	});

	it('S2: the owner says "I took it off": no red list', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): The card did not leave the platform. Gate is open and the platform tilted: take the card out from the top, put it back on the stack, then 'resume'.");
		await go(10);
		await sorter.resume(false, true);
		expect(sorter.doubts.length).toBe(0);
	});

	it('S2: "resume counted" books it instead, and nothing is in the red list', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): The card did not leave the platform. Gate is open and the platform tilted: take the card out from the top, put it back on the stack, then 'resume'.");
		await go(10);
		await sorter.resume(true);
		wire.says('card done 1 slot 4 | 1900 ms | 1 so far');
		await go(10);
		expect(sorter.doubts.length).toBe(0);
		expect(sorter.summary().perDrawer[4]).toBe(1);
	});

	it('S3: `card ready n` twice: one look, one answer, one entry', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		wire.says('card ready 1');
		wire.says('card ready 1');
		await go(10);
		wire.says('card ready 1'); // and once more after `to` went out
		await go(10);
		expect(wire.sent.filter((l) => l.startsWith('to '))).toEqual(['to 4 1']);
		expect(wire.sent).not.toContain('stop');
		wire.says('card done 1 slot 4 | 1900 ms | 1 so far');
		await go(10);
		expect(sorter.entries.length).toBe(1);
		expect(sorter.entries[0].mismatch).toBe(false);
		expect(sorter.summary().perDrawer[4]).toBe(1);
	});

	it('S4: a late copy of `card done n` after `card undone n` books nothing', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.says('card done 1 slot 4 | 1900 ms | 1 so far');
		wire.says('card undone 1 slot 4 | 0 so far');
		wire.says('card done 1 slot 4 | 1900 ms | 1 so far');
		await go(10);
		expect(sorter.entries.length).toBe(1);
		expect(sorter.summary().perDrawer[4]).toBe(0);
	});

	it('S5: lines of a run this page did not start are not booked', async () => {
		const { wire, sorter } = fresh();
		wire.says('card done 3 slot 2 | 1900 ms | 1 so far');
		wire.says(`count: 1 done, last card 3 slot 2, ${slots(0, 1)}`);
		await go(10);
		expect(sorter.entries.length).toBe(0);
		expect(listed(sorter)).toBe(0);
	});

	it('R5-1: the card on its way outlives a reload; after taking the run over the count line books it', async () => {
		const a = fresh();
		await a.sorter.start();
		a.wire.says('card ready 7');
		await go(10);
		expect(a.wire.sent.at(-1)).toBe('to 4 7');
		const stored = JSON.parse(JSON.stringify(a.sorter.snapshot()));
		expect(stored.open.length).toBe(1);
		// The page is loaded anew.
		const b = fresh();
		b.sorter.restore(stored);
		expect(b.sorter.doubts.map((e) => e.card)).toEqual([7]); // visible at once
		b.wire.says('sorter: paused, card number 8, 1 sorted, 0 rejected, 0 flagged, 1 pauses');
		b.sorter.adopt();
		b.wire.says(`count: 1 done, last card 7 slot 4, ${slots(0, 0, 0, 1)}`);
		await go(10);
		expect(b.sorter.doubts.length).toBe(0);
		expect(b.sorter.summary().perDrawer[4]).toBe(1);
		// And the red list itself is stored too.
		const c = fresh();
		c.sorter.restore(stored);
		const again = fresh();
		again.sorter.restore(JSON.parse(JSON.stringify(c.sorter.snapshot())));
		expect(again.sorter.doubts.map((e) => e.card)).toEqual([7]);
	});

	it('R5-1: if the count line names another card, the stored card stays in the red list', async () => {
		const a = fresh();
		await a.sorter.start();
		a.wire.says('card ready 7');
		await go(10);
		const b = fresh();
		b.sorter.restore(JSON.parse(JSON.stringify(a.sorter.snapshot())));
		b.sorter.adopt();
		b.wire.says(`count: 6 done, last card 6 slot 4, ${slots(0, 0, 0, 6)}`);
		await go(10);
		expect(b.sorter.doubts.map((e) => e.card)).toEqual([7]);
		expect(b.sorter.summary().perDrawer[4]).toBe(0);
	});

	it('run number: a count line of another run books nothing, one of this run does', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		wire.says(`count: 37 done, last card 52 slot 3, ${slots(5, 5, 20)}, run 1111`); // the run before: start not confirmed yet
		wire.says('card ready 53');
		await go(10);
		expect(wire.sent.at(-1)).toBe('to 4 53');
		wire.says(`count: 0 done, last card 0 slot 0, ${slots()}, run 2222`);
		wire.cut();
		sorter.reconnected();
		wire.says('paired');
		await go(10);
		wire.says(`count: 37 done, last card 53 slot 4, ${slots(0, 0, 0, 37)}, run 1111`); // a stale line
		await go(10);
		expect(sorter.summary().perDrawer[4]).toBe(0);
		wire.says(`count: 1 done, last card 53 slot 4, ${slots(0, 0, 0, 1)}, run 2222`);
		await go(10);
		expect(sorter.summary().perDrawer[4]).toBe(1);
	});

	it('run number: a status line of another run ends this page\'s run and red-lists its open card', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.says(`count: 0 done, last card 0 slot 0, ${slots()}, run 2222`);
		wire.cut();
		sorter.reconnected();
		wire.says('paired');
		await go(10);
		wire.says('sorter: asking, run 3333, card number 1, 0 sorted, 0 rejected, 0 flagged, 0 pauses');
		await go(10);
		expect(sorter.state).toBe('idle');
		expect(sorter.doubts.map((e) => e.card)).toEqual([1]);
	});
});

// --- the invariant ---------------------------------------------------------------------------------
// Every card that left the stack for a drawer is in exactly one list: a drawer list (the reject
// drawer is one of them) or the red "look by hand" list. No card twice. A drawer list holds only
// cards the board put into that drawer.

/** The link with a bad day: lines lost, doubled, late (so also out of order); commands lost. */
class Lossy implements MachineLink {
	readonly name = 'lossy';
	onLine: ((line: string) => void) | null = null;
	onClose: ((why: string) => void) | null = null;
	calm = false;
	trace: string[] = [];
	constructor(
		private machine: MockMachine,
		private rnd: () => number,
		private p: { lose: number; twice: number; late: number; lateMs: number; loseCmd: number }
	) {
		machine.onLine = (line) => {
			this.trace.push(`      board: ${line}`);
			if (this.calm) return void this.say(line);
			if (this.rnd() < this.p.lose) return;
			const copies = this.rnd() < this.p.twice ? 2 : 1;
			for (let i = 0; i < copies; i++) {
				if (this.rnd() < this.p.late) setTimeout(() => this.say(line), 1 + Math.floor(this.rnd() * this.p.lateMs));
				else this.say(line);
			}
		};
		machine.onClose = (why) => this.onClose?.(why);
	}
	private say(line: string) {
		this.trace.push(`< ${line}`);
		this.onLine?.(line);
	}
	open() {
		return this.machine.open();
	}
	close() {
		return this.machine.close();
	}
	reconnect() {
		return this.machine.reconnect();
	}
	async send(line: string) {
		if (!this.calm && this.rnd() < this.p.loseCmd) return void this.trace.push(`> ${line}   (LOST)`);
		this.trace.push(`> ${line}`);
		return this.machine.send(line);
	}
}

interface Outcome {
	violations: string[];
	drawers: number;
	red: number;
	redFell: number;
	restarts: number;
	reloads: number;
}

async function storm(seed: number, total: number): Promise<Outcome> {
	// mulberry32: no short cycles (a plain multiply in doubles loses bits and can lock into a loop).
	let s = (seed * 2654435761) >>> 0;
	const rnd = () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const list = cards.filter((c) => plan(c).kind === 'sorted').slice(0, 60);
	const deck = [null, ...Array.from({ length: total }, () => list[Math.floor(rnd() * list.length)])];
	const machine = new MockMachine({
		feedMs: 20,
		cycleMs: 30,
		askToMs: 400,
		stack: total,
		rejectSlot: 0,
		lateMs: 3,
		seed,
		faults: { notFlat: 0.02, jam: 0.01, stuck: 0.02, odd: 0.02, stillSeen: 0.02, slidBack: 0.3, movedAsk: 0, movedTilt: 0, lostLine: 0 }
	});
	const link = new Lossy(machine, rnd, { lose: 0.04, twice: 0.08, late: 0.15, lateMs: 60, loseCmd: 0.03 });
	// What the page keeps: the session log (card -> drawer), as `book()` on the run page does.
	const rows = new Map<Entry, number>();
	let run!: SortRun;
	const look = async (): Promise<Look> => {
		const physical = machine.platform;
		await new Promise((r) => setTimeout(r, 5));
		if (physical === null) return { code: null, card: null, faults: ['absent'], ms: 5, tag: physical };
		const card = deck[physical]!;
		return { code: card.id.toUpperCase(), card, faults: [], ms: 5, tag: physical };
	};
	const book = () => {
		for (const e of run.entries) {
			// Booked before a reload: the line is in the stored log already (as on the run page).
			if (e.stored && !rows.has(e)) for (const old of [...rows.keys()]) if (old.card === e.card && old.time === e.time) rows.delete(old);
			if (e.doneSlot !== null) rows.set(e, e.doneSlot);
			else rows.delete(e);
		}
	};
	const settings = { ...defaultRun, count: 0, onFault: 'stop' as const, rejectDrawer: 10, budgetMs: 240, hardMs: 340, watchdogMs: 800, pauseWaitMs: 1600 };
	// A page that was loaded anew is dead: its looks never end, its commands go nowhere.
	let tab = 0;
	const page = (saved: ReturnType<SortRun['snapshot']> | null) => {
		const me = ++tab;
		const own: MachineLink = {
			name: 'tab',
			onLine: null,
			onClose: null,
			open: () => link.open(),
			close: () => link.close(),
			reconnect: () => link.reconnect(),
			send: (line) => (me === tab ? link.send(line) : Promise.resolve())
		};
		link.onLine = (line) => own.onLine?.(line);
		link.onClose = (why) => own.onClose?.(why);
		const mine = new SortRun(own, { look: () => (me === tab ? look() : new Promise<Look>(() => {})), plan, changed: () => me === tab && book() }, { ...settings });
		run = mine;
		run.restore(saved);
	};
	page(null);
	await machine.open();
	let restarts = 0;
	let reloads = 0;
	let quiet = 0;
	let lastLog = 0;
	let idle = 0;
	const empty = () => machine.stack.length === 0 && machine.platform === null;
	/** The owner: does what the page says, every so often. */
	const person = async () => {
		if (run.linkLost) {
			await machine.open();
			run.reconnected();
			return;
		}
		if (run.log.length === lastLog) quiet++;
		else quiet = 0;
		lastLog = run.log.length;
		idle = run.state === 'idle' || run.state === 'finished' ? idle + 1 : 0;
		if (run.needsLevel) return run.homeLevel();
		if (run.needsHome) return run.home();
		if (run.state === 'paused') {
			// The owner looks at the platform and says what they found.
			if (machine.paused && machine.platform !== null) {
				machine.takeCardOff();
				return run.resume(false, true);
			}
			return run.resume(run.offerCounted);
		}
		if (run.state === 'idle' && run.boardPaused) {
			run.adopt();
			return;
		}
		if ((run.state === 'idle' || run.state === 'finished') && !empty()) {
			if (idle === 2) await run.askStatus();
			if (idle >= 4) {
				idle = 0;
				await run.start();
			}
			return;
		}
		// Nothing moves: the owner switches Bluetooth off and on.
		if (quiet >= 6) {
			quiet = 0;
			machine.drop();
		}
	};
	for (let tick = 0; tick < 4000; tick++) {
		await vi.advanceTimersByTimeAsync(40);
		if (empty() && tick % 5 === 0 && (run.state === 'finished' || run.state === 'paused' || run.state === 'idle')) break;
		const dice = rnd();
		if (dice < 0.004 && restarts < 3) {
			restarts++;
			link.trace.push('*** board restarted');
			machine.reset(); // power cut: the board forgets everything
		} else if (dice < 0.01 && reloads < 4) {
			reloads++;
			book();
			link.trace.push(`*** page reloaded: ${JSON.stringify(run.snapshot().open.map((e) => e.card))} open`);
			const stored = JSON.parse(JSON.stringify(run.snapshot()));
			machine.drop(); // a page that is loaded anew loses its Bluetooth connection
			page(stored);
			await machine.open(); // "Connect"
			void run.askStatus();
		} else if (dice < 0.02) {
			link.trace.push('*** link flap');
			machine.drop();
		}
		else if (tick % 6 === 0) await person();
	}
	// The storm is over: one calm look at the board, then the lists must be right.
	link.calm = true;
	await vi.advanceTimersByTimeAsync(600);
	machine.drop();
	await vi.advanceTimersByTimeAsync(50);
	await machine.open();
	run.reconnected();
	await vi.advanceTimersByTimeAsync(600);
	if (run.state === 'paused') await run.drop();
	await vi.advanceTimersByTimeAsync(200);
	book();
	// The owner looks into the drawers for every card of the red list and says what is true.
	const redAtEnd = run.doubts.length;
	let redFell = 0;
	for (const e of [...run.doubts]) {
		// (A card that was taken off after a restart and sorted again later is in its list already.)
		const fell = machine.dropped.some((d) => d.physical === e.tag && d.card === e.card && d.slot === e.sent) && ![...rows.keys()].some((r) => r.tag === e.tag);
		if (fell) redFell++;
		run.settleDoubt(e, fell);
		if (fell) rows.set(e, e.sent);
	}

	const v: string[] = [];
	const inDrawer = new Map<number, number>();
	for (let d = 1; d <= 10; d++) for (const physical of machine.drawers[d]) inDrawer.set(physical, d);
	const where = new Map<number, string>();
	const put = (physical: unknown, list: string) => {
		if (typeof physical !== 'number') return;
		if (where.has(physical)) v.push(`physical card ${physical} is in two lists: ${where.get(physical)} and ${list}`);
		where.set(physical, list);
	};
	const perDrawer = new Array<number>(11).fill(0);
	for (const [e, d] of rows) {
		perDrawer[d]++;
		put(e.tag, `drawer ${d}`);
		if (typeof e.tag === 'number' && inDrawer.get(e.tag) !== d) v.push(`the list of drawer ${d} names physical card ${e.tag}, which lies ${inDrawer.has(e.tag) ? `in drawer ${inDrawer.get(e.tag)}` : 'in no drawer'}`);
	}
	for (const e of run.doubts) put(e.tag, 'red list');
	for (let d = 1; d <= 10; d++) if (perDrawer[d] > machine.drawers[d].length) v.push(`the list of drawer ${d} has ${perDrawer[d]} cards, the drawer holds ${machine.drawers[d].length}`);
	// Every card that fell after this page named its drawer is somewhere.
	for (const [physical, d] of inDrawer) if (!where.has(physical)) v.push(`physical card ${physical} lies in drawer ${d} and is in no list`);
	if (!empty()) v.push(`not finished: ${machine.stack.length} cards left, state ${run.state}: ${run.message}`);
	if (process.env.STORM_TRACE && v.length) writeFileSync(`${process.env.STORM_TRACE}/storm-${seed}.txt`, [...link.trace, ...v, `dropped: ${JSON.stringify(machine.dropped)}`, `rows: ${[...rows].map(([e, d]) => `${e.card}/${String(e.tag)}>${d}`).join(' ')}`, `red(after settling): ${run.doubts.map((e) => `${e.card}/${String(e.tag)} ${e.reason}`).join(' | ')}`].join('\n'));
	return { violations: v, drawers: rows.size, red: redAtEnd, redFell, restarts, reloads };
}

describe('round 5: the lists against the machine, random event orders', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const seeds = Number(process.env.STORM_SEEDS ?? 40);
	const first = Number(process.env.STORM_FIRST ?? 1);
	it(`${seeds} storms of 40 cards: every card that fell is in exactly one list, none twice, none in a wrong one`, { timeout: 600_000 }, async () => {
		const bad: string[] = [];
		let drawers = 0;
		let red = 0;
		let redFell = 0;
		let restarts = 0;
		let reloads = 0;
		for (let seed = first; seed < first + seeds; seed++) {
			const o = await storm(seed, 40);
			drawers += o.drawers;
			red += o.red;
			redFell += o.redFell;
			restarts += o.restarts;
			reloads += o.reloads;
			for (const line of o.violations.slice(0, 4)) bad.push(`seed ${seed}: ${line}`);
		}
		console.log(`storms: ${seeds} seeds, ${drawers} cards in drawer lists, ${red} in the red list at the end (${redFell} of them had fallen), ${restarts} restarts, ${reloads} reloads, ${bad.length} violations`);
		expect(bad).toEqual([]);
		expect(restarts + reloads).toBeGreaterThan(0);
	});
});
