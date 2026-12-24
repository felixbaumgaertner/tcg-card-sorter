// The place after the card's number: unit tests of the parsing, and the measurement on the real
// test photos (skipped where the photos are not, as in the repository's own checks).
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cardById, cards, twinCards, variantMark, VARIANT_MARKS } from '../cards';
import { parsePrintedCode } from '../code';
import { codeParts, markEvidence, type MarkLook } from './mark';
import { secondOpinion, twinOpinion } from './name';
import { readPicture } from './reader';
import { havePhotos, loadModels, loadPhoto, photoCodes } from './testkit';

describe('twins in the card list', () => {
	it('the marks after a number are exactly a, b and *', () => {
		const seen = new Set<string>();
		for (const c of cards) {
			const tail = c.id.split('-')[1].match(/\d([^0-9]*)$/)?.[1] ?? '';
			seen.add(tail);
			expect(variantMark(c)).toBe(tail);
		}
		expect([...seen].sort()).toEqual(['', ...VARIANT_MARKS].sort());
	});
	it('families: same set, number and set size, other mark', () => {
		const a = cardById('ogn-039a-298')!;
		expect(twinCards(a).map((c) => c.id)).toEqual(['ogn-039-298']);
		expect(twinCards(cardById('ogn-039-298')!).map((c) => c.id)).toEqual(['ogn-039a-298']);
		expect(twinCards(cardById('sfd-r02')!).map((c) => c.id)).toEqual(['sfd-r02a']);
		expect(twinCards(cardById('ogn-302*-298')!).map((c) => c.id)).toEqual(['ogn-302-298']);
		// 349 printings in 174 families (counted in cards.json).
		const inFamily = cards.filter((c) => twinCards(c).length);
		expect(inFamily.length).toBe(349);
		for (const c of inFamily) for (const t of twinCards(c)) expect(twinCards(t)).toContain(c);
	});
	it('the parts of a code line', () => {
		expect(codeParts('OGN·039a/298')).toEqual({ digits: [4, 5, 6], mark: [7], slash: 8, total: [9, 10, 11] });
		expect(codeParts('OGN 302*/298')).toMatchObject({ mark: [7], slash: 8 });
		expect(codeParts('OGN·0397298')).toMatchObject({ digits: [4, 5, 6], mark: [], slash: 7, total: [8, 9, 10] });
		expect(codeParts('SFD·R02a')).toEqual({ digits: [5, 6], mark: [7], slash: -1, total: [] });
		expect(codeParts('RAD·SP3/005·EN')).toMatchObject({ digits: [6], mark: [], slash: 7 });
		expect(codeParts('hello')).toBeNull();
	});
});

describe('the twin rule', () => {
	const bare = cardById('ogn-039-298')!;
	const alt = cardById('ogn-039a-298')!;
	const lone = cards.find((c) => !twinCards(c).length)!;
	it('a card without a twin is not touched', () => {
		expect(twinOpinion(lone, { sameDrawer: false, mark: null })).toEqual({ refuse: null, oneOf: null });
	});
	it('same drawer: taken, noted as one of the two', () => {
		const o = twinOpinion(bare, { sameDrawer: true, mark: 'unknown' });
		expect(o.refuse).toBeNull();
		expect(o.oneOf?.map((c) => c.id).sort()).toEqual(['ogn-039-298', 'ogn-039a-298']);
	});
	it('same drawer and the mark\'s place was clear: taken as itself', () => {
		expect(twinOpinion(bare, { sameDrawer: true, mark: 'absent' })).toEqual({ refuse: null, oneOf: null });
		expect(twinOpinion(alt, { sameDrawer: true, mark: 'present' })).toEqual({ refuse: null, oneOf: null });
	});
	it('different drawers: only with positive evidence that fits the card', () => {
		expect(twinOpinion(bare, { sameDrawer: false, mark: 'absent' }).refuse).toBeNull();
		expect(twinOpinion(alt, { sameDrawer: false, mark: 'present' }).refuse).toBeNull();
		for (const mark of ['unknown', 'present', null] as const) expect(twinOpinion(bare, { sameDrawer: false, mark }).refuse).toMatch(/^twin: OGN-039-298 and OGN-039A-298/);
		for (const mark of ['unknown', 'absent', null] as const) expect(twinOpinion(alt, { sameDrawer: false, mark }).refuse).toMatch(/^twin:/);
	});
	it('a confirmed name does not speak for a twin, but still against a look-alike with another name', () => {
		const confirmed = { verdict: 'confirmed' as const, line: 'Calm Rune', other: null };
		// Strict leaves the twin to the twin rule ...
		expect(secondOpinion(cardById('sfd-r02')!, 0.5, confirmed, { strict: true })).toBeNull();
		// ... which refuses it when the drawers differ and nothing was seen.
		expect(twinOpinion(cardById('sfd-r02')!, { sameDrawer: false, mark: null }).refuse).not.toBeNull();
	});
});

describe.skipIf(!havePhotos)('the mark\'s place on the real photos', () => {
	it('never says "absent" for a card with a mark, nor "present" for one without', { timeout: 300_000 }, async () => {
		const models = await loadModels();
		const out: string[] = [];
		let right = 0;
		let unknown = 0;
		let wrong = 0;
		for (const [file, id] of Object.entries(photoCodes)) {
			const card = cardById(id);
			if (!card) continue;
			const truth = variantMark(card) ? 'present' : 'absent';
			for (const width of [1440, 1100, 800]) {
				const pic = await loadPhoto(file, width);
				const found = await readPicture(pic, models, { accept: (text) => parsePrintedCode(text)?.id === id });
				const line = found.lines.find((l) => parsePrintedCode(l.text)?.id === id);
				if (!line) continue;
				const look: MarkLook = await markEvidence(pic, line, models);
				if (look.verdict === 'unknown') unknown++;
				else if (look.verdict === truth) right++;
				else wrong++;
				out.push(`${id} at ${width} px: ${look.verdict} (${look.why})`);
			}
		}
		const text = out.join('\n') + `\nreal photos: right ${right}, unknown ${unknown}, wrong ${wrong}`;
		console.log(text);
		if (process.env.MARK_OUT) writeFileSync(process.env.MARK_OUT, text + '\n');
		expect(wrong).toBe(0);
		expect(right).toBeGreaterThan(0);
	});
});
