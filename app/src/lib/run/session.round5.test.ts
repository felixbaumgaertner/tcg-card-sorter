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
		// The board's answer to the page's first line (firmware: console.cpp 'hello'); not kept in `sent`.
		if (line.startsWith('hello ')) return void queueMicrotask(() => this.onLine?.('proto 1'));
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
		await b.sorter.afterConnect();
		await go(1);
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
	causes: number;
}

// STORM_LEVEL (not part of the suite's 40 seeds; each level holds the ones below):
// 1 (= STORM_WIDE=1) slot mouth, tail read, long card, warm restarts, the owner's Pause
// 2 an owner who presses Resume without touching anything, puts the card into its drawer by hand and says "count it",
//   or answers wrongly (the cards lied about are left out of the checks, every other card must still be right)
// 3 Stop, "Forget this run" and "Finish" at random moments
// 4 a card that is still read at the platform at Resume (in the pipe, read far), a card that comes back after a stop
// 5 runs with a count ("Run finished"), drawers that fill up (emptied)
// 6 settings: far_chk 0 with far_off_ok 1, long_chk 1, left_chk 1, the board's own reject drawer
const LEVEL = Number(process.env.STORM_LEVEL ?? (process.env.STORM_WIDE === '1' ? 1 : 0));
const WIDE = LEVEL >= 1;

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
		// (review 6: the card that moves during the tilt and falls early, in the firmware's own words, is part of the storm)
		// STORM_WIDE=1 (not part of the suite's 40 seeds): also a card in the slot mouth, a tail read after the drop (count
		// taken back, the card lies in its drawer), a card too long, warm restarts of the board, the owner's Pause.
		faults: { notFlat: 0.02, jam: 0.01, stuck: 0.02, odd: 0.02, stillSeen: 0.02, slidBack: 0.3, movedAsk: 0, movedTilt: 0.03, movedFell: 0.6, lostLine: 0, ...(WIDE ? { mouth: 0.02, tailRead: 0.02, long: 0.01, fallLate: 0.015, second: 0.015, hand: 0.5 } : {}), ...(LEVEL >= 4 ? { cameBack: 0.5 } : {}) },
		...(LEVEL >= 5 ? { capA: 9, capB: 9, capMargin: 1 } : {}),
		...(LEVEL >= 6 ? { farOff: seed % 3 === 0 ? ('ok' as const) : undefined, longChk: seed % 2 ? (1 as const) : (2 as const), leftChk: seed % 5 === 0 ? (1 as const) : (2 as const), rejectSlot: seed % 4 === 0 ? 10 : 0 } : {})
	});
	// Physical cards the owner gave a wrong answer about: the page cannot know better, they are left out of the checks.
	const lied = new Set<unknown>();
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
		// (a count taken back after the run was put away: the row leaves that run's list, as on the run page)
		for (const e of run.pastBack) if (e.undone && e.doneSlot === null) rows.delete(e);
		for (const e of run.entries) {
			// Booked before a reload: the line is in the stored log already (as on the run page).
			if (e.stored && !rows.has(e)) for (const old of [...rows.keys()]) if (old.card === e.card && old.time === e.time) rows.delete(old);
			if (e.doneSlot !== null) rows.set(e, e.doneSlot);
			else rows.delete(e);
		}
	};
	const settings = { ...defaultRun, count: LEVEL >= 5 ? 9 : 0, onFault: 'stop' as const, rejectDrawer: 10, budgetMs: 240, hardMs: 340, watchdogMs: 800, pauseWaitMs: 1600 };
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
		// (for reading a failed storm: the page's own notes stand in the trace, over every reload)
		if (process.env.STORM_TRACE) {
			const quiet = mine as unknown as { note: (line: string) => void };
			const note = quiet.note.bind(mine);
			quiet.note = (line) => {
				note(line);
				if (line.startsWith('#')) link.trace.push(`      page: ${line}`);
			};
		}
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
	let offAt = '';
	// (the same pause of the same card: nothing was fed or dropped since)
	/** The board's own rejects that no line told the page of before a power cut. */
	const unknowable = new Set<number>();
	let lifeAt = 0;
	let dropsAt = 0;
	const liedNo = new Set<number>();
	/** Rows the page keeps although the board took the count back: both lines lost, then a power cut. */
	const phantom = new Set<string>();
	const pauseKey = () => `${machine.cardNumber}/${machine.dropped.length}/${machine.stack.length}/${machine.tailReads.length}`;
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
		if (WIDE && run.state === 'feeding' && rnd() < 0.04) return run.pause();
		if (LEVEL >= 3 && (run.state === 'feeding' || run.state === 'paused') && rnd() < (LEVEL >= 4 ? 0.07 : 0.03)) {
			const r = rnd();
			link.trace.push(`*** owner: ${r < 0.5 ? 'Stop' : r < 0.8 ? 'Forget this run' : 'Finish'}`);
			if (r < 0.5) return run.stop();
			if (run.state !== 'paused') return run.pause();
			return r < 0.8 ? run.drop() : run.finish();
		}
		if (run.state === 'paused') {
			if (LEVEL >= 5 && run.fullDrawer !== null && rnd() < 0.8) {
				link.trace.push(`*** owner: emptied ${run.fullDrawer}`);
				await run.emptied(run.fullDrawer);
			}
			// (firmware review 5: the board asks whether a card came out of a slot mouth or the pipe. This owner took none
			//  out: the card lies in its drawer. Answered truly at every level.)
			if (run.placeAsk) {
				// (truly: the card that came back after the run had ended and was taken off is the card that is meant)
				const asked = run.placeAsk;
				const lies = machine.dropped.findLast((d) => d.card === asked.card);
				const inDrawer = !!lies && machine.drawers[lies.slot].includes(lies.physical);
				link.trace.push(`*** owner: ${inDrawer ? 'no card came out of a drawer mouth or the pipe' : 'I took that card out'} (card ${asked.card})`);
				return run.answerPlace(!inDrawer);
			}
			if (LEVEL >= 4 && rnd() < 0.1) machine.stillRead = 1; // the card of the pause hangs in the pipe, read far: the next Resume is refused
			if (LEVEL >= 2) {
				const r = rnd();
				if (r < 0.2) {
					link.trace.push('*** owner: Resume, nothing touched');
					return run.resume();
				}
				if (r < 0.3 && run.ask === 'leaving' && machine.platform !== null) {
					machine.fellIn(); // pushed into its drawer by hand
					if (machine.platform === null) {
						link.trace.push('*** owner: pushed the card into its drawer, "count it"');
						return run.resume(true);
					}
				}
				if (r >= 0.3 && r < 0.34 && run.ask !== 'plain') {
					const inner = run as unknown as { stuck: Entry | null; asked: Entry | null; tookBack: Entry | null };
					for (const about of [inner.stuck, inner.asked, inner.tookBack]) {
						if (!about) continue;
						if (typeof about.tag === 'number') lied.add(about.tag);
						else liedNo.add(about.card); // (the board's own reject: no tag, known by its number)
					}
					if (machine.platform !== null) {
						lied.add(machine.platform);
						liedNo.add(machine.cardNumber); // (the board's own reject has no tag on this page: known by its number)
						link.trace.push(`*** owner LIES: takes card ${machine.platform} off and says "count it"`);
						machine.takeCardOff();
						return run.resume(true);
					}
					link.trace.push('*** owner LIES: says "I took it off", nothing was there');
					return run.resume(false, true);
				}
			}
			// The owner looks at the platform and says what they found.
			if (machine.paused && machine.platform !== null) {
				link.trace.push(`*** owner: took card ${machine.platform} off`);
				machine.takeCardOff();
				offAt = pauseKey();
				return run.resume(false, true);
			}
			// (a Resume that was refused after the owner took the card off: they still know that they took it off)
			if (LEVEL >= 4 && offAt === pauseKey()) {
				link.trace.push('*** owner: Resume again, "I took it off" as before');
				return run.resume(false, true);
			}
			link.trace.push(`*** owner: nothing on the platform, ${run.offerCounted ? '"count it"' : 'Resume'} (asked: ${run.ask})`);
			return run.resume(run.offerCounted);
		}
		if (run.state === 'idle' && run.boardPaused) {
			run.adopt();
			return;
		}
		// After a power cut in a run the board starts nothing until the drawers are named: the owner confirms the page's counts.
		if (run.state === 'idle' && run.unsureRefused && run.countsUnsure) {
			const counts = new Array<number>(11).fill(0);
			for (const e of run.entries) if (e.doneSlot !== null) counts[e.doneSlot]++;
			link.trace.push('*** owner: the page\'s counts are right, tell the machine');
			await run.nameUnsure(counts);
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
		// (a Stop at any moment of the cycle, also while the card is leaving: counted a moment later, or back on the platform)
		if (LEVEL >= 4 && rnd() < 0.03) {
			const me = run;
			setTimeout(() => {
				if (me !== run || run.linkLost || run.state === 'idle' || run.state === 'finished' || run.state === 'paused') return;
				link.trace.push('*** owner: Stop (mid-cycle)');
				void run.stop();
			}, 1 + Math.floor(rnd() * 38));
		}
		const dice = rnd();
		if (dice < 0.004 && restarts < 3) {
			restarts++;
			link.trace.push('*** board restarted');
			if (WIDE && rnd() < 0.5) machine.restart(rnd() < 0.5); // the program restarts: counts and card numbers go on
			else {
				// (a card the board rejected by itself, of which no line reached the page, and then the power is cut: the
				//  board's count is gone with it, nothing can tell the page. Named in the report, not a fault of the page.)
				const heard = link.trace.slice(lifeAt).filter((l) => l.startsWith('< '));
				for (const x of machine.dropped.slice(dropsAt)) {
					if (!x.byBoard) continue;
					const told = new RegExp(`card (done )?${x.card}\\b.*slot ${x.slot}\\b`);
					if (!heard.some((l) => told.test(l))) unknowable.add(x.physical);
				}
				// (the same for a count the board took back: neither its `card undone` nor the pause's words reached the page,
				//  and the power cut wipes the board's count. The page keeps the row; nothing can tell it. Seed 14032.)
				for (const l of link.trace.slice(lifeAt)) {
					const m = /^ {6}board: card undone (\d+) slot/.exec(l);
					if (!m) continue;
					const told = new RegExp(`^< card undone ${m[1]} |^< PAUSED at card (${m[1]}|${Number(m[1]) + 1}) .*(NOT counted)|^< {3}Card ${m[1]} was counted into drawer`);
					if (!heard.some((h) => told.test(h))) for (const e of run.entries) if (e.card === Number(m[1]) && e.doneSlot !== null) phantom.add(`${e.card}/${e.time}`);
				}
				machine.reset(); // power cut: the board forgets everything
				lifeAt = link.trace.length;
				dropsAt = machine.dropped.length;
			}
		} else if (dice < 0.01 && reloads < 4) {
			reloads++;
			book();
			link.trace.push(`*** page reloaded: ${JSON.stringify(run.snapshot().open.map((e) => e.card))} open`);
			const stored = JSON.parse(JSON.stringify(run.snapshot()));
			machine.drop(); // a page that is loaded anew loses its Bluetooth connection
			page(stored);
			await machine.open(); // "Connect"
			void run.afterConnect(); // as the run page does after a connect: hello, then status or counts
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
	const redWhy = run.doubts.map((e) => `card ${e.card}: ${e.reason}`);
	// A card that fell early lies in its drawer or a flatter one: the red list told the owner to look there.
	const told = new Set(run.doubts.map((e) => e.tag));
	const early = new Map(machine.fellEarly.map((f) => [f.physical, f]));
	let redFell = 0;
	for (const e of [...run.doubts]) {
		// (A card that was taken off after a restart and sorted again later is in its list already.)
		let fell = (machine.dropped.some((d) => d.physical === e.tag && d.card === e.card && d.slot === e.sent) || machine.fellEarly.some((f) => f.physical === e.tag && f.card === e.card && f.slot === e.sent) || machine.lostAtRestart.some((f) => f.physical === e.tag && f.card === e.card && f.slot === e.sent)) && ![...rows.keys()].some((r) => r.tag === e.tag);
		// (the board's own reject was never looked at by the page: it is found by the board's card number)
		if (!fell && typeof e.tag !== 'number' && machine.dropped.some((d) => d.card === e.card && d.slot === e.sent && (d.byBoard || (![...rows.keys()].some((r) => r.tag === d.physical) && !run.doubts.some((o) => o !== e && o.tag === d.physical)))) && ![...rows.keys()].some((r) => r.card === e.card && typeof r.tag !== 'number')) fell = true;
		if (fell) redFell++;
		run.settleDoubt(e, fell);
		if (fell) rows.set(e, e.sent);
	}

	const v: string[] = [];
	const inDrawer = new Map<number, number>();
	for (let d = 1; d <= 10; d++) for (const physical of machine.drawers[d]) inDrawer.set(physical, d);
	const where = new Map<number, string>();
	const put = (physical: unknown, list: string) => {
		if (typeof physical !== 'number' || lied.has(physical)) return;
		if (where.has(physical)) v.push(`physical card ${physical} is in two lists: ${where.get(physical)} and ${list}`);
		where.set(physical, list);
	};
	const perDrawer = new Array<number>(11).fill(0);
	// (a card the board dropped into its own reject drawer was never looked at by the page: its row is matched to the
	//  physical card by the board's card number)
	// (also when it hung at the gate and the owner pushed it down: then the mock's drop is not marked as the board's own)
	const tagged = new Set([...rows.keys()].map((e) => e.tag).filter((t) => typeof t === 'number'));
	const byBoard = machine.dropped.filter((x) => !tagged.has(x.physical));
	for (const [e, d] of rows) {
		if (lied.has(e.tag) || (typeof e.tag !== 'number' && liedNo.has(e.card))) continue;
		if (phantom.has(`${e.card}/${e.time}`)) continue;
		perDrawer[d]++;
		if (typeof e.tag !== 'number') {
			const i = byBoard.findIndex((x) => x.card === e.card && x.slot === d);
			if (i >= 0) put(byBoard.splice(i, 1)[0].physical, `drawer ${d}`);
			continue;
		}
		put(e.tag, `drawer ${d}`);
		if (typeof e.tag === 'number' && inDrawer.get(e.tag) !== d) v.push(`the list of drawer ${d} names physical card ${e.tag}, which lies ${inDrawer.has(e.tag) ? `in drawer ${inDrawer.get(e.tag)}` : 'in no drawer'}`);
	}
	for (const e of run.doubts) put(e.tag, 'red list');
	for (let d = 1; d <= 10; d++) if (perDrawer[d] > machine.drawers[d].length) v.push(`the list of drawer ${d} has ${perDrawer[d]} cards, the drawer holds ${machine.drawers[d].length}`);
	// Every card that fell after this page named its drawer is somewhere.
	for (const [physical, d] of inDrawer) {
		// (found in a flatter drawer than the one named: the owner was sent to look, the page has no list for it)
		if (!where.has(physical) && early.has(physical) && told.has(physical)) continue;
		if (lied.has(physical)) continue;
		if (machine.dropped.some((x) => x.physical === physical && x.byBoard && liedNo.has(x.card))) continue; // lied about
		if (!where.has(physical) && !unknowable.has(physical)) v.push(`physical card ${physical} lies in drawer ${d} and is in no list${early.has(physical) ? ' (it fell early during the tilt)' : ''}`);
	}
	if (!empty()) v.push(`not finished: ${machine.stack.length} cards left, state ${run.state}: ${run.message}`);
	// The red list is bounded by what can put a card there: a restart of the board, a reload of the page, a card that
	// fell early or hung at the open gate, and the end of the storm itself (one card may be on its way then).
	// Red-listing every card would satisfy the checks above; it does not satisfy this one.
	let causes = unknowable.size + phantom.size + restarts + reloads + machine.fellEarly.length + link.trace.filter((l) => /^< PAUSED.*(did not leave|is gone from the platform|moved before the gate opened)/.test(l)).length + 1;
	// (the widened storms have more of them: a tail read, a card in the slot mouth, a stop while the card was leaving,
	//  a `card done` line that never arrived, a wrong answer of the owner)
	if (WIDE) causes += machine.tailReads.length + lied.size + link.trace.filter((l) => /^< PAUSED.*card in the slot mouth|^< {3}Card \d+ (was leaving|had just left)/.test(l)).length;
	// (firmware 51cef40: a card that left at an unusual time is not counted before its pause; the card counted last read again; a second card)
	causes += link.trace.filter((l) => /^< PAUSED.*(left at an unusual time|read at the platform again|A second card came in behind|A corner sensor read something)/.test(l)).length;
	// (at every level: a `card done` line that never arrived. Seed 11532 has two of them and nothing else.)
	{
		const got = new Set(link.trace.filter((l) => l.startsWith('< card done ')).map((l) => l.slice(2)));
		causes += link.trace.filter((l) => l.startsWith('      board: card done ') && !got.has(l.slice(13))).length;
	}
	if (redAtEnd > causes) v.push(`the red list holds ${redAtEnd} cards, but only ${causes} things happened that can put a card there: ${redWhy.join(' || ')}`);
	if (process.env.STORM_TRACE && v.length) writeFileSync(`${process.env.STORM_TRACE}/storm-${seed}.txt`, [...link.trace, ...v, `red before settling: ${redWhy.join(' || ')}`, `fell at a restart: ${JSON.stringify(machine.lostAtRestart)}`, `dropped: ${JSON.stringify(machine.dropped)}`, `rows: ${[...rows].map(([e, d]) => `${e.card}/${String(e.tag)}>${d}`).join(' ')}`, `red(after settling): ${run.doubts.map((e) => `${e.card}/${String(e.tag)} ${e.reason}`).join(' | ')}`].join('\n'));
	// (STORM_STATS=1: what the widened storm really did, for checking that its levels happen at all)
	if (process.env.STORM_STATS) {
		const n = (re: RegExp) => link.trace.filter((l) => re.test(l)).length;
		console.log(`stats ${seed}: second ${n(/^< PAUSED.*A second card came in behind/)} secondAsk ${n(/^< A second card came in\. Is EVERY/)} readAgain ${n(/^< PAUSED.*read at the platform again: it is NOT counted any more/)} reopened ${n(/^< PAUSED.*after the run had ended/)} placeAsk ${n(/owner: no card came out|owner: I took that card out/)} reopenedSeen ${n(/the run is open again/)} unusual ${n(/^< PAUSED.*left at an unusual time/)} countedElsewhere ${n(/owner: .*neighbour|owner: found it in drawer/)} unknowable ${unknowable.size} lazy ${n(/owner: Resume, nothing/)} byhand ${n(/owner: pushed/)} lies ${n(/owner LIES/)} stop ${n(/owner: Stop/)} justleft ${n(/^<   Card \\d+ had just left/)} leaving ${n(/^<   Card \\d+ was leaving/)} forget ${n(/owner: Forget/)} finish ${n(/owner: Finish/)} emptied ${n(/owner: emptied/)} stillread ${n(/^< A card is still read/)} cameback ${n(/^< Card \d+ is back on the platform after the stop/)} runfinished ${n(/^< Run finished/)} full ${n(/^< (DRAWER FULL|PAUSED.*Drawer \d+ is full)/)} farwarn ${n(/^< WARNING: far_chk/)} long ${n(/^< card long/)} byboard ${machine.dropped.filter((d) => d.byBoard).length}`);
	}
	return { violations: v, drawers: rows.size, red: redAtEnd, redFell, restarts, reloads, causes };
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
		let causes = 0;
		for (let seed = first; seed < first + seeds; seed++) {
			const o = await storm(seed, 40);
			drawers += o.drawers;
			red += o.red;
			redFell += o.redFell;
			restarts += o.restarts;
			reloads += o.reloads;
			causes += o.causes;
			for (const line of o.violations.slice(0, 4)) bad.push(`seed ${seed}: ${line}`);
		}
		console.log(`storms: ${seeds} seeds, ${drawers} cards in drawer lists, ${red} in the red list at the end (${redFell} of them had fallen), ${restarts} restarts, ${reloads} reloads, ${causes} possible causes, ${bad.length} violations`);
		expect(bad).toEqual([]);
		expect(restarts + reloads).toBeGreaterThan(0);
		// Over all storms well below the bound, and a small share of all cards (40 seeds: 64 of 1645 cards, 358 causes).
		expect(red).toBeLessThan(causes * 0.4);
		expect(red).toBeLessThan((drawers + red) * 0.1);
	});
});
