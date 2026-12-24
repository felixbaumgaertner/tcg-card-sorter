// Review of 2026-12-24 (R17 in app/REVIEW.txt). A fuzz over 3,000 random plans (2 to 10 drawers,
// 1 to 200 kinds, turned-over piles or not, cards outside the order) found the ORDER always right;
// what is wrong is the estimate: `runPasses` lists a rejected card once (it leaves the stack in
// pass 1), `estimate` divides that number by the passes.
import { expect, it } from 'vitest';
import { estimate, planPasses } from './passes';

it('R17: the estimate counts every rejected card as out of the later passes', () => {
	const kinds = Array.from({ length: 10 }, (_, i) => `k${i}`);
	const plan = planPasses(kinds, [1, 2, 3]); // 3 passes
	const stack = ['k0', 'zz', 'k5', 'zz', 'k9', 'k1', 'zz', 'k3', 'k7'];
	// 9 cards in pass 1, the 6 known ones in passes 2 and 3.
	expect(estimate(plan, stack, [], 0, 1).moves).toBe(9 + 2 * 6);
});
