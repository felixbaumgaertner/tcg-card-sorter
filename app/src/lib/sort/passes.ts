// Full order by set and number with only ten drawers: several passes, like sorting punched cards.
//
// Every card kind gets a place number in the wanted order (0, 1, 2, ...). The place number is
// written with as many "digits" as passes, each digit being one of the sort drawers. Pass 1 sorts
// by the last digit, pass 2 by the one before, and so on. After each pass the piles are put
// together in drawer order and fed again. Because the machine keeps the order of the cards
// inside a pile, the stack is in full order after the last pass.
//
// With 9 drawers (one is the reject drawer): 2 passes order up to 81 kinds, 3 passes 729,
// 4 passes 6,561. The whole card list has about 1,600 printings, so 4 passes always do.
// If the collection is known (a session log exists) only its own kinds are numbered, which
// often saves a pass.
//
// Pure: no browser, no machine. `runPasses` plays the passes on a list of cards, for the tests.
import type { Card } from '../cards';

/** The wanted order: sets in the order given, then collector number, then the printing's id. */
export function goalOrder(list: Card[], setOrder: string[]): Card[] {
	const place = new Map(setOrder.map((s, i) => [s, i]));
	return list
		.filter((c) => place.has(c.set))
		.sort((a, b) => place.get(a.set)! - place.get(b.set)! || a.num - b.num || (a.variant === 'normal' ? 0 : 1) - (b.variant === 'normal' ? 0 : 1) || a.id.localeCompare(b.id));
}

export interface PassPlan {
	/** Card ids in the wanted order. A card whose id is not here is rejected in every pass. */
	kinds: string[];
	/** The sort drawers, lowest first. Their count is the base of the place numbers. */
	drawers: number[];
	passes: number;
	/**
	 * True if a pile is fed again in the opposite order to the one its cards arrived in
	 * (the piles are turned over, or the feeder takes the card that came last first).
	 */
	reversing: boolean;
}

export function planPasses(kinds: string[], drawers: number[], reversing = false): PassPlan {
	if (drawers.length < 2) throw new Error('at least two sort drawers are needed');
	let passes = 1;
	for (let reach = drawers.length; reach < kinds.length; reach *= drawers.length) passes++;
	return { kinds: [...kinds], drawers: [...drawers].sort((a, b) => a - b), passes, reversing };
}

/** Passes needed for so many kinds with so many sort drawers. */
export function passesFor(kinds: number, drawers: number): number {
	let passes = 1;
	for (let reach = drawers; reach < kinds; reach *= drawers) passes++;
	return passes;
}

/** A plan's lookup: card id -> place number. Build once per run. */
export function places(plan: PassPlan): Map<string, number> {
	return new Map(plan.kinds.map((id, i) => [id, i]));
}

/** The drawer for a card in pass 1..passes. 0 = not part of the order: reject. */
export function drawerInPass(plan: PassPlan, place: Map<string, number>, id: string, pass: number): number {
	const n = place.get(id);
	if (n === undefined || !Number.isInteger(pass) || pass < 1 || pass > plan.passes) return 0;
	const base = plan.drawers.length;
	return plan.drawers[Math.floor(n / base ** (pass - 1)) % base];
}

/**
 * How to put the piles together after a pass, for a feeder that takes the BOTTOM card.
 * `first` is the drawer whose pile goes into the hopper first (lies at the bottom).
 */
export function gathering(plan: PassPlan, pass: number, reject = 0, hopper = 500): { order: number[]; turnOver: boolean; text: string; steps: string[] } {
	// Without reversing: lowest drawer is fed first, every time. With reversing each pass flips
	// the order inside the piles, so the piles are stacked the other way round every other pass,
	// such that the last pass ends lowest first.
	const lowFirst = !plan.reversing || (plan.passes - pass) % 2 === 0;
	const order = lowFirst ? [...plan.drawers] : [...plan.drawers].reverse();
	const last = pass === plan.passes;
	// Every drawer is named: "2, 3, …" would hide a reject drawer that lies between the sort drawers.
	const steps = [
		`Take the piles out without shuffling${plan.reversing ? ' and turn each one over' : ''}.`,
		`Pile of drawer ${order[0]} goes down first, then on top of it, in exactly this order: ${order.slice(1).join(', ')} (up to drawer ${order.at(-1)}).`,
		reject >= 1 && reject <= 10
			? `THE PILE OF REJECT DRAWER ${reject} STAYS OUT: do NOT put it on the stack${last ? '' : ' and do NOT feed it again in the next pass'} (${pass === 1 && !last ? 'after pass 1 only, it may be run through pass 1 once more before the piles are gathered; otherwise ' : ''}sort its cards in by hand at the end).`
			: 'Cards that were laid aside STAY OUT of the stack: sort them in by hand at the end.',
		`A drawer you emptied during this pass has part-piles: KEEP them, and put them together first, the EARLIER part at the bottom, the later part on top, without shuffling${plan.reversing ? '; only then turn the whole pile over, never each part on its own' : ''}. Then it goes into its place as one pile.`,
		last
			? 'The stack is now in order, first card at the bottom.'
			: `Put the stack into the feeder as it is and start pass ${pass + 1}.${hopper > 0 ? ` If it is more than the feeder holds (${hopper} cards): the BOTTOM part goes in first; the next part goes on top of it when there is room, and so on. Never the top part first.` : ''}`
	];
	return { order, turnOver: plan.reversing, text: steps.join(' '), steps };
}

/**
 * Plays all passes on a stack of card ids. `stack[0]` is fed first. Returns the stack after the
 * last pass (again: index 0 is fed first, i.e. lies at the bottom) and the rejected cards.
 */
export function runPasses(plan: PassPlan, stack: string[]): { stack: string[]; rejected: string[]; perPass: number[][] } {
	const place = places(plan);
	const rejected: string[] = [];
	const perPass: number[][] = [];
	let now = [...stack];
	for (let pass = 1; pass <= plan.passes; pass++) {
		const piles = new Map<number, string[]>(plan.drawers.map((d) => [d, []]));
		for (const id of now) {
			const drawer = drawerInPass(plan, place, id, pass);
			if (drawer === 0) rejected.push(id);
			else piles.get(drawer)!.push(id); // arrives on top of the pile
		}
		perPass.push(plan.drawers.map((d) => piles.get(d)!.length));
		now = gathering(plan, pass).order.flatMap((d) => (plan.reversing ? [...piles.get(d)!].reverse() : piles.get(d)!));
	}
	return { stack: now, rejected, perPass };
}

export interface PassEstimate {
	cards: number;
	kinds: number;
	passes: number;
	/** Card moves in all passes. */
	moves: number;
	/** Times a drawer runs full in mid-pass and must be emptied (its part-piles kept in order). */
	fullStops: number;
	/** Times the feeder must be refilled, all passes together. */
	loads: number;
	minutes: number;
	/** Cards per sort drawer in each pass. */
	perPass: number[][];
}

/** What a full-order sort of this stack costs. `capacity[i]` belongs to drawer i + 1; 0 = no limit. */
export function estimate(plan: PassPlan, stack: string[], capacity: number[], hopper: number, secondsPerCard: number): PassEstimate {
	const played = runPasses(plan, stack);
	// A rejected card leaves the stack in pass 1 and is listed once.
	const cards = stack.length - played.rejected.length;
	let fullStops = 0;
	for (const counts of played.perPass) {
		counts.forEach((n, i) => {
			const cap = capacity[plan.drawers[i] - 1] ?? 0;
			if (cap > 0 && n > cap) fullStops += Math.ceil(n / cap) - 1;
		});
	}
	const moves = stack.length + (plan.passes - 1) * cards;
	return {
		cards: stack.length,
		kinds: new Set(stack).size,
		passes: plan.passes,
		moves,
		fullStops,
		loads: hopper > 0 ? Math.ceil(stack.length / hopper) + (plan.passes - 1) * Math.ceil(cards / hopper) : plan.passes,
		minutes: Math.round((moves * secondsPerCard) / 60),
		perPass: played.perPass
	};
}

/** A made-up collection for the estimates: `n` cards drawn from the list, commons more often. Repeatable. */
export function sampleCollection(list: Card[], n: number, seed = 1): string[] {
	let s = seed * 7919 + 17;
	const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff), s / 0x7fffffff);
	const weight = (c: Card) => (c.variant !== 'normal' ? 1 : c.rarity === 'Common' ? 12 : c.rarity === 'Uncommon' ? 8 : c.rarity === 'Rare' ? 3 : 1);
	const steps: number[] = [];
	let total = 0;
	for (const c of list) steps.push((total += weight(c)));
	const out: string[] = [];
	for (let i = 0; i < n; i++) {
		const at = rnd() * total;
		let lo = 0;
		let hi = steps.length - 1;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (steps[mid] > at) hi = mid;
			else lo = mid + 1;
		}
		out.push(list[lo].id);
	}
	return out;
}
