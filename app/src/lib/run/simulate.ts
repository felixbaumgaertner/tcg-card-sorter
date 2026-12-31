// A whole sorting run with nothing real in it: the pretend machine, a pretend camera that knows
// which physical card lies on the platform, and (if wanted) a pretend person who clears pauses.
// Faults are thrown in at random, repeatably. Afterwards `report()` checks, card by card, what
// the phone told the machine against what the cards really were.
//
// Used by the tests (500 cards in a blink, with a pretend clock) and by the run page's
// "?sim=" mode, where a real browser drives the real page.
import type { Card } from '../cards';
import { MockMachine, type MockFaults } from '../link/mock';
import { planCard, type Mode, type Prices, type Settings } from '../sort/planner';
import { agreeingLook, defaultRun, SortRun, type Look } from './session';

export interface EyeFaults {
	/** Chance per look that nothing is read. */
	unread: number;
	/** Chance per look that another card's code is read (the next look will not agree). */
	misread: number;
	/** Share of the stack whose code is in no card list. */
	unlisted: number;
	/** Chance per look that the card is seen lying crooked / with a second card peeking out. */
	crooked: number;
	double: number;
	/** Chance per look that it takes longer than the board waits. */
	slow: number;
	/** Chance per look that the connection drops while looking. */
	drop: number;
	/** The picture shakes this long after a card arrived, ms (the arm swings). */
	shakeMs: number;
	/** Chance per look that the person presses Pause (to take a drawer out). */
	pause: number;
	/** Chance per answer that the connection drops at some moment of the drop or the next feed. */
	dropLater: number;
}

export interface SimOptions {
	cards: number;
	seed: number;
	/** The card list the stack is dealt from. */
	list: Card[];
	mode: Mode;
	settings: Settings;
	prices?: Prices | null;
	eyes: EyeFaults;
	machine: Partial<MockFaults>;
	/** Board settings. */
	rejectSlot: number;
	pairCode: string | null;
	/** Times in ms. `slowMs` must be longer than `askToMs`. */
	feedMs: number;
	cycleMs: number;
	askToMs: number;
	lookMs: number;
	slowMs: number;
	/** The pretend person: clears every pause after this long. Null: nobody (the page's buttons do it). */
	personMs: number | null;
	/** The person puts a card taken off under the stack instead of on top (another card comes next). */
	returnToBottom: boolean;
	onFault: 'stop' | 'reject';
	changed?: () => void;
}

export const simDefaults = {
	seed: 1,
	eyes: { unread: 0.05, misread: 0.03, unlisted: 0.03, crooked: 0.02, double: 0.01, slow: 0.02, drop: 0.01, shakeMs: 0, pause: 0.01, dropLater: 0.03 } as EyeFaults,
	machine: { notFlat: 0.01, jam: 0.01, stuck: 0.01, odd: 0.02, stillSeen: 0.005, movedAsk: 0.01, movedTilt: 0.01, slidBack: 0.3, lostLine: 0.02 } as Partial<MockFaults>,
	rejectSlot: 0,
	pairCode: '471100' as string | null,
	feedMs: 20,
	cycleMs: 30,
	askToMs: 200,
	lookMs: 10,
	slowMs: 300,
	personMs: 15 as number | null,
	returnToBottom: true,
	onFault: 'stop' as const
};

export interface SimReport {
	cards: number;
	/** Cards in a sorted drawer / in the reject drawer / still on the stack or platform. */
	sorted: number;
	rejected: number;
	left: number;
	/** Readable, listed cards that were rejected anyway (safe, but a loss). */
	rejectedReadable: number;
	pauses: number;
	drops: number;
	/** Times the board gave up waiting for an answer. */
	timeouts: number;
	/** `to` lines the board refused. */
	refused: number;
	answers: number;
	finished: boolean;
	finishedLine: string;
	/** Everything that must not happen. Empty = proven for this run. */
	violations: string[];
}

export interface Sim {
	machine: MockMachine;
	run: SortRun;
	/** Physical card number -> what it really is. Null: a card that is in no list. */
	deck: (Card | null)[];
	start(): Promise<void>;
	/** What the pretend person does after a pause; also for the page's buttons to call piecewise. */
	clearPause(): Promise<void>;
	done(): boolean;
	report(): SimReport;
}

export function buildSim(options: Partial<SimOptions> & Pick<SimOptions, 'cards' | 'list' | 'mode' | 'settings'>): Sim {
	const o: SimOptions = { ...simDefaults, prices: null, ...options, eyes: { ...simDefaults.eyes, ...options.eyes }, machine: { ...simDefaults.machine, ...options.machine } };
	let s = o.seed * 7919 + 17;
	const rnd = () => {
		s = (s * 1103515245 + 12345) & 0x7fffffff;
		return s / 0x7fffffff;
	};
	const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

	const deck: (Card | null)[] = [null];
	for (let i = 1; i <= o.cards; i++) deck.push(rnd() < o.eyes.unlisted ? null : o.list[Math.floor(rnd() * o.list.length)]);

	const machine = new MockMachine({
		feedMs: o.feedMs,
		cycleMs: o.cycleMs,
		askToMs: o.askToMs,
		stack: o.cards,
		rejectSlot: o.rejectSlot,
		pairCode: o.pairCode,
		needHome: true,
		homeMs: 3,
		rollMs: 5,
		// Ordinary lines come later than the protocol lines, as over Bluetooth.
		lateMs: 4,
		// The drawers are not emptied in these runs: no limit (the limit has its own tests).
		capA: 0,
		capB: 0,
		faults: o.machine,
		seed: o.seed
	});
	machine.returnToBottom = o.returnToBottom;

	const violations: string[] = [];
	let drops = 0;
	let misreads = 0;

	/** One picture: taken now, answered after the look's time. */
	let lastSeen: number | null = null;
	let arrivedAt = 0;
	const once = async (): Promise<Look> => {
		const physical = machine.platform;
		if (physical !== lastSeen) {
			lastSeen = physical;
			arrivedAt = Date.now();
		}
		const moving = Date.now() - arrivedAt < o.eyes.shakeMs;
		const slow = rnd() < o.eyes.slow;
		const drop = rnd() < o.eyes.drop;
		const crooked = rnd() < o.eyes.crooked;
		const double = rnd() < o.eyes.double;
		const unread = rnd() < o.eyes.unread;
		const misread = rnd() < o.eyes.misread;
		if (rnd() < o.eyes.pause) void run.pause();
		const ms = slow ? o.slowMs : o.lookMs;
		if (drop) {
			await sleep(ms / 2);
			drops++;
			machine.drop();
			await sleep(ms / 2);
		} else await sleep(ms);
		if (physical === null) return { code: null, card: null, faults: ['absent'], ms, tag: physical };
		if (crooked) return { code: null, card: null, faults: ['crooked'], ms, tag: physical };
		if (double) return { code: null, card: null, faults: ['double'], ms, tag: physical };
		if (unread) return { code: null, card: null, faults: [], ms, tag: physical, moving };
		const truth = deck[physical];
		if (!truth) return { code: 'ZZZ 001/100', card: null, faults: [], ms, tag: physical, moving };
		if (misread) {
			// Never the same wrong card twice in a row, so two looks cannot agree on it.
			const other = o.list[(o.list.indexOf(truth) + 1 + (misreads++ % 97)) % o.list.length];
			return { code: other.id.toUpperCase(), card: other, faults: [], ms, tag: physical, moving };
		}
		return { code: truth.id.toUpperCase(), card: truth, faults: [], ms, tag: physical, moving };
	};

	const plan = (card: Card | null) => planCard(card, o.mode, o.settings, o.prices);
	const run = new SortRun(
		machine,
		{ look: (wanted) => agreeingLook(once, 8, undefined, wanted), plan, changed: () => (o.changed?.(), person()) },
		// The times of the page, scaled to this machine's (its time-out is askToMs).
		{ ...defaultRun, count: o.cards, onFault: o.onFault, rejectDrawer: o.settings.rejectDrawer, budgetMs: o.askToMs * 0.6, hardMs: o.askToMs * 0.85, watchdogMs: o.askToMs * 2, pauseWaitMs: o.askToMs * 4 }
	);

	// Watch every answer the board acts on, at the moment it does.
	const send = machine.send.bind(machine);
	machine.send = async (line: string) => {
		const before = machine.answered.length;
		await send(line);
		if (machine.answered.length === before) return;
		const a = machine.answered[before];
		// The line can drop at any moment of the tilt, the drop, or the next feed.
		if (rnd() < o.eyes.dropLater) {
			setTimeout(() => {
				if (!run.linkLost) {
					drops++;
					machine.drop();
				}
			}, Math.floor(rnd() * (o.cycleMs + o.feedMs) * 1.3));
		}
		const entry = run.entries.at(-1);
		const truth = deck[a.physical];
		if (!entry || entry.tag !== a.physical) violations.push(`card ${a.card}: the answer came from a look at physical card ${String(entry?.tag)}, but ${a.physical} lay on the platform`);
		if (a.slot !== o.settings.rejectDrawer) {
			if (!truth) violations.push(`card ${a.card}: a card that is in no list was sent to drawer ${a.slot}`);
			else if (entry?.id !== truth.id) violations.push(`card ${a.card}: sorted as ${entry?.id}, but it is ${truth.id}`);
			else if (plan(truth).drawer !== a.slot) violations.push(`card ${a.card}: ${truth.id} belongs in drawer ${plan(truth).drawer}, sent to ${a.slot}`);
		}
	};

	let waiting = false;
	const clearPause = async () => {
		if (run.linkLost) {
			await machine.open();
			run.reconnected();
		}
		if (o.pairCode !== null) await run.pair(o.pairCode);
		// Mostly the person does what the screen says and takes the card off; sometimes not.
		if (machine.paused && rnd() < 0.7) machine.takeCardOff();
		// Firmware 51cef40: a card that left at an unusual time is not counted before its pause. The person looks, finds
		// it in its drawer and says so ("count it"); the same when the machine asks whether a card is gone.
		if (run.ask === 'leaving' && machine.platform === null && machine.dropped.at(-1)?.card === machine.cardNumber) return void (await run.resume(true));
		await run.resume();
	};
	const stackEmpty = () => machine.stack.length === 0 && machine.platform === null;
	const done = () => run.state === 'finished' || (run.state === 'paused' && stackEmpty() && /feeder stopped/.test(run.message));
	function person() {
		if (o.personMs === null || waiting || run.state !== 'paused' || done()) return;
		waiting = true;
		setTimeout(() => {
			waiting = false;
			if (run.state === 'paused' && !done()) void clearPause();
		}, o.personMs);
	}

	return {
		machine,
		run,
		deck,
		clearPause,
		done,
		async start() {
			await machine.open();
			if (o.pairCode !== null) await run.pair(o.pairCode);
			// The platform is empty at the start, so the servos may be levelled.
			await run.home();
			// The board asks for levelling by hand; the person does it and says so.
			setTimeout(() => void run.homeLevel(), 2);
			// `home` takes a moment; a start during it would be refused.
			setTimeout(() => void run.start(), 8);
		},
		report() {
			const v = [...violations];
			const reject = o.settings.rejectDrawer;
			const summary = run.summary();
			let inDrawers = 0;
			let rejectedReadable = 0;
			for (let d = 1; d <= 10; d++) {
				inDrawers += machine.drawers[d].length;
				if (summary.perDrawer[d] !== machine.drawers[d].length) v.push(`drawer ${d}: the page counts ${summary.perDrawer[d]}, the machine holds ${machine.drawers[d].length}`);
				for (const physical of machine.drawers[d]) {
					const truth = deck[physical];
					const drop = machine.dropped.find((x) => x.physical === physical)!;
					if (d === reject) {
						if (truth && plan(truth).kind === 'sorted') rejectedReadable++;
					} else if (!drop.byBoard) {
						if (!truth || plan(truth).drawer !== d) v.push(`physical card ${physical} lies in drawer ${d} but ${truth ? `belongs in ${plan(truth).drawer}` : 'is in no list'}`);
					}
				}
			}
			const left = machine.stack.length + (machine.platform === null ? 0 : 1);
			if (inDrawers + left !== o.cards) v.push(`cards lost: ${inDrawers} in drawers + ${left} left is not ${o.cards}`);
			const seen = new Set<number>();
			for (const d of machine.dropped) {
				if (seen.has(d.physical)) v.push(`physical card ${d.physical} was dropped twice`);
				seen.add(d.physical);
			}
			if (run.boardCount !== inDrawers) v.push(`the board's count is ${run.boardCount}, the drawers hold ${inDrawers}`);
			if (run.drift) v.push(`left unsquared: ${run.drift}`);
			const board = run.finishedLine.match(/(\d+) sorted, (\d+) rejected/);
			// The board calls "rejected" only what it rejected itself; everything the phone names counts as sorted there.
			if (board && Number(board[1]) + Number(board[2]) !== inDrawers) v.push(`the board says ${board[1]} + ${board[2]} cards, the drawers hold ${inDrawers}`);
			return {
				cards: o.cards,
				sorted: inDrawers - machine.drawers[reject >= 1 ? reject : 0].length,
				rejected: reject >= 1 ? machine.drawers[reject].length : 0,
				left,
				rejectedReadable,
				pauses: run.pauses,
				drops,
				// (the board's own time-out, or this page's stop just before it: a look that was not finished in time)
				timeouts: machine.received.length ? run.log.filter((l) => /No slot was named/.test(l)).length + run.entries.filter((e) => /too long/.test(e.reason)).length : 0,
				refused: machine.refused.length,
				answers: machine.answered.length,
				finished: run.state === 'finished',
				finishedLine: run.finishedLine,
				violations: v
			};
		}
	};
}
