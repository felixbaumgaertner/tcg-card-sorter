// What the planner check (scripts/plancheck) found missing in the owner's instructions, and the
// stack of the pass before as a second witness (sequence.ts) inside a run.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardById, cards, type Card } from '../cards';
import { MockMachine } from '../link/mock';
import { gathering, planPasses } from '../sort/passes';
import { defaultSettings, planCard, type Plan } from '../sort/planner';
import { defaultRun, SortRun, type Look } from './session';

const fast = { ...defaultRun, budgetMs: 1200, hardMs: 1700, watchdogMs: 4000, pauseWaitMs: 8000 };

describe('gathering text', () => {
	const kinds = cards.map((c) => c.id);
	it('names every drawer, so a reject drawer in the middle cannot slip in', () => {
		const plan = planPasses(kinds, [1, 2, 3, 4, 6, 7, 8, 9, 10]);
		const g = gathering(plan, 1, 5);
		expect(g.text).toContain('Pile of drawer 1 goes down first, then on top of it, in exactly this order: 2, 3, 4, 6, 7, 8, 9, 10 (up to drawer 10).');
		expect(g.text).toContain('THE PILE OF REJECT DRAWER 5 STAYS OUT');
		expect(g.text).not.toMatch(/…/);
		expect(g.steps.length).toBe(5);
	});
	it('says what to do with part-piles, also when piles are turned over, and which part of a big stack goes in first', () => {
		const plain = gathering(planPasses(kinds, [1, 2, 3, 4, 5, 6, 7, 8, 9]), 2, 10).text;
		expect(plain).toMatch(/part-piles: KEEP them, and put them together first, the EARLIER part at the bottom, the later part on top/);
		expect(plain).toMatch(/more than the feeder holds \(500 cards\): the BOTTOM part goes in first/);
		const turned = gathering(planPasses(kinds, [1, 2, 3, 4, 5, 6, 7, 8, 9], true), 1, 10).text;
		expect(turned).toMatch(/only then turn the whole pile over, never each part on its own/);
		expect(turned).toMatch(/in exactly this order: 8, 7, 6, 5, 4, 3, 2, 1 \(up to drawer 1\)/);
	});
	it('the last pass: nothing about the feeder, the reject pile is sorted in by hand; without a reject drawer the laid-aside cards are named', () => {
		const plan = planPasses(kinds, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
		const last = gathering(plan, plan.passes, 10).text;
		expect(last).toMatch(/now in order/);
		expect(last).not.toMatch(/feeder holds/);
		expect(last).toMatch(/REJECT DRAWER 10 STAYS OUT: do NOT put it on the stack \(sort its cards in by hand at the end\)/);
		expect(gathering(planPasses(kinds, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 1, 0).text).toMatch(/Cards that were laid aside STAY OUT/);
		expect(gathering(plan, 1, 10).text).toMatch(/after pass 1 only, it may be run through pass 1 once more/);
	});
});

describe('no reject drawer and a card that cannot be sorted', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const epic = cardById('rad-154')!;

	for (const mode of ['domain', 'rarity', 'value', 'setnum'] as const) {
		it(`${mode}: the page says "lay it aside", never "back on the stack", and the run goes on`, async () => {
			const settings = { ...defaultSettings(), rejectDrawer: 0 };
			const plan = (card: Card | null): Plan => planCard(card, mode, settings, { source: 'test', eur: {} } as never);
			const machine = new MockMachine({ feedMs: 20, cycleMs: 30, askToMs: 2000, stack: 3 });
			let n = 0;
			// The second card is not in the card list (or not read): no table has a drawer for it.
			const look = async (): Promise<Look> => (++n === 2 ? { code: 'ZZZ 001/100', card: null, faults: [], ms: 5 } : { code: epic.id, card: epic, faults: [], ms: 5 });
			const run = new SortRun(machine, { look, plan }, { ...fast, rejectDrawer: 0, retries: 0 });
			await machine.open();
			await run.start();
			await go(400);
			if (plan(epic).drawer === 0) {
				// (a mode whose default table has no drawer for this card: every card is such a card)
				expect(run.message).toMatch(/LAY IT ASIDE/);
				return;
			}
			expect(run.state).toBe('paused');
			expect(run.message).toMatch(/No reject drawer is set and this card cannot be sorted: take it out and LAY IT ASIDE \(not back on the stack/);
			expect(run.message).not.toMatch(/put it back on the stack/);
			expect(run.aside).toBe(1);
			machine.takeCardOff = () => void (machine.platform = null); // laid aside, as the page says: not back on the stack
			machine.takeCardOff();
			await run.resume();
			await go(600);
			// The third card was sorted; the odd card was fed once only.
			expect(n).toBe(3);
			expect(machine.dropped.length).toBe(2);
		});
	}

	it('a card that lies wrong still goes back on the stack (pass 1): another feed can cure that', async () => {
		const plan = (card: Card | null): Plan => planCard(card, 'rarity', { ...defaultSettings(), rejectDrawer: 0 });
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, askToMs: 2000, stack: 2 });
		const look = async (): Promise<Look> => ({ code: null, card: null, faults: ['crooked'], ms: 5 });
		const run = new SortRun(machine, { look, plan }, { ...fast, rejectDrawer: 0 });
		await machine.open();
		await run.start();
		await go(300);
		expect(run.message).toMatch(/put it back on the stack/);
		expect(run.message).not.toMatch(/LAY IT ASIDE/);
	});
});

describe('the stack of the pass before as a second witness, in a run', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const kinds = cards.filter((c) => c.set === 'OGN').slice(0, 40);
	const plan = (card: Card | null): Plan => (card ? { drawer: 1 + (kinds.indexOf(card) % 9), kind: 'sorted', reason: 'test', row: '' } : { drawer: 10, kind: 'reject', reason: 'not read', row: '' });

	function bench(stack: Card[], expected: string[] | undefined, unsure: (at: number) => boolean, word: 'truth' | 'none' | Card = 'truth') {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, askToMs: 2000, stack: stack.length });
		// The emulator's platform holds a number 1..n: card i of the stack (it feeds from number 1 up).
		const truth = () => (machine.platform === null ? null : stack[machine.platform - 1]);
		const look = async (): Promise<Look> => {
			const card = truth();
			if (!card) return { code: null, card: null, faults: ['absent'], ms: 5 };
			return unsure(machine.platform! - 1) ? { code: null, card: null, faults: [], ms: 5, why: 'too unsure' } : { code: card.id, card, faults: [], ms: 5 };
		};
		const asked: string[][] = [];
		const witness = async (neighbours: string[]) => {
			asked.push(neighbours);
			const card = word === 'truth' ? truth() : word === 'none' ? null : word;
			// As the real evidence does: it names a card only if that card is the expected one.
			return card && neighbours[0] === card.id ? { card, why: 'test evidence' } : null;
		};
		const run = new SortRun(machine, { look, plan, witness }, { ...fast, retries: 0, count: stack.length, orderPass: expected ? 2 : 1, expected });
		return { machine, run, asked };
	}
	const where = (machine: MockMachine, stack: Card[]) => machine.dropped.map((d) => [stack[d.physical - 1].id, d.slot]);

	it('in step: a card the reader is not sure of goes to its own drawer instead of the reject drawer', async () => {
		const stack = kinds.slice(0, 12);
		const { machine, run } = bench(stack, stack.map((c) => c.id), (i) => i === 6 || i === 7);
		await machine.open();
		await run.start();
		await go(3000);
		expect(run.state).toBe('finished');
		expect(run.listed).toBe(2);
		expect(where(machine, stack)).toEqual(stack.map((c) => [c.id, plan(c).drawer]));
		expect(run.entries.filter((e) => e.listed).map((e) => e.id)).toEqual([stack[6].id, stack[7].id]);
	});
	it('without the list (pass 1, or nothing stored) the same cards are rejected: today\'s behaviour', async () => {
		const stack = kinds.slice(0, 12);
		const { machine, run, asked } = bench(stack, undefined, (i) => i === 6 || i === 7);
		await machine.open();
		await run.start();
		await go(3000);
		expect(run.listed).toBe(0);
		expect(asked).toEqual([]);
		expect(machine.drawers[10].length).toBe(2);
	});
	it('not yet in step, or three unsure cards in a row: the list gives no word', async () => {
		const stack = kinds.slice(0, 12);
		const { machine, run } = bench(stack, stack.map((c) => c.id), (i) => i === 2 || (i >= 7 && i <= 9));
		await machine.open();
		await run.start();
		await go(3000);
		// Card 3 comes before four sure cards matched; of cards 8, 9, 10 only two are taken on the list's word.
		expect(run.entries.filter((e) => e.listed).map((e) => e.id)).toEqual([stack[7].id, stack[8].id]);
		expect(machine.drawers[10].map((p) => stack[p - 1].id)).toEqual([stack[2].id, stack[9].id]);
	});
	it('evidence that does not fit the expected card: rejected as today, and never another drawer', async () => {
		const stack = kinds.slice(0, 12);
		const { machine, run } = bench(stack, stack.map((c) => c.id), (i) => i === 6, 'none');
		await machine.open();
		await run.start();
		await go(3000);
		expect(run.listed).toBe(0);
		expect(machine.drawers[10].map((p) => stack[p - 1].id)).toEqual([stack[6].id]);
	});
	it('a card is missing from the stack: the next unsure card is NOT taken (the list is one off), later ones are again', async () => {
		const built = kinds.slice(0, 16);
		const stack = built.filter((_, i) => i !== 5);
		// stack[5] is built[6]: unsure. The list expects built[5] there.
		const { machine, run } = bench(stack, built.map((c) => c.id), (i) => i === 5 || i === 12);
		await machine.open();
		await run.start();
		await go(4000);
		expect(run.entries.filter((e) => e.listed).map((e) => e.id)).toEqual([stack[12].id]);
		expect(machine.drawers[10].map((p) => stack[p - 1].id)).toEqual([stack[5].id]);
		for (const d of machine.dropped) if (d.slot !== 10) expect(d.slot).toBe(plan(stack[d.physical - 1]).drawer);
	});
	it('two piles gathered the wrong way round: the run pauses at the third card and says so; Resume goes on without the check', async () => {
		const built = kinds.slice(0, 12);
		const stack = [...built.slice(6), ...built.slice(0, 6)];
		const { machine, run } = bench(stack, built.map((c) => c.id), (i) => i === 8);
		await machine.open();
		await run.start();
		await go(1500);
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/THE STACK IS NOT IN THE ORDER THE PAGE BUILT/);
		expect(run.message).toContain(built[0].id.toUpperCase());
		expect(run.message).toMatch(/start again with pass 1/);
		expect(machine.dropped.length).toBe(2);
		expect(machine.platform).not.toBeNull(); // the card stays where it lies
		expect(run.entries.at(-1)).toMatchObject({ hold: true, doneSlot: null });
		expect(run.doubts.length).toBe(0);
		await run.resume();
		await go(4000);
		expect(run.state).toBe('finished');
		expect(run.seq?.off).toBe(true);
		expect(run.listed).toBe(0);
		// Every card where the reader's own word puts it; the unsure one in the reject drawer.
		for (const d of machine.dropped) expect(d.slot).toBe(d.physical - 1 === 8 ? 10 : plan(stack[d.physical - 1]).drawer);
		expect(machine.dropped.length).toBe(12);
	});
	it('a stray card in the stack is no alarm', async () => {
		const built = kinds.slice(0, 12);
		const stack = [...built.slice(0, 5), kinds[30], ...built.slice(5)];
		const { machine, run } = bench(stack, built.map((c) => c.id), () => false);
		await machine.open();
		await run.start();
		await go(4000);
		expect(run.state).toBe('finished');
		expect(run.seq?.stats.missed).toBe(1);
	});
});
