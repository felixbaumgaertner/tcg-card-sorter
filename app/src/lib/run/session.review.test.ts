// Review of 2026-12-24: defects shown as tests. Each `it.fails` states what SHOULD hold and
// fails today; when the defect is fixed vitest reports the test as wrongly marked, and `.fails`
// can be removed. See app/REVIEW.txt for the numbers (R1, R3, ...).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardById } from '../cards';
import { parseLine, type MachineLink } from '../link/link';
import { MockMachine } from '../link/mock';
import { defaultSettings, planCard } from '../sort/planner';
import { defaultRun, SortRun, type Look } from './session';

const epic = cardById('rad-154')!; // Epic: drawer 4 by rarity
const seen = (): Look => ({ code: epic.id, card: epic, faults: [], ms: 50 });
const plan = (card: Parameters<typeof planCard>[0]) => planCard(card, 'rarity', defaultSettings());

/** A link whose lines the test types itself, with the firmware's own wording. */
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
}

/** What the page sent, without its `status` questions. */
const cmds = (lines: string[]) => lines.filter((l) => l !== 'status');

describe('review: counts across a lost connection, pause and the board\'s own corrections', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);

	// R1. The link drops after `to` was sent. The board finishes the card (it lies in the drawer and
	// is counted there), but its `card done` line is never delivered: a new connection starts with
	// nothing waiting (firmware ble.cpp onConnect -> tx.clear()). After reconnect + resume the page
	// has one card less than the drawer holds, for good.
	it('R1: a card dropped while the connection was down is counted by the page', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 300, stack: 5 });
		const sorter = new SortRun(machine, { look: async () => seen(), plan }, { ...defaultRun, count: 0 });
		await machine.open();
		await sorter.start();
		await go(150); // card 1: read, `to 4 1` sent, the platform is tilting
		expect(cmds(machine.received)).toEqual(['sort ask', 'to 4 1']);
		expect(sorter.state).toBe('moving');
		machine.drop(); // Bluetooth is gone for a moment
		await go(1000); // the board finishes card 1 and pauses
		expect(machine.drawers[4]).toEqual([1]);
		await machine.reconnect();
		sorter.reconnected();
		await sorter.resume();
		await go(250); // card 2 is announced and answered
		await sorter.stop();
		await go(50);
		// What lies in drawer 4 and what the page says lies there:
		expect(sorter.summary().perDrawer[4]).toBe(machine.drawers[4].length);
	});

	// R4. `pause` is pressed while the last card of a counted run drops. The board ends the run
	// ("Run finished", no PAUSED line), `pausing` is never cleared, and the run page shows
	// "Wait... do NOT pull a drawer yet" for ever, with no button (run/+page.svelte: the `pausing`
	// branch comes before `finished`).
	it('R4: "wait, the machine is pausing" ends when the run finishes instead', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 300, stack: 5 });
		const sorter = new SortRun(machine, { look: async () => seen(), plan }, { ...defaultRun, count: 1 });
		await machine.open();
		await sorter.start();
		await go(150);
		expect(sorter.state).toBe('moving');
		await sorter.pause();
		await go(1000);
		expect(sorter.state).toBe('finished');
		expect(sorter.pausing).toBe(false);
	});

	// R4, second way in: pause pressed, then the link drops. The PAUSED line is lost with the
	// connection; after "Connect again" the page still says "Wait..." and offers no Resume.
	it('R4: "wait, the machine is pausing" ends when the connection is lost', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 300, stack: 5 });
		const sorter = new SortRun(machine, { look: async () => seen(), plan }, { ...defaultRun, count: 0 });
		await machine.open();
		await sorter.start();
		await go(150);
		void sorter.pause();
		machine.drop();
		await go(1000);
		await machine.reconnect();
		sorter.reconnected();
		await go(50);
		expect(sorter.state).toBe('paused');
		expect(sorter.pausing).toBe(false);
	});

	// R3. Firmware sort_logic.cpp, EMPTY after resume: a card that was counted at a time-window
	// pause (CHECK, left_chk 2) slid back onto the platform; the board takes its count back
	// (uncount) and says so only inside a PAUSED line. The page keeps the card booked; it goes
	// back on the stack, is sorted again and is then in the inventory twice.
	it('R3: a count the board takes back is taken back on the page too', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan }, { ...defaultRun });
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		expect(cmds(wire.sent)).toEqual(['sort ask', 'to 4 1']);
		wire.says('CHECK drawer 4 and its neighbours 3 and 5: card 1 left the platform after 410 ms, usual is 150 to 260 ms');
		wire.says('card done 1 slot 4 | 1900 ms | 1 so far');
		wire.says('PAUSED at card 1 (1 sorted, 0 rejected so far): The card left at an unusual time (line above). Platform and gate stay as they are: look into the pipe and the drawers, then \'resume\'.');
		await go(10);
		await sorter.resume();
		wire.says('Resuming at card 2.');
		wire.says('PAUSED at card 2 (0 sorted, 0 rejected so far): The card counted before the pause is back on the platform: it is NOT counted any more. Take it off, put it back on the stack, then \'resume\'.');
		await go(10);
		expect(sorter.summary().perDrawer[4]).toBe(0);
	});
});

describe('review: the firmware\'s real words (the pretend machine says other ones)', () => {
	// R9. firmware ble_logic.h prints "pair: wrong code ..."; only mock.ts prints "pair refused".
	// `refusedCode` (forget the stored code) keys on the mock's wording, so with the real board a
	// wrong stored code is never forgotten.
	it('R9: the real board\'s "pair: wrong code" marks the stored code as refused', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		wire.says('pair: wrong code (6 digits, printed on the USB line at start-up; \'ble\' on USB shows it)');
		await Promise.resolve();
		expect(sorter.locked).toBe(true);
		expect(sorter.refusedCode).toBe(true);
	});

	// R9. With `ble_guard 0` the board answers "paired (no code needed: ble_guard is 0)".
	it('R9: "paired (no code needed ...)" counts as paired', () => {
		expect(parseLine('paired (no code needed: ble_guard is 0)').kind).toBe('paired');
	});
});

describe('review, fixed: what the page answers and when', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);

	it('H7: a card announced in a run this page did not start is not answered, the machine is stopped', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		wire.says('card ready 7'); // the page was loaded anew; someone pressed BOOT
		await go(10);
		expect(wire.sent).toEqual(['stop']);
		expect(sorter.message).toMatch(/did not ask for it/);
		// ... and not while "drawers may come out" is shown.
		await sorter.start();
		wire.says('card ready 8');
		await go(10);
		await sorter.pause();
		wire.says('PAUSED at card 8 (0 sorted, 0 rejected so far): Paused on request.');
		await go(10);
		wire.sent.length = 0;
		wire.says('Resuming at card 9.');
		wire.says('card ready 9');
		await go(10);
		expect(wire.sent).toEqual(['stop']);
		expect(sorter.state).toBe('paused');
	});

	it('H7: a paused run found after a reload can be taken over', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		await sorter.afterConnect();
		wire.says('sorter: paused, card number 31, 30 sorted, 0 rejected, 0 flagged, 2 pauses');
		await go(1);
		expect(sorter.boardPaused).toBe(true);
		sorter.adopt();
		expect(sorter.state).toBe('paused');
		await sorter.resume();
		wire.says('card ready 32');
		await go(10);
		expect(wire.sent.at(-1)).toBe('to 4 32');
	});

	it('H5: a card that cannot be read in time goes to the reject drawer before the board gives up', async () => {
		const wire = new Wire();
		const blank: Look = { code: null, card: null, faults: [], ms: 900 };
		const calls: boolean[] = [];
		const look = async (wanted: () => boolean) => {
			await new Promise((done) => setTimeout(done, 900));
			calls.push(wanted());
			return blank;
		};
		const sorter = new SortRun(wire, { look, plan }, { ...defaultRun, retries: 50, budgetMs: 3000, hardMs: 5000 });
		await sorter.start();
		wire.says('card ready 1');
		await go(4000);
		// 4 looks of 0.9 s: the fourth ends after the 3 s budget and is the last.
		expect(calls).toEqual([true, true, true, false]);
		expect(wire.sent.at(-1)).toBe('to 10 1');
		expect(sorter.entries[0]).toMatchObject({ kind: 'reject', reason: 'not read' });
	});

	it('H5: a look that ends too close to the board\'s time-out sends no answer at all', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => (await new Promise((done) => setTimeout(done, 9000)), seen()), plan });
		await sorter.start();
		wire.says('card ready 1');
		await go(9100);
		expect(cmds(wire.sent)).toEqual(['sort ask', 'stop']);
		expect(sorter.message).toMatch(/too long/);
		expect(sorter.state).toBe('paused');
	});

	it('M2: a start or resume the board refuses or never answers does not look like feeding for ever', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		await sorter.hello(); // (as the page does right after connecting)
		await go(1);
		await sorter.start();
		wire.says('The servos are still moving. Wait a moment.');
		await go(1);
		expect(sorter.state).toBe('idle');
		expect(sorter.message).toMatch(/still moving/);
		await sorter.start();
		await go(6100); // nothing comes
		expect(sorter.state).toBe('paused');
		expect(sorter.message).toMatch(/gave no sign/);
		// If the card comes after all, it is still this page's run.
		wire.says('card ready 1');
		await go(10);
		expect(wire.sent.at(-1)).toBe('to 4 1');
	});

	it('M1: an unconfirmed pause ends with a warning, "Already paused" at once', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => (await new Promise((done) => setTimeout(done, 100)), seen()), plan });
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		await sorter.pause();
		wire.says("Already paused. 'resume' goes on.");
		await go(1);
		expect(sorter.pausing).toBe(false);
		expect(sorter.state).toBe('paused');
		await sorter.resume();
		wire.says('card ready 2');
		await go(10);
		await sorter.pause();
		await go(15_100);
		expect(sorter.pausing).toBe(false);
		expect(sorter.message).toMatch(/did not confirm the pause/);
	});

	it('M3: the board\'s own reject after an answer is no wrong drawer', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.says('card 1 moved on the platform before the gate opened: rejected into slot 10');
		wire.says('card done 1 slot 10 (rejected) | 2100 ms | 1 so far');
		await go(10);
		expect(sorter.state).toBe('feeding');
		expect(cmds(wire.sent)).toEqual(['sort ask', 'to 4 1']);
		expect(sorter.entries[0]).toMatchObject({ kind: 'reject', doneSlot: 10, mismatch: false });
		// ... and while the page still looks: the look is void, nothing is sent for that card.
		const slow = new SortRun(wire, { look: async () => (await new Promise((done) => setTimeout(done, 300)), seen()), plan });
		wire.sent.length = 0;
		await slow.start();
		wire.says('card ready 5');
		await go(50);
		wire.says('card done 5 slot 10 (rejected) | 2100 ms | 1 so far');
		await go(400);
		expect(cmds(wire.sent)).toEqual(['sort ask']);
		expect(slow.state).toBe('feeding');
	});

	it('H1: after a lost link only the card that the "count" line names is booked', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.onClose!('Bluetooth connection lost'); // card 1 drops unseen
		sorter.reconnected();
		wire.says('paired');
		await go(1);
		expect(wire.sent.slice(-2)).toEqual(['count', 'status']);
		wire.says('count: 1 done, last card 1 slot 4, slots 0 0 0 1 0 0 0 0 0 0');
		wire.says('sorter: paused, card number 1, 1 sorted, 0 rejected, 0 flagged, 1 pause');
		await go(1);
		expect(sorter.summary().perDrawer[4]).toBe(1);
		expect(sorter.entries[0]).toMatchObject({ card: 1, doneSlot: 4, assumed: true });
		expect(sorter.drift).toBe('');
	});

	it('cross-test: an old entry whose "to" never arrived is NOT booked when the board is one ahead for another reason', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		await sorter.start();
		wire.says('card ready 1');
		await go(10); // `to 4 1` goes out and is lost with the link
		wire.onClose!('Bluetooth connection lost');
		sorter.reconnected();
		wire.says('paired');
		wire.says('count: 0 done, last card 0 slot 0, slots 0 0 0 0 0 0 0 0 0 0');
		wire.says('sorter: paused, card number 1, 0 sorted, 0 rejected, 0 flagged, 1 pause');
		await go(1);
		await sorter.resume();
		wire.says('card ready 2'); // the same card again, under a new number
		await go(10);
		expect(sorter.entries[0]).toMatchObject({ card: 1, doneSlot: null, closed: true });
		wire.says('card done 2 slot 4 | 1900 ms | 1 so far');
		await go(10);
		// The link drops again; meanwhile the board rejects a crooked card 3 by itself.
		wire.onClose!('Bluetooth connection lost');
		sorter.reconnected();
		wire.says('paired');
		wire.says('count: 2 done, last card 3 slot 10, slots 0 0 0 1 0 0 0 0 0 1');
		wire.says('sorter: paused, card number 3, 1 sorted, 1 rejected, 0 flagged, 2 pauses');
		await go(1);
		expect(sorter.entries[0].doneSlot).toBeNull();
		expect(sorter.summary().perDrawer.slice(1)).toEqual([0, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
		expect(sorter.entries.at(-1)).toMatchObject({ card: 3, doneSlot: 10, kind: 'reject', looks: 0 });
		expect(sorter.drift).toBe('');
	});

	it('cross-test: the last card falls while the link is down: the page finishes from "count" and an idle board', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan }, { ...defaultRun, count: 1 });
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.onClose!('Bluetooth connection lost'); // card 1 drops, "Run finished" is lost
		sorter.reconnected();
		wire.says('paired');
		wire.says('count: 1 done, last card 1 slot 4, slots 0 0 0 1 0 0 0 0 0 0');
		wire.says('sorter: idle');
		await go(1);
		expect(sorter.state).toBe('finished');
		expect(sorter.summary().perDrawer[4]).toBe(1);
		expect(sorter.finishedLine).toMatch(/ended while the connection was down/);
	});

	it('cross-test: the board restarted during a drop: the card is named for a look by hand, in no total', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.onClose!('Bluetooth connection lost');
		sorter.reconnected();
		wire.says('paired');
		wire.says('count: 0 done, last card 0 slot 0, slots 0 0 0 0 0 0 0 0 0 0');
		wire.says('sorter: idle');
		await go(1);
		expect(sorter.state).toBe('idle');
		expect(sorter.message).toMatch(/holds no run any more/);
		expect(sorter.doubts).toHaveLength(1);
		expect(sorter.doubts[0]).toMatchObject({ card: 1, sent: 4, doneSlot: null, doubt: true });
		expect(sorter.summary().perDrawer[4]).toBe(0);
		// It stays through a new start, until the owner has looked.
		const doubt = sorter.doubts[0];
		await sorter.start();
		expect(sorter.doubts).toEqual([doubt]);
		sorter.settleDoubt(doubt, true);
		expect(doubt).toMatchObject({ doneSlot: 4, assumed: true });
		expect(sorter.doubts).toEqual([]);
	});

	it('cross-test: "resume" while the board still finishes a card is no lost run', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.onClose!('Bluetooth connection lost');
		sorter.reconnected();
		wire.says('paired');
		wire.says('count: 0 done, last card 0 slot 0, slots 0 0 0 0 0 0 0 0 0 0');
		wire.says('sorter: move, card number 1, 0 sorted, 0 rejected, 0 flagged, 0 pauses');
		await go(1);
		await sorter.resume();
		wire.says('Nothing is paused.');
		await go(1);
		expect(sorter.state).toBe('paused');
		expect(wire.sent.at(-1)).toBe('status');
		wire.says('sorter: move, card number 1, 0 sorted, 0 rejected, 0 flagged, 0 pauses');
		wire.says('card done 1 slot 4 | 1900 ms | 1 so far');
		wire.says('PAUSED at card 1 (1 sorted, 0 rejected so far): The Bluetooth connection to the phone was lost.');
		await go(1);
		expect(sorter.summary().perDrawer[4]).toBe(1);
		expect(sorter.doubts).toEqual([]);
	});

	it('cross-test: a hint that names "resume counted" offers it; a lock-out keeps its words when the link ends', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		await sorter.start();
		wire.says('card ready 1');
		await go(10);
		wire.says('PAUSED at card 1 (0 sorted, 0 rejected so far): Stopped.');
		expect(sorter.offerCounted).toBe(false);
		wire.says("  Card 1 was leaving for slot 4 when the run stopped. If it has fallen into slot 4: 'resume counted'. If it is still on the platform: take it out");
		await go(1);
		expect(sorter.offerCounted).toBe(true);
		await sorter.resume(true);
		expect(sorter.offerCounted).toBe(false);
		wire.says('LOCKED: wrong code three times, wait 30 s');
		wire.onClose!('Bluetooth connection lost');
		expect(sorter.message).toMatch(/^LOCKED: wrong code three times, wait 30 s\nBluetooth connection lost/);
	});

	it('H1: counts that cannot be squared are said, with the drawers', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		await sorter.start();
		wire.says('cards per slot since power-on: 5 0 0 7 0 | 0 0 0 0 0');
		wire.says('card ready 1');
		await go(10);
		wire.says('card done 1 slot 4 | 1900 ms | 1 so far');
		wire.says('PAUSED at card 2 (1 sorted, 0 rejected so far): Stopped.');
		await go(10);
		wire.says('cards per slot since power-on: 5 0 1 8 0 | 0 0 0 0 0');
		await go(1);
		expect(sorter.drift).toMatch(/drawer 3: machine 1, page 0/);
		wire.says('cards per slot since power-on: 5 0 0 8 0 | 0 0 0 0 0');
		await go(1);
		expect(sorter.drift).toBe('');
	});

	it('H3 with the asked-for line: "card undone" is booked once, also when the PAUSED text says it again', async () => {
		const wire = new Wire();
		const sorter = new SortRun(wire, { look: async () => seen(), plan });
		await sorter.start();
		for (const n of [1, 2]) {
			wire.says(`card ready ${n}`);
			await go(10);
			wire.says(`card done ${n} slot 4 | 1900 ms | ${n} so far`);
			await go(10);
		}
		wire.says('PAUSED at card 2 (2 sorted, 0 rejected so far): The card left at an unusual time (line above).');
		await go(1);
		await sorter.resume();
		wire.says('card undone 2 slot 4 | 1 so far');
		wire.says('PAUSED at card 3 (1 sorted, 0 rejected so far): The card counted before the pause is back on the platform: it is NOT counted any more. Take it off');
		await go(1);
		expect(sorter.summary().perDrawer[4]).toBe(1);
		expect(sorter.entries[1]).toMatchObject({ card: 2, undone: true, doneSlot: null });
	});
});

