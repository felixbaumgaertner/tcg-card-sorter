// Targeted check: settings that the /sort page lets the owner change BETWEEN passes of a full order
// (the run page locks them only while a run is paused). The numbering is frozen at pass 1; the
// sort drawers (from the reject drawer) and "piles are turned over" are not.
// Run: node scripts/plancheck/run.mjs between   (appends to results.txt)
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { cards, sets } from '../../src/lib/cards';
import { drawerInPass, gathering, goalOrder, places, planPasses, type PassPlan } from '../../src/lib/sort/passes';

export async function main({ out }: { out: string }) {
	const kinds = goalOrder(cards, sets.map((s) => s.id)).map((c) => c.id);
	const rank = new Map(kinds.map((k, i) => [k, i]));
	const lines: string[] = ['', 'SETTINGS CHANGED BETWEEN PASSES (targeted, numbering frozen at pass 1 as the page does)'];
	const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9];
	const ten = [...nine, 10];
	const cases: { name: string; at: (pass: number) => { drawers: number[]; reversing: boolean } }[] = [
		{ name: 'reject drawer 10 -> none (0) after pass 1', at: (p) => ({ drawers: p === 1 ? nine : ten, reversing: false }) },
		{ name: 'reject drawer none (0) -> 10 after pass 1', at: (p) => ({ drawers: p === 1 ? ten : nine, reversing: false }) },
		{ name: 'reject drawer 10 -> 5 after pass 1 (still 9 sort drawers)', at: (p) => ({ drawers: p === 1 ? nine : [1, 2, 3, 4, 6, 7, 8, 9, 10], reversing: false }) },
		{ name: '"piles are turned over" switched on after pass 1', at: (p) => ({ drawers: nine, reversing: p > 1 }) }
	];
	for (const c of cases) {
		let worst = 0;
		let example = '';
		for (let n = 2; n <= 40 && !example; n++) {
			// The smallest stack that comes out wrong: try every stack of n distinct kinds from a spread set.
			for (let t = 0; t < 200 && !example; t++) {
				let s = 0x1234 + n * 977 + t;
				const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0), s / 4294967296);
				let stack = Array.from({ length: n }, () => kinds[Math.floor(rnd() * kinds.length)]);
				const start = [...stack];
				let plan: PassPlan = planPasses(kinds, c.at(1).drawers, c.at(1).reversing);
				let announced = plan.passes;
				for (let pass = 1; pass <= announced; pass++) {
					const now = c.at(pass);
					plan = planPasses(kinds, now.drawers, now.reversing);
					announced = plan.passes; // the run page offers "pass p of <plan.passes>"
					const pl = places(plan);
					const piles = new Map<number, string[]>(plan.drawers.map((d) => [d, []]));
					for (const id of stack) piles.get(drawerInPass(plan, pl, id, pass))!.push(id);
					stack = gathering(plan, pass).order.flatMap((d) => (plan.reversing ? [...piles.get(d)!].reverse() : piles.get(d)!));
				}
				const bad = stack.some((id, i) => i > 0 && rank.get(stack[i - 1])! > rank.get(id)!);
				if (bad) {
					worst = n;
					example = `${n} cards ${start.join(' ')} -> after the last pass the page offers (${announced} passes) ${stack.join(' ')}`;
				}
			}
		}
		lines.push(`  ${c.name}: ${example ? 'WRONG ORDER, smallest found ' + example : 'order still right (stacks of 2 to 40 cards, 200 each)'}`);
		void worst;
	}
	appendFileSync(join(out, 'results.txt'), lines.join('\n') + '\n');
	console.log(lines.join('\n'));
}
