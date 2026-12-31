// One tab owns the run (review 6, finding 3).
import { describe, expect, it } from 'vitest';
import { claimRun, TAB_KEY, type TabEnv } from './tab';

function world() {
	const store = new Map<string, string>();
	let now = 0;
	const ticks: { ms: number; tick: () => void; on: boolean }[] = [];
	const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
	const env = (): TabEnv => ({
		storage,
		now: () => now,
		every: (ms, tick) => {
			const t = { ms, tick, on: true };
			ticks.push(t);
			return () => (t.on = false);
		}
	});
	/** Time passes; `asleep` tabs (by their tick) do not run. */
	const go = (ms: number, asleep: (() => void)[] = []) => {
		for (let t = 0; t < ms; t += 1000) {
			now += 1000;
			for (const x of ticks) if (x.on && !asleep.includes(x.tick)) x.tick();
		}
	};
	return { env, go, store, ticks };
}

describe('one tab owns the run: heartbeat in the store (no Web Locks)', () => {
	it('the first tab owns, a second is refused while the first lives', async () => {
		const w = world();
		const a = await claimRun(w.env(), 'a');
		expect(a.owner).toBe(true);
		w.go(3000);
		const b = await claimRun(w.env(), 'b');
		expect(b.owner).toBe(false);
		// The refused tab never writes the mark.
		expect(JSON.parse(w.store.get(TAB_KEY)!).id).toBe('a');
	});
	it('the owner closes: the next tab owns at once', async () => {
		const w = world();
		const a = await claimRun(w.env(), 'a');
		a.release();
		expect(w.store.has(TAB_KEY)).toBe(false);
		expect((await claimRun(w.env(), 'b')).owner).toBe(true);
	});
	it('the owner crashed (no release): its mark is dead after 4 s', async () => {
		const w = world();
		await claimRun(w.env(), 'a');
		const beatA = w.ticks[0].tick;
		w.go(3000, [beatA]);
		expect((await claimRun(w.env(), 'b')).owner).toBe(false);
		w.go(2000, [beatA]);
		expect((await claimRun(w.env(), 'c')).owner).toBe(true);
	});
	it('a tab that slept while another took the run over is told, and stops renewing', async () => {
		const w = world();
		let lost = 0;
		await claimRun(w.env(), 'a', () => lost++);
		const beatA = w.ticks[0].tick;
		w.go(5000, [beatA]); // the phone froze tab a
		expect((await claimRun(w.env(), 'b')).owner).toBe(true);
		w.go(1000); // a wakes up
		expect(lost).toBe(1);
		w.go(3000);
		expect(JSON.parse(w.store.get(TAB_KEY)!).id).toBe('b');
	});
	it('the same tab asking again (reload) keeps it', async () => {
		const w = world();
		await claimRun(w.env(), 'a');
		expect((await claimRun(w.env(), 'a')).owner).toBe(true);
	});
});

describe('one tab owns the run: Web Locks', () => {
	/** A lock manager as the browser's: one holder per name, `ifAvailable` answers null when taken. */
	function manager() {
		const held = new Set<string>();
		return {
			held,
			request: async (name: string, _o: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<void> | void) => {
				if (held.has(name)) return cb(null);
				held.add(name);
				try {
					await cb({ name });
				} finally {
					held.delete(name);
				}
			}
		};
	}
	it('first tab owns until it releases; a second is refused and the store is not touched', async () => {
		const w = world();
		const locks = manager();
		const a = await claimRun({ ...w.env(), locks }, 'a');
		expect(a.owner).toBe(true);
		const b = await claimRun({ ...w.env(), locks }, 'b');
		expect(b.owner).toBe(false);
		expect(w.store.size).toBe(0);
		a.release();
		await Promise.resolve();
		await Promise.resolve();
		expect((await claimRun({ ...w.env(), locks }, 'c')).owner).toBe(true);
	});
	it('a lock manager that throws counts as "not the owner" (fail closed)', async () => {
		const w = world();
		const locks = { request: async () => Promise.reject(new Error('denied')) };
		expect((await claimRun({ ...w.env(), locks }, 'a')).owner).toBe(false);
	});
});
