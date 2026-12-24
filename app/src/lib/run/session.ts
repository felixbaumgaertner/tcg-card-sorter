// One sorting run: wait for the machine's `card ready`, look at the card, pick the drawer, send
// `to <slot>`, note what happened. No browser and no camera in here: the camera look and the
// link are handed in, so the same code runs in tests against the pretend machine.
//
// What is sent when (see firmware/README.md, "For the phone"):
//   card read and planned            to <drawer>
//   card not read / not in the list   to <reject drawer>, or `stop` if there is none (0)
//   card lies wrong (crooked, short, a second card peeking out, none seen)
//                                     `stop`: the board pauses and never tilts; or, if chosen in
//                                     the settings, to <reject drawer>
// After `stop` or any PAUSED line the run waits for the person, then `resume` (the board
// announces or feeds the card under a new number).
//
// Rules that keep a card out of a wrong drawer are marked H1..H7 / M1..M10 after the review of
// 2026-12-24 (app/REVIEW.txt).
import type { Card } from '../cards';
import { command, parseLine, type MachineLink } from '../link/link';
import type { Fault } from '../reader/geometry';
import type { Plan } from '../sort/planner';

/** What one look at the platform gave. */
export interface Look {
	/** The code as read, for the log. Null: nothing read. */
	code: string | null;
	/** The card from the card list. Null: not read, or the code names no known card. */
	card: Card | null;
	/** Faults of how the card lies. Empty: fine. Null: not checked. */
	faults: Fault[] | null;
	ms: number;
	/** Carried into the run's entry unchanged. */
	tag?: unknown;
	/** A small grey copy of the picture, to tell whether the picture moved between two looks. */
	thumb?: Uint8Array;
	/** Set by the eyes if they know the picture was moving. */
	moving?: boolean;
	/** Why a code that was seen does not count (too unsure, name does not fit, ...), for the log. */
	why?: string;
}

export interface RunSettings {
	/** Cards to sort; 0 = until stopped or the stack is empty. */
	count: number;
	/** Extra looks when the code was not read. */
	retries: number;
	/** A card that lies wrong: stop the machine, or send it to the reject drawer. */
	onFault: 'stop' | 'reject';
	/** Needed for `onFault: 'reject'`. 0 = none. */
	rejectDrawer: number;
	/** A card may be looked at this long, ms; then it counts as unread. Must lie well below the board's `ask_to_ms`. */
	budgetMs: number;
	/** A look that ended later than this after `card ready` sends nothing at all: the board is about to give up. */
	hardMs: number;
	/** No sign of life this long after a start or resume: show what the board said last. */
	watchdogMs: number;
	/** `pause` not confirmed this long: say so. */
	pauseWaitMs: number;
}

export const defaultRun: RunSettings = { count: 0, retries: 2, onFault: 'stop', rejectDrawer: 10, budgetMs: 6000, hardMs: 8500, watchdogMs: 6000, pauseWaitMs: 15_000 };

export type RunState = 'idle' | 'feeding' | 'looking' | 'moving' | 'paused' | 'finished';

export interface Entry {
	/** The board's card number. */
	card: number;
	/** Clock time of the decision, ms since 1970. */
	time: number;
	code: string | null;
	/** The card's id in the card list, if it was read. */
	id: string | null;
	name: string | null;
	/** What was sent: a drawer, or 0 for `stop`. */
	sent: number;
	kind: 'sorted' | 'reject' | 'stop';
	reason: string;
	lookMs: number;
	looks: number;
	/** Filled when the board confirmed: the slot it names and its time. */
	doneSlot: number | null;
	machineMs: number | null;
	/** Set if the board named another slot than was sent. */
	mismatch: boolean;
	/** `card done` was not seen; the next card's `card ready` showed that this one was counted. */
	assumed?: boolean;
	/** The board took this card's count back (it slid back onto the platform). */
	undone?: boolean;
	/** The board refused the answer for this card, or paused before it was done: it is not on its way any more. */
	refused?: boolean;
	/** Stopped because the drawer it belongs in is full. */
	full?: boolean;
	/** Rule R2: the board's CHECK line for this card, if it printed one. */
	check: string | null;
	/** Whatever the look carried along (tests use it to say which physical card was seen). */
	tag?: unknown;
}

export interface RunHooks {
	/** `wanted()` turns false when the look is no longer needed (card void, time up): stop looking. */
	look: (wanted: () => boolean) => Promise<Look>;
	plan: (card: Card | null) => Plan;
	/** Called after every change, for the page. */
	changed?: () => void;
	/** Clock, for tests. */
	now?: () => number;
	/** Says whether a drawer is full. A card for a full drawer stops the machine instead. */
	full?: (drawer: number) => boolean;
}

export class SortRun {
	state: RunState = 'idle';
	entries: Entry[] = [];
	/** The last PAUSED line or other trouble, for the page. */
	message = '';
	/** The connection dropped; `reconnected()` must be called before anything else works. */
	linkLost = false;
	/** The board wants the pairing code. */
	locked = false;
	/** The board took the code (or wants none) on this connection. */
	paired = false;
	/** The last code sent was wrong: the page must ask for it again and forget the stored one. */
	refusedCode = false;
	/** Every line in and out, newest last. */
	log: string[] = [];
	/** Lines the board says it threw away because the phone was slow. */
	linesLost = 0;
	/** The board wants `home` (servos not level since power-on): the platform must be empty first. */
	needsHome = false;
	/** The board asked for platform and gate to be levelled BY HAND; `homeLevel()` is the owner's word that they are. */
	needsLevel = false;
	/** `pause` was sent and the board has not paused yet: NOT safe to pull a drawer. */
	pausing = false;
	/** The last line from the board that the page has no own meaning for (refusals and the like). */
	lastOther = '';
	/** Cards the board says it has counted in this run. */
	boardCount = 0;
	/** The board's and the page's counts differ and could not be squared: say where. Empty = they agree. */
	drift = '';
	/** `status` showed a paused run this page knows nothing of (the page was loaded anew): offer `adopt()`. */
	boardPaused = false;
	/** How often the run paused, for whatever reason. */
	pauses = 0;
	/** The board's own count at the end of the run, if it said one. */
	finishedLine = '';

	private current: Entry | null = null;
	/** Counts every `card ready` and every pause: an answer from an older look is thrown away. */
	private turn = 0;
	/** H7: this page started (or took over) the run that is going on. */
	private mine = false;
	/** What the page waits for an answer to. */
	private awaiting: 'start' | 'resume' | null = null;
	private watchdog: ReturnType<typeof setTimeout> | null = null;
	private pauseTimer: ReturnType<typeof setTimeout> | null = null;
	/** The watchdog gave up waiting; a `card ready` that comes after all is still ours. */
	private silent = false;
	/** H1: the link was down: lines may be missing, ask the board for its counts before going on. */
	private needCounts = false;
	/** Cards per slot since the board's power-on, at the start of this run (from `status`). */
	private baseline: number[] | null = null;
	/** The count taken back at this pause is already booked (by the `card undone` line). */
	private undoBooked = false;
	/** The run was taken over with `adopt()`: the board's counts include cards this page never saw. */
	private adopted = false;

	constructor(
		private link: MachineLink,
		private hooks: RunHooks,
		public settings: RunSettings = defaultRun
	) {
		this.attach(link);
	}

	/** Use this link from now on (after a reconnect that made a new one). */
	attach(link: MachineLink) {
		this.link = link;
		link.onLine = (line) => void this.onLine(line);
		link.onClose = (why) => {
			// The board pauses by itself when the phone is gone. Whatever was being looked at is void.
			this.turn++;
			this.paired = false;
			this.linkLost = true;
			this.needCounts = true;
			// The card in work is finished by the board on its own; its lines are lost (H1).
			this.current = null;
			this.endWaits();
			this.message = `${why}. The machine finishes the card in work and pauses. Connect again, then resume.`;
			this.note(`# ${why}`);
			if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
			else this.hooks.changed?.();
		};
	}

	private now(): number {
		return (this.hooks.now ?? Date.now)();
	}

	private set(state: RunState) {
		this.state = state;
		this.hooks.changed?.();
	}

	private note(line: string) {
		this.log.push(line);
		if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
	}

	private async send(line: string): Promise<boolean> {
		this.note(`> ${line}`);
		try {
			await this.link.send(line);
			return true;
		} catch (e) {
			this.message = `Could not send "${line}": ${e instanceof Error ? e.message : String(e)}`;
			this.note(`# ${this.message}`);
			this.endWaits();
			if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
			return false;
		}
	}

	/** Ends "wait for the pause" and the watchdog (M1, M2). */
	private endWaits() {
		this.pausing = false;
		this.awaiting = null;
		if (this.watchdog) clearTimeout(this.watchdog);
		if (this.pauseTimer) clearTimeout(this.pauseTimer);
		this.watchdog = this.pauseTimer = null;
	}

	/** M2: a start or resume the board never answers must not look like "feeding" for ever. */
	private expect(what: 'start' | 'resume') {
		this.awaiting = what;
		this.silent = false;
		if (this.watchdog) clearTimeout(this.watchdog);
		this.watchdog = setTimeout(() => {
			this.watchdog = null;
			if (this.awaiting === null || this.state !== 'feeding') return;
			this.awaiting = null;
			this.silent = true;
			this.message = `The machine gave no sign after "${what === 'start' ? 'sort ask' : 'resume'}"${this.lastOther ? `. Its last line: ${this.lastOther}` : ''}. If it is running, wait; if not, press Resume.`;
			this.set('paused');
		}, this.settings.watchdogMs);
	}

	private alive() {
		this.awaiting = null;
		if (this.watchdog) clearTimeout(this.watchdog);
		this.watchdog = null;
	}

	/** Sends the pairing code. The board answers `paired` or stays locked. */
	async pair(code: string): Promise<void> {
		await this.send(command.pair(code));
	}

	/** Call after the link is open again. The run stays paused until `resume()`. */
	reconnected(): void {
		this.linkLost = false;
		this.needCounts = true;
		this.message = 'Connected again. Press Resume: the machine goes on with the card that lies on the platform.';
		this.hooks.changed?.();
	}

	/** Asks the board for its state and counts (two lines of `status` are read). */
	async askStatus(): Promise<void> {
		await this.send(command.status());
	}

	/** After the page was loaded anew: take over the run that stands paused on the board. Its earlier cards are not known here. */
	adopt(): void {
		if (this.state !== 'idle' && this.state !== 'finished') return;
		this.entries = [];
		this.current = null;
		this.mine = true;
		this.adopted = true;
		this.boardPaused = false;
		this.baseline = null;
		this.drift = '';
		this.message = 'A run stands paused on the machine. This page does not know its earlier cards. Press Resume to go on with it.';
		this.set('paused');
	}

	async start(): Promise<void> {
		this.entries = [];
		this.current = null;
		this.message = '';
		this.finishedLine = '';
		this.drift = '';
		this.pauses = 0;
		this.boardCount = 0;
		this.baseline = null;
		this.boardPaused = false;
		this.adopted = false;
		this.needCounts = false;
		this.endWaits();
		this.turn++;
		this.mine = true;
		this.set('feeding');
		// The slot counts before the first card: later `status` lines are compared with them (H1).
		await this.send(command.status());
		this.expect('start');
		await this.send(command.start(this.settings.count));
	}

	async stop(): Promise<void> {
		this.turn++;
		await this.send(command.stop());
	}

	/** Asks the board to pause after the card in work. A look under way is thrown away. */
	async pause(): Promise<void> {
		if (this.linkLost || !['feeding', 'looking', 'moving'].includes(this.state)) return;
		// A card being looked at stays on the platform; `resume` announces it again.
		if (this.state === 'looking') this.turn++;
		this.waitForPause();
		this.hooks.changed?.();
		await this.send(command.pause());
	}

	/** M1: "wait, do not pull a drawer yet" ends by itself if the board never confirms. */
	private waitForPause() {
		this.pausing = true;
		if (this.pauseTimer) clearTimeout(this.pauseTimer);
		this.pauseTimer = setTimeout(() => {
			this.pauseTimer = null;
			if (!this.pausing) return;
			this.pausing = false;
			this.turn++;
			this.message = `The machine did not confirm the pause${this.lastOther ? ` (its last line: ${this.lastOther})` : ''}. Do NOT pull a drawer. Press Stop on the machine (BOOT button) or look at it, then Resume.`;
			if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
			else this.hooks.changed?.();
		}, this.settings.pauseWaitMs);
	}

	/** `counted`: after "the card did not leave", it fell into its drawer after all. */
	async resume(counted = false): Promise<void> {
		if (this.linkLost || this.state !== 'paused') return;
		this.turn++;
		this.message = '';
		this.undoBooked = false;
		this.pausing = false;
		this.set('feeding');
		// H1: lines may have been lost while the link was down: the board's counts first.
		if (this.needCounts) {
			this.needCounts = false;
			await this.send(command.status());
		}
		this.expect('resume');
		await this.send(counted ? command.resumeCounted() : command.resume());
	}

	/** Levels the servos. Only when the owner has said that the platform is empty: they jump. */
	async home(): Promise<void> {
		this.needsHome = false;
		if (this.message.startsWith('home needed')) this.message = '';
		this.hooks.changed?.();
		await this.send(command.home());
	}

	/** The owner's word: platform and gate stand level, the platform is empty. Both servos get their first pulse. */
	async homeLevel(): Promise<void> {
		this.needsLevel = false;
		this.needsHome = false;
		this.message = '';
		this.hooks.changed?.();
		await this.send(command.homeLevel());
	}

	/** Forgets a paused run, here and on the board. */
	async drop(): Promise<void> {
		if (this.state !== 'paused' || this.linkLost) return;
		this.turn++;
		this.current = null;
		this.mine = false;
		this.message = '';
		this.endWaits();
		this.set('idle');
		await this.send(command.drop());
	}

	private done(): Entry[] {
		return this.entries.filter((e) => e.doneSlot !== null);
	}

	/** An answered card that was never confirmed (its `card done` may have been lost). */
	private open(slot?: number): Entry | undefined {
		return this.entries.findLast((e) => e.doneSlot === null && e.sent > 0 && !e.undone && !e.refused && (slot === undefined || e.sent === slot));
	}

	/** H1: the board has counted `count` cards in this run; the page should have as many. */
	private squareCount(count: number) {
		this.boardCount = count;
		// A run taken over after a reload: its earlier cards are not in this page's list.
		if (this.adopted) return;
		let mine = this.done().length;
		if (count === mine + 1) {
			const lost = this.open();
			if (lost && lost !== this.current) {
				lost.doneSlot = lost.sent;
				lost.assumed = true;
				lost.reason += ' (booked from the machine\'s count: its "card done" line did not arrive)';
				mine++;
			}
		}
		// While a card drops the board may be one ahead of the page for a moment; that is no drift.
		const ahead = this.current && this.current.doneSlot === null && this.current.sent > 0 ? 1 : 0;
		if (count === mine || count === mine + ahead) this.drift = '';
		else this.drift = `The machine has counted ${count} cards in this run, this page ${mine}. Check the drawers against the list.`;
	}

	/** H1, exact: cards per slot since power-on, against the page's drawers since the run began. */
	private squareSlots(perSlot: number[], sincePowerOn = true) {
		if (!this.mine || this.adopted || this.state === 'idle' || this.state === 'finished') return;
		if (sincePowerOn && (!this.baseline || !this.entries.length)) {
			if (!this.entries.length) this.baseline = perSlot;
			return;
		}
		const base = sincePowerOn ? this.baseline! : new Array<number>(11).fill(0);
		const mine = new Array<number>(11).fill(0);
		for (const e of this.done()) mine[e.doneSlot!]++;
		const off: string[] = [];
		for (let d = 1; d <= 10; d++) {
			let diff = perSlot[d] - base[d] - mine[d];
			if (diff === 1) {
				const lost = this.open(d);
				if (lost && lost !== this.current) {
					lost.doneSlot = d;
					lost.assumed = true;
					lost.reason += ' (booked from the machine\'s count: its "card done" line did not arrive)';
					diff = 0;
				}
			}
			if (diff !== 0 && !(diff === 1 && this.current?.sent === d && this.current.doneSlot === null)) off.push(`drawer ${d}: machine ${perSlot[d] - base[d]}, page ${mine[d]}`);
		}
		this.drift = off.length ? `Counts differ (${off.join('; ')}). Check those drawers against the list.` : '';
	}

	/** H3: the board took a count back. */
	private uncount(card: number | null) {
		const entry = card !== null ? this.entries.findLast((e) => e.card === card && e.doneSlot !== null) : this.entries.findLast((e) => e.doneSlot !== null);
		if (!entry) return;
		entry.reason += ` (was counted in drawer ${entry.doneSlot}; the machine took the count back: the card slid back)`;
		entry.doneSlot = null;
		entry.undone = true;
		entry.kind = 'stop';
		this.boardCount = Math.max(0, this.boardCount - 1);
	}

	private async onLine(line: string) {
		this.note(line);
		const event = parseLine(line);
		switch (event.kind) {
			case 'ready':
				this.alive();
				return this.onReady(event.card);
			case 'done': {
				this.alive();
				// M5: the same line twice (two listeners after a bad reconnect) books nothing new.
				if (this.entries.some((e) => e.card === event.card && e.doneSlot === event.slot && !e.assumed)) return;
				// Over Bluetooth `card ready` of the next card can overtake this line; the entry may
				// then already be booked as "assumed done" (see onReady).
				let entry = this.entries.findLast((e) => e.card === event.card && (e.doneSlot === null || e.assumed) && !e.undone);
				if (!entry) {
					// The board dropped a card the phone had not answered for: its own reject of a card
					// that did not lie flat, or that moved while it waited (M3).
					entry = this.blank(event.card);
					entry.kind = 'reject';
					entry.sent = event.slot;
					entry.reason = event.byBoard ? 'machine: the card did not lie flat or moved' : 'machine: dropped without being asked';
					this.entries.push(entry);
					// A look at that card is void; the next card comes by itself.
					if (this.state === 'looking' && this.looking === event.card) {
						this.turn++;
						this.set('feeding');
					}
				} else if (event.byBoard && event.slot !== entry.sent) {
					// M3: the card moved during the tilt and the board sent it to its own reject slot.
					entry.reason += `; machine: the card moved, rejected into drawer ${event.slot} instead of ${entry.sent}`;
					entry.kind = 'reject';
					entry.sent = event.slot;
				}
				entry.doneSlot = event.slot;
				entry.machineMs = event.ms;
				entry.assumed = false;
				entry.mismatch = event.slot !== entry.sent;
				const wasCurrent = this.current === entry;
				if (wasCurrent) this.current = null;
				if (event.count !== null) this.squareCount(event.count);
				if (entry.mismatch) {
					this.message = `Card ${event.card}: asked for drawer ${entry.sent}, the machine says ${event.slot}. Look into both drawers.`;
					entry.check = this.message;
					this.turn++;
					this.set('paused');
					await this.send(command.stop());
					return;
				}
				// Only the card being dropped moves the state on; a line that was overtaken does not.
				if (wasCurrent && this.state === 'moving') this.set('feeding');
				else this.hooks.changed?.();
				return;
			}
			case 'undone':
				this.uncount(event.card);
				this.undoBooked = true;
				if (event.count !== null) this.boardCount = event.count;
				this.hooks.changed?.();
				return;
			case 'status':
				this.boardPaused = !this.mine && /paus/.test(event.state);
				if (event.counted !== null && this.mine && this.state !== 'idle' && this.state !== 'finished' && this.entries.length) this.squareCount(event.counted);
				this.hooks.changed?.();
				return;
			case 'count':
				if (this.mine && this.state !== 'idle' && this.state !== 'finished') {
					this.squareCount(event.counted);
					this.squareSlots(event.perSlot, false);
				}
				this.hooks.changed?.();
				return;
			case 'slots':
				this.squareSlots(event.perSlot);
				this.hooks.changed?.();
				return;
			case 'lost':
				this.linesLost += event.lines;
				this.hooks.changed?.();
				return;
			case 'check': {
				const entry = this.entries.findLast((e) => e.card === event.card) ?? this.current;
				if (entry) entry.check = event.text;
				this.message = event.text;
				this.hooks.changed?.();
				return;
			}
			case 'pausing':
				this.hooks.changed?.();
				return;
			case 'paused':
				// A pause of a run this page has nothing to do with is only noted (H7).
				if (!this.mine) return void this.hooks.changed?.();
				this.turn++;
				this.pauses++;
				this.silent = false;
				this.endWaits();
				// The card in work did not get done (a `card done` would have come first).
				if (this.current && this.current.doneSlot === null) this.current.refused = true;
				this.current = null;
				// H3: the card counted before the pause is back on the platform.
				if (/is NOT counted any more/.test(event.text) && !this.undoBooked) this.uncount(null);
				this.undoBooked = false;
				// The board's own count stands in every PAUSED line: it is followed, never an assumption of the page.
				if (event.count !== null) this.squareCount(event.count);
				// Keep a CHECK line that came just before; it says where to look. And keep this page's
				// own reason when the pause is only the answer to its `stop` or `pause`.
				if (this.message.startsWith('CHECK')) this.message = `${this.message}\n${event.text}`;
				else if (!(this.message && /: (Stopped|Paused on request)\.$/.test(event.text))) this.message = event.text;
				this.set('paused');
				return;
			case 'finished':
				this.finishedLine = event.text;
				this.current = null;
				this.mine = false;
				this.endWaits();
				this.set('finished');
				return;
			case 'resuming':
				// May arrive after the `card ready` it belongs to (that line is sent first).
				// It is an ordinary line and can even come after the PAUSED line that followed it: it never changes the state.
				if (this.awaiting === 'resume') this.alive();
				this.hooks.changed?.();
				return;
			case 'resumeRefused': {
				// Nothing moved. Show the board's words, do nothing else (M1, M2).
				const was = this.awaiting;
				const pausing = this.pausing;
				this.endWaits();
				this.lastOther = event.text;
				if (was === 'start' && this.state === 'feeding' && !this.entries.length) {
					this.message = event.text;
					this.mine = false;
					this.set('idle');
				} else if (this.state === 'feeding' || this.state === 'paused' || pausing) {
					this.message = event.text;
					if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
					else this.hooks.changed?.();
				} else this.hooks.changed?.();
				return;
			}
			case 'level':
				this.needsLevel = true;
				this.message = event.text;
				this.hooks.changed?.();
				return;
			case 'home':
				this.needsHome = true;
				this.message = event.text;
				this.turn++;
				this.endWaits();
				if (this.state === 'feeding' && !this.entries.length && !this.pauses) {
					this.mine = false;
					this.set('idle');
				} else if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
				else this.hooks.changed?.();
				return;
			case 'refused': {
				// The board did not take the answer; the card still lies there (or was taken off).
				// L5: a refusal that names another card than the one just answered is an old one.
				const entry = this.current;
				if (this.state !== 'moving' || !entry || (event.card !== null && event.card !== entry.card)) return void this.hooks.changed?.();
				entry.refused = true;
				this.turn++;
				this.message = `The machine did not take the answer: ${event.text}`;
				this.set('paused');
				// "...the run is paused": the board stands already, nothing more to send.
				if (!/the run is paused/.test(event.text)) await this.send(command.stop());
				return;
			}
			case 'locked':
				this.locked = true;
				this.paired = false;
				// L3: a wrong code must be asked for again; "not paired in time" and "send pair first" are no verdict on the code.
				this.refusedCode = /^(pair refused|pair: wrong|LOCKED: (wrong code|too many))/.test(event.text);
				this.message = event.text;
				if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
				else this.hooks.changed?.();
				return;
			case 'paired':
				this.locked = false;
				this.paired = true;
				this.refusedCode = false;
				this.hooks.changed?.();
				return;
			default:
				if (event.kind === 'other') {
					this.lastOther = event.text;
					if (/^Sorting /.test(event.text)) this.alive();
				}
				this.hooks.changed?.();
		}
	}

	private blank(card: number): Entry {
		return {
			card,
			time: this.now(),
			code: null,
			id: null,
			name: null,
			sent: 0,
			kind: 'stop',
			reason: '',
			lookMs: 0,
			looks: 0,
			doneSlot: null,
			machineMs: null,
			mismatch: false,
			check: null
		};
	}

	/** The card number being looked at. */
	private looking = 0;

	private async onReady(card: number) {
		// H7: only a run this page started or resumed, in a state that expects a card, is answered.
		const expected = this.mine && !this.pausing && !this.linkLost && !this.locked && (['feeding', 'looking', 'moving'].includes(this.state) || (this.state === 'paused' && this.silent));
		this.silent = false;
		if (!expected) {
			this.turn++;
			this.note(`# card ready ${card} was not expected here (state ${this.state}): not answered`);
			if (this.linkLost || this.locked) return void this.hooks.changed?.();
			this.message = `The machine announced card ${card}, but this page did not ask for it (was the run resumed with the button or from USB?). The machine was stopped; nothing was sent to a drawer.`;
			if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
			else this.hooks.changed?.();
			await this.send(command.stop());
			return;
		}
		const turn = ++this.turn;
		// The board only feeds card n+1 after card n was counted. If its `card done` has not come
		// (overtaken, or lost on a slow line), the card is booked as done where it was sent.
		// Only then: after a pause the card may have been taken off, and its number is not used again.
		const before = this.current;
		if (before && this.state === 'moving' && before.card !== card && before.doneSlot === null && before.sent > 0) {
			before.doneSlot = before.sent;
			before.assumed = true;
		}
		this.current = null;
		this.looking = card;
		this.set('looking');
		// H5: the card must be answered well before the board gives up waiting (`ask_to_ms`).
		const t0 = this.now();
		const wanted = () => turn === this.turn && this.now() - t0 < this.settings.budgetMs;
		let look: Look = { code: null, card: null, faults: null, ms: 0 };
		let looks = 0;
		let lookMs = 0;
		try {
			do {
				look = await this.hooks.look(wanted);
				looks++;
				lookMs += look.ms;
				// A card that lies wrong is not worth another look; an unread code is.
			} while (wanted() && !look.card && !look.faults?.length && looks <= this.settings.retries);
		} catch (e) {
			if (turn !== this.turn) return;
			this.turn++;
			this.message = `Camera: ${e instanceof Error ? e.message : String(e)}`;
			this.set('paused');
			await this.send(command.stop());
			return;
		}
		// Paused, stopped, disconnected or a newer card arrived while looking: this answer belongs
		// to a card that may no longer be the one on the platform. It is thrown away.
		if (turn !== this.turn || this.state !== 'looking') return;

		const entry = this.blank(card);
		entry.code = look.code;
		entry.id = look.card?.id ?? null;
		entry.name = look.card?.name ?? null;
		entry.lookMs = Math.round(lookMs);
		entry.looks = looks;
		entry.tag = look.tag;
		const { onFault, rejectDrawer } = this.settings;
		const late = this.now() - t0 > this.settings.hardMs;
		if (late) {
			// The board is about to pause for want of an answer. An answer now could cross its
			// PAUSED line: the page would say "take the card off" while the platform tilts.
			entry.reason = `the look took ${((this.now() - t0) / 1000).toFixed(1)} s, too long`;
		} else if (look.faults?.length) {
			entry.reason = `lies wrong: ${look.faults.join(', ')}`;
			// Owner's rule: a double always stops, whatever is set for other faults.
			if (onFault === 'reject' && !look.faults.includes('double') && rejectDrawer >= 1 && rejectDrawer <= 10) {
				entry.kind = 'reject';
				entry.sent = rejectDrawer;
			}
		} else {
			const plan = this.hooks.plan(look.card);
			entry.reason = look.card ? plan.reason : look.code ? `${look.code}: ${look.why ?? 'not in the card list'}` : (look.why ?? 'not read');
			// Last line of defence: only whole drawer numbers 1..10 ever go out.
			if (Number.isInteger(plan.drawer) && plan.drawer >= 1 && plan.drawer <= 10) {
				entry.kind = plan.kind;
				entry.sent = plan.drawer;
			}
		}
		if (entry.sent > 0 && this.hooks.full?.(entry.sent)) {
			entry.reason = `drawer ${entry.sent} is full (${entry.reason})`;
			entry.kind = 'stop';
			entry.sent = 0;
			entry.full = true;
		}
		this.entries.push(entry);
		this.current = entry;
		if (entry.sent > 0) {
			this.set('moving');
			await this.send(command.to(entry.sent, card));
		} else if (entry.full) {
			// A full drawer: the card may stay where it lies. `pause`, and "safe" only when the board says so (L2).
			this.turn++;
			this.message = `Card ${card}: ${entry.reason}. Take that drawer out, empty it, put it back, then resume. The card stays on the platform.`;
			this.waitForPause();
			this.hooks.changed?.();
			await this.send(command.pause());
		} else {
			this.turn++;
			this.message = `Card ${card}: ${entry.reason}. Take it out, put it back on the stack, then resume.`;
			this.set('paused');
			await this.send(command.stop());
		}
	}

	/** Counts for the page. */
	summary(): { sorted: number; rejected: number; stops: number; perDrawer: number[]; lookMs: number; flagged: number } {
		const done = this.done();
		const perDrawer = new Array<number>(11).fill(0);
		for (const e of done) perDrawer[e.doneSlot!]++;
		const looks = this.entries.filter((e) => e.looks > 0);
		return {
			sorted: done.filter((e) => e.kind === 'sorted').length,
			rejected: done.filter((e) => e.kind === 'reject').length,
			stops: this.entries.filter((e) => e.kind === 'stop').length,
			perDrawer,
			lookMs: looks.length ? Math.round(looks.reduce((n, e) => n + e.lookMs / e.looks, 0) / looks.length) : 0,
			flagged: this.entries.filter((e) => e.check).length
		};
	}
}

/**
 * A look only counts when two looks in a row say the same (a single read can be a misread, and
 * a wrong drawer is worse than a rejected card). `once` takes a fresh picture each time.
 * `known`: both must name a card. Gives up after `tries` looks.
 */
export async function agreeingLook(once: () => Promise<Look>, tries = 8, still: (a: Look, b: Look) => boolean = steady, wanted: () => boolean = () => true): Promise<Look> {
	let last: Look | null = null;
	let ms = 0;
	for (let i = 0; i < tries && wanted(); i++) {
		const look = await once();
		ms += look.ms;
		const quiet = last !== null && still(last, look);
		// M4: one shaky picture with a fault proves nothing; two steady ones in a row do.
		if (look.faults?.length && last?.faults?.length && quiet) return { ...look, ms };
		// The same card twice is not enough while the picture shakes (the arm swings after a servo step).
		if (look.card && last?.card && last.card.id === look.card.id && quiet) return { ...look, ms };
		// Nothing read twice in a row in a steady picture: no need to try on.
		if (!look.card && !look.faults?.length && last && !last.card && !last.faults?.length && quiet) {
			last = look;
			break;
		}
		last = look;
	}
	// Out of tries or time. A fault seen last is handed on (better a stop than a tilt); else: not read.
	if (last?.faults?.length) return { ...last, card: null, ms };
	return { code: last?.code ?? null, card: null, faults: last?.faults ?? null, ms, tag: last?.tag, why: last?.why };
}

/** Share of the brightness range by which two small grey pictures differ on average. */
export function motion(a: Uint8Array, b: Uint8Array): number {
	if (a.length !== b.length || !a.length) return 1;
	let sum = 0;
	for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
	return sum / a.length / 255;
}

/** Above this the picture counts as moving. A guess until measured on the real arm. */
export const MOTION_LIMIT = 0.012;

/** Two looks show a picture that stood still between them. Looks without a small picture count as still. */
export function steady(a: Look, b: Look): boolean {
	if (a.moving || b.moving) return false;
	if (!a.thumb || !b.thumb) return true;
	return motion(a.thumb, b.thumb) <= MOTION_LIMIT;
}
