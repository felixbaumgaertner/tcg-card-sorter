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
		expect(parseLine('card done 12 slot 4 | 1795 ms')).toEqual({ kind: 'done', card: 12, slot: 4, ms: 1795, byBoard: false, count: null, run: null });
		expect(parseLine('card done 12 slot 4 | 1795 ms | 7 of 500')).toEqual({ kind: 'done', card: 12, slot: 4, ms: 1795, byBoard: false, count: 7, run: null });
		expect(parseLine('card done 12 slot 4 (rejected) | 1795 ms | 7 so far')).toMatchObject({ byBoard: true, count: 7 });
		expect(parseLine('home needed: the servos have not been set level since power-on')).toMatchObject({ kind: 'home' });
		expect(parseLine('Resuming at card 9, which still lies on the platform.')).toEqual({ kind: 'resuming', card: 9, still: true });
		expect(parseLine('card long 7 | 5.2 mm longer over sensor 1 than usual (limit 4.0): two cards may have come as one')).toMatchObject({ kind: 'long', card: 7 });
		expect(parseLine("'pair <code>' is for the phone, over Bluetooth. On USB nothing needs pairing.").kind).toBe('unpaired');
		for (const refusal of ["Not started: the sorter hub is switched off (hub 0)", 'Not started (hub 1): a card lies on the platform. Take it off first.', 'Sensor 1 sees a card: it is stuck in the rollers.', 'A card is caught under the gate (it had not fully left) and is NOT counted.', 'A card lies on the platform. Take it off first: the servos will JUMP', 'A card is still on the tilted platform and the gate is open. Take it out', 'Slot 3: the angles are not set', 'Cannot sort: the corner sensors are not calibrated.', "'resume counted' is only for a pause", 'Nothing is paused.']) expect(parseLine(refusal)).toMatchObject({ kind: 'resumeRefused' });
		expect(parseLine('LOCKED: not paired in time, connection ended')).toMatchObject({ kind: 'locked' });
		expect(parseLine('to: card number missing. Send')).toMatchObject({ kind: 'refused' });
		expect(parseLine('card done 12 slot 4')).toEqual({ kind: 'done', card: 12, slot: 4, ms: null, byBoard: false, count: null, run: null });
		expect(parseLine('card done 3 slot 10 (rejected) | 2100 ms')).toEqual({ kind: 'done', card: 3, slot: 10, ms: 2100, byBoard: true, count: null, run: null });
		expect(parseLine('PAUSED at card 3 (2 sorted, 0 rejected so far): Stopped.')).toMatchObject({ kind: 'paused', card: 3 });
		expect(parseLine('PAUSED during the drop into slot 4: x')).toMatchObject({ kind: 'paused', card: null });
		expect(parseLine('CHECK drawer 3 and its neighbours 2 and 4: card 17 left the platform after 410 ms, usual is 150 to 260 ms')).toMatchObject({ kind: 'check', card: 17, drawer: 3 });
		expect(parseLine('Run finished: 20 sorted, 1 rejected, 0 flagged, 2 pauses.')).toMatchObject({ kind: 'finished' });
		expect(parseLine('Resuming at card 5.')).toEqual({ kind: 'resuming', card: 5, still: false });
		expect(parseLine('No card is waiting for a slot.')).toMatchObject({ kind: 'refused' });
		expect(parseLine('pair: wrong code (6 digits, printed')).toMatchObject({ kind: 'locked' });
		expect(parseLine('PAUSED at card 9 (7 sorted, 1 rejected so far): Stopped.')).toMatchObject({ kind: 'paused', card: 9, count: 8 });
		expect(parseLine('Not started (hub 1): the servos are not homed. Empty the platform, then \'home\'.').kind).toBe('home');
		expect(parseLine('paired (no code needed: ble_guard is 0)')).toEqual({ kind: 'paired' });
		expect(parseLine('sorter: paused, card number 18, 17 sorted, 2 rejected, 1 flagged, 3 pauses')).toEqual({ kind: 'status', state: 'paused', card: 18, counted: 19, run: null });
		expect(parseLine('sorter: asking, card number 4, 3 of 500 done, 2 sorted, 1 rejected, 0 flagged, 0 pauses')).toMatchObject({ kind: 'status', counted: 3 });
		expect(parseLine('sorter: idle')).toEqual({ kind: 'status', state: 'idle', card: null, counted: null, run: null });
		// Round 5: the run's number, once the firmware sends it.
		expect(parseLine('sorter: paused, run 4711, card number 18, 17 sorted, 2 rejected, 1 flagged, 3 pauses')).toEqual({ kind: 'status', state: 'paused', card: 18, counted: 19, run: 4711 });
		expect(parseLine('count: 3 done, last card 4 slot 2, slots 1 2 0 0 0 0 0 0 0 0, run 4711')).toMatchObject({ kind: 'count', counted: 3, card: 4, slot: 2, run: 4711 });
		expect(parseLine('count: run 4711, 3 done, last card 4 slot 2, slots 1 2 0 0 0 0 0 0 0 0')).toMatchObject({ kind: 'count', counted: 3, card: 4, slot: 2, run: 4711 });
		expect(parseLine('count: 3 done, last card 4 slot 2, slots 1 2 0 0 0 0 0 0 0 0')).toMatchObject({ kind: 'count', run: null });
		expect(parseLine('cards per slot since power-on: 1 2 3 4 5 | 6 7 8 9 10')).toEqual({ kind: 'slots', perSlot: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
		expect(parseLine('count: 12 done, last card 15 slot 3, slots 1 2 3 0 0 0 0 0 0 6')).toEqual({ kind: 'count', counted: 12, card: 15, slot: 3, perSlot: [0, 1, 2, 3, 0, 0, 0, 0, 0, 0, 6], run: null });
		expect(parseLine('card undone 9 slot 3 | 8 so far')).toEqual({ kind: 'undone', card: 9, slot: 3, count: 8, run: null });
		expect(parseLine('to: card 7 is not the waiting card (9).')).toEqual({ kind: 'refused', text: 'to: card 7 is not the waiting card (9).', card: 7 });
		for (const refusal of ['The servos are still moving. Wait a moment.', "Not while a motor is running. Type 'stop' first.", "Sorting is running. Type 'stop' first.", "Already paused. 'resume' goes on.", "A sort is paused: 'resume' levels", 'No sort is paused.', 'Use: resume   or   resume counted']) expect(parseLine(refusal)).toMatchObject({ kind: 'resumeRefused' });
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

	async function machine(options: ConstructorParameters<typeof MockMachine>[0] = {}) {
		// Like typing on USB (`to` without a card number) unless the test pairs as a phone does.
		const m = new MockMachine({ runIds: false, proto: null, feedMs: 100, cycleMs: 200, askToMs: 1000, stack: 5, usb: !options.pairCode, ...options });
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
		expect(lines.slice(2)).toEqual(['PAUSED at card 1 (0 sorted, 0 rejected so far): Stopped.', "  'resume' goes on; a new 'sort' starts afresh."]);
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
		expect(lines.at(-1)).toMatch(/^PAUSED at card 1 .*did not leave the platform at the first tilt \(no retry\)\. Take it out from the top \(or out of the slot mouth or the pipe\), back on the stack, then 'resume'\./);
		// The card still hangs on the tilted platform: resume is refused until it is taken out.
		await m.send('resume');
		await go(1);
		expect(lines.at(-1)).toMatch(/^A card is still read at the tilted platform and the gate is open/);
		expect(m.paused).toBe(true);
		m.takeCardOff();
		m.options.faults = { ...m.options.faults, stuck: 0, stillSeen: 1 };
		await m.send('resume');
		await go(1);
		// The card that did not leave is gone: the board asks once whether it was taken out or fell.
		expect(lines.at(-1)).toMatch(/^PAUSED at card \d+ .*The card is gone from the platform\. If it is in drawer \d+ now \(fell, or put there by hand\): 'resume counted'\. If it is back on the stack: 'resume' again\./);
		await m.send('resume');
		await go(101);
		await m.send('to 2');
		await go(201);
		expect(lines.at(-1)).toMatch(/NOT counted/);
		m.options.faults = { ...m.options.faults, stillSeen: 0, jam: 1 };
		// The board never moves a card by itself: forgotten on the platform, it pauses again.
		await m.send('resume');
		await go(1);
		expect(lines.at(-2)).toMatch(/A card is read at the platform \(on it, in a slot mouth or in the pipe: look in from above\), so no new card is fed/);
		m.takeCardOff();
		await m.send('resume');
		await go(101);
		expect(lines.at(-1)).toMatch(/No card reached the platform/);
		m.options.faults = { ...m.options.faults, jam: 0 };
		await m.send('resume');
		await go(101);
		await m.send('to 2');
		await go(301);
		expect(lines.at(-1)).toMatch(/^PAUSED at card 6 \(1 sorted, 0 rejected so far\): The feeder stopped/);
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

	it('rule R2: an odd leaving time prints CHECK and pauses; the card is NOT counted before the pause (firmware 51cef40)', async () => {
		const { m, lines } = await machine({ faults: { odd: 1 } });
		await m.send('sort ask 2');
		await go(101);
		await m.send('to 3');
		await go(201);
		expect(lines.slice(2)).toEqual([
			'CHECK drawer 3 and its neighbours 2 and 4: card 1 left the platform after 410 ms, usual is 150 to 260 ms',
			expect.stringMatching(/^PAUSED at card 1 \(0 sorted, 0 rejected so far\): The card left at an unusual time \(line above\) and is NOT counted yet/),
			"  Platform and gate stay as they are. A card found outside the drawers: back on the stack, then 'resume'. None found (it is in drawer 3): 'resume counted'."
		]);
		expect(m.counted).toBe(0);
		m.options.faults = { ...m.options.faults, odd: 0 };
		// a plain 'resume' asks once where the card is; 'resume counted' counts it
		await m.send('resume');
		await go(1);
		expect(lines.at(-1)).toMatch(/^PAUSED at card 1 \(0 sorted, 0 rejected so far\): The card is gone from the platform\. If it is in drawer 3 now/);
		await m.send('resume counted');
		await go(101);
		expect(lines.slice(-4)).toEqual(['Card 1 is taken as lying in slot 3.', 'card done 1 slot 3 | 200 ms | 1 of 2', 'Resuming at card 2.', 'card ready 2']);
		expect(m.counted).toBe(1);
	});

	it('firmware 51cef40: `slot n` with far_chk 0 is refused (far_off_ok 0) or warns first (far_off_ok 1)', async () => {
		const a = await machine({ farOff: 'refuse' });
		a.m.platform = 77;
		await a.m.send('slot 3');
		await go(300);
		expect(a.lines.at(-1)).toMatch(/^Not dropped: far_chk is 0\. .* Nothing moved\.$/);
		expect(a.m.platform).toBe(77);
		expect(a.m.drawers[3]).toEqual([]);
		const b = await machine({ farOff: 'ok' });
		b.m.platform = 78;
		await b.m.send('slot 3');
		await go(300);
		expect(b.lines.some((l) => /^WARNING: far_chk 0 \(far_off_ok 1\): a card hanging in the slot mouth is NOT noticed and the gate closes on it\./.test(l))).toBe(true);
		expect(b.m.drawers[3]).toEqual([78]);
	});

	it('pairing code: nothing but pair and stop before it, three wrong codes end the connection', async () => {
		const { m, lines } = await machine({ pairCode: '471100' });
		await m.send('sort ask');
		await go(1);
		expect(lines[0]).toMatch(/^LOCKED\. Send 'pair <code>' first/);
		await m.send('pair 123456');
		await m.send('pair 471100');
		await go(1);
		expect(lines.slice(1)).toEqual(["pair: wrong code (6 digits, printed on the USB line at start-up; 'ble' on USB shows it)", 'paired']);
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
		expect(lines.at(-1)).toMatch(/^LOCKED\. Send/);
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
		// After power-on the servos are limp: `home` alone moves nothing, the owner levels them by hand.
		await m.send('home');
		await go(1);
		expect(lines.at(-1)).toMatch(/^home: nobody knows where the servos stand .*'home level'/);
		expect(parseLine(lines.at(-1)!).kind).toBe('level');
		await m.send('sort ask 1');
		await go(1);
		expect(lines.at(-1)).toMatch(/^home needed:/);
		await m.send('home level');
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
		expect(lines.slice(-4)).toEqual(['Card 1 is taken as lying in slot 2.', 'card done 1 slot 2 | 200 ms | 1 of 2', 'Resuming at card 2.', 'card ready 2']);
		expect(m.drawers[2]).toEqual([1]);
		await m.send('stop');
		await m.send('drop');
		await go(1);
		expect(lines.at(-1)).toMatch(/^The paused run is forgotten/);
		expect(m.paused).toBe(false);
	});

	it('pairing as the board does it: 6 digits, lock-out that doubles, 30 s to pair', async () => {
		const { m, lines } = await machine({ pairCode: '471100' });
		let closed = 0;
		m.onClose = () => closed++;
		for (const code of ['4711', '4711000', '000000']) await m.send(`pair ${code}`);
		await go(1);
		expect(lines.slice(0, 3).map((l) => l.slice(0, 12))).toEqual(['pair: wrong ', 'pair: wrong ', 'LOCKED: wron']);
		expect(lines[2]).toBe('LOCKED: wrong code three times, wait 30 s');
		expect(closed).toBe(1);
		// During the lock even the right code is refused and the link ended.
		await m.reconnect();
		await m.send('pair 471100');
		await go(1);
		expect(lines.at(-1)).toMatch(/^LOCKED: too many wrong codes, wait \d+ s/);
		expect(closed).toBe(2);
		await go(30_000);
		await m.reconnect();
		await m.send('pair 471100');
		await m.send('pair 471100');
		await go(1);
		expect(lines.slice(-2)).toEqual(['paired', 'paired']);
		// A phone that connects and does not pair is put out after 30 s.
		await m.reconnect();
		await go(30_001);
		expect(lines.at(-1)).toBe('LOCKED: not paired in time, connection ended');
		expect(closed).toBe(3);
		// Without the guard any `pair` gets the long answer.
		const open = await machine({ pairCode: null });
		await open.m.send('pair 1');
		await go(1);
		expect(open.lines).toEqual(['paired (no code needed: ble_guard is 0)']);
	});

	it('home, pause, drop and stop answer as the console does', async () => {
		const { m, lines } = await machine({ needHome: true, homeMs: 400 });
		const say = async (line: string) => (await m.send(line), await go(1), lines.at(-1));
		expect(await say('drop')).toBe('No sort is paused.');
		expect(await say('pause')).toBe('Nothing to pause: no sort is running.');
		expect(await say('resume')).toBe('Nothing is paused.');
		expect(await say('resume now')).toBe('Use: resume   or   resume counted');
		expect(await say('home')).toMatch(/^home: nobody knows/);
		expect(await say('home level')).toMatch(/^First 'home' since power-on/);
		expect(await say('sort ask')).toBe('The servos are still moving. Wait a moment.');
		await go(400);
		await m.send('sort ask');
		await go(50);
		expect(await say('home')).toMatch(/^Not while a motor is running/);
		expect(await say('sort ask')).toBe("Sorting is running. Type 'stop' first.");
		expect(await say('drop')).toBe("Sorting is running. Type 'stop' first.");
		await go(60); // card ready 1
		await m.send('pause');
		await go(1);
		expect(lines.at(-1)).toBe('PAUSED at card 1 (0 sorted, 0 rejected so far): Paused on request.');
		expect(await say('pause')).toBe("Already paused. 'resume' goes on.");
		expect(await say('home')).toMatch(/^A sort is paused: 'resume' levels/);
		expect(await say('to 3 1')).toMatch(/^No card is waiting for a slot: the run is paused/);
		expect(await say('to 3.7 5')).toMatch(/^No card is waiting/);
	});

	it('a stop while a card is fed: the hint, and one more pause at resume', async () => {
		const { m, lines } = await machine();
		await m.send('sort ask');
		await go(50);
		await m.send('stop');
		await go(1);
		expect(lines.slice(-2)).toEqual([
			"  A card was on its way: take it off the platform or out of the rollers (look into the pipe too) and put it back on the stack before 'resume'.",
			"  'resume' goes on; a new 'sort' starts afresh."
		]);
		await m.send('resume');
		await go(1);
		expect(lines.at(-1)).toMatch(/^PAUSED at card 2 .*A card was on its way when the run stopped/);
		await m.send('resume');
		await go(101);
		expect(lines.at(-1)).toBe('card ready 3');
		expect(m.stack).toHaveLength(4);
	});

	it('the card moves while it waits or during the tilt: own reject, or a pause with the gate shut', async () => {
		const a = await machine({ faults: { movedTilt: 1 }, rejectSlot: 10 });
		await a.m.send('sort ask 1');
		await go(101);
		await a.m.send('to 4');
		await go(400);
		expect(a.lines.slice(2)).toEqual(['card 1 moved on the platform before the gate opened: rejected into slot 10', 'card done 1 slot 10 (rejected) | 200 ms | 1 of 1', 'Run finished: 0 sorted, 1 rejected, 0 flagged, 0 pauses.']);
		expect(a.m.drawers[4]).toEqual([]);
		const b = await machine({ faults: { movedAsk: 1 } });
		await b.m.send('sort ask 1');
		await go(110);
		expect(b.lines.at(-1)).toMatch(/^PAUSED at card 1 .*The card moved before the gate opened \(left corner sensor went empty\)\. Gate NOT opened, platform level\./);
		await b.m.send('to 4');
		await go(1);
		expect(b.lines.at(-1)).toBe('No card is waiting for a slot.');
	});

	it('probation (firmware 51cef40): the card counted last is read again before the next feed: un-counted, paused at that card', async () => {
		const { m, lines } = await machine({ faults: { fallLate: 1 }, hasCount: true });
		await m.send('sort ask 2');
		await go(101);
		await m.send('to 3');
		await go(201);
		expect(lines.slice(-3)).toEqual([
			'card done 1 slot 3 | 200 ms | 1 of 2',
			'card undone 1 slot 3 | 0 of 2',
			"PAUSED at card 1 (0 sorted, 0 rejected so far): Card 1 is read at the platform again: it is NOT counted any more. Take it out (platform, slot mouth, or pipe: look in from above), back on the stack, then 'resume'."
		]);
		expect(m.drawers[3]).toEqual([]);
		expect(m.platform).toBe(1);
		expect(m.counted).toBe(0);
		await m.send('status');
		await m.send('count');
		await go(1);
		expect(lines.slice(-4)).toEqual(['sorter: paused, card number 1, 0 of 2 done, 0 sorted, 0 rejected, 0 flagged, 1 pause', 'drawers: 0 0 0 0 0 0 0 0 0 0 | full at 98 98 98 98 98 98 98 98 98 98', 'cards per slot since power-on: 0 0 0 0 0 | 0 0 0 0 0', 'count: 0 done, last card 0 slot 0, slots 0 0 0 0 0 0 0 0 0 0']);
	});

	it('protocol lines overtake ordinary ones; lost ordinary lines are reported', async () => {
		const { m, lines } = await machine({ lateMs: 200 });
		await m.send('sort ask');
		await go(101);
		expect(lines).toEqual(['card ready 1']); // "Sorting until stopped..." is still on its way
		await go(110);
		expect(lines[1]).toMatch(/^Sorting until stopped/);
		const lossy = await machine({ faults: { lostLine: 1 } });
		await lossy.m.send('sort ask');
		await go(101);
		lossy.m.options.faults = { ...lossy.m.options.faults, lostLine: 0 };
		await lossy.m.send('status');
		await go(1);
		expect(lossy.lines.slice(0, 2)).toEqual(['card ready 1', '(Bluetooth: 1 lines lost, the phone took them too slowly)']);
	});

	it('a reset of the board: numbers start at 1 again, home is needed, nothing is paused', async () => {
		const { m, lines } = await machine({ needHome: true });
		await m.send('home');
		await m.send('sort ask');
		await go(101);
		let closed = false;
		m.onClose = () => (closed = true);
		m.reset();
		expect(closed).toBe(true);
		await m.reconnect();
		await m.send('resume');
		await go(1);
		expect(lines.at(-1)).toBe('Nothing is paused.');
		await m.send('sort ask');
		await go(1);
		expect(lines.at(-1)).toMatch(/^home needed:/);
	});

	it('lines cut into Bluetooth packets anywhere come out whole', async () => {
		const { m, lines } = await machine({ faults: { odd: 1 } });
		const whole: string[] = [];
		const buffer = new LineBuffer();
		const enc = new TextEncoder();
		let carry = new Uint8Array(0);
		// Every line is cut into pieces of 20 bytes that also hold the start of the next line.
		m.onLine = (l) => {
			lines.push(l);
			const bytes = new Uint8Array([...carry, ...enc.encode(l + '\r\n')]);
			let at = 0;
			for (; at + 20 <= bytes.length; at += 20) whole.push(...buffer.push(bytes.slice(at, at + 20)));
			carry = bytes.slice(at);
		};
		await m.send('sort ask 2');
		await go(101);
		await m.send('to 3');
		await go(300);
		whole.push(...buffer.push(carry));
		expect(whole).toEqual(lines);
		expect(lines.length).toBeGreaterThan(3);
	});

	it('a stop just after the card left: PAUSED first, counted after it; taken back if the card shows again', async () => {
		const { m, lines } = await machine({ faults: { slidBack: 1 } });
		await m.send('sort ask 3');
		await go(101);
		await m.send('to 3');
		await go(160); // the card has left (0.7 of the cycle), the platform is not level yet
		await m.send('stop');
		await go(1);
		expect(lines.slice(-3)).toEqual(['PAUSED at card 1 (0 sorted, 0 rejected so far): Stopped.', '  Card 1 had just left for slot 3: it is counted in a moment if it stays away (a line follows).', "  'resume' goes on; a new 'sort' starts afresh."]);
		await go(80);
		expect(lines.slice(-2)).toEqual(['Card 1 had left for slot 3 before the stop: it is counted. If it still hangs in the mouth of slot 3, push it down into slot 3.', 'card done 1 slot 3 | 200 ms | 1 of 3']);
		expect(m.drawers[3]).toEqual([1]);
		await m.send('resume');
		await go(1);
		expect(lines).toContain('card undone 1 slot 3 | 0 of 3');
		expect(lines.at(-1)).toMatch(/is NOT counted any more/);
		expect(m.counted).toBe(0);
		await m.send('count');
		await go(1);
		expect(lines.at(-1)).toBe('count: 0 done, last card 0 slot 0, slots 0 0 0 0 0 0 0 0 0 0');
	});

	it('a stop while the gate opens: the hint names "resume counted", which is then allowed', async () => {
		const { m, lines } = await machine();
		await m.send('sort ask 3');
		await go(101);
		await m.send('to 3');
		await go(50);
		await m.send('stop');
		await go(1);
		expect(lines.at(-2)).toMatch(/^  Card 1 was leaving for slot 3 when the run stopped\. If it has fallen into slot 3: 'resume counted'/);
		await m.send('resume');
		await go(1);
		expect(lines.at(-1)).toMatch(/^A card is still read at the tilted platform and the gate is open/);
		m.fellIn();
		await m.send('resume counted');
		await go(1);
		expect(lines).toContain('card done 1 slot 3 | 200 ms | 1 of 3');
		expect(m.drawers[3]).toEqual([1]);
	});

	it("'pause' while a card is on its way in: the card is not announced until 'resume'", async () => {
		const { m, lines } = await machine();
		await m.send('sort ask');
		await go(50);
		await m.send('pause');
		await go(100);
		expect(lines.filter((l) => l.startsWith('card ready'))).toEqual([]);
		expect(lines.at(-1)).toBe('PAUSED at card 1 (0 sorted, 0 rejected so far): Paused on request.');
		await m.send('resume');
		await go(1);
		expect(lines.slice(-2)).toEqual(['Resuming at card 2, which still lies on the platform.', 'card ready 2']);
	});
});
