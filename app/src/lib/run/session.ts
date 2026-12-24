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
// After `stop` or any PAUSED line the run waits for the person: card out, back on the stack,
// then `resume` (the board feeds the same card number again).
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
}

export const defaultRun: RunSettings = { count: 0, retries: 2, onFault: 'stop', rejectDrawer: 10 };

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
	/** Stopped because the drawer it belongs in is full. */
	full?: boolean;
	/** Rule R2: the board's CHECK line for this card, if it printed one. */
	check: string | null;
	/** Whatever the look carried along (tests use it to say which physical card was seen). */
	tag?: unknown;
}

export interface RunHooks {
	look: () => Promise<Look>;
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
	/** The last code sent was wrong: the page must ask for it again and forget the stored one. */
	refusedCode = false;
	/** Every line in and out, newest last. */
	log: string[] = [];
	/** Lines the board says it threw away because the phone was slow. */
	linesLost = 0;
	/** The board wants `home` (servos not level since power-on): the platform must be empty first. */
	needsHome = false;
	/** `pause` was sent and the board has not paused yet: NOT safe to pull a drawer. */
	pausing = false;
	/** The last line from the board that the page has no own meaning for (refusals and the like). */
	lastOther = '';
	/** Cards the board says it has counted in this run. */
	boardCount = 0;
	/** How often the run paused, for whatever reason. */
	pauses = 0;
	/** The board's own count at the end of the run, if it said one. */
	finishedLine = '';
	private current: Entry | null = null;
	/** Counts every `card ready` and every pause: an answer from an older look is thrown away. */
	private turn = 0;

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
			this.linkLost = true;
			this.message = `${why}. The machine finishes the card in work and pauses. Connect again, then resume.`;
			this.note(`# ${why}`);
			if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
			else this.hooks.changed?.();
		};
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
			if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
			return false;
		}
	}

	/** Sends the pairing code. The board answers `paired` or stays locked. */
	async pair(code: string): Promise<void> {
		await this.send(command.pair(code));
	}

	/** Call after the link is open again. The run stays paused until `resume()`. */
	reconnected(): void {
		this.linkLost = false;
		this.message = 'Connected again. Press Resume: the machine goes on with the card that lies on the platform.';
		this.hooks.changed?.();
	}

	async start(): Promise<void> {
		this.entries = [];
		this.current = null;
		this.message = '';
		this.finishedLine = '';
		this.pauses = 0;
		this.boardCount = 0;
		this.turn++;
		this.set('feeding');
		await this.send(command.start(this.settings.count));
	}

	async stop(): Promise<void> {
		this.turn++;
		await this.send(command.stop());
	}

	/** `counted`: after "the card did not leave", it fell into its drawer after all. */
	/** Asks the board to pause after the card in work. A look under way is thrown away. */
	async pause(): Promise<void> {
		if (this.linkLost || !['feeding', 'looking', 'moving'].includes(this.state)) return;
		// A card being looked at stays on the platform; `resume` announces it again.
		if (this.state === 'looking') this.turn++;
		this.pausing = true;
		this.hooks.changed?.();
		await this.send(command.pause());
	}

	async resume(counted = false): Promise<void> {
		if (this.linkLost || this.state !== 'paused') return;
		this.turn++;
		this.message = '';
		this.set('feeding');
		await this.send(counted ? command.resumeCounted() : command.resume());
	}

	/** Levels the servos. Only when the owner has said that the platform is empty: they jump. */
	async home(): Promise<void> {
		this.needsHome = false;
		if (this.message.startsWith('home needed')) this.message = '';
		this.hooks.changed?.();
		await this.send(command.home());
	}

	/** Forgets a paused run, here and on the board. */
	async drop(): Promise<void> {
		if (this.state !== 'paused' || this.linkLost) return;
		this.turn++;
		this.current = null;
		this.message = '';
		this.set('idle');
		await this.send(command.drop());
	}

	private async onLine(line: string) {
		this.note(line);
		const event = parseLine(line);
		switch (event.kind) {
			case 'ready':
				return this.onReady(event.card);
			case 'done': {
				// Over Bluetooth `card ready` of the next card can overtake this line; the entry may
				// then already be booked as "assumed done" (see onReady).
				let entry = this.entries.findLast((e) => e.card === event.card && (e.doneSlot === null || e.assumed));
				if (!entry) {
					// The board dropped a card the phone was never asked about (its own reject of a card that did not lie flat).
					entry = this.blank(event.card);
					entry.kind = 'reject';
					entry.sent = event.slot;
					entry.reason = event.byBoard ? 'machine: the card did not lie flat' : 'machine: dropped without being asked';
					this.entries = this.entries.filter((e) => !(e.card === event.card && e.doneSlot === null));
					this.entries.push(entry);
				}
				entry.doneSlot = event.slot;
				entry.machineMs = event.ms;
				if (event.count !== null) this.boardCount = Math.max(this.boardCount, event.count);
				entry.assumed = false;
				entry.mismatch = event.slot !== entry.sent;
				const wasCurrent = this.current === entry;
				if (wasCurrent) this.current = null;
				if (entry.mismatch) {
					this.message = `Card ${event.card}: asked for drawer ${entry.sent}, the machine says ${event.slot}. Look into both drawers.`;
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
				this.turn++;
				this.pauses++;
				this.pausing = false;
				// Keep a CHECK line that came just before; it says where to look. And keep this page's
				// own reason when the pause is only the answer to its `stop`.
				if (this.message.startsWith('CHECK')) this.message = `${this.message}\n${event.text}`;
				else if (!(this.message && /: (Stopped|Paused on request)\.$/.test(event.text))) this.message = event.text;
				this.set('paused');
				return;
			case 'finished':
				this.finishedLine = event.text;
				this.current = null;
				this.set('finished');
				return;
			case 'resuming':
				// May arrive after the `card ready` it belongs to (that line is sent first).
				if (this.state === 'paused') this.set('feeding');
				return;
			case 'resumeRefused':
				// Nothing moved; the run is still paused. Show the board's words, do nothing else.
				if (this.state === 'feeding' || this.state === 'paused') {
					this.message = event.text;
					this.set('paused');
				}
				return;
			case 'home':
				this.needsHome = true;
				this.message = event.text;
				this.turn++;
				if (this.state === 'feeding' && !this.entries.length && !this.pauses) this.set('idle');
				else if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
				else this.hooks.changed?.();
				return;
			case 'refused':
				// The board did not take the answer; the card still lies there (or was taken off).
				if (this.state === 'moving') {
					this.turn++;
					this.message = `The machine did not take the answer: ${event.text}`;
					this.set('paused');
					// "...the run is paused": the board stands already, nothing more to send.
					if (!/the run is paused/.test(event.text)) await this.send(command.stop());
				}
				return;
			case 'locked':
				this.locked = true;
				this.refusedCode = /^pair refused/.test(event.text);
				this.message = event.text;
				if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
				else this.hooks.changed?.();
				return;
			case 'paired':
				this.locked = false;
				this.refusedCode = false;
				this.hooks.changed?.();
				return;
			default:
				if (event.kind === 'other') this.lastOther = event.text;
				this.hooks.changed?.();
		}
	}

	private blank(card: number): Entry {
		return {
			card,
			time: (this.hooks.now ?? Date.now)(),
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

	private async onReady(card: number) {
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
		this.set('looking');
		let look: Look = { code: null, card: null, faults: null, ms: 0 };
		let looks = 0;
		let lookMs = 0;
		try {
			do {
				look = await this.hooks.look();
				looks++;
				lookMs += look.ms;
				// A card that lies wrong is not worth another look; an unread code is.
			} while (turn === this.turn && !look.card && !look.faults?.length && looks <= this.settings.retries);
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
		if (look.faults?.length) {
			entry.reason = `lies wrong: ${look.faults.join(', ')}`;
			// Owner's rule: a double always stops, whatever is set for other faults.
			if (onFault === 'reject' && !look.faults.includes('double') && rejectDrawer >= 1 && rejectDrawer <= 10) {
				entry.kind = 'reject';
				entry.sent = rejectDrawer;
			}
		} else {
			const plan = this.hooks.plan(look.card);
			entry.reason = look.card ? plan.reason : look.code ? `${look.code}: not in the card list` : 'not read';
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
		// A repeat of the same card number (after resume) replaces its earlier, unfinished line.
		this.entries = this.entries.filter((e) => !(e.card === card && e.doneSlot === null));
		this.entries.push(entry);
		this.current = entry;
		if (entry.sent > 0) {
			this.set('moving');
			await this.send(command.to(entry.sent, card));
		} else {
			this.turn++;
			this.message = entry.full
				? `Card ${card}: ${entry.reason}. Take that drawer out, empty it, put it back, then resume. The card stays on the platform.`
				: `Card ${card}: ${entry.reason}. Take it out, put it back on the stack, then resume.`;
			this.set('paused');
			// A full drawer: the card may stay where it lies (`pause`); anything else: `stop`.
			await this.send(entry.full ? command.pause() : command.stop());
		}
	}

	/** Counts for the page. */
	summary(): { sorted: number; rejected: number; stops: number; perDrawer: number[]; lookMs: number; flagged: number } {
		const done = this.entries.filter((e) => e.doneSlot !== null);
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
export async function agreeingLook(once: () => Promise<Look>, tries = 8, still: (a: Look, b: Look) => boolean = steady): Promise<Look> {
	let last: Look | null = null;
	let ms = 0;
	for (let i = 0; i < tries; i++) {
		const look = await once();
		ms += look.ms;
		if (look.faults?.length) return { ...look, ms };
		// The same card twice is not enough while the picture shakes (the arm swings after a servo step).
		if (look.card && last?.card && last.card.id === look.card.id && still(last, look)) return { ...look, ms };
		// Nothing read twice in a row in a steady picture: no need to try on.
		if (!look.card && last && !last.card && still(last, look)) {
			last = look;
			break;
		}
		last = look;
	}
	return { code: last?.code ?? null, card: null, faults: last?.faults ?? null, ms, tag: last?.tag };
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
