// App review 1 of 2026-12-29 (model/audit2/APPREVIEW1.txt): each test states the safe behaviour,
// with the board's lines typed from firmware/src into the real SortRun.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardById } from '../cards';
import type { MachineLink } from '../link/link';
import { MockMachine, noFaults } from '../link/mock';
import { defaultSettings, planCard } from '../sort/planner';
import { numberingLock, numberingMark, orderBegun } from './orderrun';
import { LOST_PAUSE } from './pauses';
import { defaultRun, SortRun, type Look, type RunSettings } from './session';

const epic = cardById('rad-154')!; // drawer 4 by rarity
const plan = (card: Parameters<typeof planCard>[0]) => planCard(card, 'rarity', defaultSettings());
const fast: RunSettings = { ...defaultRun, budgetMs: 1200, hardMs: 1700, watchdogMs: 4000, pauseWaitMs: 8000, quietMs: 5000 };
const START = "Sorting until stopped; each card waits for 'to <slot>'. | run 4711";

class Wire implements MachineLink {
	readonly name = 'wire';
	onLine: ((line: string) => void) | null = null;
	onClose: ((why: string) => void) | null = null;
	sent: string[] = [];
	hellos = 0;
	async open() {}
	async close() {}
	async reconnect() {}
	async send(line: string) {
		if (line.startsWith('hello ')) {
			this.hellos++;
			return void queueMicrotask(() => this.onLine?.('proto 1'));
		}
		this.sent.push(line);
	}
	says(line: string) {
		this.onLine?.(line);
	}
	count(line: string) {
		return this.sent.filter((l) => l === line).length;
	}
}

describe('app review 1', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const bench = (settings: Partial<RunSettings> = {}) => {
		const wire = new Wire();
		const look = async (): Promise<Look> => ({ code: epic.id, card: epic, faults: [], ms: 5 });
		const run = new SortRun(wire, { look, plan }, { ...fast, ...settings });
		return { wire, run };
	};
	const started = async (settings: Partial<RunSettings> = {}) => {
		const b = bench(settings);
		await b.run.start();
		await vi.advanceTimersByTimeAsync(1);
		b.wire.says(START);
		// the answer to the `status` the page asks right before its start
		b.wire.says('sorter: IDLE, run 4710');
		return b;
	};

	// 2. firmware/README.md "For the phone": with long_chk 1 the card is announced as usual and the page
	// should send it to the reject drawer or stop.
	it('2: a card the board called long goes to the reject drawer, whatever was read; the next card is sorted as read', async () => {
		const { wire, run } = await started();
		wire.says('card long 1 | 5.3 mm longer over sensor 1 than usual (limit 4.0): two cards may have come as one');
		wire.says('card ready 1');
		await go(50);
		expect(wire.sent).toContain('to 10 1');
		expect(wire.sent).not.toContain('to 4 1');
		wire.says('card done 1 slot 10 | 400 ms | 1 so far | run 4711');
		wire.says('card ready 2');
		await go(50);
		expect(wire.sent).toContain('to 4 2');
		const e = run.entries.find((x) => x.card === 1)!;
		expect(e.kind).toBe('reject');
		expect(e.long).toBe(true);
		expect(e.reason).toMatch(/measured long/);
	});

	it('2: without a reject drawer a long card stops the machine and nothing is sent to a drawer', async () => {
		const { wire, run } = await started({ rejectDrawer: 0 });
		wire.says('card long 1 | 5.3 mm longer over sensor 1 than usual (limit 4.0): two cards may have come as one');
		wire.says('card ready 1');
		await go(50);
		expect(wire.sent.some((l) => /^to /.test(l))).toBe(false);
		expect(wire.sent).toContain('stop');
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/Take ALL cards off/);
	});

	// 5. The page was loaded anew between the look and the `to` leaving. The board paused with the card
	// lying flat; after Resume it asks for it again under the next number and says so.
	it('5: a card stored as "sent" that the board says never left the platform leaves the red list (no second count by hand)', async () => {
		const first = await started();
		first.wire.says('card ready 7');
		await go(50);
		const saved = JSON.parse(JSON.stringify(first.run.snapshot()));
		expect(saved.open.map((e: { card: number }) => e.card)).toEqual([7]);
		// the new page
		const { wire, run } = bench();
		run.restore(saved);
		expect(run.doubts.map((e) => e.card)).toEqual([7]);
		await run.afterConnect();
		wire.says('sorter: PAUSED, card number 7, 6 sorted, 0 rejected, 0 flagged, 1 pause, run 4711');
		await go(10);
		run.adopt();
		await run.resume();
		wire.says('count: run 4711, 6 done, last card 6 slot 4, slots 0 0 0 6 0 0 0 0 0 0');
		wire.says('card ready 8');
		wire.says('Resuming at card 8, which still lies on the platform.');
		await go(50);
		expect(run.doubts).toEqual([]);
		wire.says('card done 8 slot 4 | 400 ms | 7 so far | run 4711');
		await go(50);
		expect(run.entries.filter((e) => e.doneSlot !== null).map((e) => e.card)).toEqual([8]);
		expect(run.drift).toBe('');
	});

	it('5: it stays on the red list when the board does not say so, or when its count names no older card', async () => {
		for (const how of ['fed', 'no count'] as const) {
			const first = await started();
			first.wire.says('card ready 7');
			await go(50);
			const saved = JSON.parse(JSON.stringify(first.run.snapshot()));
			const { wire, run } = bench();
			run.restore(saved);
			await run.afterConnect();
			wire.says('sorter: PAUSED, card number 7, 6 sorted, 0 rejected, 0 flagged, 1 pause, run 4711');
			await go(10);
			run.adopt();
			await run.resume();
			if (how === 'fed') wire.says('count: run 4711, 6 done, last card 6 slot 4, slots 0 0 0 6 0 0 0 0 0 0');
			wire.says('card ready 8');
			wire.says(how === 'fed' ? 'Resuming at card 8.' : 'Resuming at card 8, which still lies on the platform.');
			await go(50);
			expect(run.doubts.map((e) => e.card), how).toEqual([7]);
		}
	});

	// 7. ble_logic.h: "(Bluetooth: N lines lost, the phone took them too slowly)". One of them was the PAUSED line.
	it('7: after "(Bluetooth: N lines lost" the page asks `status`; a paused board is shown as paused, the sent card is asked about', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		expect(run.state).toBe('moving');
		const before = wire.count('status');
		wire.says('(Bluetooth: 2 lines lost, the phone took them too slowly)');
		await go(10);
		expect(wire.count('status')).toBe(before + 1);
		wire.says('proto 1');
		wire.says('sorter: PAUSED, card number 1, 0 sorted, 0 rejected, 0 flagged, 1 pause, run 4711');
		await go(10);
		expect(run.state).toBe('paused');
		expect(run.message).toContain(LOST_PAUSE);
		// nobody knows where the sent card is: the two-button question, and the red list after "no card lay there"
		expect(run.ask).toBe('unknown');
		expect(wire.sent.at(-1)).toBe('count');
		await run.resume();
		expect(run.doubts.map((e) => e.card)).toEqual([1]);
	});

	it('7: a board that is silent while a card drops is asked for its status, again and again; a running board changes nothing', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		const before = wire.count('status');
		await go(5100);
		expect(wire.count('status')).toBe(before + 1);
		wire.says('sorter: LEAVE, card number 1, 0 sorted, 0 rejected, 0 flagged, 0 pauses, run 4711');
		await go(10);
		expect(run.state).toBe('moving');
		await go(5100);
		expect(wire.count('status')).toBe(before + 2);
		wire.says('sorter: PAUSED, card number 1, 0 sorted, 0 rejected, 0 flagged, 1 pause, run 4711');
		await go(10);
		expect(run.state).toBe('paused');
		// and no more questions while paused
		const now = wire.count('status');
		await go(20_000);
		expect(wire.count('status')).toBe(now);
	});

	it('7: the real PAUSED line arriving after all replaces the page\'s own words', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.says('(Bluetooth: 1 lines lost, the phone took them too slowly)');
		wire.says('sorter: PAUSED, card number 1, 0 sorted, 0 rejected, 0 flagged, 1 pause, run 4711');
		await go(10);
		wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): The card lies crooked or short: only the LEFT corner sensor sees it. Take it off, put it back on the stack, then 'resume'. | run 4711");
		await go(10);
		expect(run.message).toMatch(/crooked or short/);
		expect(run.ask).toBe('plain');
	});

	// 8. console.cpp linkBack(): the phone's own `resume` cancels the owed pause, the board feeds on.
	it('8: "Nothing is paused." for a Resume and a board that runs on: the page goes on with it, nothing is stopped', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.onClose?.('The connection was lost');
		run.reconnected();
		await run.afterConnect();
		await go(10);
		await run.resume();
		wire.says('count: run 4711, 1 done, last card 1 slot 4, slots 0 0 0 1 0 0 0 0 0 0');
		wire.says('Nothing is paused.');
		await go(10);
		expect(run.message).not.toMatch(/press Resume again/);
		wire.says('card ready 2');
		await go(50);
		expect(wire.sent).toContain('to 4 2');
		expect(wire.sent).not.toContain('stop');
		expect(run.message).toBe('');
		expect(run.entries.find((e) => e.card === 1)?.doneSlot).toBe(4);
	});

	it('8: the same, told by `status` before the next card: running again without a word', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.onClose?.('The connection was lost');
		run.reconnected();
		await run.afterConnect();
		wire.says('count: run 4711, 1 done, last card 1 slot 4, slots 0 0 0 1 0 0 0 0 0 0');
		wire.says('sorter: LEAVE, card number 1, 0 sorted, 0 rejected, 0 flagged, 0 pauses, run 4711');
		await go(10);
		await run.resume();
		wire.says('count: run 4711, 1 done, last card 1 slot 4, slots 0 0 0 1 0 0 0 0 0 0');
		wire.says('sorter: FEED, card number 2, 1 sorted, 0 rejected, 0 flagged, 0 pauses, run 4711');
		wire.says('Nothing is paused.');
		await go(10);
		wire.says('sorter: FEED, card number 2, 1 sorted, 0 rejected, 0 flagged, 0 pauses, run 4711');
		await go(10);
		expect(run.state).toBe('feeding');
		expect(run.message).toBe('');
		expect(wire.sent).not.toContain('stop');
	});

	// 9. `pause` and the next `card ready` cross.
	it('9: a `card ready` that crosses the page\'s `pause` is not answered and not stopped; "Paused on request." gives the drawers panel', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.says('card done 1 slot 4 | 400 ms | 1 so far | run 4711');
		await run.pause();
		wire.says('card ready 2');
		await go(50);
		expect(wire.sent).not.toContain('stop');
		expect(wire.sent.some((l) => /^to \d+ 2/.test(l))).toBe(false);
		expect(run.message).not.toMatch(/did not ask for it/);
		wire.says('pause: the card in work is finished first.');
		wire.says('PAUSED at card 2 (1 sorted, 0 rejected so far): Paused on request. | run 4711');
		wire.says("  The card lies flat and waits for its slot: 'resume' asks for it again.");
		await go(10);
		expect(run.state).toBe('paused');
		expect(run.requested).toBe(true);
		expect(run.pausing).toBe(false);
		await run.resume();
		expect(run.requested).toBe(false);
		wire.says('Resuming at card 3, which still lies on the platform.');
		wire.says('card ready 3');
		await go(50);
		expect(wire.sent).toContain('to 4 3');
	});

	it('9: the drawers panel does not hang on the message: a page message over "Paused on request." still counts as requested', async () => {
		const { wire, run } = await started();
		await run.pause();
		run.message = 'something the page said before';
		wire.says('PAUSED at card 1 (0 sorted, 0 rejected so far): Paused on request. | run 4711');
		await go(10);
		expect(run.requested).toBe(true);
		wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): The card lies crooked or short: only the LEFT corner sensor sees it. Take it off, put it back on the stack, then 'resume'. | run 4711");
		await go(10);
		expect(run.requested).toBe(false);
	});

	it('9: a full drawer named by the board gives its number without reading the message', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): Drawer 4 is full. Empty it and type 'emptied 4'. Take the card off the platform, back on the stack, then 'resume'. | run 4711");
		await go(10);
		run.message = '';
		expect(run.fullDrawer).toBe(4);
	});

	// 10. console.cpp: "'pair <code>' is for the phone, over Bluetooth. On USB nothing needs pairing."
	it('10: over the cable with a stored pair code the first questions are asked all the same (hello, status)', async () => {
		const { wire, run } = bench();
		await run.pair('123456');
		wire.says("'pair <code>' is for the phone, over Bluetooth. On USB nothing needs pairing.");
		await go(10);
		expect(wire.hellos).toBe(1);
		expect(wire.sent).toEqual(['pair 123456', 'status']);
		wire.says('sorter: PAUSED, card number 3, 2 sorted, 0 rejected, 0 flagged, 1 pause, run 9');
		await go(10);
		expect(run.boardPaused).toBe(true);
	});

	// 11. left_chk 1: CHECK is said, the run goes on.
	it('11: a CHECK line of an earlier card does not head a later pause', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.says('CHECK drawer 4 and its neighbours 3 and 5: card 1 left 120 ms before the gate was fully open.');
		wire.says('card done 1 slot 4 | 400 ms | 1 so far | run 4711');
		wire.says('card ready 2');
		await go(50);
		wire.says("PAUSED at card 2 (1 sorted, 0 rejected so far): The card lies crooked or short: only the LEFT corner sensor sees it. Take it off, put it back on the stack, then 'resume'. | run 4711");
		await go(10);
		expect(run.message).not.toMatch(/^CHECK/);
		expect(run.entries.find((e) => e.card === 1)?.check).toMatch(/^CHECK drawer 4/);
	});

	it('11: a CHECK line directly before its own pause (left_chk 2) still heads it', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.says('CHECK drawer 4 and its neighbours 3 and 5: card 1 left 120 ms before the gate was fully open.');
		wire.says('card done 1 slot 4 | 400 ms | 1 so far | run 4711');
		wire.says("PAUSED at card 1 (1 sorted, 0 rejected so far): The card left at an unusual time (line above). Platform and gate stay as they are: look into the pipe and the drawers, then 'resume'. | run 4711");
		await go(10);
		expect(run.message).toMatch(/^CHECK drawer 4/);
	});

	// 12. sort_logic.cpp case FEED: "The feeder stopped (its message is above)..." also for an empty stack.
	it('12: at "The feeder stopped" the owner can end the run as Finished; the board is told to forget it', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.says('card done 1 slot 4 | 400 ms | 1 so far | run 4711');
		wire.says('FAULT in step FEED after 2500 ms (card 2 of this run): No card reached sensor 1. The stack is empty, or the bottom card did not get under the gate.');
		wire.says("PAUSED at card 2 (1 sorted, 0 rejected so far): The feeder stopped (its message is above). Clear it, then 'resume'. | run 4711");
		await go(10);
		expect(run.state).toBe('paused');
		expect(run.feederStopped).toBe(true);
		expect(run.feederNoCard).toBe(true);
		await run.finish();
		expect(run.state).toBe('finished');
		expect(run.finishedLine).toMatch(/1 card counted/);
		expect(wire.sent.slice(-2)).toEqual(['count', 'drop']);
		expect(run.doubts).toEqual([]);
	});

	// console.cpp 'drop' while the card that just left is still watched.
	it('12: a `drop` the board refuses for a moment is sent again, so the board does not keep a paused run the page has ended', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.says('card done 1 slot 4 | 400 ms | 1 so far | run 4711');
		wire.says("PAUSED at card 2 (1 sorted, 0 rejected so far): The feeder stopped (its message is above). Clear it, then 'resume'. | run 4711");
		await go(10);
		await run.finish();
		expect(wire.count('drop')).toBe(1);
		wire.says("Card 1 left just before the stop and is still watched: 'drop' again in a second. Nothing changed.");
		await go(1300);
		expect(wire.count('drop')).toBe(2);
		expect(run.state).toBe('finished');
		// not for ever
		for (let i = 0; i < 6; i++) {
			wire.says("Card 1 left just before the stop and is still watched: 'drop' again in a second. Nothing changed.");
			await go(1300);
		}
		expect(wire.count('drop')).toBe(4);
	});

	it('12: "finished" is not offered at any other pause', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): The card lies crooked or short: only the LEFT corner sensor sees it. Take it off, put it back on the stack, then 'resume'. | run 4711");
		await go(10);
		expect(run.feederStopped).toBe(false);
		await run.finish();
		expect(run.state).toBe('paused');
	});

	// 1. The numbering of a full order.
	it('1: the numbering is locked under a running or paused pass and once cards of the order went through a pass', () => {
		expect(numberingLock({ setnum: true, running: true, begun: false })).not.toBe('');
		expect(numberingLock({ setnum: true, running: false, begun: true })).not.toBe('');
		expect(numberingLock({ setnum: true, running: false, begun: false })).toBe('');
		expect(numberingLock({ setnum: false, running: true, begun: true })).toBe('');
		expect(orderBegun({ at: 5, passes: { 1: [[], ['a']] } }, 5)).toBe(true);
		expect(orderBegun({ at: 5, passes: { 1: [[], []] } }, 5)).toBe(false);
		expect(orderBegun({ at: 5, passes: { 1: [['a']] } }, 6)).toBe(false);
		expect(orderBegun(null, 5)).toBe(false);
	});

	it('1: another numbering has another mark (order and members both count)', () => {
		const a = numberingMark(['ogn-001', 'ogn-002', 'ogn-003']);
		expect(numberingMark(['ogn-001', 'ogn-002', 'ogn-003'])).toBe(a);
		expect(numberingMark(['ogn-001', 'ogn-003', 'ogn-002'])).not.toBe(a);
		expect(numberingMark(['ogn-001', 'ogn-002'])).not.toBe(a);
		expect(numberingMark(['ogn-001', 'ogn-00', '2ogn-003'])).not.toBe(a);
		expect(numberingMark(null)).toBe('');
	});

	// Storm level 3, seed 335: the count of the only card was taken back, its lines were lost, and the owner forgets the run.
	it('"Forget this run": the board\'s last count is set against the lists once it says the run is forgotten; a restarted board (0 and 0, no such line) changes nothing', async () => {
		for (const held of [true, false]) {
			const { wire, run } = await started();
			wire.says('card ready 1');
			await go(50);
			wire.says('card done 1 slot 4 | 400 ms | 1 so far | run 4711');
			wire.says('PAUSED at card 2: Stopped.');
			await go(700);
			expect(run.state).toBe('paused');
			await run.drop();
			expect(wire.sent.slice(-2)).toEqual(['count', 'drop']);
			wire.says('count: run 4711, 0 done, last card 0 slot 0, slots 0 0 0 0 0 0 0 0 0 0');
			wire.says(held ? "The paused run is forgotten. The servos stand where they are: 'home' levels them (gate first)." : 'Nothing is paused.');
			await go(10);
			expect(run.doubts.map((e) => e.card)).toEqual(held ? [1] : []);
			expect(run.entries.filter((e) => e.doneSlot !== null).map((e) => e.card)).toEqual(held ? [] : [1]);
		}
	});

	// Storm seed 5029: `card undone`, its pause and the "Resuming" after it all lost while the link stays up.
	it('the board counts one card fewer than the page: the page asks `count`, and the card of the short drawer whose next number never came goes to the red list', async () => {
		const { wire, run } = await started();
		for (const n of [1, 2]) {
			wire.says(`card ready ${n}`);
			await go(50);
			wire.says(`card done ${n} slot 4 | 400 ms | ${n} so far | run 4711`);
		}
		// lost: card undone 2, PAUSED at card 3 "... is back on the platform ...", Resuming at card 4.
		wire.says('card ready 4');
		await go(50);
		expect(wire.sent).toContain('to 4 4');
		const asked = wire.sent.filter((l) => l === 'count').length;
		wire.says('card done 4 slot 4 | 400 ms | 2 so far | run 4711');
		await go(10);
		expect(wire.sent.filter((l) => l === 'count').length).toBe(asked + 1);
		wire.says('count: run 4711, 2 done, last card 4 slot 4, slots 0 0 0 2 0 0 0 0 0 0');
		await go(10);
		expect(run.doubts.map((e) => e.card)).toEqual([2]);
		expect(run.doubts[0].sent).toBe(4);
		expect(run.doubts[0].reason).toMatch(/one card fewer in drawer 4/);
		expect(run.entries.filter((e) => e.doneSlot !== null).map((e) => e.card)).toEqual([1, 4]);
		expect(run.drift).toBe('');
		// an older answer (another total) changes nothing
		wire.says('count: run 4711, 1 done, last card 1 slot 4, slots 0 0 0 1 0 0 0 0 0 0');
		await go(10);
		expect(run.entries.filter((e) => e.doneSlot !== null).map((e) => e.card)).toEqual([1, 4]);
	});
});

// After the firmware's report of 11:17 (fall-back watch, mouth pause): the texts are today's firmware/src.
describe('app review 1: mouth refusal, a count taken back, a card found next door', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const MOUTH = "A card is still read at the tilted platform: in a slot mouth, under the gate bar or in the pipe (look in from above). Take it out, back on the stack, then 'resume'. Nothing moved.";
	const started = async () => {
		const wire = new Wire();
		const look = async (): Promise<Look> => ({ code: epic.id, card: epic, faults: [], ms: 5 });
		const run = new SortRun(wire, { look, plan }, fast);
		await run.start();
		await go(1);
		wire.says(START);
		wire.says('sorter: IDLE, run 4710');
		return { wire, run };
	};

	// 6. sort_logic.h mouthRefusal()
	it('6: Resume with the card still in the slot mouth: the pause stands as before, at once, with its two buttons and nothing on the red list', async () => {
		for (const counted of [false, true]) {
			const { wire, run } = await started();
			wire.says('card ready 1');
			await go(50);
			wire.says("PAUSED at card 1 (0 sorted, 0 rejected so far): Slot 4: card in the slot mouth: take it out by hand. Then into drawer 4 and 'resume counted', or back on the stack and 'resume'. | run 4711");
			wire.says('  Corner sensors at that moment: left far only, right far only. It is NOT counted.');
			await go(10);
			expect(run.ask).toBe('leaving');
			await run.resume(counted, false);
			wire.says(MOUTH);
			await go(10);
			expect(run.state, String(counted)).toBe('paused');
			expect(run.ask).toBe('leaving');
			expect(run.message).toMatch(/^A card is still read at the tilted platform: in a slot mouth, under the gate bar or in the pipe/);
			expect(run.message).toMatch(/card in the slot mouth/);
			expect(run.doubts).toEqual([]);
			// and no "gave no sign" six seconds later
			await go(7000);
			expect(run.message).not.toMatch(/gave no sign/);
			// taken out and laid into its drawer: counted
			await run.resume(true);
			wire.says('Card 1 is taken as lying in slot 4.');
			wire.says('card done 1 slot 4 | 0 ms | 1 so far | run 4711');
			wire.says('card ready 2');
			await go(50);
			expect(run.entries.find((e) => e.card === 1)?.doneSlot).toBe(4);
			expect(run.doubts).toEqual([]);
		}
	});

	// 3. sort_logic.cpp backPause(): `card undone` for a card that was counted, then the pause.
	const tail = async () => {
		const b = await started();
		b.wire.says('card ready 2');
		await go(50);
		b.wire.says('card done 2 slot 4 | 400 ms | 1 so far | run 4711');
		b.wire.says('card undone 2 slot 4 | 0 so far | run 4711');
		b.wire.says("PAUSED at card 2 (0 sorted, 0 rejected so far): After the drop a card is still seen on the platform; this card was NOT counted. Take it off, put it back on the stack, then 'resume'. | run 4711");
		b.wire.says('  Look into the pipe and at the platform. A card there: take it out. Nothing there: it is in drawer 4; \'resume\' then asks which it was.');
		await go(10);
		return b;
	};
	it('3: a count taken back: the owner is asked whether a card lay there; the drawer is named', async () => {
		const { run } = await tail();
		expect(run.state).toBe('paused');
		expect(run.ask).toBe('unknown');
		expect(run.undoneDrawer).toBe(4);
		expect(run.entries.find((e) => e.card === 2)?.doneSlot).toBeNull();
	});
	it('3: "I took the card out": back on the stack, nothing to look for', async () => {
		const { wire, run } = await tail();
		await run.resume(false, true);
		wire.says('Resuming at card 3.');
		wire.says('card ready 3');
		await go(50);
		expect(run.doubts).toEqual([]);
		expect(run.entries.find((e) => e.card === 2)?.undone).toBe(true);
	});
	it('3: "no card lay there", the board asks, "count it": the board counts card 2 again and the page takes it', async () => {
		const { wire, run } = await tail();
		await run.resume();
		// in between it is to be looked for (the board may never ask)
		expect(run.doubts.map((e) => e.card)).toEqual([2]);
		wire.says("PAUSED at card 2 (0 sorted, 0 rejected so far): The card is gone from the platform. If it is in drawer 4 now (fell, or put there by hand): 'resume counted'. If it is back on the stack: 'resume' again. | run 4711");
		await go(10);
		expect(run.ask).toBe('leaving');
		await run.resume(true);
		wire.says('Card 2 is taken as lying in slot 4.');
		wire.says('card done 2 slot 4 | 0 ms | 1 so far | run 4711');
		wire.says('card ready 3');
		await go(50);
		const e = run.entries.find((x) => x.card === 2)!;
		expect(e.doneSlot).toBe(4);
		expect(e.undone).toBe(false);
		expect(e.kind).toBe('sorted');
		expect(run.doubts).toEqual([]);
		expect(run.drift).toBe('');
	});
	it('3: the board never asks: the card stays on the red list, and "it lies in drawer 4" books it', async () => {
		const { wire, run } = await tail();
		await run.resume();
		wire.says('Resuming at card 3.');
		wire.says('card ready 3');
		await go(50);
		expect(run.doubts.map((e) => [e.card, e.sent])).toEqual([[2, 4]]);
		expect(run.doubts[0].reason).toMatch(/took its count back/);
		run.settleDoubt(run.doubts[0], true);
		const e = run.entries.find((x) => x.card === 2)!;
		expect(e.doneSlot).toBe(4);
		expect(e.undone).toBe(false);
	});
	it('3: a late second copy of `card done` after `card undone` still books nothing (no "count it" was pressed)', async () => {
		const { wire, run } = await tail();
		wire.says('card done 2 slot 4 | 400 ms | 1 so far | run 4711');
		await go(10);
		expect(run.entries.find((e) => e.card === 2)?.doneSlot).toBeNull();
	});
	it('3: the session log follows: taken back, then one new line when it is counted again', async () => {
		const { bookEntries } = await import('./booking');
		const { emptyInventory } = await import('./inventory');
		const { wire, run } = await tail();
		const inv = emptyInventory();
		const booked = new Map();
		const piles: string[] = [];
		const pile = (d: number, id: string, put: boolean) => void piles.push(`${put ? '+' : '-'}${d}`);
		// (booked when `card done` came, before the count was taken back)
		const e = run.entries.find((x) => x.card === 2)!;
		const was = { ...e };
		Object.assign(e, { doneSlot: 4, undone: false, kind: 'sorted' });
		bookEntries(run.entries, booked, inv, () => null, pile);
		Object.assign(e, was);
		bookEntries(run.entries, booked, inv, () => null, pile);
		expect(inv.drawers[4]).toHaveLength(0);
		await run.resume();
		wire.says("PAUSED at card 2 (0 sorted, 0 rejected so far): The card is gone from the platform. If it is in drawer 4 now (fell, or put there by hand): 'resume counted'. If it is back on the stack: 'resume' again. | run 4711");
		await go(10);
		await run.resume(true);
		wire.says('card done 2 slot 4 | 0 ms | 1 so far | run 4711');
		await go(10);
		bookEntries(run.entries, booked, inv, () => null, pile);
		bookEntries(run.entries, booked, inv, () => null, pile);
		expect(inv.drawers[4]).toHaveLength(1);
		expect(inv.log).toHaveLength(2);
		expect(piles).toEqual(['+4', '-4', '+4']);
	});

	// Storm seed 294 (2026-12-29) and the decision on it: a `card undone` is always followed, also for a card of a run
	// this page has already put away. Its row leaves that run's list, it stands on the red list with its drawer.
	it('a `card undone` for a card of the run before (a new run was started here): its row is taken back, red list, never two lists', async () => {
		const { bookEntries, bookByHand, takeBackPast } = await import('./booking');
		const { emptyInventory } = await import('./inventory');
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.says('card done 1 slot 4 | 400 ms | 1 so far | run 4711');
		wire.says('card ready 2');
		await go(50);
		wire.says('card done 2 slot 4 | 400 ms | 2 so far | run 4711');
		wire.says("PAUSED at card 2 (2 sorted, 0 rejected so far): The card left at an unusual time (line above). Platform and gate stay as they are: look into the pipe and the drawers, then 'resume'. | run 4711");
		await go(10);
		const inv = emptyInventory();
		let booked = new Map();
		const piles: string[] = [];
		const pile = (d: number, id: string, put: boolean) => void piles.push(`${put ? '+' : '-'}${d}`);
		bookEntries(run.entries, booked, inv, () => null, pile);
		expect(inv.drawers[4]).toHaveLength(2);
		const second = run.entries.find((e) => e.card === 2)!;
		// the owner forgets the run and starts a new one; the board never gets that start and still holds run 4711
		await run.drop();
		booked = new Map();
		await run.start();
		await go(5);
		expect(run.entries).toEqual([]);
		wire.says('card undone 2 slot 4 | 1 so far | run 4711');
		await go(10);
		expect(run.pastBack).toEqual([second]);
		expect(second.doneSlot).toBeNull();
		expect(second.undone).toBe(true);
		expect(run.doubts).toContain(second);
		expect(second.reason).toMatch(/took the count back after the run had ended.*drawer 4/);
		// the run page's book(): the row leaves the list of the run before, once
		expect(takeBackPast(second, booked, inv, pile)).toBe(true);
		expect(takeBackPast(second, booked, inv, pile)).toBe(false);
		expect(inv.drawers[4]).toHaveLength(1);
		expect(inv.log).toHaveLength(2);
		expect(inv.log[1].check).toMatch(/count taken back after the run ended/);
		expect(piles).toEqual(['+4', '+4', '-4']);
		// the same line again changes nothing
		wire.says('card undone 2 slot 4 | 1 so far | run 4711');
		await go(10);
		expect(run.pastBack).toHaveLength(1);
		// the owner finds it in drawer 4 after all: one new row, the old one stays as taken back
		run.settleDoubt(second, true);
		expect(bookByHand(second, booked, inv, () => null, pile)).toBe(true);
		expect(inv.drawers[4]).toHaveLength(2);
		expect(inv.log).toHaveLength(3);
	});

	// Storm seed 1318: `card undone` and its PAUSED line are both lost with the link. The first `count` answer after the
	// reconnect is one below the page's count and names the card before: the newest booking is taken back.
	it('a count taken back while the link was down: the first `count` answer after the reconnect names the card before, the newest booking is taken back', async () => {
		const { wire, run } = await started();
		for (const n of [1, 2, 3]) {
			wire.says(`card ready ${n}`);
			await go(50);
			wire.says(`card done ${n} slot 4 | 400 ms | ${n} so far | run 4711`);
		}
		await go(10);
		wire.onClose?.('Bluetooth connection lost');
		await go(10);
		run.reconnected();
		await run.afterConnect();
		await go(10);
		expect(wire.count('count')).toBeGreaterThan(0);
		wire.says('count: 2 done, last card 2 slot 4, slots 0 0 0 2 0 0 0 0 0 0, run 4711');
		await go(10);
		const third = run.entries.find((e) => e.card === 3)!;
		expect(third.doneSlot).toBeNull();
		expect(third.undone).toBe(true);
		expect(run.entries.filter((e) => e.doneSlot !== null)).toHaveLength(2);
		// a copy of the line, or a later answer, takes nothing more back
		wire.says('count: 2 done, last card 2 slot 4, slots 0 0 0 2 0 0 0 0 0 0, run 4711');
		wire.says('count: 1 done, last card 1 slot 4, slots 0 0 0 1 0 0 0 0 0 0, run 4711');
		await go(10);
		expect(run.entries.filter((e) => e.doneSlot !== null)).toHaveLength(2);
	});

	it('a board that was restarted and forgot the run ("count: 0 done, last card 0") is not taken for a count taken back', async () => {
		const { wire, run } = await started();
		wire.says('card ready 1');
		await go(50);
		wire.says('card done 1 slot 4 | 400 ms | 1 so far | run 4711');
		wire.says('card ready 2');
		await go(50);
		wire.says('card done 2 slot 4 | 400 ms | 2 so far | run 4711');
		await go(10);
		wire.onClose?.('Bluetooth connection lost');
		await go(10);
		run.reconnected();
		await run.afterConnect();
		wire.says('count: 0 done, last card 0 slot 0, slots 0 0 0 0 0 0 0 0 0 0, run 4711');
		await go(10);
		expect(run.entries.filter((e) => e.doneSlot !== null)).toHaveLength(2);
	});

	// 4. "The card left at an unusual time" (left_chk 2): counted in drawer 4, found in drawer 5.
	it('4: a card counted in one drawer and found in the neighbour: the list moves it, the board is told both counts, no drift is raised', async () => {
		const { wire, run } = await started();
		wire.says('drawers: 0 0 0 0 0 0 0 0 0 0 | full at 98 98 98 98 48 98 98 98 98 48');
		wire.says('card ready 1');
		await go(50);
		wire.says('CHECK drawer 4 and its neighbours 3 and 5: card 1 left the platform after 410 ms, usual is 150 to 260 ms');
		wire.says('card done 1 slot 4 | 400 ms | 1 so far | run 4711');
		wire.says('drawers: 0 0 0 1 0 0 0 0 0 0 | full at 98 98 98 98 48 98 98 98 98 48');
		wire.says("PAUSED at card 1 (1 sorted, 0 rejected so far): The card left at an unusual time (line above). Platform and gate stay as they are: look into the pipe and the drawers, then 'resume'. | run 4711");
		await go(10);
		const e = run.checked;
		expect(e?.card).toBe(1);
		await run.foundIn(e!, 5);
		expect(e!.doneSlot).toBe(5);
		expect(wire.sent.slice(-2)).toEqual(['drawer 4 0', 'drawer 5 1']);
		expect(run.summary().perDrawer[5]).toBe(1);
		// the board's own per-slot count still says drawer 4: that is no drift
		wire.says('count: run 4711, 1 done, last card 1 slot 4, slots 0 0 0 1 0 0 0 0 0 0');
		await go(10);
		expect(run.drift).toBe('');
		// not offered outside that pause
		await run.resume();
		expect(run.checked).toBeNull();
	});
});

// The same with the pretend machine, which now says these lines of the firmware by itself.
describe('app review 1: the pretend machine says the firmware\'s lines', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const look = async (): Promise<Look> => ({ code: epic.id, card: epic, faults: [], ms: 5 });

	it('`card long` with long_chk 1: that card lies in the reject drawer, the others in theirs, the counts agree', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 3, longChk: 1, faults: { ...noFaults, long: 1 } });
		const run = new SortRun(machine, { look, plan }, { ...fast, count: 3 });
		await machine.open();
		await run.start();
		await go(30); // the first card is on the platform
		machine.options.faults = { ...noFaults };
		await go(600);
		expect(run.state).toBe('finished');
		expect(machine.longSeen).toHaveLength(1);
		expect(machine.drawers[10]).toEqual([machine.longSeen[0].physical]);
		expect(machine.drawers[4]).toHaveLength(2);
		expect(run.summary().perDrawer[10]).toBe(1);
		expect(run.summary().perDrawer[4]).toBe(2);
		expect(run.drift).toBe('');
	});

	it('`card long` with long_chk 2 (the board\'s default): the board pauses, no `to` goes out for that card, plain Resume', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 2, faults: { ...noFaults, long: 1 } });
		const run = new SortRun(machine, { look, plan }, { ...fast, count: 2 });
		await machine.open();
		await run.start();
		await go(200);
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/The card measured 5\.3 mm too long at sensor 1/);
		expect(run.ask).toBe('plain');
		expect(machine.received.some((l) => /^to /.test(l))).toBe(false);
		expect(machine.drawers.flat()).toEqual([]);
		machine.options.faults = { ...noFaults };
		machine.takeCardOff();
		await run.resume();
		await go(600);
		expect(run.state).toBe('finished');
		expect(machine.drawers[4]).toHaveLength(2);
	});

	it('"Cannot sort: ..." at the start: nothing runs, the board\'s words are shown, the page is ready again', async () => {
		const words = 'Cannot sort: a corner sensor reads FAR with the platform level and no card on it: something hovers over it, or the FAR level (far_hi, or far_pct if that is lower) is too low for this light.';
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 2, cannotSort: words });
		const run = new SortRun(machine, { look, plan }, fast);
		await machine.open();
		await run.start();
		await go(200);
		expect(run.state).toBe('idle');
		expect(run.message).toBe(words);
		expect(machine.drawers.flat()).toEqual([]);
		// no silent "feeding" for ever, no watchdog message later
		await go(10_000);
		expect(run.state).toBe('idle');
		expect(run.message).toBe(words);
	});

	// Firmware after its third review (2026-12-29): far_chk 0, the still-read refusal, the level stop, the restart in a single drop.
	it('far_chk 0 without far_off_ok: the start is refused with the board\'s reason and nothing runs', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 2, farOff: 'refuse' });
		const run = new SortRun(machine, { look, plan }, fast);
		await machine.open();
		await run.start();
		await go(200);
		expect(run.state).toBe('idle');
		expect(run.message).toMatch(/^Cannot sort: far_chk is 0\..*Nothing started\.$/);
		expect(run.warning).toBe('');
		expect(machine.drawers.flat()).toEqual([]);
	});

	it('far_chk 0 with far_off_ok 1: the run goes on and the warning stays on the page until the next start', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 3, farOff: 'ok' });
		const run = new SortRun(machine, { look, plan }, { ...fast, count: 3 });
		await machine.open();
		await run.start();
		await go(40);
		expect(run.warning).toMatch(/^WARNING: far_chk 0 \(far_off_ok 1\)/);
		await go(800);
		expect(run.state).toBe('finished');
		expect(run.warning).toMatch(/^WARNING: far_chk 0/);
		expect(machine.drawers[4]).toHaveLength(3);
		// switched on again at the board: the next start does not carry the old warning
		machine.options.farOff = undefined;
		machine.options.stack = 2;
		await run.start();
		await go(40);
		expect(run.warning).toBe('');
	});

	it('"A card is still read at the platform" after Resume: the pause stands with its words, the second Resume goes on, every card is booked once', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 3 });
		const run = new SortRun(machine, { look, plan }, { ...fast, count: 3 });
		await machine.open();
		await run.start();
		await go(60);
		await run.pause();
		await go(300);
		expect(run.state).toBe('paused');
		const before = run.message;
		const red = run.doubts.length;
		machine.stillRead = 1;
		await run.resume(false, false);
		await go(50);
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/^A card is still read at the platform: it lies on it, in a slot mouth or in the pipe/);
		expect(run.message).toContain(before.split('\n')[0]);
		expect(run.doubts.length).toBe(red);
		await go(7000);
		expect(run.message).not.toMatch(/gave no sign/);
		await run.resume(false, false);
		await go(1500);
		expect(run.state).toBe('finished');
		expect(machine.drawers.flat()).toHaveLength(3);
		expect(run.entries.filter((e) => e.doneSlot !== null)).toHaveLength(3);
	});

	it('"STOPPED while the servos went level" after a run: the page shows it and asks for Home before the next start', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 2 });
		const run = new SortRun(machine, { look, plan }, { ...fast, count: 2 });
		await machine.open();
		await run.start();
		await go(800);
		expect(run.state).toBe('finished');
		expect(run.needsHome).toBe(false);
		machine.levelStop();
		await go(10);
		expect(run.needsHome).toBe(true);
		expect(run.state).toBe('finished');
		expect(run.message).toMatch(/^STOPPED while the servos went level/);
	});

	it('"RESTARTED during the drop into slot n": a note, no card of this page goes to the red list; gone with the next start', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 4 });
		const run = new SortRun(machine, { look, plan }, { ...fast, count: 2 });
		await machine.open();
		await run.start();
		await go(800);
		expect(run.state).toBe('finished');
		machine.restartInDrop(7, true);
		await machine.open();
		await machine.send('hello 1');
		run.reconnected();
		await go(50);
		await machine.send('status');
		await go(50);
		expect(run.restartNote).toMatch(/^RESTARTED during the drop into slot 7: the board restarted while its card was leaving/);
		expect(run.doubts).toEqual([]);
		expect(run.state).toBe('finished');
		machine.options.stack = 2;
		await run.start();
		await go(60);
		expect(run.state, run.message + ' | ' + run.log.slice(-6).join(' / ')).toBe('feeding');
		expect(run.restartNote).toBe('');
	});

	it('a run until stopped: the empty feeder pauses with the feeder\'s own line, and "finished" ends it with every card booked', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 3 });
		const run = new SortRun(machine, { look, plan }, fast);
		await machine.open();
		await run.start();
		await go(600);
		expect(run.state).toBe('paused');
		expect(run.feederStopped).toBe(true);
		expect(run.feederNoCard).toBe(true);
		await run.finish();
		await go(50);
		expect(run.state).toBe('finished');
		expect(run.summary().perDrawer[4]).toBe(3);
		expect(machine.drawers[4]).toHaveLength(3);
		// the board holds no run any more: a new start is taken
		expect(machine.received.slice(-2)).toEqual(['count', 'drop']);
	});

	it('a card in the slot mouth: Resume while it hangs there is refused and the pause stands; taken out and counted, every card is in its list', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 2, faults: { ...noFaults, mouth: 1 } });
		const run = new SortRun(machine, { look, plan }, { ...fast, count: 2 });
		await machine.open();
		await run.start();
		await go(200);
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/card in the slot mouth/);
		expect(run.ask).toBe('leaving');
		machine.options.faults = { ...noFaults };
		await run.resume(false, true);
		await go(50);
		expect(run.state).toBe('paused');
		expect(run.message).toMatch(/^A card is still read at the tilted platform: in a slot mouth, under the gate bar or in the pipe/);
		expect(run.ask).toBe('leaving');
		machine.fellIn(); // the owner pushes it into its drawer
		await run.resume(true);
		await go(600);
		expect(run.state).toBe('finished');
		expect(run.doubts).toEqual([]);
		expect(run.summary().perDrawer[4]).toBe(2);
		expect(machine.drawers[4]).toHaveLength(2);
	});

	it('a tail read after the drop (count taken back, the card lies in its drawer): "no card lay there", "count it", and the lists agree with the drawers', async () => {
		const machine = new MockMachine({ feedMs: 20, cycleMs: 30, stack: 3, faults: { ...noFaults, tailRead: 1 } });
		const run = new SortRun(machine, { look, plan }, { ...fast, count: 3 });
		await machine.open();
		await run.start();
		await go(200);
		machine.options.faults = { ...noFaults };
		expect(run.state).toBe('paused');
		expect(run.ask).toBe('unknown');
		expect(run.undoneDrawer).toBe(4);
		expect(machine.tailReads).toHaveLength(1);
		await run.resume(); // "No card lay there"
		await go(50);
		expect(run.message).toMatch(/The card is gone from the platform/);
		expect(run.ask).toBe('leaving');
		await run.resume(true); // "It lies in its drawer: count it"
		await go(800);
		expect(run.state).toBe('finished');
		expect(run.doubts).toEqual([]);
		expect(run.summary().perDrawer[4]).toBe(3);
		expect(machine.drawers[4]).toHaveLength(3);
		expect(run.drift).toBe('');
	});
});
