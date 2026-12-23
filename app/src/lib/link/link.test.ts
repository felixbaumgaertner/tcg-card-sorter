import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { packets, UART_SERVICE } from './ble';
import { command, LineBuffer, parseLine } from './link';
import { MockMachine } from './mock';

describe('lines from the machine', () => {
	it('are put together from pieces', () => {
		const b = new LineBuffer();
		expect(b.push('card re')).toEqual([]);
		expect(b.push('ady 3\r\ncard done 3 slot 7 | 1840 ms\nPAU')).toEqual(['card ready 3', 'card done 3 slot 7 | 1840 ms']);
		expect(b.push(new TextEncoder().encode('SED x\n\n'))).toEqual(['PAUSED x']);
	});

	it('are understood', () => {
		expect(parseLine('card ready 12')).toEqual({ kind: 'ready', card: 12 });
		expect(parseLine('> card ready 1')).toEqual({ kind: 'ready', card: 1 });
		expect(parseLine('card done 12 slot 4 | 1795 ms')).toEqual({ kind: 'done', card: 12, slot: 4, ms: 1795, byBoard: false, count: null });
		expect(parseLine('card done 12 slot 4 | 1795 ms | 7 of 500')).toEqual({ kind: 'done', card: 12, slot: 4, ms: 1795, byBoard: false, count: 7 });
		expect(parseLine('card done 12 slot 4 (rejected) | 1795 ms | 7 so far')).toMatchObject({ byBoard: true, count: 7 });
		expect(parseLine('home needed: the servos have not been set level since power-on')).toMatchObject({ kind: 'home' });
		expect(parseLine('Resuming at card 9, which still lies on the platform.')).toEqual({ kind: 'resuming', card: 9 });
		for (const refusal of ['A card is still on the tilted platform and the gate is open. Take it out', 'Slot 3: the angles are not set', 'Cannot sort: the corner sensors are not calibrated.', "'resume counted' is only for a pause", 'Nothing is paused.']) expect(parseLine(refusal)).toMatchObject({ kind: 'resumeRefused' });
		expect(parseLine('LOCKED: not paired in time, connection ended')).toMatchObject({ kind: 'locked' });
		expect(parseLine('to: card number missing. Send')).toMatchObject({ kind: 'refused' });
		expect(parseLine('card done 12 slot 4')).toEqual({ kind: 'done', card: 12, slot: 4, ms: null, byBoard: false, count: null });
		expect(parseLine('card done 3 slot 10 (rejected) | 2100 ms')).toEqual({ kind: 'done', card: 3, slot: 10, ms: 2100, byBoard: true, count: null });
		expect(parseLine('PAUSED at card 3 (2 sorted, 0 rejected so far): Stopped.')).toMatchObject({ kind: 'paused', card: 3 });
		expect(parseLine('PAUSED during the drop into slot 4: x')).toMatchObject({ kind: 'paused', card: null });
		expect(parseLine('CHECK drawer 3 and its neighbours 2 and 4: card 17 left the platform after 410 ms, usual is 150 to 260 ms')).toMatchObject({ kind: 'check', card: 17, drawer: 3 });
		expect(parseLine('Run finished: 20 sorted, 1 rejected, 0 flagged, 2 pauses.')).toMatchObject({ kind: 'finished' });
		expect(parseLine('Resuming at card 5.')).toEqual({ kind: 'resuming', card: 5 });
		expect(parseLine('No card is waiting for a slot.')).toMatchObject({ kind: 'refused' });
		expect(parseLine('pair refused: wrong code (1 of 3)')).toMatchObject({ kind: 'locked' });
		expect(parseLine("not paired: send 'pair <code>' first")).toMatchObject({ kind: 'locked' });
		expect(parseLine('not paired in time: connection ended')).toMatchObject({ kind: 'locked' });
		expect(parseLine('(Bluetooth: 3 lines lost, the phone took them too slowly)')).toMatchObject({ kind: 'lost', lines: 3 });
		expect(parseLine('paired')).toEqual({ kind: 'paired' });
		expect(parseLine('card ready soon')).toMatchObject({ kind: 'other' });
		expect(parseLine('slot 4 plat 50.0')).toMatchObject({ kind: 'other' });
	});

	it('commands are spelled as the firmware wants them', () => {
		expect(command.start()).toBe('sort ask');
		expect(command.start(50)).toBe('sort ask 50');
		expect(command.to(7, 31)).toBe('to 7 31');
		expect(command.pair('4711')).toBe('pair 4711');
		expect(command.resume()).toBe('resume');
		expect(command.stop()).toBe('stop');
	});
});

describe('Bluetooth packets', () => {
	it('cut a line into pieces of 20 bytes with a line end', () => {
		const p = packets('to 10');
		expect(p).toHaveLength(1);
		expect(new TextDecoder().decode(p[0])).toBe('to 10\n');
		const long = packets('x'.repeat(45));
		expect(long.map((q) => q.length)).toEqual([20, 20, 6]);
		expect(UART_SERVICE).toMatch(/^6e400001/);
	});
});

describe('pretend machine', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	async function machine(options = {}) {
		const m = new MockMachine({ feedMs: 100, cycleMs: 200, askToMs: 1000, stack: 5, ...options });
		const lines: string[] = [];
		m.onLine = (l) => lines.push(l);
		await m.open();
		return { m, lines };
	}
	const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);

	it('feeds, waits for a slot, drops, feeds the next, and says when the run is over', async () => {
		const { m, lines } = await machine();
		await m.send('sort ask 2');
		await go(101);
		expect(lines).toEqual(["Sorting 2 cards; each waits for 'to <slot>'.", 'card ready 1']);
		await m.send('to 4');
		await go(201);
		expect(lines[2]).toBe('card done 1 slot 4 | 200 ms | 1 of 2');
		await go(101);
		expect(lines[3]).toBe('card ready 2');
		await m.send('to 10 2');
		await go(400);
		expect(lines.slice(4)).toEqual(['card done 2 slot 10 | 200 ms | 2 of 2', 'Run finished: 2 sorted, 0 rejected, 0 flagged, 0 pauses.']);
		expect(m.drawers[4]).toEqual([1]);
		expect(m.drawers[10]).toEqual([2]);
		expect(m.stack).toEqual([5, 4, 3]);
	});

	it('pauses when no slot is named in time, and still takes one afterwards', async () => {
		const { m, lines } = await machine();
		await m.send('sort ask');
		await go(1200);
		expect(lines[2]).toMatch(/^PAUSED at card 1 \(0 sorted, 0 rejected so far\): No slot was named/);
		await m.send('to 3');
		await go(201);
		expect(lines[3]).toBe('card done 1 slot 3 | 200 ms | 1 so far');
		expect(m.answered[0]).toMatchObject({ afterTimeout: true });
	});

	it('stop pauses; resume feeds the card again under a new number', async () => {
		const { m, lines } = await machine();
		await m.send('sort ask');
		await go(101);
		await m.send('stop');
		await go(1);
		expect(lines.slice(2)).toEqual(['PAUSED at card 1 (0 sorted, 0 rejected so far): Stopped.', "  'resume' goes on with the same card number; a new 'sort' starts afresh."]);
		await m.send('resume');
		await go(101);
		expect(lines.slice(4)).toEqual(['Resuming at card 2, which still lies on the platform.', 'card ready 2']);
		// The same card, never moved.
		expect(m.platform).toBe(1);
	});

	it('refuses a wrong slot, a slot when no card waits, and an answer for another card', async () => {
		const { m, lines } = await machine();
		await m.send('to 3');
		await go(1);
		expect(lines[0]).toBe('No card is waiting for a slot.');
		await m.send('sort ask');
		await go(101);
		await m.send('to 11');
		await m.send('to 3 7');
		await go(1);
		expect(lines.slice(3)).toEqual(['Slots are numbered 1 to 10 (1-5 L side, 6-10 R side).', 'to: card 7 is not the waiting card (1).']);
		expect(m.dropped).toEqual([]);
		expect(m.refused).toHaveLength(3);
	});

	it('pauses on a stuck card, on a card still seen, on a jam and on an empty stack', async () => {
		const { m, lines } = await machine({ stack: 1, faults: { stuck: 1 } });
		await m.send('sort ask');
		await go(101);
		await m.send('to 2');
		await go(201);
		expect(lines.at(-1)).toMatch(/^PAUSED at card 1 .*did not leave the platform/);
		// The card still hangs on the tilted platform: resume is refused until it is taken out.
		await m.send('resume');
		await go(1);
		expect(lines.at(-1)).toMatch(/^A card is still on the tilted platform/);
		expect(m.paused).toBe(true);
		m.takeCardOff();
		m.options.faults = { ...m.options.faults, stuck: 0, stillSeen: 1 };
		await m.send('resume');
		await go(101);
		await m.send('to 2');
		await go(201);
		expect(lines.at(-1)).toMatch(/NOT counted/);
		m.options.faults = { ...m.options.faults, stillSeen: 0, jam: 1 };
		await m.send('resume');
		await go(101);
		expect(lines.at(-1)).toMatch(/No card reached the platform/);
		m.options.faults = { ...m.options.faults, jam: 0 };
		await m.send('resume');
		await go(101);
		await m.send('to 2');
		await go(301);
		expect(lines.at(-1)).toMatch(/^PAUSED at card 5 \(1 sorted, 0 rejected so far\): The feeder stopped/);
		expect(m.drawers[2]).toEqual([1]);
	});

	it('a card that does not lie flat pauses, or goes to the board\'s own reject slot', async () => {
		const a = await machine({ faults: { notFlat: 1 } });
		await a.m.send('sort ask');
		await go(101);
		expect(a.lines.at(-1)).toMatch(/lies crooked or short/);
		const b = await machine({ faults: { notFlat: 1 }, rejectSlot: 10 });
		await b.m.send('sort ask 1');
		await go(400);
		expect(b.lines.slice(1)).toEqual([
			'card 1 does not lie flat (left corner sees a card, right corner empty): rejected into slot 10',
			'card done 1 slot 10 (rejected) | 200 ms | 1 of 1',
			'Run finished: 0 sorted, 1 rejected, 0 flagged, 0 pauses.'
		]);
	});

	it('rule R2: an odd leaving time prints CHECK, counts the card, and pauses', async () => {
		const { m, lines } = await machine({ faults: { odd: 1 } });
		await m.send('sort ask 2');
		await go(101);
		await m.send('to 3');
		await go(201);
		expect(lines.slice(2)).toEqual([
			'CHECK drawer 3 and its neighbours 2 and 4: card 1 left the platform after 410 ms, usual is 150 to 260 ms',
			'card done 1 slot 3 | 200 ms | 1 of 2',
			expect.stringMatching(/^PAUSED at card 1 \(1 sorted, 0 rejected so far\): The card left at an unusual time/)
		]);
		m.options.faults = { ...m.options.faults, odd: 0 };
		await m.send('resume');
		await go(101);
		expect(lines.slice(5)).toEqual(['Resuming at card 2.', 'card ready 2']);
	});

	it('pairing code: nothing but pair and stop before it, three wrong codes end the connection', async () => {
		const { m, lines } = await machine({ pairCode: '471100' });
		await m.send('sort ask');
		await go(1);
		expect(lines[0]).toMatch(/^not paired/);
		await m.send('pair 123456');
		await m.send('pair 471100');
		await go(1);
		expect(lines.slice(1)).toEqual(['pair refused: wrong code (1 of 3)', 'paired']);
		let closed = '';
		m.onClose = (why) => (closed = why);
		await m.reconnect();
		for (let i = 0; i < 3; i++) await m.send('pair 000000');
		await go(1);
		expect(closed).toMatch(/lost/);
		await expect(m.send('pair 471100')).rejects.toThrow();
	});

	it('lost connection: a waiting card pauses at once and is announced again after pair and resume', async () => {
		const { m, lines } = await machine({ pairCode: '471100' });
		await m.send('pair 471100');
		await m.send('sort ask');
		await go(101);
		expect(lines.at(-1)).toBe('card ready 1');
		m.onClose = () => {};
		m.drop();
		expect(m.paused).toBe(true);
		await m.reconnect();
		await m.send('resume');
		await go(1);
		expect(lines.at(-1)).toMatch(/^not paired/);
		await m.send('pair 471100');
		await m.send('resume');
		await go(1);
		expect(lines.slice(-2)).toEqual(['Resuming at card 2, which still lies on the platform.', 'card ready 2']);
		// The same physical card: it was never taken off.
		expect(m.platform).toBe(1);
		expect(m.stack).toHaveLength(4);
	});

	it('lost connection while a card drops: the card is finished, then the run pauses', async () => {
		const { m, lines } = await machine();
		await m.send('sort ask');
		await go(101);
		await m.send('to 6');
		await go(50);
		m.onClose = () => {};
		m.drop();
		expect(m.paused).toBe(false);
		await go(300);
		expect(m.paused).toBe(true);
		expect(m.drawers[6]).toEqual([1]);
		expect(m.platform).toBeNull();
		await m.reconnect();
		await m.send('resume');
		await go(101);
		expect(lines.slice(-2)).toEqual(['Resuming at card 2.', 'card ready 2']);
	});

	it('lost connection while a card is fed: it arrives, then the run pauses with the card waiting', async () => {
		const { m } = await machine();
		await m.send('sort ask');
		await go(50);
		m.onClose = () => {};
		m.drop();
		await go(100);
		expect(m.paused).toBe(true);
		expect(m.platform).toBe(1);
	});

	it('after power-on everything waits for home; card numbers never start again', async () => {
		const { m, lines } = await machine({ needHome: true });
		await m.send('sort ask 1');
		await go(1);
		expect(lines.at(-1)).toMatch(/^home needed:/);
		await m.send('home');
		await m.send('sort ask 1');
		await go(101);
		await m.send('to 2 1');
		await go(400);
		expect(lines.at(-1)).toMatch(/^Run finished/);
		await m.send('sort ask 1');
		await go(101);
		expect(lines.at(-1)).toBe('card ready 2');
		await m.send('to 2 1');
		await go(1);
		expect(lines.at(-1)).toBe('to: card 1 is not the waiting card (2).');
	});

	it('over Bluetooth the card number must be in the answer', async () => {
		const { m, lines } = await machine({ pairCode: '471100' });
		await m.send('pair 471100');
		await m.send('sort ask');
		await go(101);
		await m.send('to 3');
		await go(1);
		expect(lines.at(-1)).toMatch(/^to: card number missing/);
		expect(m.dropped).toEqual([]);
	});

	it('resume counted: only after "did not leave" with the card gone; drop forgets the run', async () => {
		const { m, lines } = await machine({ faults: { stuck: 1 } });
		await m.send('sort ask 2');
		await go(101);
		await m.send('resume counted');
		await go(1);
		expect(lines.at(-1)).toBe('Nothing is paused.');
		await m.send('to 2 1');
		await go(201);
		m.fellIn();
		m.options.faults = { ...m.options.faults, stuck: 0 };
		await m.send('resume counted');
		await go(101);
		expect(lines.slice(-4)).toEqual(['Card 1 is taken as fallen into slot 2.', 'card done 1 slot 2 | 200 ms | 1 of 2', 'Resuming at card 2.', 'card ready 2']);
		expect(m.drawers[2]).toEqual([1]);
		await m.send('stop');
		await m.send('drop');
		await go(1);
		expect(lines.at(-1)).toMatch(/^The paused run is forgotten/);
		expect(m.paused).toBe(false);
	});
});
