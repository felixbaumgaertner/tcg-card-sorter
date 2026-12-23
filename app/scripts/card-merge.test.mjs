import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { countBySet, mergeCards, parseCsv, splitCode, variantFromCode } from './card-merge.mjs';

const list = () => ({
	source: ['x'],
	sets: [
		{ id: 'OGN', name: 'Origins', published: '2025-10-31' },
		{ id: 'RAD', name: 'Radiance', published: '2026-10-23' }
	],
	cards: [
		{ id: 'ogn-040-298', set: 'OGN', num: 40, variant: 'normal', name: 'Seal of Rage', type: 'Gear', supertype: null, rarity: 'Common', domains: ['Fury'], landscape: false },
		{ id: 'rad-128', set: 'RAD', num: 128, variant: 'normal', name: 'Old Name', type: 'Unit', supertype: null, rarity: 'Rare', domains: ['Mind'], landscape: false }
	]
});
const HEAD = 'code,name,type,rarity,domains,supertype,variant,set_name,published\n';

describe('reading the file', () => {
	it('handles quotes, semicolons, comment lines, empty lines and Windows line ends', () => {
		expect(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n\r\n# note\r\nlast,')).toEqual([['a', 'b'], ['x, y', 'say "hi"'], ['last', '']]);
		expect(parseCsv('\uFEFFa;b\n1;2\n')).toEqual([['a', 'b'], ['1', '2']]);
	});
	it('splits codes as printed', () => {
		expect(splitCode('LGC 012/240')).toEqual({ set: 'LGC', number: '012', total: '240' });
		expect(splitCode('LGC-012a-240')).toEqual({ set: 'LGC', number: '012a', total: '240' });
		expect(splitCode('LGC 241*/240')).toEqual({ set: 'LGC', number: '241*', total: '240' });
		expect(splitCode('OGN R01')).toEqual({ set: 'OGN', number: 'R01', total: null });
		for (const bad of ['LGC 12/240', 'lgc 012/240', 'LGC 0123/240', 'LGC 012/24', 'LEGACY 012/240', '012/240', 'LGC X01']) expect(splitCode(bad)).toBeNull();
	});
	it('works out the kind of printing', () => {
		expect(variantFromCode('012', '240')).toBe('normal');
		expect(variantFromCode('012a', '240')).toBe('alt');
		expect(variantFromCode('241', '240')).toBe('overnumbered');
		expect(variantFromCode('241*', '240')).toBe('signature');
		expect(variantFromCode('R01', null)).toBe('rune');
		expect(variantFromCode('SP3', null)).toBe('special');
		expect(variantFromCode('T02', null)).toBe('token');
	});
});

describe('merging', () => {
	it('adds the example file: new set, sorted, right kinds', () => {
		const csv = readFileSync(new URL('./new-cards.example.csv', import.meta.url), 'utf8');
		const out = mergeCards(list(), csv);
		expect(out.errors).toEqual([]);
		expect(out.added).toHaveLength(7);
		expect(out.newSets).toEqual(['LGC']);
		expect(out.list.sets.map((s) => s.id)).toEqual(['OGN', 'RAD', 'LGC']);
		expect(out.list.cards.map((c) => c.id)).toEqual(['lgc-001-240', 'lgc-r01', 'lgc-002-240', 'lgc-002a-240', 'lgc-200-240', 'lgc-241-240', 'lgc-241*-240', 'ogn-040-298', 'rad-128']);
		const by = Object.fromEntries(out.list.cards.map((c) => [c.id, c]));
		expect(by['lgc-002a-240']).toEqual({ id: 'lgc-002a-240', set: 'LGC', num: 2, variant: 'alt', name: 'Example Spell', type: 'Spell', supertype: null, rarity: 'Uncommon', domains: ['Calm', 'Mind'], landscape: false });
		expect(by['lgc-241-240'].variant).toBe('overnumbered');
		expect(by['lgc-241*-240'].variant).toBe('signature');
		expect(by['lgc-r01']).toMatchObject({ variant: 'rune', supertype: 'Basic', num: 1 });
		expect(by['lgc-200-240']).toMatchObject({ name: 'Example, the Battlefield', landscape: true, domains: [] });
		expect(countBySet(out.list).find((s) => s.id === 'LGC').cards).toBe(7);
	});

	it('does not change the list it was given', () => {
		const before = list();
		mergeCards(before, HEAD + 'OGN 041/298,New,Unit,Common,Fury,,,,\n');
		expect(before).toEqual(list());
	});

	it('refuses a card that is already there, also under its short id', () => {
		const out = mergeCards(list(), HEAD + 'OGN 040/298,Seal of Rage,Gear,Common,Fury,,,,\nRAD 128/167,New Name,Unit,Rare,Mind,,,,\n');
		expect(out.errors).toEqual([
			'line 2: "OGN 040/298" is already in the list as ogn-040-298 ("Seal of Rage"); use --replace to overwrite it',
			'line 3: "RAD 128/167" is already in the list as rad-128 ("Old Name"); use --replace to overwrite it'
		]);
	});

	it('with replace, overwrites and gives the short id its set size', () => {
		const out = mergeCards(list(), HEAD + 'RAD 128/167,New Name,Unit,Rare,Mind,,,,\n', { replace: true });
		expect(out.errors).toEqual([]);
		expect(out.replaced).toEqual(['rad-128-167']);
		expect(out.warnings).toEqual(['line 2: rad-128 becomes rad-128-167']);
		expect(out.list.cards.map((c) => c.id)).toEqual(['ogn-040-298', 'rad-128-167']);
	});

	it('finds the same card twice in the file', () => {
		const out = mergeCards(list(), HEAD + 'OGN 041/298,A,Unit,Common,Fury,,,,\nOGN 041/298,A,Unit,Common,Fury,,,,\n');
		expect(out.errors).toEqual(['line 3: "OGN 041/298" is in the file twice (also line 2)']);
	});

	it('names every kind of mistake with its line', () => {
		const out = mergeCards(
			list(),
			HEAD +
				[
					'OGN 41/298,A,Unit,Common,Fury,,,,',
					'OGN 042,A,Unit,Common,Fury,,,,',
					'XYZ 001/100,A,Unit,Common,Fury,,,,',
					'XYZ 001/100,A,Unit,Common,Fury,,,Set,2027-13-45',
					'OGN 043/298,,Unit,Common,Fury,,,,',
					'OGN 044/298,A,Creature,Common,Fury,,,,',
					'OGN 045/298,A,Unit,Mythic,Fury,,,,',
					'OGN 046/298,A,Unit,Common,Fire,,,,',
					'OGN 047/298,A,Unit,Common,Fury/Calm/Mind,,,,',
					'OGN 048/298,A,Unit,Common,Fury,Hero,,,',
					'OGN 049/298,A,Unit,Common,Fury,,shiny,,'
				].join('\n')
		);
		expect(out.errors.map((e) => e.replace(/:.*?"(.*?)".*/, ': $1'))).toHaveLength(11);
		expect(out.errors[0]).toMatch(/^line 2: "OGN 41\/298" is no card code/);
		expect(out.errors[1]).toMatch(/^line 3: .*needs the set size/);
		expect(out.errors[2]).toMatch(/^line 4: set XYZ is new/);
		expect(out.errors[3]).toMatch(/^line 5: set XYZ is new/);
		expect(out.errors[4]).toMatch(/has no name/);
		expect(out.errors[5]).toMatch(/type "Creature"/);
		expect(out.errors[6]).toMatch(/rarity "Mythic"/);
		expect(out.errors[7]).toMatch(/domain "Fire"/);
		expect(out.errors[8]).toMatch(/at most two/);
		expect(out.errors[9]).toMatch(/supertype "Hero"/);
		expect(out.errors[10]).toMatch(/variant "shiny"/);
		expect(out.added).toEqual([]);
	});

	it('wants its columns', () => {
		expect(mergeCards(list(), 'code,name\nOGN 041/298,A\n').errors).toEqual(['column "type" is missing in the first line', 'column "rarity" is missing in the first line']);
		expect(mergeCards(list(), '').errors).toEqual(['the file is empty']);
	});

	it('the real list takes the example and stays valid for the reader', () => {
		const real = JSON.parse(readFileSync(new URL('../src/lib/data/cards.json', import.meta.url), 'utf8'));
		const out = mergeCards(real, readFileSync(new URL('./new-cards.example.csv', import.meta.url), 'utf8'));
		expect(out.errors).toEqual([]);
		expect(out.list.cards).toHaveLength(real.cards.length + 7);
		expect(new Set(out.list.cards.map((c) => c.id)).size).toBe(out.list.cards.length);
		// Merging nothing gives back the same text as the file on disk.
		const same = mergeCards(real, HEAD);
		expect(JSON.stringify(same.list, null, '\t')).toBe(JSON.stringify(real, null, '\t'));
	});
});
