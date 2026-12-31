// The board counts the cards per drawer since `emptied` and takes none above its limit
// (firmware README: `DRAWER FULL`, `emptied`, `drawer`, `drawers`). The page must tell it when
// the owner emptied a drawer, understand its refusal, and keep both counts in step.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardById } from '../cards';
import { command, parseLine } from '../link/link';
import { MockMachine } from '../link/mock';
import { defaultSettings, planCard } from '../sort/planner';
import { defaultRun, SortRun, type Look } from './session';

const epic = cardById('rad-154')!; // drawer 4 by rarity
const plan = (card: Parameters<typeof planCard>[0]) => planCard(card, 'rarity', defaultSettings());

describe('drawer lines', () => {
	it('are understood', () => {
		expect(parseLine("DRAWER FULL 4: 98 cards, full at 98. Card 99 still waits. Empty drawer 4, send 'emptied 4', then 'to 4 99' again.")).toMatchObject({ kind: 'drawerFull', slot: 4, count: 98, fullAt: 98, card: 99 });
		expect(parseLine('DRAWER FULL 10: 48 cards, full at 48.')).toMatchObject({ kind: 'drawerFull', slot: 10, count: 48, fullAt: 48, card: null });
		expect(parseLine('drawers: 1 2 3 4 5 6 7 8 9 10 | full at 98 98 98 98 48 98 98 98 98 48')).toEqual({ kind: 'drawers', fill: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], fullAt: [0, 98, 98, 98, 98, 48, 98, 98, 98, 98, 48] });
		expect(parseLine('drawer 4: 0 cards now.')).toEqual({ kind: 'drawerSet', slot: 4, count: 0 });
		expect(parseLine('drawer all: 0 cards each now.')).toEqual({ kind: 'drawerSet', slot: 0, count: 0 });
		expect(command.emptied(4)).toBe('emptied 4');
		expect(command.emptied('all')).toBe('emptied all');
		expect(command.drawer(4, 17)).toBe('drawer 4 17');
	});
	it('the run number at the end of a line is taken off and handed on', () => {
		expect(parseLine('card done 7 slot 4 | 1900 ms | 7 so far | run 4711')).toMatchObject({ kind: 'done', card: 7, slot: 4, count: 7, run: 4711 });
		expect(parseLine('card undone 7 slot 4 | 6 so far | run 4711')).toMatchObject({ kind: 'undone', card: 7, count: 6, run: 4711 });
		expect(parseLine('PAUSED at card 9 (7 sorted, 1 rejected so far): Stopped. | run 4711')).toEqual({ kind: 'paused', text: 'PAUSED at card 9 (7 sorted, 1 rejected so far): Stopped.', card: 9, count: 8, run: 4711 });
		expect(parseLine("Sorting until stopped; each card waits for 'to <slot>'. | run 4711")).toMatchObject({ kind: 'started', run: 4711 });
		expect(parseLine('sorter: idle, run 4711')).toMatchObject({ kind: 'status', state: 'idle', run: 4711 });
		expect(parseLine('sorter: paused, card number 18, 17 sorted, 2 rejected, 1 flagged, 3 pauses, run 4711')).toMatchObject({ kind: 'status', state: 'paused', card: 18, counted: 19, run: 4711 });
		expect(parseLine('count: 3 done, last card 4 slot 2, slots 1 2 0 0 0 0 0 0 0 0, run 4711')).toMatchObject({ kind: 'count', counted: 3, run: 4711 });
	});
});

describe('a drawer the board calls full', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const setup = (options: ConstructorParameters<typeof MockMachine>[0] = {}) => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, askToMs: 2000, stack: 12, capA: 5, capB: 5, capMargin: 2, ...options });
		const told: number[][] = [];
		const look = async (): Promise<Look> => ({ code: epic.id, card: epic, faults: [], ms: 5, tag: machine.platform });
		const run = new SortRun(machine, { look, plan, drawers: (fill) => told.push([...fill]) }, { ...defaultRun, budgetMs: 1200, hardMs: 1700, watchdogMs: 4000, pauseWaitMs: 8000 });
		return { machine, run, told };
	};

	it('refuses the fourth card (full at cap - margin = 3), the page pauses, "emptied" and Resume go on with the same card', async () => {
		const { machine, run } = setup();
		await machine.open();
		await run.start();
		await go(600);
		// Three cards fell; the fourth was refused and still lies on the platform.
		expect(machine.drawers[4].length).toBe(3);
		expect(machine.received.some((l) => l === 'to 4 4')).toBe(true);
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/drawer 4 is full \(the machine counts 3 cards in it, full at 3\)/);
		expect(run.entries.at(-1)).toMatchObject({ card: 4, full: true, doneSlot: null });
		expect(machine.platform).not.toBeNull();
		expect(run.doubts.length).toBe(0);
		// Resume without emptying: the board refuses again, nothing falls.
		await run.resume();
		await go(600);
		expect(machine.drawers[4].length).toBe(3);
		expect(run.state).toBe('paused');
		// The owner empties drawer 4 and says so.
		machine.drawers[4] = [];
		expect(await run.emptied(4)).toBe(true);
		expect(machine.received).toContain('emptied 4');
		expect(machine.fill[4]).toBe(0);
		await run.resume();
		await go(400);
		expect(machine.drawers[4].length).toBeGreaterThanOrEqual(1);
		// The card that waited was sorted, not skipped and not doubled.
		expect(new Set(machine.dropped.map((d) => d.physical)).size).toBe(machine.dropped.length);
		expect(run.summary().perDrawer[4]).toBe(3 + machine.drawers[4].length);
	});

	it('"emptied all" before a run sets every count of the board to 0', async () => {
		const { machine, run } = setup();
		await machine.open();
		await machine.send('drawer all 3');
		expect(machine.fill.slice(1)).toEqual(new Array(10).fill(3));
		await run.emptied('all');
		expect(machine.fill.slice(1)).toEqual(new Array(10).fill(0));
	});

	it('after a power-off the board has forgotten its counts: `status` shows it and the page sends its own', async () => {
		const { machine, run, told } = setup({ capA: 100, capB: 50 });
		await machine.open();
		await run.start();
		await go(300);
		const before = machine.fill[4];
		expect(before).toBeGreaterThan(0);
		machine.reset(); // power cut
		expect(machine.fill[4]).toBe(0);
		await machine.open();
		run.reconnected();
		await run.askStatus();
		await go(20);
		// The hook the page uses to compare: the board says 0.
		expect(told.at(-1)![4]).toBe(0);
		expect(run.boardDrawers?.fill[4]).toBe(0);
		// The page's book says `before`: it tells the board.
		await run.setDrawer(4, before);
		expect(machine.received).toContain(`drawer 4 ${before}`);
		expect(machine.fill[4]).toBe(before);
	});

	it('after a power cut in a run every start is refused until the owner has named the drawers; nothing is sent before', async () => {
		const { machine, run } = setup({ capA: 100, capB: 50, askToMs: 10_000 });
		await machine.open();
		await run.start();
		await go(300);
		machine.reset(); // power cut in the run
		await machine.open();
		run.reconnected();
		await go(50);
		const from = machine.received.length;
		await run.start();
		await go(100);
		expect(run.state).toBe('idle');
		expect(run.unsureRefused).toBe(true);
		expect(run.countsUnsure).toBe(true);
		expect(run.unsureDrawers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect(run.message).toMatch(/^The machine lost power in the middle of a run\..*"I emptied all pockets".*"These counts are right: tell the machine".*Not started: DRAWER COUNTS UNSURE/);
		// (not by itself)
		await go(5000);
		expect(machine.received.slice(from).filter((l) => /^(drawer \d|emptied)/.test(l))).toEqual([]);
		// The owner confirms the page's counts: one line per drawer, then the start goes through.
		const counts = [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0];
		expect(await run.nameUnsure(counts)).toBe(true);
		await go(50);
		expect(machine.received.slice(from).filter((l) => /^drawer \d/.test(l))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((d) => `drawer ${d} ${counts[d]}`));
		expect(machine.fill[4]).toBe(2);
		expect(run.countsUnsure).toBe(false);
		expect(run.message).toBe('');
		await run.start();
		await go(300);
		expect(run.unsureRefused).toBe(false);
		expect(['feeding', 'looking', 'moving']).toContain(run.state);
	});

	it('"I emptied all pockets" after a power cut sends `emptied all`; one named drawer does not end the warning', async () => {
		const { machine, run } = setup({ capA: 100, capB: 50, askToMs: 10_000 });
		await machine.open();
		await run.start();
		await go(300);
		machine.reset();
		await machine.open();
		run.reconnected();
		await go(50);
		await run.start();
		await go(100);
		expect(run.countsUnsure).toBe(true);
		await run.emptied(3);
		expect(run.countsUnsure).toBe(true);
		expect(run.unsureDrawers).toEqual([1, 2, 4, 5, 6, 7, 8, 9, 10]);
		await run.start();
		await go(100);
		expect(run.message).toMatch(/\(drawer 1, 2, 4, 5, 6, 7, 8, 9, 10\)/);
		expect(await run.nameUnsure(null)).toBe(true);
		expect(machine.received.at(-1)).toBe('emptied all');
		expect(machine.unsure).toEqual([]);
		expect(run.countsUnsure).toBe(false);
	});

	it('the servo test waiting for an emptied drawer is a wait, not a refusal', async () => {
		const { machine, run } = setup();
		await machine.open();
		machine.console("servo cal: WAITING. Drawer 1 holds 6 cards, its limit. Empty drawers 1 and 6 (5 and 10 too), then 'emptied all': the test goes on by itself. 'stop' ends it. 6 cards used so far.");
		await go(20);
		expect(run.servoCalWait).toEqual({ drawer: 1, cards: 6 });
		expect(run.state).toBe('idle');
		machine.console('servo cal: goes on.');
		await go(20);
		expect(run.servoCalWait).toBeNull();
	});

	it('the board\'s own reject slot is full: its PAUSED line says so and the page shows it', async () => {
		const { machine, run } = setup({ rejectSlot: 10, faults: { notFlat: 1 } });
		await machine.open();
		await machine.send('drawer 10 3');
		await run.start();
		await go(300);
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/Drawer 10 is full\. Empty it and type 'emptied 10'/);
		expect(machine.drawers[10].length).toBe(0);
	});

	it('the emulator takes `drawer <slot> <n>` like the board', async () => {
		const machine = new MockMachine({ stack: 3 });
		await machine.open();
		await machine.send('drawer 4 7');
		await machine.send('drawers');
		expect(machine.fill[4]).toBe(7);
	});
});

describe('the finished firmware round, in the emulator', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);

	it('a stop just after the card left: PAUSED first, `card done` after it, and the page books it then', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 100, askToMs: 2000, stack: 5 });
		const look = async (): Promise<Look> => ({ code: epic.id, card: epic, faults: [], ms: 5, tag: machine.platform });
		const run = new SortRun(machine, { look, plan }, { ...defaultRun, budgetMs: 1200, hardMs: 1700, watchdogMs: 4000, pauseWaitMs: 8000 });
		const lines: string[] = [];
		const page = machine.onLine;
		machine.onLine = (l) => {
			lines.push(l);
			page?.(l);
		};
		await machine.open();
		await run.start();
		// feed 20 ms, look 5 ms, the card leaves at 70 % of the cycle: stop between leaving and the count.
		for (let i = 0; i < 40 && machine.drawers[4].length === 0; i++) await go(5);
		expect(machine.drawers[4].length).toBe(1);
		expect(machine.counted).toBe(0);
		await run.stop();
		await go(5);
		const paused = lines.findIndex((l) => l.startsWith('PAUSED'));
		expect(paused).toBeGreaterThan(-1);
		expect(lines[paused + 1]).toMatch(/had just left for slot 4: it is counted in a moment/);
		expect(lines.some((l) => l.startsWith('card done'))).toBe(false);
		expect(run.entries.at(-1)?.doneSlot).toBeNull();
		await go(60);
		const done = lines.findIndex((l) => l.startsWith('card done 1 slot 4'));
		expect(done).toBeGreaterThan(paused);
		expect(lines[done - 1]).toMatch(/before the stop: it is counted/);
		expect(run.entries.at(-1)).toMatchObject({ card: 1, doneSlot: 4 });
		expect(run.doubts.length).toBe(0);
		await run.resume();
		await go(600);
		expect(machine.dropped.length).toBeGreaterThan(1);
		expect(new Set(machine.dropped.map((d) => d.physical)).size).toBe(machine.dropped.length);
	});

	it('the card comes back after such a stop: "NOT counted", nothing booked', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 100, askToMs: 2000, stack: 5, faults: { cameBack: 1 } });
		const look = async (): Promise<Look> => ({ code: epic.id, card: epic, faults: [], ms: 5, tag: machine.platform });
		const run = new SortRun(machine, { look, plan }, { ...defaultRun, budgetMs: 1200, hardMs: 1700, watchdogMs: 4000, pauseWaitMs: 8000 });
		const lines: string[] = [];
		const page = machine.onLine;
		machine.onLine = (l) => {
			lines.push(l);
			page?.(l);
		};
		await machine.open();
		await run.start();
		for (let i = 0; i < 40 && machine.drawers[4].length === 0; i++) await go(5);
		await run.stop();
		await go(80);
		expect(lines.some((l) => /is read at the platform again after the stop: it is NOT counted/.test(l))).toBe(true);
		expect(lines.some((l) => l.startsWith('card done'))).toBe(false);
		expect(machine.drawers[4].length).toBe(0);
		expect(run.entries.every((e) => e.doneSlot === null)).toBe(true);
		expect(run.summary().perDrawer[4]).toBe(0);
	});

	it('"did not leave", the card taken out, Resume: the board asks whether it was taken or fell, the page answers from the button', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, askToMs: 2000, stack: 3, faults: { stuck: 1 } });
		const look = async (): Promise<Look> => ({ code: epic.id, card: epic, faults: [], ms: 5, tag: machine.platform });
		const run = new SortRun(machine, { look, plan }, { ...defaultRun, budgetMs: 1200, hardMs: 1700, watchdogMs: 4000, pauseWaitMs: 8000 });
		await machine.open();
		await run.start();
		await go(200);
		expect(run.message).toMatch(/did not leave/);
		machine.takeCardOff();
		machine.options.faults.stuck = 0;
		// One press: the board's question "taken out, or fallen?" is answered by the button the owner pressed.
		await run.resume(false, true);
		await go(300);
		expect(machine.received.filter((l) => l === 'resume').length).toBe(2);
		expect(run.log.some((l) => /The card is gone from the platform\. If it is in drawer \d+ now \(fell, or put there by hand\): 'resume counted'\. If it is back on the stack: 'resume' again\./.test(l))).toBe(true);
		expect(run.message).not.toMatch(/is gone from the platform/);
		expect(run.doubts.length).toBe(0);
		expect(machine.dropped.length).toBeGreaterThan(0);
	});

	it('the first-moves guard: the refusal is shown plainly and nothing else is sent', async () => {
		const sent: string[] = [];
		const link = { name: 'x', open: async () => {}, close: async () => {}, reconnect: async () => {}, send: async (l: string) => void sent.push(l), onLine: null as ((l: string) => void) | null, onClose: null as ((w: string) => void) | null };
		const hear = (l: string) => link.onLine?.(l);
		const run = new SortRun(link, { look: async () => ({ code: null, card: null, faults: [], ms: 1 }), plan }, { ...defaultRun, needProto: false });
		await run.start();
		const before = sent.length;
		hear('Not started: the servo directions are not confirmed (platform, gate). With a wrong sign platform and gate turn against each other and clash. Test: \'servo plat 5\', look, \'home\'; \'servo gate 5\', look, \'home\'; see \'confirm\'.');
		await go(10);
		expect(run.message).toMatch(/^The machine's first-moves test is not done/);
		expect(run.message).toMatch(/servo directions are not confirmed \(platform, gate\)/);
		expect(run.state).toBe('idle');
		expect(sent.slice(before).filter((l) => /confirm|set |servo/.test(l))).toEqual([]);
	});
});
