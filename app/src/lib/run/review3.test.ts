// The firmware's third review (firmware/README.md "Third review") and the findings of the
// headless browser run (scripts/e2e): a card that fell must be in a count or on the red list,
// whatever the owner presses and whenever the board restarts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardById } from '../cards';
import { parseLine, type MachineLink } from '../link/link';
import { MockMachine } from '../link/mock';
import { defaultSettings, planCard } from '../sort/planner';
import { defaultRun, SortRun, type Look } from './session';

const epic = cardById('rad-154')!; // drawer 4 by rarity
const plan = (card: Parameters<typeof planCard>[0]) => planCard(card, 'rarity', defaultSettings());
const fast = { ...defaultRun, budgetMs: 1200, hardMs: 1700, watchdogMs: 4000, pauseWaitMs: 8000 };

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
}

describe('third review: lines', () => {
	it('are understood', () => {
		expect(parseLine('RESTARTED at card 7 slot 4 (leaving): the board restarted while this card was leaving. It is NOT counted: look into drawer 4 and under the gate. | run 4711')).toMatchObject({ kind: 'restarted', card: 7, slot: 4, leaving: true, run: 4711 });
		expect(parseLine('RESTARTED at card 7 slot 4 (tilted): the board restarted with this card on the tilted platform. It is NOT counted: it lies there or slid into slot 4 or a flatter one. | run 4711')).toMatchObject({ kind: 'restarted', card: 7, slot: 4, leaving: false, run: 4711 });
		expect(parseLine("Drop into slot 3 done: drawer 3 holds 12 cards now (the card is in no run's count).")).toEqual({ kind: 'drawerSet', slot: 3, count: 12 });
		// A refusal of `slot`: no card waits, no PAUSED follows. Not a pause of this page's run.
		expect(parseLine("DRAWER FULL 3: 98 cards, full at 98. Not dropped. Empty drawer 3, type 'emptied 3', then 'slot 3' again (or another slot).").kind).toBe('other');
		expect(parseLine("Not started: the saved settings are from older firmware or outside today's limits and were changed at loading (cap_a). Check them ('set'), then 'save'.").kind).toBe('resumeRefused');
		expect(parseLine('Card 7 is taken as lying in slot 4.').kind).toBe('other');
	});
});

describe('third review and browser run: no fallen card is lost', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const setup = (options: ConstructorParameters<typeof MockMachine>[0] = {}) => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, askToMs: 2000, stack: 6, ...options });
		const look = async (): Promise<Look> => ({ code: epic.id, card: epic, faults: [], ms: 5, tag: machine.platform });
		const run = new SortRun(machine, { look, plan }, fast);
		return { machine, run, look };
	};

	it('"did not leave", the card falls, "Forget this run": the card is on the red list', async () => {
		const { machine, run } = setup({ faults: { stuck: 1 } });
		await machine.open();
		await run.start();
		await go(200);
		expect(run.message).toMatch(/did not leave/);
		machine.fellIn();
		await run.drop();
		await go(50);
		expect(run.state).toBe('idle');
		expect(run.doubts.map((e) => [e.card, e.sent])).toEqual([[1, 4]]);
		expect(run.doubts[0].reason).toMatch(/could not say whether it left; the run was forgotten/);
		expect(machine.drawers[4].length).toBe(1);
	});

	it('the board restarts at a "did not leave" pause and the card falls: after connecting again the page asks at once, says the run is gone, and the card is red', async () => {
		const { machine, run } = setup({ faults: { stuck: 1 }, needHome: false });
		await machine.open();
		await run.start();
		await go(200);
		expect(run.state).toBe('paused');
		machine.restart(true);
		await go(5);
		expect(run.linkLost).toBe(true);
		await machine.reconnect();
		run.reconnected();
		await run.afterConnect();
		await go(50);
		expect(run.state).toBe('idle');
		expect(run.message).toMatch(/holds no run any more/);
		expect(run.doubts.map((e) => e.card)).toEqual([1]);
		expect(run.doubts[0].reason).toMatch(/the machine restarted while this card was in work and did not count it; the gate was open: it is probably in drawer 4/);
		// The line comes again with every `count` and `status`: one entry stays one entry.
		await run.askStatus();
		await go(20);
		expect(run.doubts.length).toBe(1);
	});

	it('the same after some cards were sorted: the run is "gone", never "ended while the connection was down"', async () => {
		const { machine, run } = setup({ needHome: false });
		await machine.open();
		await run.start();
		await go(130);
		expect(machine.dropped.length).toBeGreaterThan(0);
		machine.options.faults.stuck = 1;
		await go(200);
		expect(run.message).toMatch(/did not leave/);
		const card = machine.cardNumber;
		machine.restart(true);
		await go(5);
		await machine.reconnect();
		run.reconnected();
		await run.afterConnect();
		await go(50);
		expect(run.state).toBe('idle');
		expect(run.message).toMatch(/holds no run any more.*See the card to check by hand below/s);
		expect(run.doubts.map((e) => e.card)).toEqual([card]);
	});

	it('a RESTARTED line for a card this page never answered puts that card on the red list too', async () => {
		const wire = new Wire();
		const run = new SortRun(wire, { look: async () => ({ code: epic.id, card: epic, faults: [], ms: 5 }), plan }, fast);
		wire.says('RESTARTED at card 31 slot 2 (tilted): the board restarted with this card on the tilted platform. It is NOT counted: it lies there or slid into slot 2 or a flatter one. | run 4711');
		expect(run.doubts.map((e) => [e.card, e.sent])).toEqual([[31, 2]]);
		expect(run.doubts[0].reason).toMatch(/gate was shut: it lies on the platform, or slid into drawer 2 or a flatter one/);
	});

	it('reload during a "did not leave" pause, the board idle afterwards: the held card is red, not dropped silently', async () => {
		const { machine, run, look } = setup({ faults: { stuck: 1 }, needHome: false });
		await machine.open();
		await run.start();
		await go(200);
		expect(run.message).toMatch(/did not leave/);
		const saved = JSON.parse(JSON.stringify(run.snapshot()));
		expect(saved.held.length + saved.open.length).toBe(1);
		// The page is loaded anew; the board was restarted meanwhile and the card fell.
		machine.restart(true);
		await machine.open();
		const again = new SortRun(machine, { look, plan }, fast);
		again.restore(saved);
		await again.askStatus();
		await go(20);
		expect(again.doubts.map((e) => e.card)).toEqual([1]);
	});

	it('reload during a "did not leave" pause, the run then forgotten at the board (no restart line): the held card is red', async () => {
		const wire = new Wire();
		const first = new SortRun(wire, { look: async () => ({ code: epic.id, card: epic, faults: [], ms: 5 }), plan }, fast);
		await first.start();
		wire.says("Sorting until stopped; each card waits for 'to <slot>'. | run 12");
		wire.says('card ready 1');
		await go(50);
		wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): The card did not leave the platform at the first tilt (no retry). Take it out from the top: into drawer 4 by hand and 'resume counted', or back on the stack and 'resume'. | run 12");
		const saved = JSON.parse(JSON.stringify(first.snapshot()));
		const again = new SortRun(wire, { look: async () => ({ code: epic.id, card: epic, faults: [], ms: 5 }), plan }, fast);
		again.restore(saved);
		expect(again.doubts.length).toBe(0);
		// (a board that was switched off and on has another run number, or none)
		wire.says('sorter: idle, run 77');
		expect(again.doubts.map((e) => e.card)).toEqual([1]);
		expect(again.doubts[0].reason).toMatch(/the machine holds no run any more/);
	});

	it('`card done` of the run before, directly in front of the new run\'s start line, is booked by its run number', async () => {
		const wire = new Wire();
		const run = new SortRun(wire, { look: async () => ({ code: epic.id, card: epic, faults: [], ms: 5 }), plan }, fast);
		await run.start();
		wire.says("Sorting until stopped; each card waits for 'to <slot>'. | run 12");
		wire.says('card ready 1');
		await go(50);
		expect(wire.sent.at(-1)).toBe('to 4 1');
		// Stopped just after the card left: PAUSED first, the card's line comes later.
		await run.stop();
		wire.says('PAUSED at card 1 (0 sorted, 0 rejected so far): Stopped. | run 12');
		await run.drop();
		expect(run.doubts.map((e) => e.card)).toEqual([1]);
		await run.start();
		wire.says('card done 1 slot 4 | 900 ms | 1 so far | run 12');
		wire.says("Sorting until stopped; each card waits for 'to <slot>'. | run 13");
		expect(run.doubts.length).toBe(0);
		expect(run.entries.filter((e) => e.card === 1 && e.doneSlot === 4).length).toBe(1);
		// A card 1 of ANOTHER run is not this card.
		wire.says('card done 1 slot 4 | 900 ms | 1 so far | run 99');
		expect(run.entries.filter((e) => e.doneSlot === 4).length).toBe(1);
	});

	it('`slot` at the board\'s console: the page follows the drawer\'s count; a full drawer\'s refusal is no pause of this page', async () => {
		const { machine, run } = setup({ capA: 5, capB: 5, capMargin: 2, needHome: false });
		const fills: number[][] = [];
		const other = new SortRun(machine, { look: async () => ({ code: epic.id, card: epic, faults: [], ms: 5 }), plan, drawers: (fill) => fills.push([...fill]) }, fast);
		void run;
		await machine.open();
		await other.askStatus();
		await go(10);
		machine.platform = 77;
		await machine.send('slot 3');
		await go(10);
		expect(machine.fill[3]).toBe(1);
		expect(fills.at(-1)![3]).toBe(1);
		machine.fill[3] = 3;
		machine.platform = 78;
		await machine.send('slot 3');
		await go(10);
		expect(other.state).toBe('idle');
		expect(machine.platform).toBe(78);
	});

	it('the gone-card question after "back on the platform after the stop" is answered from the button too', async () => {
		const { machine, run } = setup({ faults: { cameBack: 1 }, cycleMs: 100 });
		await machine.open();
		await run.start();
		// Stop in the last third of the drop: the card has just left.
		await go(20 + 5 + 80);
		await run.stop();
		await go(400);
		expect(run.log.some((l) => /is back on the platform after the stop: it is NOT counted\. Take it out from the top, back on the stack, then 'resume'\. If it falls into slot 4 after all: 'resume counted'\./.test(l))).toBe(true);
		machine.takeCardOff();
		machine.options.faults.cameBack = 0;
		await run.resume(false, true);
		await go(300);
		expect(run.message).not.toMatch(/is gone from the platform/);
		expect(run.state).not.toBe('paused');
		expect(run.doubts.length).toBe(0);
	});
});
