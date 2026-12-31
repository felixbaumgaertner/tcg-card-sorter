// Review round 5 (2026-12-24, app/REVIEW.txt "ROUND 5"): attacks on the new bookkeeping
// ("book only the card the board names", "close at the next card ready", red list).
// Each `it.fails` states what SHOULD hold and fails today. The board's lines are typed with the
// firmware's wording (sort_logic.cpp: `count:` keeps the figures of the LAST run until the next
// one really starts; `card undone`; PAUSED texts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardById } from '../cards';
import type { MachineLink } from '../link/link';
import { drawerInPass, gathering, places, planPasses } from '../sort/passes';
import { defaultSettings, planCard } from '../sort/planner';
import { defaultRun, SortRun, type Look } from './session';

const epic = cardById('rad-154')!; // Epic: drawer 4 by rarity
const seen = (): Look => ({ code: epic.id, card: epic, faults: [], ms: 50 });
const plan = (card: Parameters<typeof planCard>[0]) => planCard(card, 'rarity', defaultSettings());

class Wire implements MachineLink {
	readonly name = 'wire';
	onLine: ((line: string) => void) | null = null;
	onClose: ((why: string) => void) | null = null;
	sent: string[] = [];
	async open() {}
	async close() {}
	async reconnect() {}
	async send(line: string) {
		// The board's answer to the page's first line (firmware: console.cpp 'hello'); not kept in `sent`.
		if (line.startsWith('hello ')) return void queueMicrotask(() => this.onLine?.('proto 1'));
		this.sent.push(line);
	}
	says(line: string) {
		this.onLine?.(line);
	}
	cut() {
		this.onClose?.('Bluetooth connection lost');
	}
}

describe('review round 5: the page\'s lists against what the machine did', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const fresh = () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan }, { ...defaultRun });
		return { wire, sorter };
	};
	/** Cards the page shows somewhere: in a drawer list or in the red "look by hand" list. */
	const listed = (s: SortRun) => s.summary().perDrawer.reduce((a, b) => a + b, 0) + s.doubts.length;

	// A1. Run 1 has ended (37 cards, the last one card 52 in drawer 3; all booked then). "Start
	// again": `sort ask` goes out as the link drops and never arrives, so the board still holds
	// run 1's figures. After "Connect again" the page asks `count`, finds no entry for card 52 in
	// its (new, empty) list and books it as "dropped by itself while the connection was down":
	// card 52 is in the inventory twice, drawer 3 holds one card less than the page says.
	it('A1: the count line of the run before books nothing into the new run', async () => {
		const { wire, sorter } = fresh();
		await sorter.hello(); // (as the page does right after connecting)
		await go(1);
		await sorter.start(); // `status`, `sort ask`: not delivered
		wire.cut();
		sorter.reconnected();
		wire.says('paired');
		await go(10);
		expect(wire.sent.slice(-2)).toEqual(['count', 'status']);
		wire.says('count: 37 done, last card 52 slot 3, slots 5 5 20 1 1 1 1 1 1 1');
		wire.says('sorter: IDLE');
		await go(10);
		expect(sorter.summary().perDrawer[3]).toBe(0);
	});

	// A2. Every line arrives twice (two listeners on one characteristic; `card done` is guarded
	// against that, M5). The second "is NOT counted any more" PAUSED line finds `undoBooked`
	// already used up and takes the count of the newest OTHER card back: card 1 lies in drawer 4
	// and is struck from its list as "slid back".
	it('A2: a pause line that comes twice takes only one count back', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.says('card done 1 slot 4 | 1900 ms | 1 so far');
		wire.says('card ready 2');
		await go(10);
		wire.says('CHECK drawer 4 and its neighbours 3 and 5: card 2 left the platform after 410 ms, usual is 150 to 260 ms');
		wire.says('card done 2 slot 4 | 1900 ms | 2 so far');
		wire.says('PAUSED at card 2 (2 sorted, 0 rejected so far): The card left at an unusual time (line above).');
		await go(10);
		await sorter.resume();
		const back = 'PAUSED at card 3 (1 sorted, 0 rejected so far): The card counted before the pause is back on the platform: it is NOT counted any more. Take it off, put it back on the stack, then \'resume\'.';
		for (const line of ['card undone 2 slot 4 | 1 so far', 'card undone 2 slot 4 | 1 so far', back, back]) wire.says(line);
		await go(10);
		expect(sorter.summary().perDrawer[4]).toBe(1); // card 1 is still there
	});

	// B1. `card done 1` is lost on the way (no link loss). At `card ready 2` the entry is closed
	// and `count` is asked; that answer is lost too (or names card 2 already because card 2 was
	// quick). Card 1 lies in drawer 4 and is in no list: not in the drawer, not in the red list;
	// only the sentence "counts differ" tells of it, without a name.
	it('B1: a card sent and never confirmed stays visible (drawer or red list)', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		expect(wire.sent.at(-1)).toBe('to 4 1');
		wire.says('card ready 2'); // `card done 1` never came
		await go(10);
		expect(wire.sent).toContain('count');
		wire.says('card done 2 slot 4 | 1900 ms | 2 so far');
		await go(10);
		expect(listed(sorter)).toBe(2);
	});

	// B2. A card is dropping when the link goes. The board (ble_guard 0, or USB: no `paired`
	// line follows) counts it. The owner presses "Forget this run" instead of Resume: `count` was
	// never asked, the entry is thrown away with the run, and the board's later word is ignored
	// because the run is no longer "mine". The card lies in drawer 4, in no list.
	it('B2: forgetting a run does not forget the card that was on its way', async () => {
		const { wire, sorter } = fresh();
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		expect(wire.sent.at(-1)).toBe('to 4 1');
		wire.cut();
		sorter.reconnected();
		await sorter.drop();
		wire.says('count: 1 done, last card 1 slot 4, slots 0 0 0 1 0 0 0 0 0 0');
		await go(10);
		expect(listed(sorter)).toBe(1);
		await sorter.start(); // and a new run must not wipe it either
		expect(listed(sorter) + sorter.entries.length).toBeGreaterThan(0);
	});
});

// Multi-pass order. A booking error cannot move a card into a wrong drawer of a later pass: the
// drawer of a pass comes from the card's code alone (drawerInPass), never from the lists. What
// does break the ORDER is every pause that says "take it out, put it back on the stack" in
// pass 2 or later: the feeder takes from the bottom, the card goes on top, so it is fed last and
// lands on top of its pile instead of in its place. The page says nothing about that.
describe('review round 5: full order', () => {
	// Fixed by forbidding it: from pass 2 on the page says the card must NOT go back on the stack
	// but is laid aside and sorted in by hand at the end. (What the reviewer's test showed: put
	// back on top, the order breaks; that is kept below as the reason.)
	const kinds = Array.from({ length: 27 }, (_, i) => `k${String(i).padStart(2, '0')}`);
	const sortAll = (pass2: (stack: string[]) => string[]) => {
		const p = planPasses(kinds, [1, 2, 3]);
		const place = places(p);
		let stack = [...kinds].reverse(); // any start order
		for (let pass = 1; pass <= p.passes; pass++) {
			if (pass === 2) stack = pass2(stack);
			const piles = new Map<number, string[]>(p.drawers.map((d) => [d, []]));
			for (const id of stack) piles.get(drawerInPass(p, place, id, pass))!.push(id);
			stack = gathering(p, pass).order.flatMap((d) => piles.get(d)!);
		}
		return stack;
	};
	it('C1: a card laid aside in pass 2 leaves all others in their places', () => {
		let aside = '';
		const end = sortAll((stack) => ((aside = stack[0]), stack.slice(1)));
		expect(end).toEqual(kinds.filter((k) => k !== aside));
	});
	it('C1: the reason: put back on top of the stack in pass 2, the order breaks', () => {
		expect(sortAll((stack) => [...stack.slice(1), stack[0]])).not.toEqual(kinds);
	});
	it('C1: in pass 2 the page forbids "back on the stack", in pass 1 it does not', async () => {
		vi.useFakeTimers();
		for (const [pass, said] of [[1, false], [2, true]] as const) {
			const wire = new Wire();
			const sorter = new SortRun(wire, { look: async () => seen(), plan }, { ...defaultRun, orderPass: pass });
			await sorter.start();
			wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): The card lies crooked or short: only the LEFT corner sensor sees it. Take it off, put it back on the stack, then 'resume'.");
			await vi.advanceTimersByTimeAsync(10);
			expect(/do NOT put the card back on the stack/.test(sorter.message)).toBe(said);
			expect(sorter.aside).toBe(said ? 1 : 0);
		}
		vi.useRealTimers();
	});
});
