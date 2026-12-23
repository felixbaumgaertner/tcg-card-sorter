import { describe, expect, it } from 'vitest';
import { cards, sets, type Card } from '../cards';
import sample from '../data/prices.sample.json';
import {
	countDrawers,
	defaultSettings,
	DRAWERS,
	MODES,
	passByNumber,
	passBySet,
	planCard,
	problems,
	sortDrawers,
	type Prices
} from './planner';

const card = (over: Partial<Card>): Card => ({
	id: 'ogn-001-298',
	set: 'OGN',
	num: 1,
	variant: 'normal',
	name: 'Test',
	type: 'Unit',
	supertype: null,
	rarity: 'Common',
	domains: ['Fury'],
	landscape: false,
	...over
});
const prices: Prices = { source: 'test', date: '2026-01-01', eur: { a: 0.3, b: 7, c: 0.3, d: 80 }, foil: { a: 0.4, c: 1.5 } };

describe('sort planner', () => {
	it('never sorts a card that was not read', () => {
		for (const { id } of MODES) {
			expect(planCard(null, id, defaultSettings(), prices)).toMatchObject({ drawer: 10, kind: 'reject' });
		}
	});

	it('with no reject drawer an unread card stops the machine (drawer 0)', () => {
		const s = { ...defaultSettings(), rejectDrawer: 0 };
		expect(planCard(null, 'rarity', s)).toMatchObject({ drawer: 0, kind: 'reject' });
	});

	it('sorts by domain: one, two, colourless, none', () => {
		const s = defaultSettings();
		expect(planCard(card({ domains: ['Fury'] }), 'domain', s).drawer).toBe(1);
		expect(planCard(card({ domains: ['Order'] }), 'domain', s).drawer).toBe(6);
		expect(planCard(card({ domains: ['Body', 'Chaos'] }), 'domain', s).drawer).toBe(7);
		expect(planCard(card({ domains: ['Colorless'] }), 'domain', s).drawer).toBe(8);
		expect(planCard(card({ domains: [] }), 'domain', s).drawer).toBe(9);
		expect(planCard(card({ domains: ['Newdomain'] }), 'domain', s).kind).toBe('reject');
	});

	it('sorts by rarity and rejects a rarity without a row', () => {
		const s = defaultSettings();
		expect(planCard(card({ rarity: 'Epic' }), 'rarity', s)).toMatchObject({ drawer: 4, kind: 'sorted' });
		expect(planCard(card({ rarity: 'Mythic' }), 'rarity', s).kind).toBe('reject');
	});

	it('a row moved onto the reject drawer rejects', () => {
		const s = defaultSettings();
		s.rarity[0].drawer = 10;
		expect(planCard(card({ rarity: 'Common' }), 'rarity', s)).toMatchObject({ drawer: 10, kind: 'reject' });
		s.rarity[1].drawer = 0;
		expect(planCard(card({ rarity: 'Uncommon' }), 'rarity', s).kind).toBe('reject');
	});

	it('sorts by value with lines in EUR', () => {
		const s = defaultSettings();
		expect(planCard(card({ id: 'b' }), 'value', s, prices)).toMatchObject({ drawer: 5, kind: 'sorted' });
		expect(planCard(card({ id: 'd' }), 'value', s, prices)).toMatchObject({ drawer: 8, kind: 'sorted' });
		// 0.30 plain and 0.40 foil: same row, so foil does not matter.
		expect(planCard(card({ id: 'a' }), 'value', s, prices)).toMatchObject({ drawer: 1, kind: 'sorted' });
	});

	it('value: no price and foil-or-plain doubt are rejected, or go where the settings say', () => {
		const s = defaultSettings();
		expect(planCard(card({ id: 'zz' }), 'value', s, prices).kind).toBe('reject');
		expect(planCard(card({ id: 'a' }), 'value', s, null).kind).toBe('reject');
		expect(planCard(card({ id: 'c' }), 'value', s, prices)).toMatchObject({ drawer: 10, kind: 'reject' });
		s.value.foilUnsure = 9;
		s.value.noPrice = 9;
		expect(planCard(card({ id: 'c' }), 'value', s, prices)).toMatchObject({ drawer: 9, kind: 'sorted' });
		expect(planCard(card({ id: 'zz' }), 'value', s, prices)).toMatchObject({ drawer: 9, kind: 'sorted' });
	});

	it('value: a price exactly on a line goes to the upper row', () => {
		const s = defaultSettings();
		const p: Prices = { source: 't', date: '', eur: { x: 1 } };
		expect(planCard(card({ id: 'x' }), 'value', s, p).drawer).toBe(3);
	});

	it('set and number: first pass by set, later passes by number range', () => {
		const s = defaultSettings();
		s.setnum.rows = passBySet(['OGN', 'SFD', 'UNL'], s);
		expect(planCard(card({ set: 'SFD', num: 200 }), 'setnum', s).drawer).toBe(2);
		expect(planCard(card({ set: 'VEN', num: 3 }), 'setnum', s).kind).toBe('reject');

		s.setnum.rows = passByNumber('OGN', 1, 298, s);
		expect(s.setnum.rows).toHaveLength(9);
		expect(s.setnum.rows[0]).toMatchObject({ from: 1, to: 33, drawer: 1 });
		expect(s.setnum.rows[8]).toMatchObject({ to: 298, drawer: 9 });
		// Every number has exactly one range.
		for (let n = 1; n <= 298; n++) {
			expect(s.setnum.rows.filter((r) => n >= r.from && n <= r.to)).toHaveLength(1);
		}
		expect(planCard(card({ set: 'OGN', num: 34 }), 'setnum', s).drawer).toBe(2);
		expect(planCard(card({ set: 'OGN', num: 299 }), 'setnum', s).kind).toBe('reject');
		expect(planCard(card({ set: 'SFD', num: 34 }), 'setnum', s).kind).toBe('reject');
	});

	it('set and number: a short range gets one drawer per number', () => {
		const s = defaultSettings();
		const rows = passByNumber('OGN', 34, 38, s);
		expect(rows.map((r) => [r.from, r.to, r.drawer])).toEqual([
			[34, 34, 1],
			[35, 35, 2],
			[36, 36, 3],
			[37, 37, 4],
			[38, 38, 5]
		]);
	});

	it('set and number: variants can be kept out', () => {
		const s = defaultSettings();
		s.setnum.rows = passByNumber('OGN', 1, 298, s);
		const alt = card({ variant: 'alt', num: 40 });
		expect(planCard(alt, 'setnum', s).kind).toBe('sorted');
		s.setnum.variantsFollow = false;
		expect(planCard(alt, 'setnum', s).kind).toBe('reject');
	});

	it('the reject drawer is never among the sort drawers', () => {
		const s = { ...defaultSettings(), rejectDrawer: 3 };
		expect(sortDrawers(s)).toEqual([1, 2, 4, 5, 6, 7, 8, 9, 10]);
		expect(passBySet(['A', 'B', 'C'], s).map((r) => r.drawer)).toEqual([1, 2, 4]);
	});

	it('names what is wrong with a table', () => {
		const s = defaultSettings();
		expect(problems(s, 'domain')).toEqual([]);
		expect(problems(s, 'value')).toEqual([]);
		expect(problems(s, 'setnum')).toHaveLength(1);
		s.value.rows[2].below = 0.2;
		expect(problems(s, 'value').join(' ')).toMatch(/rise/);
		s.setnum.rows = [
			{ set: 'OGN', from: 1, to: 50, drawer: 1 },
			{ set: 'OGN', from: 40, to: 60, drawer: 2 }
		];
		expect(problems(s, 'setnum').join(' ')).toMatch(/overlap/);
		s.rarity[0].drawer = 11;
		expect(problems(s, 'rarity')).toHaveLength(1);
	});

	it('counts the whole card list into the drawers, nothing lost', () => {
		const s = defaultSettings();
		s.setnum.rows = passBySet(sets.map((x) => x.id), s);
		for (const { id } of MODES) {
			const counts = countDrawers(cards, id, s, sample as Prices);
			expect(counts).toHaveLength(DRAWERS + 1);
			expect(counts.reduce((n, c) => n + c.count, 0)).toBe(cards.length);
			expect(counts[0].count).toBe(0);
			for (const c of counts) expect(c.parts.reduce((n, p) => n + p.count, 0)).toBe(c.count);
		}
		const byRarity = countDrawers(cards, 'rarity', s);
		expect(byRarity[1].count).toBe(cards.filter((c) => c.rarity === 'Common').length);
		expect(byRarity[10]).toMatchObject({ reject: true, count: 0 });
	});
});
