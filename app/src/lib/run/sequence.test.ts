import { describe, expect, it } from 'vitest';
import { cardById, cards, lookalikeCards, twinCards } from '../cards';
import { codeFits, codeHead, singleOut } from '../reader/expect';
import { defaultSequence, expectedStack, Sequence } from './sequence';

const line = (text: string, weak: number[] = [], low = 0.5) => ({ text, scores: [...text].map((_, i) => (weak.includes(i) ? low : 0.97)) });
const c = (id: string) => cardById(id)!;

describe('the expected stack', () => {
	it('is the piles in gathering order, each turned over if the owner turns them', () => {
		const piles = [[], ['a', 'b'], ['c'], [], ['d', 'e']];
		expect(expectedStack(piles, [1, 2, 4], false)).toEqual(['a', 'b', 'c', 'd', 'e']);
		expect(expectedStack(piles, [4, 2, 1], true)).toEqual(['e', 'd', 'c', 'b', 'a']);
	});
});

describe('the sequence as a witness', () => {
	const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
	it('counts sure reads in step and gives its word only after several', () => {
		const s = new Sequence(list);
		expect(s.trusted).toBe(false);
		expect(s.take('a')).toBe(false);
		for (const id of ['a', 'b', 'c']) expect(s.sure(id)).toEqual({ kind: 'match', skipped: 0 });
		expect(s.trusted).toBe(false);
		s.sure('d');
		expect(s.trusted).toBe(true);
		expect(s.expected).toBe('e');
		expect(s.take('f')).toBe(false); // not the expected card: never
		expect(s.take('e')).toBe(true);
		expect(s.take('f')).toBe(true);
		// Not more than two in a row on the list's word.
		expect(s.take('g')).toBe(false);
		// One sure read after them is not "the last 4 cards read with certainty": the count begins anew.
		s.sure('g');
		expect(s.trusted).toBe(false);
		expect(s.take('h')).toBe(false);
		for (const id of ['h', 'i']) s.sure(id);
		expect(s.trusted).toBe(false);
		s.sure('j');
		expect(s.run).toBe(4);
	});
	it('an unread card, a missing card, a card seen again: the word is withdrawn until it is in step again', () => {
		const s = new Sequence(list);
		for (const id of ['a', 'b', 'c', 'd']) s.sure(id);
		s.blind(); // e unread
		expect(s.trusted).toBe(false);
		expect(s.take('f')).toBe(false);
		expect(s.sure('f')).toEqual({ kind: 'match', skipped: 0 });
		// g was laid aside in the pass before the list was built from (or fell out): h comes.
		expect(s.sure('h')).toEqual({ kind: 'match', skipped: 1 });
		expect(s.run).toBe(0);
		// The same card announced again after a pause.
		expect(s.sure('h')).toEqual({ kind: 'again' });
		expect(s.expected).toBe('i');
		expect(s.trusted).toBe(false);
	});
	it('doubles of one kind: a card seen again cannot push the list out of step for good', () => {
		const s = new Sequence(['a', 'x', 'x', 'x', 'b', 'c', 'd', 'e', 'f']);
		s.sure('a');
		s.sure('x');
		s.sure('x'); // in truth the first x again, after a pause
		s.sure('x');
		s.sure('x'); // the third x: the list thinks all three are through, this one is "again"
		expect(s.expected).toBe('b');
		expect(s.trusted).toBe(false);
		for (const id of ['b', 'c', 'd', 'e']) s.sure(id);
		expect(s.trusted).toBe(true);
	});
	it('sure reads that fit nowhere, three in a row: the stack is not the one that was built', () => {
		const s = new Sequence(list);
		for (const id of ['a', 'b', 'c', 'd']) s.sure(id);
		expect(s.sure('z')).toEqual({ kind: 'miss', lost: false, expected: 'e' });
		expect(s.trusted).toBe(false);
		// One stray card is no alarm: the place stays and the list goes on.
		expect(s.sure('e')).toEqual({ kind: 'match', skipped: 0 });
		expect(s.sure('y').kind).toBe('miss');
		expect(s.sure('x').kind).toBe('miss');
		expect(s.sure('w')).toEqual({ kind: 'miss', lost: true, expected: 'f' });
		expect(s.off).toBe(true);
		expect(s.expected).toBeNull();
		expect(s.take('f')).toBe(false);
	});
	it('two piles put together the wrong way round are noticed within three cards', () => {
		const built = ['a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'b2', 'b3', 'b4', 'b5'];
		const fed = ['b1', 'b2', 'b3', 'b4', 'b5', 'a1', 'a2', 'a3', 'a4', 'a5'];
		const s = new Sequence(built);
		let lostAt = -1;
		fed.forEach((id, i) => {
			const seen = s.sure(id);
			if (seen.kind === 'miss' && seen.lost && lostAt < 0) lostAt = i;
		});
		expect(lostAt).toBe(2);
		expect(s.stats.taken).toBe(0);
	});
	it('a consistently wrong stack never earns the word: random trials', () => {
		// Whatever the owner did to the stack, a card is taken on the list's word only if it IS the listed card
		// at that place (the evidence function here is the truth itself: the best a reader could do).
		let s0 = 12345;
		const rnd = () => ((s0 = (Math.imul(s0, 1103515245) + 12345) >>> 0), s0 / 4294967296);
		let taken = 0;
		for (let t = 0; t < 3000; t++) {
			const n = 12 + Math.floor(rnd() * 30);
			const built = Array.from({ length: n }, () => `k${Math.floor(rnd() * 14)}`);
			let fed = [...built];
			const what = Math.floor(rnd() * 5);
			if (what === 0) fed.splice(Math.floor(rnd() * n), 1);
			else if (what === 1) fed.splice(Math.floor(rnd() * n), 0, `k${Math.floor(rnd() * 14)}`);
			else if (what === 2) {
				const cut = 1 + Math.floor(rnd() * (n - 1));
				fed = [...fed.slice(cut), ...fed.slice(0, cut)];
			} else if (what === 3) fed.reverse();
			const s = new Sequence(built);
			for (const id of fed) {
				const unsure = rnd() < 0.2;
				if (!unsure) {
					s.sure(id);
					continue;
				}
				// The evidence singles out `id` among the neighbours only if it is among them; it never names another card.
				const word = s.neighbours().includes(id) ? id : null;
				const before = s.expected;
				if (s.take(word)) {
					expect(before).toBe(id);
					taken++;
				} else s.blind();
			}
		}
		expect(taken).toBeGreaterThan(1000);
	});
	it('default rules', () => {
		expect(defaultSequence).toEqual({ inStep: 4, near: 3, chain: 2, strikes: 3 });
	});
});

describe('evidence for the expected card', () => {
	const all = new Set(cards.map((x) => x.id));
	it('the code line: every sure character must fit, and most must be sure', () => {
		const card = c('ogn-045-298');
		expect(codeHead(card)).toBe('OGN045');
		expect(codeFits(line('OGN·045/298'), card)).toBe('fits');
		expect(codeFits(line('OGN·045/298', [6]), card)).toBe('fits'); // the last digit unsure
		expect(codeFits(line('OGN·046/298'), card)).toBe('against');
		expect(codeFits(line('OGN·046/298', [6]), card)).toBe('fits'); // unsure and wrong: says nothing against
		expect(codeFits(line('OGN·045/298', [0, 1, 2, 4]), card)).toBe('open'); // too little read with certainty
		expect(codeFits(line('OGN·045a/298'), card)).toBe('against'); // a mark the card does not have
		expect(codeFits(line('OGN'), card)).toBe('open');
	});
	it('a neighbour that differs only in an unsure digit is not ruled out: no word', () => {
		const want = c('ogn-045-298');
		const next = c('ogn-046-298');
		const far = c('sfd-120-221');
		const unsure = { code: [line('OGN·045/298', [6])], name: null };
		// (review 6: a look-alike need not be expected close by to lie here; it is ruled out by the code or not at all)
		expect(singleOut([want, far], unsure, cards, new Set([want.id, far.id]))).toMatchObject({ card: null, why: expect.stringMatching(/looks alike and is not ruled out/) });
		expect(singleOut([want, next, far], unsure, cards, new Set([want.id, next.id, far.id])).card).toBeNull();
		// With every digit sure it is told from the neighbour.
		expect(singleOut([want, next], { code: [line('OGN·045/298', [0])], name: null }, cards, new Set([want.id, next.id])).card).toBe(want);
	});
	it('a sure character against the expected card, or another name: no word', () => {
		const want = c('ogn-045-298');
		expect(singleOut([want], { code: [line('OGN·055/298')], name: null }, cards, new Set([want.id])).card).toBeNull();
		const other = cards.find((x) => x.name !== want.name && x.name.length > 10)!;
		expect(singleOut([want], { code: [line('OGN·045/298')], name: [other.name] }, cards, new Set([want.id])).card).toBeNull();
	});
	it('the name alone speaks for the card when no other card close by has that name', () => {
		const want = c('ogn-045-298');
		const far = c('sfd-120-221');
		expect(singleOut([want, far], { code: [], name: [want.name] }, cards, new Set([want.id, far.id])).card).toBe(want);
		// Nothing read at all: no word.
		expect(singleOut([want, far], { code: [], name: [] }, cards, new Set([want.id, far.id])).card).toBeNull();
	});
	it('twins: the list gives no word for a card that has a twin, whether the stack holds the twin or not', () => {
		const bare = cards.find((x) => twinCards(x).length === 1 && !/[a-z*]$/.test(x.id.split('-')[1]))!;
		const twin = twinCards(bare)[0];
		const read = { code: [line(`${bare.set}·${bare.id.split('-')[1].toUpperCase()}/298`)], name: [bare.name], weak: bare };
		expect(singleOut([bare], read, cards, new Set([bare.id, twin.id]))).toMatchObject({ card: null, why: expect.stringMatching(/twin/) });
		expect(singleOut([bare], read, cards, new Set([bare.id]))).toMatchObject({ card: null, why: expect.stringMatching(/twin/) });
		// The reader's own reading is the twin: never the expected card.
		expect(singleOut([bare], { ...read, weak: twin }, cards, new Set([bare.id])).card).toBeNull();
	});
	it('the reader\'s own unsure reading: a look-alike expected close by forbids it', () => {
		const want = cards.find((x) => lookalikeCards(x).length > 0 && twinCards(x).length === 0 && lookalikeCards(x).some((l) => twinCards(l).length === 0))!;
		const alike = lookalikeCards(want).find((l) => twinCards(l).length === 0)!;
		const far = c('sfd-120-221');
		const read = { code: [], name: null, weak: want };
		// The reader's reading alone never rules out the card it mixes this one up with, listed close by or not.
		expect(singleOut([want, far], read, cards, new Set([want.id, far.id])).card).toBeNull();
		expect(singleOut([want, alike], read, cards, new Set([want.id, alike.id])).card).toBeNull();
		// With the differing digit read with certainty it is the expected card.
		const head = `${want.set}·${want.id.split('-')[1].toUpperCase()}/${want.id.split('-')[2] ?? ''}`;
		expect(singleOut([want, far], { ...read, code: [line(head)] }, cards, new Set([want.id, far.id])).card).toBe(want);
		expect(all.has(want.id)).toBe(true);
	});
});
