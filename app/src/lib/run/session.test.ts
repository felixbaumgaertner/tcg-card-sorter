import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardById, type Card } from '../cards';
import { MockMachine } from '../link/mock';
import { defaultSettings, planCard } from '../sort/planner';
import { agreeingLook, motion, steady, defaultRun, SortRun, type Look } from './session';

const epic = cardById('rad-154')!; // Epic, two domains
const common = { ...epic, id: 'x-1', rarity: 'Common', name: 'Plain' } as Card;
const seen = (card: Card | null, faults: Look['faults'] = []): Look => ({ code: card?.id ?? null, card, faults, ms: 120 });

/** What the page sent, without its `status` questions. */
const cmds = (lines: string[]) => lines.filter((l) => l !== 'status');

describe('sorting run against the pretend machine', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	async function setup(looks: Look[], run = {}, mock = {}) {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200, askToMs: 5000, stack: 20, ...mock });
		const settings = defaultSettings();
		const queue = [...looks];
		const sorter = new SortRun(
			machine,
			{ look: async () => queue.shift() ?? seen(null), plan: (card) => planCard(card, 'rarity', settings) },
			{ ...defaultRun, ...run }
		);
		await machine.open();
		return { machine, sorter };
	}

	it('reads each card and sends it to its drawer', async () => {
		const { machine, sorter } = await setup([seen(epic), seen(common)], { count: 2 });
		await sorter.start();
		await vi.advanceTimersByTimeAsync(2000);
		expect(cmds(machine.received)).toEqual(['sort ask 2', 'to 4 1', 'to 1 2']);
		expect(machine.drawers[4]).toEqual([1]);
		expect(machine.drawers[1]).toEqual([2]);
		expect(sorter.state).toBe('finished');
		expect(sorter.finishedLine).toBe('Run finished: 2 sorted, 0 rejected, 0 flagged, 0 pauses.');
		expect(sorter.entries.map((e) => [e.card, e.kind, e.sent, e.doneSlot, e.machineMs])).toEqual([
			[1, 'sorted', 4, 4, 200],
			[2, 'sorted', 1, 1, 200]
		]);
		expect(sorter.summary()).toMatchObject({ sorted: 2, rejected: 0, stops: 0, lookMs: 120 });
	});

	it('an unread card is looked at again, then goes to the reject drawer', async () => {
		const { machine, sorter } = await setup([seen(null), seen(null), seen(null), seen(epic)], { count: 2, retries: 2 });
		await sorter.start();
		await vi.advanceTimersByTimeAsync(2000);
		expect(cmds(machine.received)).toEqual(['sort ask 2', 'to 10 1', 'to 4 2']);
		expect(sorter.entries[0]).toMatchObject({ kind: 'reject', looks: 3, reason: 'not read', doneSlot: 10 });
		expect(sorter.summary()).toMatchObject({ sorted: 1, rejected: 1 });
	});

	it('a second look can save a card', async () => {
		const { machine, sorter } = await setup([seen(null), seen(epic)], { count: 1 });
		await sorter.start();
		await vi.advanceTimersByTimeAsync(1000);
		expect(cmds(machine.received)).toEqual(['sort ask 1', 'to 4 1']);
		expect(sorter.entries[0]).toMatchObject({ looks: 2, lookMs: 240 });
	});

	it('a code that names no known card is rejected and says so', async () => {
		const { sorter } = await setup([{ code: 'RAD 999/167', card: null, faults: [], ms: 100 }], { count: 1, retries: 0 });
		await sorter.start();
		await vi.advanceTimersByTimeAsync(1000);
		expect(sorter.entries[0]).toMatchObject({ kind: 'reject', sent: 10, reason: 'RAD 999/167: not in the card list' });
	});

	it('a card that lies wrong stops the machine and is never tilted', async () => {
		const { machine, sorter } = await setup([seen(epic, ['crooked']), seen(epic)], { count: 1 });
		await sorter.start();
		await vi.advanceTimersByTimeAsync(500);
		expect(cmds(machine.received)).toEqual(['sort ask 1', 'stop']);
		expect(sorter.state).toBe('paused');
		expect(sorter.message).toMatch(/lies wrong: crooked/);
		expect(machine.dropped).toEqual([]);
		// The person resumes: the card is announced under a new number, now fine.
		await sorter.resume();
		await vi.advanceTimersByTimeAsync(500);
		expect(cmds(machine.received).slice(2)).toEqual(['resume', 'to 4 2']);
		expect(machine.drawers[4]).toEqual([1]);
		expect(sorter.entries).toHaveLength(2);
		expect(sorter.entries[0]).toMatchObject({ card: 1, kind: 'stop', doneSlot: null });
		expect(sorter.entries[1]).toMatchObject({ card: 2, kind: 'sorted', doneSlot: 4 });
		expect(sorter.boardCount).toBe(1);
		expect(sorter.summary().perDrawer[4]).toBe(1);
	});

	it('or, if set so, a card that lies wrong goes to the reject drawer', async () => {
		const { machine, sorter } = await setup([seen(epic, ['crooked'])], { count: 1, onFault: 'reject' });
		await sorter.start();
		await vi.advanceTimersByTimeAsync(500);
		expect(cmds(machine.received)).toEqual(['sort ask 1', 'to 10 1']);
		expect(sorter.entries[0]).toMatchObject({ kind: 'reject', reason: 'lies wrong: crooked' });
	});

	it('a double always stops, whatever is set', async () => {
		const { machine, sorter } = await setup([seen(epic, ['double'])], { count: 1, onFault: 'reject' });
		await sorter.start();
		await vi.advanceTimersByTimeAsync(500);
		expect(cmds(machine.received)).toEqual(['sort ask 1', 'stop']);
		expect(sorter.message).toMatch(/lies wrong: double/);
	});

	it('without a reject drawer an unread card stops the machine', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200 });
		const settings = { ...defaultSettings(), rejectDrawer: 0 };
		const sorter = new SortRun(machine, { look: async () => seen(null), plan: (c) => planCard(c, 'rarity', settings) }, { ...defaultRun, retries: 0, rejectDrawer: 0 });
		await machine.open();
		await sorter.start();
		await vi.advanceTimersByTimeAsync(500);
		expect(cmds(machine.received)).toEqual(['sort ask', 'stop']);
		expect(sorter.state).toBe('paused');
	});

	it('shows the machine\'s own pause and goes on after resume', async () => {
		const { machine, sorter } = await setup([seen(epic), seen(epic)], { count: 1 }, { faults: { stuck: 1 } });
		await sorter.start();
		await vi.advanceTimersByTimeAsync(500);
		expect(sorter.state).toBe('paused');
		expect(sorter.message).toMatch(/did not leave/);
		machine.options.faults = { ...machine.options.faults, stuck: 0 };
		// The card still hangs there: the board refuses, the page shows why and stays paused.
		await sorter.resume();
		await vi.advanceTimersByTimeAsync(10);
		expect(sorter.state).toBe('paused');
		expect(sorter.message).toMatch(/^A card is still on the tilted platform/);
		expect(machine.received.at(-1)).toBe('resume');
		machine.takeCardOff();
		// The card is gone: the board asks whether it was taken out or fell; the page answers from the button pressed.
		await sorter.resume(false, true);
		await vi.advanceTimersByTimeAsync(500);
		expect(sorter.state).toBe('finished');
		expect(sorter.summary().perDrawer[4]).toBe(1);
		expect(sorter.entries.at(-1)).toMatchObject({ card: 2, doneSlot: 4 });
	});

	it('stops if the machine names another slot than was asked for', async () => {
		const { machine, sorter } = await setup([seen(epic)]);
		await sorter.start();
		await vi.advanceTimersByTimeAsync(150);
		machine.onLine!('card done 1 slot 5 | 900 ms');
		await vi.advanceTimersByTimeAsync(1);
		expect(sorter.entries[0].mismatch).toBe(true);
		expect(sorter.state).toBe('paused');
		expect(machine.received.at(-1)).toBe('stop');
	});

	it('a camera failure stops the machine', async () => {
		const machine = new MockMachine({ feedMs: 100 });
		const sorter = new SortRun(machine, { look: async () => Promise.reject(new Error('no picture')), plan: () => ({ drawer: 1, kind: 'sorted', reason: '', row: '' }) });
		sorter.settings = { ...defaultRun };
		await machine.open();
		await sorter.start();
		await vi.advanceTimersByTimeAsync(300);
		expect(cmds(machine.received)).toEqual(['sort ask', 'stop']);
		expect(sorter.message).toMatch(/^Camera: no picture/);
	});
});

describe('guards of the run', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const settings = defaultSettings();
	const plan = (card: Card | null) => planCard(card, 'rarity', settings);

	it('an answer that comes after the board gave up waiting is not sent, and not applied to the next card', async () => {
		// The look takes 800 ms, the board waits 300 ms. The person then swaps the card (same card number).
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200, askToMs: 300, stack: 5 });
		let n = 0;
		const sorter = new SortRun(machine, {
			look: async () => {
				const mine = ++n;
				await new Promise((done) => setTimeout(done, mine === 1 ? 800 : 50));
				return { ...seen(mine === 1 ? epic : common), tag: mine };
			},
			plan
		});
		await machine.open();
		await sorter.start();
		await go(450); // card ready 1 at 100, board pauses at 400
		expect(sorter.state).toBe('paused');
		machine.returnToBottom = true; // another physical card will be "card 1"
		machine.takeCardOff();
		await sorter.resume();
		await go(120); // card ready 1 again (physical card 2), second look running
		expect(machine.platform).toBe(2);
		await go(400); // the first, slow look ends at 900: must be thrown away
		const tos = machine.received.filter((l) => l.startsWith('to '));
		// Only the second look's answer went out (common -> drawer 1); the slow look saw an Epic (drawer 4).
		expect(tos[0]).toBe('to 1 2');
		expect(tos.some((l) => l.startsWith('to 4'))).toBe(false);
		expect(sorter.entries.find((e) => e.card === 2)).toMatchObject({ tag: 2, name: 'Plain' });
		expect(machine.drawers[4]).toEqual([]);
	});

	it('a lost connection pauses; nothing is sent until connected again and resumed', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200, stack: 5, pairCode: '770077' });
		const sorter = new SortRun(machine, { look: async () => { await new Promise((d) => setTimeout(d, 200)); return seen(epic); }, plan }, { ...defaultRun, count: 2 });
		await machine.open();
		await sorter.pair('770077');
		await sorter.start();
		await go(150); // looking at card 1
		machine.drop();
		await go(500); // the look ends, its answer must not go out
		expect(sorter.state).toBe('paused');
		expect(sorter.linkLost).toBe(true);
		expect(cmds(machine.received)).toEqual(['pair 770077', 'sort ask 2']);
		await sorter.resume(); // ignored while the link is down
		expect(cmds(machine.received)).toHaveLength(2);
		await machine.open();
		sorter.reconnected();
		await sorter.resume(); // not paired again yet
		await go(10);
		expect(sorter.locked).toBe(true);
		expect(sorter.state).toBe('paused');
		await sorter.pair('770077');
		await go(10);
		expect(sorter.locked).toBe(false);
		await sorter.resume();
		await go(2000);
		expect(sorter.state).toBe('finished');
		expect(machine.drawers[4]).toEqual([1, 2]);
		expect(sorter.summary().perDrawer[4]).toBe(2);
	});

	it('lines that overtake each other over Bluetooth do not upset the counts', async () => {
		const lines: string[] = [];
		const link = { name: 'x', onLine: null as ((l: string) => void) | null, onClose: null, open: async () => {}, close: async () => {}, reconnect: async () => {}, send: async (l: string) => void lines.push(l) };
		const sorter = new SortRun(link, { look: async () => seen(epic), plan });
		await sorter.start();
		link.onLine!('card ready 1');
		await go(1);
		expect(cmds(lines)).toEqual(['sort ask', 'to 4 1']);
		// `card ready 2` arrives before `card done 1`. Card 1 is then NOT booked on a guess (its `to`
		// may never have arrived): only the board's own line books it.
		link.onLine!('card ready 2');
		await go(1);
		expect(sorter.entries[0]).toMatchObject({ card: 1, doneSlot: null, closed: true });
		expect(sorter.summary().perDrawer[4]).toBe(0);
		expect(sorter.state).toBe('moving');
		link.onLine!('card done 1 slot 4 | 1800 ms');
		await go(1);
		expect(sorter.entries).toHaveLength(2);
		expect(sorter.entries[0]).toMatchObject({ card: 1, doneSlot: 4, assumed: false, closed: false, machineMs: 1800 });
		expect(sorter.state).toBe('moving'); // card 2 is still dropping
		link.onLine!('(Bluetooth: 2 lines lost, the phone took them too slowly)');
		// `card done 2` was among the lost lines: at card 3 the page asks the board, and books what it names.
		link.onLine!('card ready 3');
		await go(1);
		expect(sorter.entries[1]).toMatchObject({ card: 2, doneSlot: null, closed: true });
		expect(lines).toContain('count');
		link.onLine!('count: 2 done, last card 2 slot 4, slots 0 0 0 2 0 0 0 0 0 0');
		await go(1);
		expect(sorter.entries[1]).toMatchObject({ card: 2, doneSlot: 4, assumed: true });
		expect(sorter.linesLost).toBe(2);
		expect(sorter.summary().perDrawer[4]).toBe(2);
		// A `card done` that names another slot than was sent still raises the alarm, also late.
		link.onLine!('card done 2 slot 5 | 1800 ms');
		await go(1);
		expect(sorter.entries[1].mismatch).toBe(true);
		expect(lines.at(-1)).toBe('stop');
	});

	it('the board\'s own reject and a CHECK line are booked', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200, stack: 5, rejectSlot: 10, faults: { notFlat: 1 } });
		const sorter = new SortRun(machine, { look: async () => seen(epic), plan }, { ...defaultRun, count: 1 });
		await machine.open();
		await sorter.start();
		await go(500);
		expect(sorter.state).toBe('finished');
		expect(sorter.entries[0]).toMatchObject({ card: 1, kind: 'reject', doneSlot: 10, reason: 'machine: the card did not lie flat or moved', looks: 0 });
		expect(sorter.finishedLine).toMatch(/1 rejected/);

		const m2 = new MockMachine({ feedMs: 100, cycleMs: 200, stack: 5, faults: { odd: 1 } });
		const s2 = new SortRun(m2, { look: async () => seen(epic), plan }, { ...defaultRun, count: 2 });
		await m2.open();
		await s2.start();
		await go(500);
		expect(s2.state).toBe('paused');
		expect(s2.message).toMatch(/^CHECK drawer 4 and its neighbours 3 and 5.*\n.*PAUSED/s);
		expect(s2.entries[0]).toMatchObject({ doneSlot: 4, check: expect.stringMatching(/^CHECK/) });
		expect(s2.summary()).toMatchObject({ sorted: 1, flagged: 1 });
	});

	it('a refused answer stops the run instead of leaving it hanging', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200, stack: 5 });
		const sorter = new SortRun(machine, { look: async () => seen(epic), plan });
		await machine.open();
		await sorter.start();
		await go(90);
		// The card is taken off just before the answer arrives.
		machine.onLine!('card ready 1');
		await go(5);
		expect(machine.refused).toHaveLength(1);
		await go(10);
		expect(sorter.state).toBe('paused');
		expect(sorter.message).toMatch(/did not take the answer/);
	});

	it('a card for a full drawer stops the machine until the drawer is emptied', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200, stack: 5 });
		let full = true;
		const sorter = new SortRun(machine, { look: async () => seen(epic), plan, full: (d) => full && d === 4 }, { ...defaultRun, count: 1 });
		await machine.open();
		await sorter.start();
		await go(300);
		expect(cmds(machine.received)).toEqual(['sort ask 1', 'pause']);
		expect(sorter.message).toMatch(/drawer 4 is full.*Take that drawer out/);
		full = false;
		await sorter.resume();
		await go(600);
		expect(machine.drawers[4]).toEqual([1]);
		expect(sorter.state).toBe('finished');
	});

	it('only whole drawer numbers 1 to 10 are ever sent', async () => {
		for (const drawer of [0, 11, 2.5, NaN, -1]) {
			const machine = new MockMachine({ feedMs: 100, stack: 5 });
			const sorter = new SortRun(machine, { look: async () => seen(epic), plan: () => ({ drawer, kind: 'sorted', reason: 'x', row: 'x' }) });
			await machine.open();
			await sorter.start();
			await go(200);
			expect(machine.received.filter((l) => l.startsWith('to '))).toEqual([]);
			expect(machine.received.at(-1)).toBe('stop');
		}
	});
});

describe('home, resume counted, drop', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const settings = defaultSettings();
	const plan = (card: Card | null) => planCard(card, 'rarity', settings);

	it('a board that wants home: nothing starts until the owner has sent it', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200, needHome: true });
		const sorter = new SortRun(machine, { look: async () => seen(epic), plan }, { ...defaultRun, count: 1 });
		await machine.open();
		await sorter.start();
		await go(10);
		expect(sorter.needsHome).toBe(true);
		expect(sorter.state).toBe('idle');
		expect(sorter.message).toMatch(/^home needed/);
		expect(cmds(machine.received)).toEqual(['sort ask 1']); // no home by itself: the servos jump
		await sorter.home();
		await go(1);
		// The board does not move limp servos on `home` alone: the owner levels them by hand and says so.
		expect(sorter.needsLevel).toBe(true);
		expect(sorter.message).toMatch(/^home: nobody knows/);
		expect(cmds(machine.received)).toEqual(['sort ask 1', 'home']);
		await sorter.homeLevel();
		expect(sorter.needsLevel).toBe(false);
		expect(machine.received.at(-1)).toBe('home level');
		await sorter.start();
		await go(600);
		expect(sorter.state).toBe('finished');
	});

	it('resume counted books the card; drop forgets the run', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200, faults: { stuck: 1 } });
		const sorter = new SortRun(machine, { look: async () => seen(epic), plan }, { ...defaultRun, count: 2 });
		await machine.open();
		await sorter.start();
		await go(400);
		expect(sorter.message).toMatch(/did not leave/);
		machine.fellIn();
		machine.options.faults = { ...machine.options.faults, stuck: 0 };
		await sorter.resume(true);
		await go(50);
		expect(machine.received.at(-1)).toBe('resume counted');
		expect(sorter.entries[0]).toMatchObject({ card: 1, doneSlot: 4 });
		expect(sorter.boardCount).toBe(1);
		await sorter.stop();
		await go(10);
		await sorter.drop();
		await go(10);
		expect(sorter.state).toBe('idle');
		expect(machine.paused).toBe(false);
	});
});

describe('pause for taking a drawer out', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	const settings = defaultSettings();
	const plan = (card: Card | null) => planCard(card, 'rarity', settings);

	it('while a card drops: it is finished, then the board pauses; resume goes on', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200 });
		const sorter = new SortRun(machine, { look: async () => seen(epic), plan }, { ...defaultRun, count: 2 });
		await machine.open();
		await sorter.start();
		await go(150); // card 1 is dropping
		await sorter.pause();
		expect(sorter.pausing).toBe(true);
		expect(sorter.state).toBe('moving'); // not safe yet
		await go(300);
		expect(sorter.state).toBe('paused');
		expect(sorter.pausing).toBe(false);
		expect(sorter.message).toMatch(/Paused on request/);
		expect(machine.drawers[4]).toEqual([1]);
		expect(machine.platform).toBeNull();
		await sorter.resume();
		await go(600);
		expect(sorter.state).toBe('finished');
		expect(machine.received.filter((l) => l === 'stop')).toEqual([]);
	});

	it('while looking: the look is thrown away, no answer goes to the paused board', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200 });
		const sorter = new SortRun(machine, { look: async () => (await new Promise((done) => setTimeout(done, 200)), seen(epic)), plan }, { ...defaultRun, count: 1 });
		await machine.open();
		await sorter.start();
		await go(150);
		expect(sorter.state).toBe('looking');
		await sorter.pause();
		await go(400);
		expect(sorter.state).toBe('paused');
		expect(machine.received.filter((l) => l.startsWith('to '))).toEqual([]);
		expect(machine.platform).toBe(1);
		await sorter.resume();
		await go(700);
		expect(machine.received.filter((l) => l.startsWith('to '))).toEqual(['to 4 2']);
		expect(sorter.state).toBe('finished');
	});

	it('the paused board refuses an answer: shown, nothing more is sent', async () => {
		const lines: string[] = [];
		const link = { name: 'x', onLine: null as ((l: string) => void) | null, onClose: null, open: async () => {}, close: async () => {}, reconnect: async () => {}, send: async (l: string) => void lines.push(l) };
		const sorter = new SortRun(link, { look: async () => seen(epic), plan });
		await sorter.start();
		link.onLine!('card ready 1');
		await go(1);
		link.onLine!("No card is waiting for a slot: the run is paused. 'resume' announces the card again.");
		await go(1);
		expect(sorter.state).toBe('paused');
		expect(sorter.message).toMatch(/did not take the answer/);
		expect(cmds(lines)).toEqual(['sort ask', 'to 4 1']);
	});

	it('a full drawer pauses instead of stopping: the card stays and is announced again', async () => {
		const machine = new MockMachine({ feedMs: 100, cycleMs: 200 });
		let full = true;
		const sorter = new SortRun(machine, { look: async () => seen(epic), plan, full: (d) => full && d === 4 }, { ...defaultRun, count: 1 });
		await machine.open();
		await sorter.start();
		await go(300);
		expect(cmds(machine.received)).toEqual(['sort ask 1', 'pause']);
		expect(machine.platform).toBe(1);
		full = false;
		await sorter.resume();
		await go(600);
		expect(machine.drawers[4]).toEqual([1]);
	});
});

describe('two looks must agree', () => {
	const feed = (list: Look[]) => {
		const q = [...list];
		return async () => q.shift() ?? seen(null);
	};

	it('takes a card read the same twice in a row', async () => {
		const look = await agreeingLook(feed([seen(epic), seen(epic)]));
		expect(look.card?.id).toBe(epic.id);
		expect(look.ms).toBe(240);
	});

	it('does not take a card when the two reads differ, and tries on', async () => {
		expect((await agreeingLook(feed([seen(epic), seen(common), seen(common)]))).card?.id).toBe('x-1');
		expect((await agreeingLook(feed([seen(epic), seen(common), seen(epic), seen(common)]))).card).toBeNull();
	});

	it('gives up after two empty reads', async () => {
		const look = await agreeingLook(feed([seen(null), seen(null), seen(epic), seen(epic)]));
		expect(look.card).toBeNull();
		expect(look.ms).toBe(240);
	});

	it('a fault counts when two looks in a row show it; one shaky picture does not stop the machine', async () => {
		expect((await agreeingLook(feed([seen(epic, ['short']), seen(epic, ['short'])]))).faults).toEqual(['short']);
		const saved = await agreeingLook(feed([seen(epic, ['short']), seen(epic), seen(epic)]));
		expect(saved.card).toBe(epic);
		expect(saved.faults).toEqual([]);
		// Seen last and never cleared: handed on, better a stop than a tilt.
		expect((await agreeingLook(feed([seen(epic), seen(epic, ['double'])]), 2)).faults).toEqual(['double']);
	});

	it('stops looking when the look is no longer wanted', async () => {
		let n = 0;
		const look = await agreeingLook(async () => (n++, seen(n % 2 ? epic : common)), 8, undefined, () => n < 3);
		expect(n).toBe(3);
		expect(look.card).toBeNull();
	});

	it('the same card twice does not count while the picture moves', async () => {
		const a = new Uint8Array(100).fill(100);
		const b = new Uint8Array(100).fill(130);
		expect(motion(a, a)).toBe(0);
		expect(motion(a, b)).toBeCloseTo(30 / 255);
		expect(steady({ ...seen(epic), thumb: a }, { ...seen(epic), thumb: b })).toBe(false);
		const looks = [{ ...seen(epic), thumb: a }, { ...seen(epic), thumb: b }, { ...seen(epic), thumb: b }];
		let n = 0;
		const got = await agreeingLook(async () => looks[n++]);
		expect(n).toBe(3);
		expect(got.card).toBe(epic);
		// It never settles: no card.
		n = 0;
		const never = await agreeingLook(async () => ({ ...seen(epic), moving: true, tag: n++ }), 4);
		expect(never.card).toBeNull();
		expect(n).toBe(4);
	});
});
