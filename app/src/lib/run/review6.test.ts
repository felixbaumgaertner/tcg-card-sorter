// Review round 6 (app/REVIEW6.txt): each test states the SAFE behaviour. They were written as
// `it.fails` against the code of 2026-12-24 22:25 UTC; the findings are fixed, so they are plain tests now.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardById, cards, lookalikeCards, twinCards, type Card } from '../cards';
import type { MachineLink } from '../link/link';
import { MockMachine, noFaults } from '../link/mock';
import { singleOut } from '../reader/expect';
import { defaultSettings, planCard } from '../sort/planner';
import { Sequence } from './sequence';
import { defaultRun, SortRun, type Look } from './session';

const epic = cardById('rad-154')!; // drawer 4 by rarity
const plan = (card: Parameters<typeof planCard>[0]) => planCard(card, 'rarity', defaultSettings());
const fast = { ...defaultRun, budgetMs: 1200, hardMs: 1700, watchdogMs: 4000, pauseWaitMs: 8000 };

/** A line to the board that only records; the test speaks the board's lines itself (the firmware's own wording). */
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
}

describe('review 6: the booking path against the firmware\'s own lines', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const bench = () => {
		const wire = new Wire();
		const look = async (): Promise<Look> => ({ code: epic.id, card: epic, faults: [], ms: 5 });
		const run = new SortRun(wire, { look, plan }, fast);
		return { wire, run };
	};

	// F1. firmware/src/sort_logic.cpp, case UNTILT (about line 918-934): the card slid off during the tilt
	// before the gate opened (the "servo250" case). The board does not count it and says where it may lie.
	it('a card that fell early during the tilt ("moved before the gate opened", no sensor sees it) is on the red list after Resume', async () => {
		const { wire, run } = bench();
		await run.start();
		wire.says("Sorting until stopped; each card waits for 'to <slot>'. | run 4711");
		wire.says('card ready 1');
		await go(50);
		expect(wire.sent).toContain('to 4 1');
		wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): The card moved before the gate opened (both corner sensor went empty). Gate NOT opened, platform level. Take the card off, put it back on the stack, then 'resume'. | run 4711");
		wire.says('  No corner sensor sees the card now. It may have FALLEN during the tilt, into slot 4 or a flatter one on that side: look there. If this repeats, the platform servo is slower than tilt_dps: lower tilt_dps.');
		await go(50);
		expect(run.state).toBe('paused');
		// The owner sees one button, "Resume" (no "did not leave" wording, no 'resume counted' in the hint).
		expect(run.offerCounted).toBe(false);
		await run.resume();
		wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): A card was on its way when the run stopped, and no sensor sees one now. Make sure the platform and the gap behind the rollers are empty, then 'resume' again. | run 4711");
		await go(50);
		await run.resume();
		wire.says('Resuming at card 2.');
		wire.says('card ready 2');
		await go(50);
		wire.says('card done 2 slot 4 | 400 ms | 1 so far | run 4711');
		await go(50);
		// Card 1 lies in drawer 4 or a flatter one and nobody counted it: it must be named to the owner.
		expect(run.doubts.map((e) => e.card)).toContain(1);
	});

	// F2. `status` is asked right before `sort ask`; its answer `sorter: idle, run <the run before>` is an
	// ordinary line, `card ready` a priority line that may arrive first (firmware/README.md "Bluetooth").
	it('the answer to the `status` of before the start, arriving after the first `card ready`, does not make the page follow the run before', async () => {
		const { wire, run } = bench();
		await run.start();
		wire.says('card ready 1');
		wire.says('sorter: idle, run 1111');
		wire.says("Sorting until stopped; each card waits for 'to <slot>'. | run 2222");
		await go(50);
		expect(wire.sent).toContain('to 4 1');
		wire.says('card done 1 slot 4 | 400 ms | 1 so far | run 2222');
		await go(50);
		expect(run.entries.find((e) => e.card === 1)?.doneSlot).toBe(4);
	});
});

// The same two findings against the pretend machine, which now says the firmware's lines in the
// firmware's order (review 6, finding 12.4: the storms were green with both bugs present).
describe('review 6: the pretend machine says the lines of findings 1 and 2', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const look = async (): Promise<Look> => ({ code: epic.id, card: epic, faults: [], ms: 5 });

	it('a card falls early during the tilt: paused with the firmware\'s words, two buttons; "no card lay there" puts it on the red list, and it is in a drawer nobody counted', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 3, faults: { ...noFaults, movedTilt: 1, movedFell: 1 } });
		const run = new SortRun(machine, { look, plan }, fast);
		await machine.open();
		await run.afterConnect();
		await go(5);
		await run.start();
		await go(200);
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/The card moved before the gate opened \(both corner sensor went empty\)/);
		// The hint line is part of the pause, not a line that the next one wipes.
		expect(run.message).toMatch(/No corner sensor sees the card now\. It may have FALLEN during the tilt, into slot 4 or a flatter one/);
		expect(run.message).not.toMatch(/a new 'sort' starts afresh/);
		expect(run.ask).toBe('unknown');
		expect(machine.platform).toBeNull();
		expect(machine.fellEarly).toHaveLength(1);
		expect(machine.fellEarly[0].slot).toBeGreaterThanOrEqual(4);
		machine.options.faults = { ...noFaults };
		await run.resume(); // "No card lay on the platform: resume"
		await go(20);
		// The board asks once more ("is not seen ... look there"); the card is on the red list already.
		expect(run.doubts.map((e) => [e.card, e.sent])).toEqual([[1, 4]]);
		expect(run.doubts[0].reason).toMatch(/may have fallen during the tilt, into this drawer or a flatter one/);
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/The card that moved before the gate opened is not seen/);
		await run.resume();
		await go(400);
		// In no drawer count, on the red list, and physically in a drawer.
		expect(run.summary().perDrawer.reduce((a, b) => a + b, 0)).toBe(2);
		expect(machine.drawers.flat().length).toBe(3);
		expect(run.doubts).toHaveLength(1);
	});
	it('the same pause, the card still lies on the platform: taken off, back on the stack, nothing on the red list', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 2, faults: { ...noFaults, movedTilt: 1, movedFell: 0 } });
		const run = new SortRun(machine, { look, plan }, { ...fast, count: 2 });
		await machine.open();
		await run.start();
		await go(200);
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/The card moved before the gate opened \(left corner sensor went empty\)/);
		expect(run.ask).toBe('unknown');
		machine.options.faults = { ...noFaults };
		machine.takeCardOff();
		await run.resume(false, true); // "I took the card off the platform: resume"
		await go(600);
		expect(run.doubts).toHaveLength(0);
		expect(run.state).toBe('finished');
		expect(machine.drawers.flat().length).toBe(2);
	});
	it('a second run: the `sorter: idle, run <the run before>` answer arrives after the first card of the new run, and every card is booked all the same', async () => {
		// Ordinary lines (`sorter:`, `Sorting ...`) are 100 ms late, protocol lines (`card ready`) overtake them: the board's two queues.
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 6, lateMs: 100 });
		const run = new SortRun(machine, { look, plan }, { ...fast, count: 2 });
		await machine.open();
		await run.afterConnect();
		await go(200);
		await run.start();
		await go(1000);
		expect(run.state).toBe('finished');
		expect(run.summary().perDrawer[4]).toBe(2);
		// As the page does before a start: `status`, then `sort ask` right behind it.
		await run.askStatus();
		await run.start();
		await go(1000);
		expect(run.state).toBe('finished');
		expect(run.entries.map((e) => e.doneSlot)).toEqual([4, 4]);
		expect(machine.drawers[4].length).toBe(4);
	});
	it('after a reload at such a pause the card is on the red list at once (the new page cannot know the pause\'s reason)', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 3, faults: { ...noFaults, movedTilt: 1, movedFell: 1 } });
		const run = new SortRun(machine, { look, plan }, fast);
		await machine.open();
		await run.start();
		await go(200);
		expect(run.ask).toBe('unknown');
		const stored = JSON.parse(JSON.stringify(run.snapshot()));
		expect(stored.open.map((e: { card: number }) => e.card)).toEqual([1]);
		const fresh = new SortRun(machine, { look, plan }, fast);
		fresh.restore(stored);
		expect(fresh.doubts.map((e) => e.card)).toEqual([1]);
	});
});

describe('review 6: the expected-stack witness', () => {
	// F3. README, rule (1): "the last 4 cards were read with certainty and were exactly the expected ones".
	it('after two cards taken on the list\'s word, ONE sure read is not enough for the next word', () => {
		const s = new Sequence(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']);
		for (const id of ['a', 'b', 'c', 'd']) s.sure(id);
		expect(s.take('e')).toBe(true);
		expect(s.take('f')).toBe(true);
		s.sure('g');
		// Of the last 4 cards (d, e, f, g) only two were read with certainty.
		expect(s.trusted).toBe(false);
	});

	// F4. A card the list does not know at this place (settled by hand from the red list, a hidden double of
	// the pass before, a card put back by hand) lies where E is expected; its code differs from E's in one
	// digit, and that digit was not read with certainty. It is not "expected within 3 places", so nothing rules it out.
	it('a look-alike card that the list does not expect nearby is not taken as the expected card', () => {
		const lone = (c: Card) => twinCards(c).length === 0;
		const expected = cards.find((c) => c.set === 'OGN' && /^\d{3}$/.test(c.id.split('-')[1]) && lone(c) && lookalikeCards(c).some(lone))!;
		const truth = lookalikeCards(expected).find(lone)!;
		const others = cards.filter((c) => c.set === 'UNL' && lone(c)).slice(0, 6);
		const text = `${truth.set}·${truth.id.split('-')[1]}/${truth.id.split('-')[2]}`;
		const differs = [...text].findIndex((ch, i) => ch !== `${expected.set}·${expected.id.split('-')[1]}/${expected.id.split('-')[2]}`[i]);
		const scores = [...text].map((_, i) => (i === differs ? 0.85 : 0.99));
		const out = singleOut([expected, ...others], { code: [{ text, scores }], name: null }, cards, new Set([expected.id, ...others.map((c) => c.id)]));
		expect(out.card).toBeNull();
	});

	// F5. 329 printings carry exactly the name of a printing in another set with the same number ("OGN 001/298" and
	// "OPP 001/298"). They are not twins (other set) and not look-alikes (letters), so the name alone speaks for either.
	it('the name alone does not speak for a card whose name another printing (another set) carries too', () => {
		const lone = (c: Card) => twinCards(c).length === 0;
		const expected = cards.find((c) => lone(c) && cards.some((o) => o !== c && o.name === c.name && o.set !== c.set))!;
		const others = cards.filter((c) => c.set === 'UNL' && lone(c) && c.name !== expected.name).slice(0, 6);
		// The reprint lies on the platform, its code line is not read (glare), its name is.
		const out = singleOut([expected, ...others], { code: [], name: [expected.name] }, cards, new Set([expected.id, ...others.map((c) => c.id)]));
		expect(out.card).toBeNull();
	});
});
