// How many cards of a full order end up sorted in by hand, and what two measures change:
//  (a) the reject pile of pass 1 goes through pass 1 once more (order does not matter yet);
//  (b) from pass 2 on the stack built in the pass before is a second witness (src/lib/run/sequence.ts).
// The passes, the gathering and the Sequence class are the app's own. What is a MODEL here:
//  - a card is "not read with certainty" in a pass with probability pRead, independently per pass;
//  - in the second go of (a) a card of the reject pile fails again with probability `again`;
//  - for (b) the evidence of such a card fits the expected card with probability q (measured on
//    rendered cards by scripts/sweep/listword.ts; unknown for the real machine), and never when a
//    card of the same name or a look-alike code is expected within three places, and never for a
//    card that has a twin in the card list (the app's rule).
// Run: node scripts/plancheck/run.mjs rejects   (writes rejects.txt)
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cardById, cards, lookalikeCards, sets, twinCards } from '../../src/lib/cards';
import { Sequence, expectedStack } from '../../src/lib/run/sequence';
import { drawerInPass, gathering, goalOrder, places, planPasses, sampleCollection } from '../../src/lib/sort/passes';

function mulberry(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

interface Opt {
	pRead: number;
	rerun: boolean;
	again: number;
	q: number;
}
interface Out {
	cards: number;
	byHand: number;
	listed: number;
	alarms: number;
	outOfOrder: number;
	wrongDrawer: number;
}

const confusable = new Map<string, Set<string>>();
function mixesUp(a: string, b: string): boolean {
	let set = confusable.get(a);
	if (!set) {
		const card = cardById(a)!;
		set = new Set([...lookalikeCards(card), ...twinCards(card), ...cards.filter((c) => c.name === card.name)].map((c) => c.id));
		set.delete(a);
		confusable.set(a, set);
	}
	return set.has(b);
}

function play(stack0: string[], kinds: string[], o: Opt, seed: number): Out {
	const rnd = mulberry(seed);
	const drawers = [1, 2, 3, 4, 5, 6, 7, 8, 9];
	const plan = planPasses(kinds, drawers);
	const place = places(plan);
	const rank = new Map(kinds.map((k, i) => [k, i]));
	let stack = [...stack0];
	let byHand = 0;
	let listed = 0;
	let alarms = 0;
	let wrongDrawer = 0;
	let expected: string[] | null = null;
	for (let pass = 1; pass <= plan.passes; pass++) {
		const piles: string[][] = Array.from({ length: 11 }, () => []);
		const rejected: string[] = [];
		const seq = pass >= 2 && expected ? new Sequence(expected) : null;
		for (const id of stack) {
			const unsure = rnd() < o.pRead;
			if (!unsure) {
				const seen = seq?.sure(id);
				if (seen?.kind === 'miss') alarms++;
				piles[drawerInPass(plan, place, id, pass)].push(id);
				continue;
			}
			let word = false;
			if (seq && seq.trusted && rnd() < o.q) {
				const near = seq.neighbours();
				const twin = twinCards(cardById(id)!).length > 0;
				if (near[0] === id && !twin && !near.slice(1).some((other) => mixesUp(id, other))) word = seq.take(id);
			}
			if (word) {
				listed++;
				// The drawer is the expected card's; it is the true card by construction of `word`.
				const d = drawerInPass(plan, place, seq!.list[seq!.at - 1], pass);
				if (d !== drawerInPass(plan, place, id, pass)) wrongDrawer++;
				piles[d].push(id);
			} else {
				seq?.blind();
				rejected.push(id);
			}
		}
		if (pass === 1 && o.rerun) {
			// The reject pile once more through pass 1: its cards fall on top of the piles.
			const still: string[] = [];
			for (const id of rejected) {
				if (rnd() < o.again) still.push(id);
				else piles[drawerInPass(plan, place, id, pass)].push(id);
			}
			byHand += still.length;
		} else byHand += rejected.length;
		const order = gathering(plan, pass).order;
		stack = expectedStack(piles, order, false);
		expected = [...stack];
	}
	let outOfOrder = 0;
	for (let i = 1; i < stack.length; i++) if (rank.get(stack[i - 1])! > rank.get(stack[i])!) outOfOrder++;
	return { cards: stack0.length, byHand, listed, alarms, outOfOrder, wrongDrawer };
}

export async function main({ out }: { out: string }) {
	const t0 = Date.now();
	const kinds = goalOrder(cards, sets.map((s) => s.id)).map((c) => c.id);
	const lines: string[] = [
		`Full order: cards that end up sorted in by hand (model, see the top of rejects.ts), ${new Date().toISOString()}`,
		`Whole card list numbered (${kinds.length} kinds, 9 sort drawers, 4 passes). Collections drawn from the list, commons more often (sampleCollection); 40 collections per size and line.`,
		'"by hand": share of all cards that were rejected in some pass. "on the list\'s word": cards taken in passes 2 to 4 although the reader was not sure.',
		''
	];
	const variants: { name: string; o: Omit<Opt, 'pRead'> }[] = [
		{ name: 'today', o: { rerun: false, again: 0, q: 0 } },
		{ name: '(a) reject pile once more in pass 1, fails again 50 %', o: { rerun: true, again: 0.5, q: 0 } },
		{ name: '(a), fails again no more often than any card', o: { rerun: true, again: -1, q: 0 } },
		{ name: '(b) list as witness, evidence fits 25 %', o: { rerun: false, again: 0, q: 0.25 } },
		{ name: '(b), evidence fits 50 %', o: { rerun: false, again: 0, q: 0.5 } },
		{ name: '(b), evidence fits 75 %', o: { rerun: false, again: 0, q: 0.75 } },
		{ name: '(a) 50 % + (b) 50 %', o: { rerun: true, again: 0.5, q: 0.5 } },
		{ name: '(a) 50 % + (b) 75 %', o: { rerun: true, again: 0.5, q: 0.75 } }
	];
	for (const pRead of [0.05, 0.02, 0.1]) {
		lines.push(`not read with certainty: ${(pRead * 100).toFixed(0)} % of the cards in each pass`);
		lines.push('  variant                                                 |  200 cards: by hand   on the list\'s word | 1000 cards: by hand   on the list\'s word | 3000 cards: by hand   on the list\'s word');
		for (const v of variants) {
			const cells: string[] = [];
			for (const n of [200, 1000, 3000]) {
				let cardsAll = 0;
				let hand = 0;
				let listed = 0;
				let bad = 0;
				for (let c = 0; c < 40; c++) {
					const stack = sampleCollection(cards, n, 100 + c);
					const r = play(stack, kinds, { pRead, ...v.o, again: v.o.again < 0 ? pRead : v.o.again }, 7 * n + c);
					cardsAll += r.cards;
					hand += r.byHand;
					listed += r.listed;
					bad += r.outOfOrder + r.wrongDrawer + r.alarms;
				}
				cells.push(`${((100 * hand) / cardsAll).toFixed(1).padStart(18)} %  ${((100 * listed) / cardsAll).toFixed(1).padStart(15)} %${bad ? ` BAD ${bad}` : ''}`);
			}
			lines.push(`  ${v.name.padEnd(55)} | ${cells.join(' | ')}`);
		}
		lines.push('');
	}
	lines.push('In every run: the final stack in order, no card in a drawer other than its own, no false alarm of the stack check (a "BAD" would be printed).');
	lines.push(`${((Date.now() - t0) / 1000).toFixed(0)} s`);
	writeFileSync(join(out, 'rejects.txt'), lines.join('\n') + '\n');
	console.log(lines.join('\n'));
}
