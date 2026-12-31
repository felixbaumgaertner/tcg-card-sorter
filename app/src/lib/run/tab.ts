// One tab owns the run. A second tab of the run page (opened earlier, or restored by the phone)
// holds an old copy of the session log in memory and would write it over the newer one, and it
// could talk to the same machine (review 6, finding 3). The first tab takes a lock; every other
// tab shows "the run is open in another tab", stores nothing and sends nothing.
//
// The browser's Web Locks are used where they exist (the lock ends with the tab, also on a crash).
// Otherwise a heartbeat in localStorage: the owner renews it every second; a mark older than 4 s
// is dead and can be taken.

export interface TabEnv {
	locks?: { request(name: string, options: { ifAvailable: boolean }, held: (lock: unknown) => Promise<void> | void): Promise<unknown> } | null;
	storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
	now: () => number;
	every: (ms: number, tick: () => void) => () => void;
}

export const TAB_KEY = 'run-owner-v1';
const BEAT_MS = 1000;
const DEAD_MS = 4000;

export interface Claim {
	/** This tab owns the run. */
	owner: boolean;
	/** Gives the run free again (page closed). */
	release: () => void;
}

interface Mark {
	id: string;
	at: number;
}

function read(env: TabEnv): Mark | null {
	try {
		const m = JSON.parse(env.storage.getItem(TAB_KEY) ?? 'null') as Mark | null;
		return m && typeof m.id === 'string' && typeof m.at === 'number' ? m : null;
	} catch {
		return null;
	}
}

/** Takes the run for this tab if no other tab holds it. `lost` is called if another tab takes it over a dead mark of ours. */
export async function claimRun(env: TabEnv, id: string, lost: () => void = () => {}): Promise<Claim> {
	if (env.locks) {
		let free: () => void = () => {};
		const got = await new Promise<boolean>((answer) => {
			void env.locks!
				.request(TAB_KEY, { ifAvailable: true }, (lock) => {
					if (!lock) return answer(false);
					answer(true);
					// Held until released: the promise the browser waits for.
					return new Promise<void>((done) => (free = done));
				})
				.catch(() => answer(false));
		});
		return { owner: got, release: () => free() };
	}
	const mark = read(env);
	if (mark && mark.id !== id && env.now() - mark.at < DEAD_MS) return { owner: false, release: () => {} };
	const beat = () => {
		const now = read(env);
		// Another tab took it (this one slept longer than the mark lives): it is theirs now.
		if (now && now.id !== id && env.now() - now.at < DEAD_MS) {
			stop();
			lost();
			return;
		}
		try {
			env.storage.setItem(TAB_KEY, JSON.stringify({ id, at: env.now() }));
		} catch {
			/* a full store: the mark of the last second stands */
		}
	};
	beat();
	const stop = env.every(BEAT_MS, beat);
	return {
		owner: true,
		release: () => {
			stop();
			if (read(env)?.id === id) env.storage.removeItem(TAB_KEY);
		}
	};
}
