import { describe, expect, it } from 'vitest';
import { cardByPrint, cards, lookalikeCards } from '../cards';
import { distance, nameWitness, plain, secondOpinion } from './name';

const odds = cardByPrint('SFD', '001', '221')!; // Against the Odds
const divide = cardByPrint('SFD', '043', '221')!; // Emperor's Divide
const jarvan = cardByPrint('RAD', '091a', '167')!; // Jarvan IV, Martial Paragon
const jayce = cardByPrint('VEN', '088a', '166')!; // Jayce Hammer in Hand Alternate Art

describe('the name on the card as a second witness', () => {
	it('compares letters only', () => {
		expect(plain("Emperor's Divide")).toBe('emperorsdivide');
		expect(distance('againsttheodds', 'aeainsttheodds', 2)).toBe(1);
		expect(distance('abc', 'xyz', 1)).toBe(2);
	});

	it('is confirmed by the name line, also with a letter wrong or only part of it read', () => {
		// Lines as the reader gave them on the sample photos.
		expect(nameWitness(['SPELL', 'Aeainstthe Odds', 'abilities resolve.)'], odds, cards).verdict).toBe('confirmed');
		expect(nameWitness(['CHAMRIO', 'Jarvan!', 'MARTIALPA', 'out at the beach.'], jarvan, cards).verdict).toBe('confirmed');
		expect(nameWitness(['CHAMPION UNIT JAYCEPILTOVER', 'Jayce', 'HAMMERI'], jayce, cards).verdict).toBe('confirmed');
	});

	it('speaks against a code that names another card', () => {
		const said = nameWitness(['SPELL', "Emperor's Divide", 'to their base.'], odds, cards);
		expect(said.verdict).toBe('contradicted');
		expect(said.other?.name).toBe(divide.name);
		expect(secondOpinion(odds, 0.99, said, { strict: false })).toMatch(/card reads "Emperor's Divide"/);
	});

	it('says nothing when no name was read: rules text and type words are no names', () => {
		const lines = ['SPELL', 'GEAR', 'BATTLEFIELD', 'REACTION', 'Give a friendly unit at a battlefield +2 this turn', 'for each enemy unit there.', 'Kudos Productions'];
		expect(nameWitness(lines, odds, cards).verdict).toBe('unseen');
		expect(nameWitness([], odds, cards).verdict).toBe('unseen');
		expect(secondOpinion(odds, 0.5, nameWitness(lines, odds, cards), { strict: false })).toBeNull();
	});

	it('strict: a card with a look-alike needs certain characters or its name', () => {
		expect(lookalikeCards(odds).length).toBeGreaterThan(0);
		const unseen = nameWitness([], odds, cards);
		expect(secondOpinion(odds, 0.95, unseen, { strict: true })).toBeNull();
		expect(secondOpinion(odds, 0.7, unseen, { strict: true })).toMatch(/^strict: SFD-/);
		expect(secondOpinion(odds, 0.7, nameWitness(['Against the Odds'], odds, cards), { strict: true })).toBeNull();
		expect(secondOpinion(odds, 0.7, null, { strict: true })).toMatch(/^strict/);
	});

	it('no line of one sample card confirms another sample card', () => {
		const printed: [typeof odds, string[]][] = [
			[odds, ['Against the Odds']],
			[divide, ["Emperor's Divide"]],
			[jarvan, ['Jarvan IV', 'MARTIAL PARAGON']],
			[jayce, ['Jayce', 'HAMMER IN HAND']]
		];
		for (const [card, lines] of printed) {
			for (const [other] of printed) expect(nameWitness(lines, other, cards).verdict === 'confirmed').toBe(other === card);
		}
	});
});

describe('codes the card list cannot tell apart from a misread', () => {
	it('finds neighbours one confusable digit away and twins without the letter', () => {
		expect(lookalikeCards(cardByPrint('OGN', '001', '298')!).map((c) => c.id)).toContain('ogn-081-298');
		const twins = lookalikeCards(jayce).map((c) => c.id);
		expect(twins).toContain('ven-088-166');
		// Most numbered cards have one: this is why the list is no filter for misreads.
		const numbered = cards.filter((c) => /^\d/.test(c.id.split('-')[1]));
		expect(numbered.filter((c) => lookalikeCards(c).length).length / numbered.length).toBeGreaterThan(0.8);
	});

	it('a set size that is not printed in that set names no card', () => {
		expect(cardByPrint('RAD', '128', '167')?.id).toBe('rad-128');
		expect(cardByPrint('RAD', '128', '999')).toBeUndefined();
		expect(cardByPrint('RAD', 'SP3', '005')).toBeDefined();
		expect(cardByPrint('OGN', '001', '221')).toBeUndefined();
	});
});
