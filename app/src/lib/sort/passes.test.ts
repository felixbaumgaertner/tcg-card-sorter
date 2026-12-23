import { describe, expect, it } from 'vitest';
import { cards, sets } from '../cards';
import { drawerInPass, estimate, gathering, goalOrder, passesFor, places, planPasses, runPasses, sampleCollection } from './passes';

const setOrder = sets.map((s) => s.id);
const order = goalOrder(cards, setOrder);
const kinds = order.map((c) => c.id);
const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

function isSorted(stack: string[], rank: Map<string, number>) {
	for (let i = 1; i < stack.length; i++) if (rank.get(stack[i - 1])! > rank.get(stack[i])!) return false;
	return true;
}

describe('goal order', () => {
	it('is by set, then number, normal printing before its variants', () => {
		expect(order).toHaveLength(cards.length);
		const place = new Map(setOrder.map((s, i) => [s, i]));
		for (let i = 1; i < order.length; i++) {
			const a = order[i - 1];
			const b = order[i];
			expect(place.get(a.set)! <= place.get(b.set)!).toBe(true);
			if (a.set === b.set) expect(a.num <= b.num).toBe(true);
		}
		const main = goalOrder(cards, ['VEN', 'OGN']);
		expect(main[0].set).toBe('VEN');
		expect(main.at(-1)!.set).toBe('OGN');
	});
});

describe('passes', () => {
	it('counts the passes', () => {
		expect(passesFor(9, 9)).toBe(1);
		expect(passesFor(10, 9)).toBe(2);
		expect(passesFor(81, 9)).toBe(2);
		expect(passesFor(729, 9)).toBe(3);
		expect(passesFor(730, 9)).toBe(4);
		expect(passesFor(1000, 10)).toBe(3);
		expect(passesFor(kinds.length, 9)).toBe(4);
		expect(passesFor(kinds.length, 10)).toBe(4);
	});

	for (const reversing of [false, true]) {
		for (const drawers of [nine, ten, [2, 3, 4]]) {
			it(`really sorts 500, 1,000 and 3,000 cards (${drawers.length} drawers${reversing ? ', piles turned over' : ''})`, () => {
				const plan = planPasses(kinds, drawers, reversing);
				const rank = places(plan);
				for (const [n, seed] of [[500, 1], [1000, 2], [3000, 3]] as const) {
					const stack = sampleCollection(cards, n, seed);
					expect(isSorted(stack, rank)).toBe(false);
					const out = runPasses(plan, stack);
					expect(out.rejected).toEqual([]);
					expect(out.stack).toHaveLength(n);
					expect([...out.stack].sort()).toEqual([...stack].sort()); // the same cards
					expect(isSorted(out.stack, rank)).toBe(true);
				}
			});
		}
	}

	it('one pass fewer is not enough (the test would notice an unsorted stack)', () => {
		const plan = { ...planPasses(kinds, nine), passes: 3 };
		const out = runPasses(plan, sampleCollection(cards, 1000, 2));
		expect(isSorted(out.stack, places(plan))).toBe(false);
	});

	it('a known collection needs fewer passes', () => {
		const stack = sampleCollection(cards, 500, 1);
		const own = kinds.filter((id) => stack.includes(id));
		const plan = planPasses(own, nine);
		expect(own.length).toBeLessThan(730);
		expect(plan.passes).toBe(3);
		const out = runPasses(plan, stack);
		expect(isSorted(out.stack, places(plan))).toBe(true);
	});

	it('cards that are not part of the order are rejected in the first pass and stay out', () => {
		const plan = planPasses(goalOrder(cards, ['OGN']).map((c) => c.id), nine);
		const stack = sampleCollection(cards, 300, 4);
		const out = runPasses(plan, stack);
		const foreign = stack.filter((id) => !id.startsWith('ogn-'));
		expect(foreign.length).toBeGreaterThan(0);
		expect(out.rejected).toEqual(foreign);
		expect(out.stack).toHaveLength(300 - foreign.length);
		expect(isSorted(out.stack, places(plan))).toBe(true);
	});

	it('names only sort drawers, and 0 for anything odd', () => {
		const plan = planPasses(kinds, nine);
		const place = places(plan);
		for (let pass = 1; pass <= plan.passes; pass++) for (const id of kinds) expect(nine).toContain(drawerInPass(plan, place, id, pass));
		expect(drawerInPass(plan, place, 'zzz-001', 1)).toBe(0);
		expect(drawerInPass(plan, place, kinds[0], 0)).toBe(0);
		expect(drawerInPass(plan, place, kinds[0], 5)).toBe(0);
		expect(drawerInPass(plan, place, kinds[0], 1.5)).toBe(0);
	});

	it('says how to put the piles together', () => {
		expect(gathering(planPasses(kinds, nine), 1).order).toEqual(nine);
		const turned = planPasses(kinds, nine, true);
		expect(turned.passes).toBe(4);
		expect([1, 2, 3, 4].map((p) => gathering(turned, p).order[0])).toEqual([9, 1, 9, 1]);
		expect(gathering(turned, 4).text).toMatch(/turn each one over.*now in order/);
	});

	it('estimates the work', () => {
		const plan = planPasses(kinds, nine);
		const e = estimate(plan, sampleCollection(cards, 1000, 2), [100, 100, 50, 50, 50, 100, 100, 50, 50, 50], 500, 2);
		expect(e).toMatchObject({ cards: 1000, passes: 4, moves: 4000, loads: 8, minutes: 133 });
		expect(e.fullStops).toBeGreaterThan(0);
		expect(e.perPass).toHaveLength(4);
		expect(e.perPass[0].reduce((a, b) => a + b)).toBe(1000);
	});

	it('prints the table (REPORT=1)', () => {
		if (!process.env.REPORT) return;
		const cap = [100, 100, 50, 50, 50, 100, 100, 50, 50, 50];
		for (const n of [500, 1000, 3000])
			for (const drawers of [nine, ten])
				for (const known of [false, true]) {
					const stack = sampleCollection(cards, n, n);
					const own = new Set(stack);
					const e = estimate(planPasses(known ? kinds.filter((k) => own.has(k)) : kinds, drawers), stack, cap, 500, 2);
					console.log(`TABLE ${n} cards, ${e.kinds} kinds, ${drawers.length} drawers, ${known ? 'known' : 'whole list'}: ${e.passes} passes, ${e.moves} moves, ${e.fullStops} full stops, ${e.loads} loads, ${e.minutes} min`);
				}
	});
});
