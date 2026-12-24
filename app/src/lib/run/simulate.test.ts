import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cards } from '../cards';
import sample from '../data/prices.sample.json';
import { defaultSettings, passBySet, type Mode, type Prices } from '../sort/planner';
import { buildSim, type SimOptions } from './simulate';

const quietMachine = { notFlat: 0, jam: 0, stuck: 0, odd: 0, stillSeen: 0, movedAsk: 0, movedTilt: 0, slidBack: 0, lostLine: 0 };

async function play(options: Partial<SimOptions> & { cards: number; mode: Mode }) {
	const settings = options.settings ?? defaultSettings();
	if (options.mode === 'setnum' && !settings.setnum.rows.length) settings.setnum.rows = passBySet(['OGN', 'SFD', 'UNL', 'VEN', 'RAD'], settings);
	const sim = buildSim({ list: cards, settings, prices: sample as Prices, ...options });
	await sim.start();
	// Pretend clock: step until the run is over (or far too long).
	for (let i = 0; i < 400_000 && !sim.done(); i++) await vi.advanceTimersByTimeAsync(25);
	return { sim, report: sim.report() };
}

describe('whole runs against the pretend machine, with faults', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('500 cards, every kind of fault: nothing wrong is ever sent, no card is lost, counts agree', { timeout: 120_000 }, async () => {
		const { report } = await play({ cards: 500, mode: 'rarity', seed: 11 });
		if (process.env.REPORT) console.log(JSON.stringify(report, null, 1));
		expect(report.violations).toEqual([]);
		expect(report.finished).toBe(true);
		expect(report.left).toBe(0);
		expect(report.sorted + report.rejected).toBe(500);
		// The faults really happened.
		expect(report.pauses).toBeGreaterThan(20);
		expect(report.drops).toBeGreaterThan(0);
		expect(report.timeouts).toBeGreaterThan(0);
		expect(report.rejected).toBeGreaterThan(5);
	});

	it('the same for every sort mode and several seeds', { timeout: 300_000 }, async () => {
		let pauses = 0;
		for (const mode of ['domain', 'rarity', 'value', 'setnum'] as Mode[]) {
			for (const seed of [1, 2, 3]) {
				const { report } = await play({ cards: 200, mode, seed });
				expect(report.violations, `${mode} seed ${seed}`).toEqual([]);
				expect(report.finished, `${mode} seed ${seed}`).toBe(true);
				expect(report.left).toBe(0);
				pauses += report.pauses;
			}
		}
		expect(pauses).toBeGreaterThan(100);
	});

	it('with the board\'s own reject slot, without a pairing code, faults sent to the reject drawer', { timeout: 120_000 }, async () => {
		const { report, sim } = await play({ cards: 300, mode: 'domain', seed: 5, rejectSlot: 10, pairCode: null, onFault: 'reject' });
		expect(report.violations).toEqual([]);
		expect(report.finished).toBe(true);
		expect(sim.machine.dropped.some((d) => d.byBoard)).toBe(true);
	});

	it('without a reject drawer every doubtful card stops the machine instead', { timeout: 120_000 }, async () => {
		const settings = { ...defaultSettings(), rejectDrawer: 0 };
		// Unlisted cards can never leave the platform then, so none are dealt.
		const { report, sim } = await play({ cards: 120, mode: 'rarity', seed: 9, settings, eyes: { unread: 0.05, misread: 0.03, unlisted: 0, crooked: 0.02, double: 0.01, slow: 0.02, drop: 0.01, shakeMs: 0, pause: 0.01, dropLater: 0.03 } });
		expect(report.violations).toEqual([]);
		expect(report.finished).toBe(true);
		expect(sim.machine.received.some((l) => l === 'stop')).toBe(true);
	});

	it('a clean run has no pauses and sorts every listed card', { timeout: 60_000 }, async () => {
		const none = { unread: 0, misread: 0, unlisted: 0, crooked: 0, double: 0, slow: 0, drop: 0, shakeMs: 0, pause: 0, dropLater: 0 };
		const { report } = await play({ cards: 300, mode: 'rarity', seed: 3, eyes: none, machine: quietMachine });
		expect(report).toMatchObject({ violations: [], pauses: 0, sorted: 300, rejected: 0, finished: true, finishedLine: 'Run finished: 300 sorted, 0 rejected, 0 flagged, 0 pauses.' });
	});

	it('a shaking picture after each card costs looks, never a wrong drawer', { timeout: 120_000 }, async () => {
		const none = { unread: 0, misread: 0, unlisted: 0, crooked: 0, double: 0, slow: 0, drop: 0, pause: 0, dropLater: 0 };
		const quiet = quietMachine;
		const rows: string[] = [];
		// One look takes 10 ms here and about 300 ms on the phone: 17 ms stands for 0.5 s, 33 ms for 1 s.
		for (const shakeMs of [0, 17, 33]) {
			const { report, sim } = await play({ cards: 300, mode: 'rarity', seed: 3, eyes: { ...none, shakeMs }, machine: quiet });
			expect(report).toMatchObject({ violations: [], sorted: 300, pauses: 0 });
			const looks = sim.run.entries.reduce((n, e) => n + e.lookMs, 0) / 300 / 10;
			rows.push(`shake ${shakeMs} ms: ${looks.toFixed(2)} looks per card`);
			if (shakeMs === 0) expect(looks).toBe(2);
			else expect(looks).toBeGreaterThan(2);
		}
		if (process.env.REPORT) console.log(rows.join('; '));
	});
});
