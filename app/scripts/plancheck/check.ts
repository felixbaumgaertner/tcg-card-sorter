// Brute-force property checks of the sort planner (planner.ts) and the full order (passes.ts).
//
// The machine and the owner are played literally, card by card:
// - The feeder takes the BOTTOM card of the stack (passes.ts, README "Full order"). A stack is an
//   array, index 0 = bottom = fed first. The hopper holds 500; a larger stack is loaded in parts.
// - A drawer is a pile: a card that falls in lies on top (index 0 = first card in = bottom).
// - Every card gets the drawer the run page's planFor names (drawerInPass, else the reject drawer;
//   with reject drawer 0 the machine stops). The drawer-full check is the page's (inventory.isFull):
//   a card for a full drawer waits on the platform, the owner empties that drawer (keeps the part
//   pile) and the card goes in after Resume.
// - Faults: the reader fails on a readable card with probability pRead (the card goes to the
//   reject drawer, as an unread card does); a card that lies wrong stops the machine (pPause).
//   A stopped card goes back on the stack in pass 1 and is laid aside from pass 2 on (the page's
//   words). Cards not in the card list are never read.
// - After a pass the owner gathers the piles as gathering() says (order, turn over or not).
//   Things the page does not spell out are "interpretations": the baseline is the reading under
//   which the plan works; every other one is tried on its own, to see if it breaks the order.
// - After the last pass the laid-aside and rejected cards are sorted in by hand (assumed right).
//
// Run: see run.mjs. Writes results.txt and failing.json here.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cards, sets, cardById, type Card } from '../../src/lib/cards';
import sample from '../../src/lib/data/prices.sample.json';
import { DOMAINS, RARITIES, defaultSettings, passByNumber, passBySet, planCard, sortDrawers, type Mode, type Plan, type Prices, type Settings } from '../../src/lib/sort/planner';
import { drawerInPass, estimate, gathering, goalOrder, passesFor, places, planPasses, type PassPlan } from '../../src/lib/sort/passes';
import { addRow, emptyDrawer, emptyInventory, isFull, type Inventory } from '../../src/lib/run/inventory';

const prices = sample as Prices;
const ALL_SETS = sets.map((s) => s.id);
const PHYSICAL = [100, 100, 100, 100, 50, 100, 100, 100, 100, 50];

// ---------------------------------------------------------------------------- random numbers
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
/** A decision for one card, fixed by its uid: removing other cards does not change it (for shrinking). */
function chance(...k: number[]): number {
	let h = 0x9e3779b9;
	for (const x of k) {
		h = Math.imul(h ^ (x | 0), 0x85ebca6b);
		h ^= h >>> 13;
		h = Math.imul(h, 0xc2b2ae35);
		h ^= h >>> 16;
	}
	return (h >>> 0) / 4294967296;
}
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const int = (r: () => number, a: number, b: number) => a + Math.floor(r() * (b - a + 1));
function shuffle<T>(r: () => number, xs: T[]): T[] {
	for (let i = xs.length - 1; i > 0; i--) {
		const j = Math.floor(r() * (i + 1));
		[xs[i], xs[j]] = [xs[j], xs[i]];
	}
	return xs;
}

// ---------------------------------------------------------------------------- the model
interface PCard {
	uid: number;
	id: string; // 'zzz-…' = not in the card list
	foil: boolean;
}
interface Cfg {
	rejectDrawer: number;
	reversing: boolean;
	numbering: 'list' | 'known';
	setOrder: string[];
	capacity: number[];
	hopper: number;
	pRead: number;
	pPause: number;
	seed: number;
	/** Exhaustive runs: this card is not read in this pass (first look). */
	force?: { uid: number; pass: number };
}
interface Interp {
	/** How the part-piles of a drawer emptied in mid-pass join the rest. */
	parts: 'right' | 'eachTurned' | 'earlyOnTop';
	/** What happens to the reject drawer's pile between passes. */
	rejects: 'aside' | 'top' | 'inplace';
	/** A stack larger than the hopper: which part goes in first. */
	hopper: 'bottomFirst' | 'topFirst';
}
const BASE: Interp = { parts: 'right', rejects: 'aside', hopper: 'bottomFirst' };
const ALTS: { name: string; i: Interp; meaning: string }[] = [
	{ name: 'baseline', i: BASE, meaning: 'part-piles joined earlier one at the bottom (then turned as a whole); reject pile kept out and sorted in by hand; a big stack loaded bottom part first' },
	{ name: 'parts:eachTurned', i: { ...BASE, parts: 'eachTurned' }, meaning: 'with "turn each one over": each part-pile turned over on its own, the later one put on top (the /sort note says "the later one on top")' },
	{ name: 'parts:earlyOnTop', i: { ...BASE, parts: 'earlyOnTop' }, meaning: 'the part-pile taken out at "I emptied drawer N" put on top of the rest of that drawer at gathering (the /run page says nothing about keeping it)' },
	{ name: 'rejects:top', i: { ...BASE, rejects: 'top' }, meaning: 'reject drawer\'s pile put back on top of the gathered stack to be read again in the next pass (as in a normal run)' },
	{ name: 'rejects:inplace', i: { ...BASE, rejects: 'inplace' }, meaning: 'gathering text read literally: "then 2, 3, …, up to drawer N" filled with every number in between, so a reject drawer in the middle goes in too' },
	{ name: 'hopper:topFirst', i: { ...BASE, hopper: 'topFirst' }, meaning: 'stack above 500: "put the stack into the feeder as it is" done by lifting the top 500 in first, then the next part below' }
];

const goalCache = new Map<string, Card[]>();
function goal(setOrder: string[]): Card[] {
	const k = setOrder.join(' ');
	let g = goalCache.get(k);
	if (!g) goalCache.set(k, (g = goalOrder(cards, setOrder)));
	return g;
}
const rankCache = new Map<string, Map<string, number>>();
function intendedRank(setOrder: string[]): Map<string, number> {
	const k = setOrder.join(' ');
	let r = rankCache.get(k);
	if (!r) rankCache.set(k, (r = new Map(goal(setOrder).map((c, i) => [c.id, i]))));
	return r;
}
const idsCache = new Map<string, string[]>();
const known = (id: string) => cardById(id) !== undefined;

function settingsOf(cfg: Cfg): Settings {
	const s = defaultSettings();
	s.rejectDrawer = cfg.rejectDrawer;
	s.capacity = [...cfg.capacity];
	return s;
}
/** The numbering the run page fixes before pass 1: whole list, or only the session log's kinds. */
function kindsFor(col: PCard[], cfg: Cfg): string[] {
	const k = cfg.setOrder.join(' ');
	let all = idsCache.get(k);
	if (!all) idsCache.set(k, (all = goal(cfg.setOrder).map((c) => c.id)));
	if (cfg.numbering === 'list') return all;
	// The session log: one earlier run over the collection; a card not read there is not in it.
	const own = new Set(col.filter((c) => known(c.id) && chance(cfg.seed, c.uid, 0, 0, 2) >= cfg.pRead).map((c) => c.id));
	return all.filter((id) => own.has(id));
}
const planCache = new Map<string, PassPlan>();
const placeCache = new WeakMap<PassPlan, Map<string, number>>();
function planFor(kinds: string[], drawers: number[], reversing: boolean, cfg: Cfg): PassPlan {
	if (cfg.numbering === 'known') return planPasses(kinds, drawers, reversing);
	const k = `${cfg.setOrder.join(' ')}|${drawers.join(',')}|${reversing}`;
	let p = planCache.get(k);
	if (!p) planCache.set(k, (p = planPasses(kinds, drawers, reversing)));
	return p;
}

/** The order the gathering text names, read literally ("…" filled with every number in between). */
function literalOrder(text: string): number[] {
	// (the page now names every drawer: "..., in exactly this order: 2, 3, 4 (up to drawer 4).")
	const now = text.match(/Pile of drawer (\d+) goes down first, then on top of it, in exactly this order: ([\d, ]+) \(up to drawer (\d+)\)\./);
	if (now) return [Number(now[1]), ...now[2].split(',').map((x) => Number(x.trim()))];
	const m = text.match(/Pile of drawer (\d+) goes down first, then ([\d, ]+?)(, …)? on top, up to drawer (\d+)\./);
	if (!m) throw new Error('gathering text not understood: ' + text);
	const first = Number(m[1]);
	const listed = m[2].split(',').map((x) => Number(x.trim()));
	const last = Number(m[4]);
	const out = [first, ...listed];
	if (m[3]) {
		const from = listed.at(-1)!;
		const step = last > from ? 1 : -1;
		for (let d = from + step; d !== last + step; d += step) out.push(d);
	} else if (out.at(-1) !== last) out.push(last);
	return out;
}

interface SimOut {
	plan: PassPlan;
	final: PCard[];
	hand: PCard[];
	/** Laid aside on the page's word (stop in pass 2+): what the page counts as "aside". */
	asideCount: number;
	/** Good (ranked) cards that ended in the reject drawer of some pass. */
	rejectGood: number;
	stopsSort: number[];
	stopsReject: number;
	problems: string[];
	trace?: string[];
	/** Which owner readings can make a difference on this collection. */
	matters: Set<string>;
}

function simulate(col: PCard[], cfg: Cfg, ip: Interp, wantTrace = false): SimOut {
	const settings = settingsOf(cfg);
	const drawers = sortDrawers(settings);
	const kinds = kindsFor(col, cfg);
	const plan = planFor(kinds, drawers, cfg.reversing, cfg);
	let place = placeCache.get(plan);
	if (!place) placeCache.set(plan, (place = places(plan)));
	const rank = intendedRank(cfg.setOrder);
	const problems: string[] = [];
	const trace: string[] = [];
	const name = (c: PCard) => `${c.id}${c.foil ? '*' : ''}#${c.uid}`;
	let stack = [...col];
	const hand: PCard[] = [];
	let asideCount = 0;
	let rejectGood = 0;
	const stopsSort: number[] = [];
	let stopsReject = 0;
	const R = cfg.rejectDrawer;
	const matters = new Set<string>(['baseline']);
	for (let pass = 1; pass <= plan.passes; pass++) {
		if (wantTrace) trace.push(`pass ${pass}: stack bottom->top ${stack.map(name).join(' ')}`);
		const inv: Inventory = emptyInventory();
		const piles: PCard[][] = Array.from({ length: 11 }, () => []);
		const parts: PCard[][][] = Array.from({ length: 11 }, () => []);
		// Loading the hopper.
		let feed: PCard[] = stack;
		if (stack.length > cfg.hopper && ip.hopper === 'topFirst') {
			feed = [];
			for (let end = stack.length; end > 0; end -= cfg.hopper) feed.push(...stack.slice(Math.max(0, end - cfg.hopper), end));
		}
		if (stack.length > cfg.hopper) matters.add('hopper:topFirst');
		const queue = [...feed];
		const tries = new Map<number, number>();
		let stopsThis = 0;
		for (let i = 0; i < queue.length; i++) {
			const card = queue[i];
			const a = tries.get(card.uid) ?? 0;
			tries.set(card.uid, a + 1);
			if (a >= 6) {
				problems.push(`loop: ${name(card)} stops the machine every time it is fed in pass ${pass} and the page says each time to put it back on the stack`);
				hand.push(card);
				continue;
			}
			let target: number;
			let liesWrong = false;
			if (chance(cfg.seed, card.uid, pass, a, 1) < cfg.pPause) {
				target = 0; // lies wrong: onFault 'stop'
				liesWrong = true;
			}
			else {
				const forced = cfg.force && cfg.force.uid === card.uid && cfg.force.pass === pass && a === 0;
				const readable = known(card.id) && !forced && chance(cfg.seed, card.uid, pass, a, 2) >= cfg.pRead;
				const c = readable ? cardById(card.id)! : null;
				if (!c) target = R;
				else {
					const d = drawerInPass(plan, place, c.id, pass);
					target = d === 0 ? R : d;
					if (d !== 0 && !plan.drawers.includes(d)) problems.push(`drawerInPass named ${d}, not a sort drawer`);
					if (d !== 0 && d === R) problems.push(`drawerInPass named the reject drawer ${d}`);
				}
			}
			if (!(target >= 1 && target <= 10)) {
				// The machine stops; "Take it out, put it back on the stack" (pass 1) or lay it aside (pass 2+).
				// A card that lies right but cannot be sorted (no reject drawer): "LAY IT ASIDE" in every pass (session.ts).
				if (pass < 2 && liesWrong) queue.push(card);
				else {
					hand.push(card);
					asideCount++;
				}
				continue;
			}
			if (isFull(inv, settings.capacity, target)) {
				if (target === R) stopsReject++;
				else stopsThis++;
				matters.add('parts:earlyOnTop');
				if (cfg.reversing) matters.add('parts:eachTurned');
				parts[target].push(piles[target]);
				piles[target] = [];
				emptyDrawer(inv, target);
			}
			piles[target].push(card);
			addRow(inv, { time: 0, code: '', id: card.id, name: '', drawer: target, kind: target === R ? 'reject' : 'sorted', price: null, ms: 0, check: '' });
			const n = inv.drawers[target].length;
			if ((settings.capacity[target - 1] > 0 && n > settings.capacity[target - 1]) || n > PHYSICAL[target - 1]) problems.push(`drawer ${target} holds ${n} cards (limit ${settings.capacity[target - 1]}, physical ${PHYSICAL[target - 1]})`);
		}
		stopsSort.push(stopsThis);
		// Gathering.
		const g = gathering(plan, pass, cfg.rejectDrawer, cfg.hopper);
		if (g.order.join() !== [...g.order].sort((x, y) => x - y).join() && g.order.join() !== [...g.order].sort((x, y) => y - x).join()) problems.push(`gathering order not monotone: ${g.order}`);
		if ([...g.order].sort((x, y) => x - y).join() !== plan.drawers.join()) problems.push(`gathering order ${g.order} is not the sort drawers ${plan.drawers}`);
		if (!g.text.includes(`drawer ${g.order[0]} goes down first`) || !g.text.includes(`up to drawer ${g.order.at(-1)}`)) problems.push(`gathering text does not match its order: ${g.text}`);
		if (/turn each one over/.test(g.text) !== g.turnOver) problems.push('gathering text and turnOver disagree');
		const lit = literalOrder(g.text);
		if (lit.join() !== g.order.join()) matters.add('rejects:inplace');
		const order = ip.rejects === 'inplace' ? lit : g.order;
		const pileOf = (d: number): PCard[] => {
			const ps = [...parts[d], piles[d]];
			if (ip.parts === 'earlyOnTop') ps.push(ps.shift()!);
			if (g.turnOver && ip.parts === 'eachTurned') return ps.flatMap((p) => [...p].reverse());
			const whole = ps.flat();
			return g.turnOver ? whole.reverse() : whole;
		};
		if (wantTrace)
			for (let d = 1; d <= 10; d++) if (piles[d].length || parts[d].length) trace.push(`  drawer ${d}${d === R ? ' (reject)' : ''}: ${[...parts[d], piles[d]].map((p) => p.map(name).join(' ')).join(' | emptied | ')}`);
		const next: PCard[] = [];
		const used = new Set<number>();
		for (const d of order) {
			next.push(...pileOf(d));
			used.add(d);
		}
		for (let d = 1; d <= 10; d++) {
			if (used.has(d)) continue;
			const p = pileOf(d);
			if (!p.length) continue;
			if (d !== R) problems.push(`drawer ${d} holds cards and is not named in the gathering`);
			rejectGood += p.filter((c) => rank.has(c.id)).length;
			if (pass < plan.passes) matters.add('rejects:top');
			if (ip.rejects === 'top' && pass < plan.passes) next.push(...p);
			else hand.push(...p);
		}
		if (wantTrace) trace.push(`  gathered (${g.text})`);
		stack = next;
	}
	if (wantTrace) trace.push(`final bottom->top ${stack.map(name).join(' ')}; by hand ${hand.map(name).join(' ')}`);
	return { plan, final: stack, hand, asideCount, rejectGood, stopsSort, stopsReject, problems, trace, matters };
}

/** Property failures of one simulated run. Each string starts with its kind. */
function check(col: PCard[], cfg: Cfg, ip: Interp, out: SimOut, deep: boolean): string[] {
	const f: string[] = out.problems.map((p) => (p.startsWith('loop') ? 'loop' : 'machine') + ': ' + p);
	const rank = intendedRank(cfg.setOrder);
	// The same cards.
	const seen = new Map<number, number>();
	for (const c of [...out.final, ...out.hand]) seen.set(c.uid, (seen.get(c.uid) ?? 0) + 1);
	const lost = col.filter((c) => seen.get(c.uid) !== 1);
	if (lost.length || seen.size !== col.length) f.push(`cards: ${lost.length} cards lost or doubled`);
	// Only ordered cards in the final stack, in order.
	const foreign = out.final.filter((c) => !rank.has(c.id));
	if (foreign.length) f.push(`foreign: ${foreign.length} cards outside the order lie in the final stack (${foreign[0].id})`);
	for (let i = 1; i < out.final.length; i++) {
		const a = rank.get(out.final[i - 1].id) ?? -1;
		const b = rank.get(out.final[i].id) ?? -1;
		if (a > b) {
			f.push(`order: final stack out of order at card ${i + 1} from the bottom: ${out.final[i].id} lies on top of ${out.final[i - 1].id} but comes before it`);
			break;
		}
	}
	// Passes as announced.
	const kinds = out.plan.kinds.length;
	const base = out.plan.drawers.length;
	const P = out.plan.passes;
	if (P !== passesFor(kinds, base)) f.push(`passes: plan says ${P}, passesFor says ${passesFor(kinds, base)}`);
	if (base ** P < kinds || (P > 1 && base ** (P - 1) >= kinds)) f.push(`passes: ${P} passes is not the least for ${kinds} kinds with ${base} drawers`);
	if (cfg.numbering === 'list' && cfg.setOrder.length === ALL_SETS.length && base === 9 && P !== 4) f.push(`passes: whole list with 9 drawers needs ${P}, README says 4`);
	if (deep && ip === BASE) {
		// The estimate the /sort page shows: its "Drawer full" count equals the real stops without faults.
		if (cfg.pRead === 0 && cfg.pPause === 0 && !cfg.force) {
			const e = estimate(out.plan, col.map((c) => c.id), cfg.capacity, cfg.hopper, 2);
			const real = out.stopsSort.reduce((x, y) => x + y, 0);
			if (e.fullStops !== real) f.push(`estimate: page's "drawer full" ${e.fullStops}, played ${real}`);
			if (e.passes !== P) f.push(`estimate: passes ${e.passes} vs ${P}`);
		}
		// Same collection, same plan and result.
		const again = simulate(col, cfg, ip);
		if (again.final.map((c) => c.uid).join() !== out.final.map((c) => c.uid).join() || again.plan.kinds.join() !== out.plan.kinds.join()) f.push('determinism: the same collection gave another plan or result');
		// Laid-aside and rejected cards do not disturb the rest: the collection without them, no faults, gives the same ids in the same order.
		const out2 = new Set(out.hand.map((c) => c.uid));
		const rest = col.filter((c) => !out2.has(c.uid));
		const clean = simulate(rest, { ...cfg, pRead: 0, pPause: 0, force: undefined }, ip);
		const restRanked = clean.final.map((c) => c.id).join();
		if (restRanked !== out.final.map((c) => c.id).join()) f.push('aside: the cards that stayed are not in the same order as a run without the laid-aside ones');
	}
	return f;
}
const kindOf = (s: string) => s.split(':')[0];

// ---------------------------------------------------------------------------- collections
let uidNext = 1;
function collection(r: () => number, cfgSets: string[]): { col: PCard[]; shape: string } {
	const u = r();
	const n = u < 0.3 ? int(r, 1, 20) : u < 0.6 ? int(r, 21, 300) : u < 0.85 ? int(r, 301, 1500) : int(r, 1501, 3000);
	const shape = pick(r, ['uniform', 'weighted', 'oneSet', 'same', 'distinct', 'dupes', 'dupes'] as const);
	const foilRate = pick(r, [0, 0.1, 0.3]);
	const foreignRate = pick(r, [0, 0, 0.02, 0.1]);
	const pool = r() < 0.85 ? cards : cards.filter((c) => cfgSets.includes(c.set)); // mostly the whole list: cards of other sets are rejects
	const ids: string[] = [];
	if (shape === 'same') {
		const id = pick(r, pool).id;
		for (let i = 0; i < n; i++) ids.push(id);
	} else if (shape === 'distinct') {
		const all = shuffle(r, pool.map((c) => c.id));
		ids.push(...all.slice(0, Math.min(n, all.length)));
	} else if (shape === 'oneSet') {
		const set = pick(r, ALL_SETS);
		const inSet = cards.filter((c) => c.set === set);
		for (let i = 0; i < n; i++) ids.push((r() < 0.85 ? pick(r, inSet) : pick(r, pool)).id);
	} else if (shape === 'dupes') {
		while (ids.length < n) {
			const id = pick(r, pool).id;
			const k = Math.min(n - ids.length, int(r, 1, 40));
			for (let i = 0; i < k; i++) ids.push(id);
		}
	} else if (shape === 'weighted') {
		const w = (c: Card) => (c.variant !== 'normal' ? 1 : c.rarity === 'Common' ? 12 : c.rarity === 'Uncommon' ? 8 : c.rarity === 'Rare' ? 3 : 1);
		const steps: number[] = [];
		let t = 0;
		for (const c of pool) steps.push((t += w(c)));
		for (let i = 0; i < n; i++) {
			const at = r() * t;
			ids.push(pool[steps.findIndex((s) => s > at)].id);
		}
	} else for (let i = 0; i < n; i++) ids.push(pick(r, pool).id);
	const col: PCard[] = ids.map((id) => ({ uid: uidNext++, id: r() < foreignRate ? `zzz-${int(r, 1, 999)}` : id, foil: r() < foilRate }));
	const o = r();
	if (o < 0.8) shuffle(r, col);
	else {
		const rank = intendedRank(cfgSets);
		col.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
		if (o < 0.9) col.reverse(); // the stack lies in order, first card on top: the reverse of what is wanted
	}
	return { col, shape };
}
function randomCfg(r: () => number, seed: number): Cfg {
	const u = r();
	const rejectDrawer = u < 0.55 ? 10 : u < 0.7 ? 0 : u < 0.8 ? 5 : u < 0.9 ? 1 : int(r, 1, 10);
	const s = r();
	const setOrder = s < 0.6 ? [...ALL_SETS] : s < 0.85 ? shuffle(r, [...ALL_SETS]) : shuffle(r, [...ALL_SETS]).slice(0, int(r, 1, 9));
	const small = r() < 0.3;
	return {
		rejectDrawer,
		reversing: r() < 0.5,
		numbering: r() < 0.5 ? 'list' : 'known',
		setOrder,
		capacity: small ? PHYSICAL.map(() => int(r, 1, 12)) : [...defaultSettings().capacity],
		hopper: 500,
		pRead: pick(r, [0.05, 0.05, 0.05, 0, 0.2]),
		pPause: pick(r, [0, 0.01]),
		seed
	};
}

// ---------------------------------------------------------------------------- shrinking
function stillFails(col: PCard[], cfg: Cfg, ip: Interp, kind: string): boolean {
	if (!col.length) return false;
	const out = simulate(col, cfg, ip);
	return check(col, cfg, ip, out, kind === 'estimate' || kind === 'aside' || kind === 'determinism').some((s) => kindOf(s) === kind);
}
function shrink(col: PCard[], cfg: Cfg, ip: Interp, kind: string, budgetMs: number): { col: PCard[]; cfg: Cfg } {
	const t0 = Date.now();
	let cur = col;
	let chunk = Math.max(1, cur.length >> 1);
	while (chunk >= 1 && Date.now() - t0 < budgetMs) {
		let changed = false;
		for (let i = 0; i < cur.length && Date.now() - t0 < budgetMs; ) {
			const tryCol = [...cur.slice(0, i), ...cur.slice(i + chunk)];
			if (stillFails(tryCol, cfg, ip, kind)) {
				cur = tryCol;
				changed = true;
			} else i += chunk;
		}
		if (!changed) chunk >>= 1;
	}
	// Simpler settings, where the failure survives.
	let c = cfg;
	const simpler: Partial<Cfg>[] = [{ pPause: 0 }, { pRead: 0 }, { setOrder: [...ALL_SETS] }, { rejectDrawer: 10 }, { capacity: [...defaultSettings().capacity] }, { numbering: 'list' }, { reversing: false }];
	for (const p of simpler) {
		const t = { ...c, ...p };
		if (JSON.stringify(t) !== JSON.stringify(c) && stillFails(cur, t, ip, kind)) c = t;
	}
	// Once more on the cards with the simpler settings.
	for (let i = 0; i < cur.length; ) {
		const tryCol = [...cur.slice(0, i), ...cur.slice(i + 1)];
		if (stillFails(tryCol, c, ip, kind)) cur = tryCol;
		else i++;
	}
	// Same-id cards with fewer distinct foils/uids do not matter; keep as is.
	return { col: cur, cfg: c };
}

// ---------------------------------------------------------------------------- simple modes
function oracle(card: Card | null, mode: Mode, s: Settings, foil: boolean): { drawer: number; why: string; truePrice?: number } {
	const R = s.rejectDrawer;
	const norm = (d: number, why: string) => (Number.isInteger(d) && d >= 1 && d <= 10 && d !== R ? { drawer: d, why } : { drawer: R, why: 'reject: ' + why });
	if (!card) return { drawer: R, why: 'reject: unread' };
	if (mode === 'domain') {
		const key = card.domains.length === 0 ? 'none' : card.domains.length > 1 ? 'multi' : card.domains[0];
		const row = s.domain.find((r) => r.key === key);
		return row ? norm(row.drawer, key) : { drawer: R, why: 'reject: no row' };
	}
	if (mode === 'rarity') {
		const row = s.rarity.find((r) => r.key === card.rarity);
		return row ? norm(row.drawer, card.rarity) : { drawer: R, why: 'reject: no row' };
	}
	if (mode === 'value') {
		const eur = prices.eur[card.id];
		const fp = prices.foil?.[card.id];
		const truePrice = foil && fp !== undefined ? fp : eur;
		if (eur === undefined) return s.value.noPrice === 0 ? { drawer: R, why: 'reject: no price' } : norm(s.value.noPrice, 'no price');
		const rowOf = (v: number) => s.value.rows.findIndex((r) => v < r.below);
		const i = rowOf(eur);
		if (i < 0) return { drawer: R, why: 'reject: no row' };
		if (fp !== undefined && rowOf(fp) !== i) return s.value.foilUnsure === 0 ? { drawer: R, why: 'reject: foil unsure' } : norm(s.value.foilUnsure, 'foil unsure');
		return { ...norm(s.value.rows[i].drawer, 'value row'), truePrice };
	}
	if (card.variant !== 'normal' && !s.setnum.variantsFollow) return { drawer: R, why: 'reject: variant' };
	const row = s.setnum.rows.find((r) => r.set === card.set && card.num >= r.from && card.num <= r.to);
	return row ? norm(row.drawer, 'range') : { drawer: R, why: 'reject: outside ranges' };
}
function randomSettings(r: () => number, mode: Mode): Settings {
	const s = defaultSettings();
	if (r() < 0.4) {
		if (mode === 'setnum') s.setnum.rows = passBySet(shuffle(r, [...ALL_SETS]), s);
		return s;
	}
	s.rejectDrawer = int(r, 0, 10);
	if (r() < 0.3) s.capacity = s.capacity.map(() => int(r, 1, 12));
	const d = () => int(r, 0, 10);
	for (const row of s.domain) row.drawer = d();
	for (const row of s.rarity) row.drawer = d();
	const lines = shuffle(r, [0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 20, 50, 100]).slice(0, int(r, 0, 8)).sort((a, b) => a - b);
	s.value.rows = [...lines.map((below) => ({ below, drawer: d() })), { below: Infinity, drawer: d() }];
	s.value.foilUnsure = d();
	s.value.noPrice = d();
	const k = r();
	if (k < 0.33) s.setnum.rows = passBySet(shuffle(r, [...ALL_SETS]).slice(0, int(r, 1, 10)), s);
	else if (k < 0.66) {
		const set = pick(r, ALL_SETS);
		const from = int(r, 0, 60);
		s.setnum.rows = passByNumber(set, from, from + int(r, -5, 400), s);
	} else s.setnum.rows = Array.from({ length: int(r, 1, 12) }, () => ({ set: pick(r, ALL_SETS), from: int(r, 0, 200), to: int(r, 0, 400), drawer: d() }));
	s.setnum.variantsFollow = r() < 0.5;
	return s;
}
function simpleRun(col: PCard[], mode: Mode, s: Settings, pRead: number, pPause: number, seed: number): string[] {
	const f: string[] = [];
	const inv = emptyInventory();
	const counts = new Array(11).fill(0);
	let stops = 0;
	const queue = [...col];
	const tries = new Map<number, number>();
	for (let i = 0; i < queue.length; i++) {
		const card = queue[i];
		const a = tries.get(card.uid) ?? 0;
		tries.set(card.uid, a + 1);
		if (a >= 6) {
			f.push(`loop: ${card.id} (mode ${mode}, reject drawer ${s.rejectDrawer}) stops the machine every time; the page says each time "put it back on the stack"`);
			continue;
		}
		if (chance(seed, card.uid, 9, a, 1) < pPause) {
			queue.push(card);
			continue;
		}
		const c = known(card.id) && chance(seed, card.uid, 9, a, 2) >= pRead ? cardById(card.id)! : null;
		const plan: Plan = planCard(c, mode, s, prices);
		const want = oracle(c, mode, s, card.foil);
		if (!Number.isInteger(plan.drawer) || plan.drawer < 0 || plan.drawer > 10) f.push(`machine: drawer ${plan.drawer} is no drawer`);
		if (plan.kind === 'sorted' && (plan.drawer === s.rejectDrawer || plan.drawer < 1)) f.push(`reject: a sorted card was sent to the reject drawer ${plan.drawer}`);
		if (plan.kind === 'reject' && plan.drawer !== s.rejectDrawer) f.push(`reject: a rejected card was sent to ${plan.drawer}, not the reject drawer`);
		if (!c && plan.kind !== 'reject') f.push('reject: an unread card was sorted');
		if (plan.drawer !== want.drawer || (plan.kind === 'reject') !== want.why.startsWith('reject')) f.push(`rule: ${card.id} (${mode}) went to ${plan.drawer} (${plan.reason}); the table says ${want.drawer} (${want.why})`);
		if (mode === 'value' && plan.kind === 'sorted' && want.why === 'value row' && want.truePrice !== undefined) {
			const okRow = s.value.rows.some((r, j) => r.drawer === plan.drawer && want.truePrice! < r.below && (j === 0 || want.truePrice! >= s.value.rows[j - 1].below));
			if (!okRow) f.push(`rule: ${card.id}${card.foil ? ' (foil)' : ''} worth ${want.truePrice} lies in drawer ${plan.drawer}, whose line does not hold that value`);
		}
		const d = plan.drawer;
		if (!(d >= 1 && d <= 10)) {
			// The machine stops. The card lies right and cannot be sorted: "take it out and LAY IT ASIDE" (session.ts), in every mode.
			continue;
		}
		if (isFull(inv, s.capacity, d)) {
			stops++;
			emptyDrawer(inv, d);
			counts[d] = 0;
		}
		addRow(inv, { time: 0, code: '', id: card.id, name: '', drawer: d, kind: plan.kind, price: null, ms: 0, check: '' });
		counts[d]++;
		if ((s.capacity[d - 1] > 0 && counts[d] > s.capacity[d - 1]) || counts[d] > PHYSICAL[d - 1]) f.push(`overflow: drawer ${d} holds ${counts[d]} (limit ${s.capacity[d - 1]}, physical ${PHYSICAL[d - 1]})`);
	}
	return f;
}

// ---------------------------------------------------------------------------- main
interface Fail {
	kind: string;
	interp: string;
	example: string;
	col: PCard[];
	cfg: Cfg;
	mode?: Mode;
	settings?: Settings;
}

export async function main({ full, simple, out }: { full: number; simple: number; out: string }) {
	const t0 = Date.now();
	const log: string[] = [];
	const say = (s: string) => {
		log.push(s);
		console.log(s);
	};
	const fails = new Map<string, { count: number; runs: number; first: Fail[] }>();
	const runsPer = new Map<string, number>();
	const note = (key: string, fl: Fail) => {
		const e = fails.get(key) ?? { count: 0, runs: 0, first: [] };
		e.count++;
		if (e.first.length < 4) e.first.push(fl);
		else {
			const worst = e.first.reduce((m, x, i) => (x.col.length > e.first[m].col.length ? i : m), 0);
			if (fl.col.length < e.first[worst].col.length) e.first[worst] = fl;
		}
		fails.set(key, e);
	};
	const stats = { collections: 0, cards: 0, sims: 0, rejectGoodRuns: 0, rejectGood: 0, asideCount: 0, handTotal: 0, bigStacks: 0, shapes: {} as Record<string, number>, passes: {} as Record<string, number> };

	// --- 1. random full-order collections
	const r = mulberry(20261224);
	for (let n = 0; n < full; n++) {
		const cfg = randomCfg(r, n + 1);
		if (process.env.ONLYSIMPLE) break;
		const { col, shape } = collection(r, cfg.setOrder);
		stats.collections++;
		stats.cards += col.length;
		stats.shapes[shape] = (stats.shapes[shape] ?? 0) + 1;
		if (col.length > cfg.hopper) stats.bigStacks++;
		let baseKinds = new Set<string>();
		let matters = new Set<string>();
		for (const alt of ALTS) {
			runsPer.set(alt.name, (runsPer.get(alt.name) ?? 0) + 1);
			if (alt.name !== 'baseline' && !matters.has(alt.name)) continue; // plays exactly as the baseline: same result
			const o = simulate(col, cfg, alt.i);
			if (alt.name === 'baseline') matters = o.matters;
			stats.sims++;
			if (alt.name === 'baseline') {
				stats.passes[o.plan.passes] = (stats.passes[o.plan.passes] ?? 0) + 1;
				if (o.rejectGood) stats.rejectGoodRuns++;
				stats.rejectGood += o.rejectGood;
				stats.asideCount += o.asideCount;
				stats.handTotal += o.hand.filter((c) => intendedRank(cfg.setOrder).has(c.id)).length;
			}
			const fl = check(col, cfg, alt.i, o, alt.name === 'baseline' && (col.length <= 300 || n % 20 === 0));
			if (alt.name === 'baseline') baseKinds = new Set(fl.map(kindOf));
			// An owner reading is charged only with failures the baseline does not have on the same collection.
			for (const k of new Set(fl.map(kindOf))) if (alt.name === 'baseline' || !baseKinds.has(k)) note(`${k}|${alt.name}`, { kind: k, interp: alt.name, example: fl.find((s) => kindOf(s) === k)!, col, cfg });
		}
		if (n % 200 === 0) {
			// The plan does not depend on the order of the card list or of the stack.
			const shuffled = shuffle(r, [...cards]);
			if (goalOrder(shuffled, cfg.setOrder).map((c) => c.id).join() !== goal(cfg.setOrder).map((c) => c.id).join()) note('determinism|plan', { kind: 'determinism', interp: 'plan', example: 'determinism: goalOrder depends on the order of the card list', col: [], cfg });
			if (cfg.numbering === 'known') {
				const a = kindsFor(col, cfg).join();
				const b = kindsFor(shuffle(r, [...col]), cfg).join();
				if (a !== b) note('determinism|plan', { kind: 'determinism', interp: 'plan', example: 'determinism: known numbering depends on stack order', col, cfg });
			}
		}
		if (n % 2000 === 0) console.log(`random ${n}/${full} ${((Date.now() - t0) / 1000).toFixed(0)} s`);
	}
	say(`random full order: ${stats.collections} collections, ${stats.cards} cards, ${stats.sims} simulated runs (${ALTS.length} owner readings each), ${((Date.now() - t0) / 1000).toFixed(0)} s`);
	say(`  shapes ${JSON.stringify(stats.shapes)}; passes ${JSON.stringify(stats.passes)}; stacks above the 500-card hopper: ${stats.bigStacks}`);
	say(`  baseline: runs where good cards ended in the reject drawer: ${stats.rejectGoodRuns}; such cards ${stats.rejectGood}; cards the page counts as "laid aside" ${stats.asideCount}; good cards to sort in by hand in all ${stats.handTotal}`);

	// --- 2. exhaustive small stacks (every sequence, so every multiset in every order)
	const t1 = Date.now();
	const g = goal(ALL_SETS).map((c) => c.id);
	const alphabets = [
		[0, 10, 90, 730],
		[5, 6, 14, 86],
		[0, 1, 2, 3]
	].map((ps) => ps.map((p) => g[p]));
	let exh = 0;
	const exCfgs: Cfg[] = [];
	for (const reversing of [false, true])
		for (const cap of [1, 0])
			for (const rejectDrawer of [10, 5])
				exCfgs.push({ rejectDrawer, reversing, numbering: 'list', setOrder: [...ALL_SETS], capacity: cap ? PHYSICAL.map(() => cap) : [...defaultSettings().capacity], hopper: 500, pRead: 0, pPause: 0, seed: 7 });
	const seqs = (len: number, k: number): number[][] => (len === 0 ? [[]] : seqs(len - 1, k).flatMap((s) => Array.from({ length: k }, (_, i) => [...s, i])));
	for (const alpha of process.env.NOEXH ? [] : alphabets)
		for (let len = 1; len <= 6; len++)
			for (const sq of seqs(len, alpha.length)) {
				const col = sq.map((i, j) => ({ uid: j + 1, id: alpha[i], foil: false }));
				for (const cfg of exCfgs) {
					for (const alt of ALTS) {
						if (alt.name === 'hopper:topFirst') continue; // cannot matter below 500 cards
						const o = simulate(col, cfg, alt.i);
						exh++;
						const fl = check(col, cfg, alt.i, o, false);
						for (const k of new Set(fl.map(kindOf))) note(`${k}|${alt.name}`, { kind: k, interp: alt.name, example: fl.find((s) => kindOf(s) === k)!, col, cfg });
					}
					// One forced reject (reader fails once) anywhere, any pass: up to 4 cards.
					if (len <= 4)
						for (let pos = 1; pos <= len; pos++)
							for (let pass = 1; pass <= 4; pass++)
								for (const alt of ALTS.filter((a) => ['baseline', 'rejects:top', 'rejects:inplace'].includes(a.name))) {
									const c2 = { ...cfg, force: { uid: pos, pass } };
									const o = simulate(col, c2, alt.i);
									exh++;
									const fl = check(col, c2, alt.i, o, alt.name === 'baseline');
									for (const k of new Set(fl.map(kindOf))) note(`${k}|${alt.name}`, { kind: k, interp: alt.name, example: fl.find((s) => kindOf(s) === k)!, col, cfg: c2 });
								}
				}
			}
	say(`exhaustive full order: every stack of 1 to 6 cards over 3 four-kind alphabets (places 0,10,90,730 / 5,6,14,86 / 0..3), 8 settings, plus one forced reject at every position and pass up to 4 cards: ${exh} runs, ${((Date.now() - t1) / 1000).toFixed(0)} s`);

	// --- 3. simple modes, random collections and tables
	const t2 = Date.now();
	const r2 = mulberry(4242);
	let simpleRuns = 0;
	for (const mode of ['domain', 'rarity', 'value', 'setnum'] as Mode[])
		for (let n = 0; n < simple; n++) {
			const s = randomSettings(r2, mode);
			const { col } = collection(r2, ALL_SETS);
			const fl = simpleRun(col, mode, s, pick(r2, [0, 0.05, 0.2]), pick(r2, [0, 0.01]), n);
			simpleRuns++;
			const cfg = { rejectDrawer: s.rejectDrawer, capacity: s.capacity } as Cfg;
			for (const k of new Set(fl.map(kindOf))) {
				note(`${k}|mode ${mode}`, { kind: k, interp: `mode ${mode}`, example: fl.find((x) => kindOf(x) === k)!, col, cfg, mode, settings: s });
			}
		}
	// Exhaustive rarity tables: every drawer 0..10 for each of the six rows, reject drawer 0, 3, 10.
	let tables = 0;
	const s = defaultSettings();
	const rarityCards = RARITIES.map((rar) => cards.find((c) => c.rarity === rar)!);
	for (const R of process.env.NOEXH ? [] : [0, 3, 10]) {
		s.rejectDrawer = R;
		for (let code = 0; code < 11 ** 6; code++) {
			let x = code;
			for (let i = 0; i < 6; i++) {
				s.rarity[i].drawer = x % 11;
				x = Math.floor(x / 11);
			}
			for (const c of rarityCards) {
				const p = planCard(c, 'rarity', s);
				const w = oracle(c, 'rarity', s, false);
				if (p.drawer !== w.drawer || (p.kind === 'reject') !== w.why.startsWith('reject')) note('rule|mode rarity exhaustive', { kind: 'rule', interp: 'mode rarity exhaustive', example: `rule: ${c.rarity} -> ${p.drawer}, want ${w.drawer}`, col: [], cfg: { rejectDrawer: R } as Cfg });
			}
			tables++;
		}
	}
	// Domain rows each 0, the reject drawer or a sort drawer.
	for (const R of [0, 5, 10]) {
		const s2 = defaultSettings();
		s2.rejectDrawer = R;
		const vals = [0, R || 10, 3];
		const domCards = [...DOMAINS.map((d) => cards.find((c) => c.domains.length === 1 && c.domains[0] === d)!), cards.find((c) => c.domains.length > 1)!, cards.find((c) => c.domains[0] === 'Colorless')!, cards.find((c) => c.domains.length === 0)!];
		for (let code = 0; code < 3 ** 9; code++) {
			let x = code;
			for (let i = 0; i < 9; i++) {
				s2.domain[i].drawer = vals[x % 3];
				x = Math.floor(x / 3);
			}
			for (const c of domCards) {
				const p = planCard(c, 'domain', s2);
				const w = oracle(c, 'domain', s2, false);
				if (p.drawer !== w.drawer) note('rule|mode domain exhaustive', { kind: 'rule', interp: 'mode domain exhaustive', example: `rule: ${c.id} -> ${p.drawer}, want ${w.drawer}`, col: [], cfg: { rejectDrawer: R } as Cfg });
			}
			tables++;
		}
	}
	say(`simple modes: ${simpleRuns} random collections with random tables (${simple} per mode), plus ${tables} exhaustive tables (rarity 11^6 x 3 reject drawers, domain 3^9 x 3), ${((Date.now() - t2) / 1000).toFixed(0)} s`);

	// --- 4. shrink and report
	say('');
	say('FAILURES (kind | owner reading or mode: runs failing)');
	const report: unknown[] = [];
	const keys = [...fails.keys()].sort();
	if (!keys.length) say('  none');
	for (const key of keys) {
		const e = fails.get(key)!;
		const runs = runsPer.get(key.split('|')[1]) ?? 0;
		say(`  ${key}: ${e.count} failing runs${runs ? ` (random and exhaustive together; ${runs} random collections)` : ''}`);
		const cands = e.first.filter((x) => x.col.length).sort((a, b) => a.col.length - b.col.length);
		let best: { col: PCard[]; cfg: Cfg; fl: Fail } | null = null;
		for (const fl of cands.slice(0, 2)) {
			let res: { col: PCard[]; cfg: Cfg };
			if (fl.mode) {
				// Simple mode: shrink the collection only.
				let cur = fl.col;
				const bad = (t: PCard[]) => t.length > 0 && simpleRun(t, fl.mode!, fl.settings!, 0, 0, 1).some((x) => kindOf(x) === fl.kind);
				for (let go = true; go; ) {
					go = false;
					for (const half of [cur.slice(0, cur.length >> 1), cur.slice(cur.length >> 1)])
						if (cur.length > 1 && bad(half)) {
							cur = half;
							go = true;
							break;
						}
				}
				if (cur.length <= 400)
					for (let i = 0; i < cur.length; ) {
						const t = [...cur.slice(0, i), ...cur.slice(i + 1)];
						if (bad(t)) cur = t;
						else i++;
					}
				res = { col: cur, cfg: fl.cfg };
			} else res = shrink(fl.col, fl.cfg, ALTS.find((a) => a.name === fl.interp)?.i ?? BASE, fl.kind, 40000);
			if (!best || res.col.length < best.col.length) best = { ...res, fl };
		}
		if (!best) {
			say(`    example: ${e.first[0]?.example}`);
			report.push({ key, count: e.count, example: e.first[0]?.example });
			continue;
		}
		const ip = ALTS.find((a) => a.name === best!.fl.interp);
		let trace: string[] = [];
		let ex = best.fl.example;
		if (!best.fl.mode) {
			const o = simulate(best.col, best.cfg, ip?.i ?? BASE, true);
			trace = o.trace ?? [];
			ex = check(best.col, best.cfg, ip?.i ?? BASE, o, true).find((x) => kindOf(x) === best!.fl.kind) ?? ex;
		} else ex = simpleRun(best.col, best.fl.mode, best.fl.settings!, 0, 0, 1).find((x) => kindOf(x) === best!.fl.kind) ?? ex;
		const c = best.cfg;
		say(`    smallest: ${best.col.length} card(s) ${best.col.map((x) => x.id + (x.foil ? '*' : '')).join(' ')}`);
		if (!best.fl.mode) say(`    settings: reject drawer ${c.rejectDrawer}, ${c.reversing ? 'piles turned over' : 'not turned'}, numbering ${c.numbering}, sets ${c.setOrder.join(' ')}, capacity ${c.capacity.join('/')}, pRead ${c.pRead}, pPause ${c.pPause}${c.force ? `, card #${c.force.uid} unread in pass ${c.force.pass}` : ''}`);
		say(`    ${ex}`);
		if (ip && ip.name !== 'baseline') say(`    reading: ${ip.meaning}`);
		for (const t of trace.slice(0, 24)) say(`    | ${t}`);
		report.push({ key, count: e.count, runs, example: ex, reading: ip?.meaning, smallest: best.col, cfg: best.cfg, mode: best.fl.mode, settings: best.fl.settings, trace });
	}
	say('');
	say(`readings tried: ${ALTS.map((a) => `${a.name} = ${a.meaning}`).join('\n  ')}`);
	say(`total ${((Date.now() - t0) / 1000).toFixed(0)} s`);
	writeFileSync(join(out, 'results.txt'), log.join('\n') + '\n');
	writeFileSync(join(out, 'failing.json'), JSON.stringify(report, (k, v) => (v === Infinity ? 'Infinity' : v), 1));
}
