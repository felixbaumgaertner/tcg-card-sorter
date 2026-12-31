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
import { Sequence } from './sequence';
import type { Card } from '../cards';
import { command, parseLine, type MachineLink, PROTO, PROTO_SILENT, protoMismatch } from '../link/link';
import { cardFate, LOST_PAUSE, TRAILER, type Fate } from './pauses';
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
	/** Twins: what the place after the number showed in this look (agreeingLook: in both). */
	mark?: 'present' | 'absent' | 'unknown';
	markNote?: string;
	/** The card is one of these printings, which the reader could not tell apart (same drawer for all). */
	oneOf?: string[];
	/** The reader's own reading, refused only for want of certainty (Strict, twin rule): evidence for `witness`, never a card by itself. */
	weak?: Card;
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
	/**
	 * Pass 2+ of a full order: may a card the reader is not sure of be taken because it is the card
	 * the stack list expects? OFF unless set (review 6, finding 4: not proven safe on real cards).
	 * The other half of the stack check, the pause when sure reads do not fit the list, is always on.
	 */
	listWord?: boolean;
	budgetMs: number;
	/** A look that ended later than this after `card ready` sends nothing at all: the board is about to give up. */
	hardMs: number;
	/** No sign of life this long after a start or resume: show what the board said last. */
	watchdogMs: number;
	/** `pause` not confirmed this long: say so. */
	pauseWaitMs: number;
	/** A card is fed or dropped and the board says nothing this long: ask its `status` (a PAUSED line may have been lost). Default 10 s; 0 = never. */
	quietMs?: number;
	/** Pass of a full-order sort (0 or 1: none or the first). From pass 2 a card must not go back on the stack. */
	orderPass?: number;
	/**
	 * Full order, pass 2 or later: the card ids of the stack as the page built it in the pass before,
	 * fed first to last (see sequence.ts). Absent or empty: no such check (today's behaviour).
	 */
	expected?: string[];
	/**
	 * The wording check (`hello` / `proto`): nothing is started, resumed or taken over until the board
	 * said the page's own number. `false` only in tests that speak the board's lines by hand.
	 */
	needProto?: boolean;
	/** How long the board's `proto` answer may take, ms (default 2000). */
	protoWaitMs?: number;
}

/** What the run page stores so that a reload in mid-drop loses no card. */
export interface Stored {
	open: Entry[];
	held: Entry[];
	last: Entry[];
	doubts: Entry[];
	run: number | null;
}

export const defaultRun: RunSettings = { count: 0, retries: 2, onFault: 'stop', rejectDrawer: 10, budgetMs: 6000, hardMs: 8500, watchdogMs: 6000, pauseWaitMs: 15_000 };

/** The fall-back watch's pause (sort_logic.cpp backPause): a corner read a card after the release. */
const FELL_BACK = /^After the drop a card is still seen/;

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
	/** Sent and never confirmed, and the card was announced again or the run went on: not on its way any more. */
	closed?: boolean;
	/** Twins the reader could not tell apart; the card is one of these ids (they share the drawer). */
	oneOf?: string[];
	/** The owner looked: it is not in its drawer. */
	absent?: boolean;
	/** Booked before the page was loaded anew: its line is in the stored log already. */
	stored?: boolean;
	/** Closed, and the board has not yet said whether it counted the card. */
	pending?: boolean;
	/** In the red list because the board restarted: its card numbers began anew, so no later line may book it. */
	restarted?: boolean;
	/** Sent, never confirmed, and the board restarted: the owner must look into drawer `sent`. */
	doubt?: boolean;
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
	/** Taken although the reader was not sure: the list of the pass before expected this card and the evidence fitted (why). */
	listed?: string;
	/** The run was paused at this card without a fault of the card; it stays on the platform. */
	hold?: boolean;
	/** The board's run number this card belongs to, noted when it goes onto the red list. */
	run?: number | null;
	/** On the red list only because the page was loaded anew while it waited for the board's word. */
	anew?: boolean;
	/** The board said `card long` for it: two cards may have come as one. */
	long?: boolean;
	/** What it was before the board took its count back (`kind` is 'stop' while the count is gone). */
	wasKind?: 'sorted' | 'reject' | 'stop';
	/** The drawer the BOARD counted it in, when the owner found it in another one (the board's counts are compared by this). */
	boardSlot?: number;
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
	/** The board told its drawer counts (index 1..10) and the numbers at which each is full (0: no limit). */
	drawers?: (fill: number[], fullAt: number[]) => void;
	/**
	 * The reader was not sure of a card that lies right, and the list of the pass before expects
	 * `neighbours[0]` now (the others: expected within a few places). Returns that card if the
	 * evidence of the last look fits it and rules out the others; else null.
	 */
	/** Pass 2+: a card read with certainty; true = the stack does not look like the one the pass before built (orderrun.ts PileOrder). */
	pileCheck?: (id: string) => boolean;
	witness?: (neighbours: string[], look: Look, wanted: () => boolean) => Promise<{ card: Card; why: string } | null>;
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
	/** The board's `proto <n>`; null while it has not said (older firmware never does). */
	boardProto: number | null = null;
	/** Page and board speak different wordings: no run is started. '' when all is well. */
	get protoProblem(): string {
		if (this.settings.needProto === false) return '';
		return this.boardProto === null && this.protoSilent ? PROTO_SILENT : protoMismatch(this.boardProto);
	}
	/** `hello` went out on this connection; no `proto` came in time. */
	/** `status` questions whose `sorter:` answer has not come; and how many of them were asked before the run under way was started. */
	private statusOwed = 0;
	private staleStatus = 0;
	private staleUntil = 0;
	private helloSent = false;
	private protoSilent = false;
	private protoTimer: ReturnType<typeof setTimeout> | null = null;
	/** What the owner asked for while the board's `proto` was still awaited. */
	private afterProto: (() => void) | null = null;
	/** The page waits for the board's `proto` line (Start and Resume wait with it). */
	get protoWaiting(): boolean {
		return this.settings.needProto !== false && this.boardProto === null && !this.protoSilent;
	}
	/** First line on every connection: the wording this page reads. The board answers `proto <n>`. */
	async hello(): Promise<void> {
		if (this.linkLost || this.locked || this.settings.needProto === false) return;
		this.helloSent = true;
		this.protoSilent = false;
		if (this.protoTimer) clearTimeout(this.protoTimer);
		this.protoTimer = setTimeout(() => {
			this.protoTimer = null;
			if (this.boardProto !== null || this.linkLost) return;
			this.protoSilent = true;
			this.afterProto = null;
			if (this.state === 'idle' || this.state === 'finished' || this.state === 'paused') this.message = PROTO_SILENT;
			this.hooks.changed?.();
		}, this.settings.protoWaitMs ?? 2000);
		await this.send(command.hello());
	}
	/** True: page and board speak the same wording, go on. False: refused (with the reason shown), or put off until the board has said. */
	private wording(go: () => void): boolean {
		if (this.settings.needProto === false || this.boardProto === PROTO) return true;
		if (this.boardProto === null && !this.protoSilent) {
			this.afterProto = go;
			if (!this.helloSent) void this.hello();
			return false;
		}
		this.message = this.protoProblem;
		this.hooks.changed?.();
		return false;
	}
	/** The board's `ask_to_ms`: how long a card waits for its drawer before the board pauses (10 s unless it says otherwise). */
	askToMs = 10_000;
	/** The time a look may take, and the time after which no answer is sent any more: well inside the board's wait. */
	get budgetMs(): number {
		return Math.min(this.settings.budgetMs, Math.round(this.askToMs * 0.6));
	}
	get hardMs(): number {
		return Math.min(this.settings.hardMs, Math.round(this.askToMs * 0.85));
	}
	/** The board waits so briefly for the page that a read cannot be done in time. '' = fine. */
	get askToProblem(): string {
		return this.askToMs < 4000 ? `The machine waits only ${(this.askToMs / 1000).toFixed(1)} s for the drawer of a card (its setting ask_to_ms), too short for reading a card. Set it back to 10000 at the machine's console, then connect again.` : '';
	}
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
	/**
	 * Cards that were sent to a drawer and never confirmed because the board restarted in the
	 * middle of the drop. Neither side knows whether they fell: the owner must look. They are in
	 * no drawer total until `settleDoubt()`. Kept across `start()`.
	 */
	doubts: Entry[] = [];
	/** The board's own drawer counts since `emptied`, and where each is full; null until it told them. */
	boardDrawers: { fill: number[]; fullAt: number[] } | null = null;
	/** Full order, pass 2 or later: so many times a card had to be laid aside instead of going back on the stack. */
	aside = 0;
	/** A line under the PAUSED line named 'resume counted': offer it. */
	offerCounted = false;
	/** Cards that were taken on the stack list's word and turned out to be others (the expected card came right after): for the owner, until the next run. */
	listWrong: string[] = [];
	/** The book-free pile check raised its alarm in this run (or the owner resumed past it): it is silent from then on. */
	private pileOff = false;
	private pileAlarm = false;
	/** The board's reason of the pause that stands, and the hint lines it printed under it. */
	private pauseReason = '';
	private hints: string[] = [];
	/** What the pause says about the card in work (see pauses.ts). */
	get fate(): Fate {
		return cardFate(this.pauseReason, this.hints);
	}
	/**
	 * What the owner must be asked at this pause. 'leaving': the card hung at the open gate (took it
	 * off, or it lies in its drawer). 'unknown': a sent card that no sensor sees (took it off, or no
	 * card lay there). 'plain': one Resume.
	 */
	get ask(): 'plain' | 'leaving' | 'unknown' {
		if (this.state !== 'paused') return 'plain';
		const fate = this.fate;
		if (fate === 'leaving' || this.offerCounted) return 'leaving';
		const card = this.stuck ?? this.asked;
		if (fate === 'unknown' && card && card.sent > 0 && card.doneSlot === null && !card.undone && !this.doubts.includes(card)) return 'unknown';
		// A count was taken back: a card fell back into the pipe, or the card lies in its drawer and a sensor read something else.
		if (this.undoneDrawer !== null) return 'unknown';
		return 'plain';
	}
	/** The drawer of the card whose count the board took back at this pause, while nobody has said where it is; else null. */
	get undoneDrawer(): number | null {
		const e = this.tookBack;
		// (only the fall-back watch: "is back on the platform" means the sensors see the card lying there)
		return this.state === 'paused' && e && e.undone && e.sent > 0 && !this.doubts.includes(e) && FELL_BACK.test(this.pauseReason) ? e.sent : null;
	}
	/** The counted card of a "left at an unusual time" pause (CHECK line), while that pause stands; else null. */
	get checked(): Entry | null {
		if (this.state !== 'paused' || !this.message.startsWith('CHECK')) return null;
		return this.entries.findLast((e) => e.check?.startsWith('CHECK') === true && e.doneSlot !== null) ?? null;
	}
	/**
	 * The owner looked after "left at an unusual time" and found the card in another drawer than the
	 * board counted it in. The list follows the owner; the board is told both drawers' new counts.
	 */
	async foundIn(entry: Entry, drawer: number): Promise<void> {
		if (entry.doneSlot === null || entry.doneSlot === drawer || !(drawer >= 1 && drawer <= 10) || !this.entries.includes(entry)) return;
		const from = entry.doneSlot;
		entry.boardSlot ??= from;
		entry.doneSlot = drawer;
		entry.reason += `; found in drawer ${drawer} by hand (the machine counted it in drawer ${from})`;
		this.hooks.changed?.();
		if (this.boardDrawers && !this.linkLost && !this.locked) {
			await this.setDrawer(from, Math.max(0, this.boardDrawers.fill[from] - 1));
			await this.setDrawer(drawer, this.boardDrawers.fill[drawer] + 1);
		}
	}
	/** The board said "DRAWER COUNTS UNSURE" (it lost power before a run had ended); ends when the drawers are named or emptied. */
	countsUnsure = false;
	/** The board's "WARNING: far_chk 0 ..." of the last start or Resume: it does not notice a card in a slot mouth or in the pipe. */
	warning = '';
	/** "RESTARTED during the drop into slot n ...": the board restarted during a single drop typed at its console; a card of no run. */
	restartNote = '';
	/** What the board's `status` says about how it is set up (read only): the shell's angle and slot angles, the FAR note. */
	boardSetup: string[] = [];
	/** The pause that stands is the board's answer to `pause` ("Paused on request."): drawers may come out. Never read from the message text. */
	requested = false;
	/** The drawer a "drawer is full" pause is about (the board's own, or this page's with the board's "Paused on request."); null: none. */
	get fullDrawer(): number | null {
		if (this.state !== 'paused') return null;
		const own = this.pauseReason.match(/^Drawer (\d+) is full/);
		if (own) return Number(own[1]);
		const last = this.entries.at(-1);
		const mine = this.requested && last?.full ? last.reason.match(/^drawer (\d+) is full/) : null;
		return mine ? Number(mine[1]) : null;
	}
	/** The pause that stands is "The feeder stopped": the stack may simply be empty (the board cannot tell that from a card that did not get under the gate). */
	feederStopped = false;
	/** The feeder's own line of this stop said that no card reached sensor 1 (empty stack, or the bottom card did not get under the gate). */
	feederNoCard = false;
	/** Cards the board called long (`card long <n>`), until they are answered. */
	private longCards = new Set<number>();
	/** `resume` was answered "Nothing is paused.": the board may be running on by itself; its `status` tells. */
	private limbo = false;
	/** A `status` was asked because the board was quiet or said it lost lines: a paused board then means a PAUSED line was lost. */
	private probing = false;
	private quiet: ReturnType<typeof setTimeout> | null = null;
	/** The card whose count the board took back at the pause that stands (it read a card after the drop). The owner says whether a card lay there. */
	private tookBack: Entry | null = null;
	/** `drop` went out and may be refused for a moment ("... still watched: 'drop' again in a second"): it is sent again, a few times. */
	private dropTries = 0;
	/** `resume counted` went out: the board may count again a card whose count it had taken back. */
	private recount = false;
	/** The pause as it stood before the Resume that the board then refused ("Nothing moved."). */
	private before: { reason: string; hints: string[]; offer: boolean; stuck: Entry | null; asked: Entry | null; tookBack: Entry | null; message: string; red: Entry[]; requested: boolean; feeder: boolean } | null = null;
	/** Cards on the red list because the board had counted one card more than the page (squareCount). */
	private overRed = new Set<Entry>();
	/** The newest card the board's `count:` line named on this connection (null: none yet). */
	private countCard: number | null = null;
	/** The owner pressed "I took the card off": the board's question whether it was taken or fell is answered with `resume`. */
	private goneAnswer = false;
	/** The card of the last "did not leave" pause, while the board's question about it may still come. */
	private asked: Entry | null = null;
	/** Cards the board named in a RESTARTED line (card number and run), so that the repeated line adds nothing. */
	private restartedSeen = new Set<string>();
	/** Full order, pass 2+: the stack as built in the pass before (null: not used). */
	seq: Sequence | null = null;
	/** Cards of this run taken on the list's word. */
	listed = 0;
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
	/** The board has confirmed this run ("Sorting ..." or its first `card ready`). Before that its figures may be the run before's. */
	private confirmed = false;
	/** The highest card number seen before this run began: a card the page does not know is booked only above it. */
	private floorCard = 0;
	private maxCard = 0;
	/** The run's number as the board gives it (field `run <id>`), once known. Lines of another run are not used. */
	private runId: number | null = null;
	/** Cards the board had counted before this page took the run over. */
	private adoptBase: number | null = null;
	/** S2: the card of this pause that the board could not say about whether it left. */
	private stuck: Entry | null = null;
	/** The highest card number announced in this run: a lower one means the board restarted. */
	private runMax = 0;
	/** The entry `card done` booked last, and the one that was so at the last pause. */
	private lastDone: Entry | null = null;
	/** PAUSED lines seen in this run: a late copy of an old one is not a new pause. */
	private pausedSeen = new Set<string>();
	private newestPaused = '';
	/** Text of the last PAUSED line of this pause: the same line again changes nothing. */
	private lastPaused = '';
	/** Entries of the page before a reload, sent and not confirmed; `adopt()` takes them into the run. */
	private carried: Entry[] = [];
	/** The run number those entries belong to, if the board gave one. */
	private carriedRun: number | null = null;
	/** `count` and `status` were asked after a reconnect; an idle board then means the run is gone. */
	private checking = false;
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
			this.checking = false;
			this.limbo = this.probing = false;
			this.countCard = null;
			// The card in work is finished by the board on its own; its lines are lost (H1).
			this.current = null;
			this.endWaits();
			// A lock-out ends the connection too: its words must stay readable.
			const standing = this.state === 'idle' || this.state === 'finished';
			if (standing) this.message = this.message ? `${this.message.replace(/\n[^\n]*connection lost\.$/, '')}\n${why}.` : `${why}.`;
			else this.message = this.locked && /^LOCKED/.test(this.message) ? `${this.message}\n${why}. Connect again when the wait is over.` : `${why}. The machine finishes the card in work and pauses. Connect again, then resume.`;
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
		this.watchQuiet();
		this.hooks.changed?.();
	}

	/**
	 * While a card is fed or dropped the board speaks every few seconds. If it says nothing for
	 * `quietMs`, a line may have been lost (a PAUSED line among them): its `status` is asked, again
	 * and again while the silence lasts. Every line from the board starts the wait anew.
	 */
	private watchQuiet() {
		if (this.quiet) clearTimeout(this.quiet);
		this.quiet = null;
		const ms = this.settings.quietMs ?? 10_000;
		if (ms <= 0 || !this.mine || this.linkLost || this.locked || (this.state !== 'feeding' && this.state !== 'moving')) return;
		this.quiet = setTimeout(() => {
			this.quiet = null;
			if (!this.mine || this.linkLost || (this.state !== 'feeding' && this.state !== 'moving')) return;
			void this.probe('the machine was quiet');
			this.watchQuiet();
		}, ms);
	}

	/** Asks the board's `status` to learn whether it paused without this page hearing of it. */
	private async probe(why: string): Promise<void> {
		if (!this.mine || this.linkLost || this.locked) return;
		if (!['feeding', 'looking', 'moving'].includes(this.state)) return;
		// (a start or resume that was not answered yet has its own watchdog)
		if (this.awaiting && this.state === 'feeding') return;
		this.probing = true;
		this.note(`# ${why}: asking its status`);
		this.statusOwed++;
		await this.send(command.status());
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
		// (the board may be another one, or flashed anew: it says its wording again)
		this.boardProto = null;
		this.helloSent = false;
		this.statusOwed = this.staleStatus = 0;
		this.protoSilent = false;
		this.afterProto = null;
		if (this.protoTimer) clearTimeout(this.protoTimer);
		this.protoTimer = null;
		this.needCounts = true;
		// Without a pairing guard nothing else follows: ask now. With one, the board answers only after `paired`.
		// Only a run that stands paused has something to resume; otherwise the last message stays.
		if (this.state === 'paused') this.message = 'Connected again. If the machine still holds the run, Resume goes on with the card that lies on the platform.';
		this.hooks.changed?.();
	}

	/**
	 * Right after a connect or reconnect WITHOUT a pairing code (with one, `paired` triggers the same):
	 * the board's word on the last card and on whether it still holds the run, before the owner presses anything.
	 */
	async afterConnect(): Promise<void> {
		if (this.linkLost || this.locked) return;
		const hi = this.hello();
		const rest = this.needCounts && this.mine ? this.askCounts() : this.askStatus();
		await hi;
		await rest;
	}

	/** After a lost link: which card did the board count last, and does it still hold the run? */
	private async askCounts(): Promise<void> {
		if (!this.needCounts || !this.mine || this.linkLost) return;
		this.needCounts = false;
		this.checking = true;
		await this.send(command.count());
		this.statusOwed++;
		await this.send(command.status());
	}

	/** The owner has emptied a drawer (or all of them): the board's count for it starts at 0 again. */
	async emptied(slot: number | 'all'): Promise<boolean> {
		if (this.linkLost || this.locked) return false;
		if (this.boardDrawers) for (let d = 1; d <= 10; d++) if (slot === 'all' || slot === d) this.boardDrawers.fill[d] = 0;
		this.countsUnsure = false;
		return this.send(command.emptied(slot));
	}

	/** Tells the board how many cards lie in a drawer (it forgets its counts at power-off). */
	async setDrawer(slot: number, cards: number): Promise<boolean> {
		if (this.linkLost || this.locked || !(slot >= 1 && slot <= 10)) return false;
		if (this.boardDrawers) this.boardDrawers.fill[slot] = cards;
		this.countsUnsure = false;
		return this.send(command.drawer(slot, cards));
	}

	/** Asks the board for its state and counts (two lines of `status` are read). */
	async askStatus(): Promise<void> {
		this.statusOwed++;
		await this.send(command.status());
	}

	/** After the page was loaded anew: take over the run that stands paused on the board. Its earlier cards are not known here. */
	adopt(): void {
		if (this.state !== 'idle' && this.state !== 'finished') return;
		if (!this.wording(() => this.adopt())) return;
		// R5-1: a card that was dropping when the page was loaded anew is still known; the board's `count` line may name it.
		this.entries = this.entries.filter((e) => this.carried.includes(e));
		this.carried = [];
		this.runId = this.carriedRun;
		this.current = null;
		this.mine = true;
		this.confirmed = true;
		this.adopted = true;
		this.adoptBase = null;
		this.needCounts = true;
		this.boardPaused = false;
		this.baseline = null;
		this.drift = '';
		this.message = 'A run stands paused on the machine. This page does not know its earlier cards. Press Resume to go on with it.';
		this.set('paused');
	}

	async start(): Promise<void> {
		if (!this.wording(() => void this.start())) return;
		if (this.askToProblem) {
			this.message = this.askToProblem;
			return void this.hooks.changed?.();
		}
		this.pileOff = false;
		this.listWrong = [];
		this.requested = this.feederStopped = this.feederNoCard = this.limbo = this.probing = false;
		this.tookBack = this.before = null;
		this.recount = false;
		this.longCards.clear();
		this.overRed.clear();
		this.staleStatus = this.statusOwed;
		this.staleUntil = this.now() + 5000;
		// B2: nothing that was on its way is thrown away with the old list.
		for (const e of this.loose()) this.toRed(e, 'sent, never confirmed; a new run was started');
		this.confirmed = false;
		this.runMax = 0;
		this.stuck = null;
		this.lastDone = null;
		this.pausedSeen.clear();
		this.newestPaused = '';
		this.aside = 0;
		this.listed = 0;
		// The stack as built in the pass before, as a second witness. Only from pass 2, only for a run started here.
		this.seq = (this.settings.orderPass ?? 0) >= 2 && this.settings.expected?.length ? new Sequence(this.settings.expected) : null;
		this.runId = null;
		this.floorCard = this.maxCard;
		this.lastPaused = '';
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
		// (its `sorter:` line describes the board BEFORE this run and may arrive after the first cards: stale)
		this.statusOwed++;
		this.staleStatus = this.statusOwed;
		await this.send(command.status());
		this.expect('start');
		this.warning = this.restartNote = '';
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
	/**
	 * `counted`: the owner says the card of this pause fell into its drawer. `tookOff`: the owner
	 * says it lay on the platform and was taken off. Neither said: nobody knows (red list, S2).
	 */
	async resume(counted = false, tookOff = false): Promise<void> {
		if (this.linkLost || this.state !== 'paused') return;
		// Never with a board that reads the lines differently (review 6, finding 10).
		if (!this.wording(() => void this.resume(counted, tookOff))) return;
		this.turn++;
		// S2: the board could not say whether the card left, and the owner does not say "it fell":
		// it may still have fallen by itself. Nobody counted it, so it is to be looked for by hand.
		const stuck = this.stuck;
		this.stuck = null;
		// The owner's word answers the board's question "the card is gone: taken out, or fallen?" too.
		this.goneAnswer = tookOff && !counted;
		if (stuck) this.asked = stuck;
		// Said after the question: the card went back on the stack, so it is not to be looked for.
		if (tookOff && this.asked && this.asked.doneSlot === null && this.doubts.includes(this.asked) && /could not say whether it left/.test(this.asked.reason)) this.unRed(this.asked);
		if (tookOff || counted) this.asked = null;
		// (review 6: every pause that is not positively known as "the card is still there" counts, not three phrases)
		const fate = this.offerCounted ? 'leaving' : this.fate;
		// What this Resume changes, in case the board refuses it ("... Nothing moved."): the pause then stands as before.
		const before = { reason: this.pauseReason, hints: this.hints, offer: this.offerCounted, stuck, asked: this.asked, tookBack: this.tookBack, message: this.message, red: [...this.doubts], requested: this.requested, feeder: this.feederStopped };
		this.before = before;
		before.asked = stuck ?? before.asked;
		// The count the board took back at this pause: taken off by the owner (it went back on the stack), or nobody
		// found a card: then it lies in its drawer, uncounted, unless the board counts it again ('resume counted').
		const back = this.tookBack;
		this.tookBack = null;
		this.recount = counted;
		if (back && back.undone && !tookOff && !counted && !this.doubts.includes(back) && (FELL_BACK.test(before.reason) || /The card is gone from the platform/.test(before.reason))) this.toRed(back, 'the machine took its count back because a sensor read a card after the drop, and no card was taken out: it is in this drawer, or it fell back into the pipe');
		if (stuck && !counted && !tookOff && stuck.doneSlot === null && !stuck.undone && fate === 'unknown') this.toRed(stuck, 'no sensor saw this card when the machine paused, and nobody counted it: it may have fallen during the tilt, into this drawer or a flatter one on the same side');
		else if (stuck && !counted && !tookOff && stuck.doneSlot === null && fate === 'leaving') this.toRed(stuck, 'the machine could not say whether it left, and Resume was pressed without "count it"');
		this.message = '';
		this.pauseReason = '';
		this.hints = [];
		this.requested = this.feederStopped = this.feederNoCard = this.limbo = this.probing = false;
		this.undoBooked = false;
		this.lastPaused = '';
		this.pausing = false;
		this.offerCounted = false;
		this.set('feeding');
		// H1: lines may have been lost while the link was down: the board's counts first.
		await this.askCounts();
		this.expect('resume');
		this.warning = '';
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
		// B2: a card that was on its way is not forgotten with the run.
		for (const e of this.loose()) this.toRed(e, 'sent, never confirmed; the run was forgotten');
		// The card of a "did not leave" pause may have fallen since: nobody counted it, and nobody will.
		const stuck = this.stuck ?? this.asked;
		this.stuck = this.asked = null;
		if (stuck && stuck.doneSlot === null && !stuck.undone && !this.doubts.includes(stuck)) this.toRed(stuck, 'the machine could not say whether it left; the run was forgotten');
		this.mine = false;
		this.message = '';
		this.endWaits();
		this.set('idle');
		// The board's last word on it, before it forgets the run.
		this.dropTries = 3;
		await this.send(command.count());
		await this.send(command.drop());
	}

	/**
	 * The owner's word at the pause "The feeder stopped": the stack is empty, the run is over. The
	 * board cannot tell an empty stack from a bottom card that did not get under the gate, so it
	 * pauses; this ends the run as finished (the board forgets it) instead of leaving only "Forget this run".
	 */
	async finish(): Promise<void> {
		if (this.state !== 'paused' || this.linkLost || !this.feederStopped) return;
		this.turn++;
		this.current = null;
		for (const e of this.loose()) this.toRed(e, 'sent, never confirmed when the run was ended');
		this.stuck = this.asked = null;
		this.mine = false;
		this.message = '';
		this.feederStopped = this.feederNoCard = false;
		this.endWaits();
		const done = this.done().length;
		this.finishedLine = `Ended by you when the feeder was empty: ${done} card${done === 1 ? '' : 's'} counted.`;
		this.set('finished');
		this.dropTries = 3;
		await this.send(command.count());
		await this.send(command.drop());
	}

	private done(): Entry[] {
		return this.entries.filter((e) => e.doneSlot !== null);
	}

	/** An answered card that was never confirmed (its `card done` may have been lost). */
	/** The board has counted `count` cards in this run. The page books nothing from a mere number: it only says when the two differ. */
	private squareCount(count: number) {
		this.boardCount = count;
		// A run taken over after a reload: its earlier cards are not in this page's list. The first
		// figure the board gives says how many they were; from then on the counts are compared as ever.
		if (this.adopted && this.adoptBase === null) this.adoptBase = Math.max(0, count - this.done().length);
		const mine = this.done().length + (this.adopted ? (this.adoptBase ?? 0) : 0);
		// While a card drops the board may be one ahead of the page for a moment; that is no drift.
		const ahead = this.current && this.current.doneSlot === null && this.current.sent > 0 ? 1 : 0;
		// B1: entries sent and closed (or stopped by a pause) without the board's word. If the board
		// has counted more cards than the page knows, such a card may lie in its drawer: red list,
		// and the board is asked which card it counted last (its answer books that one after all).
		// If the board has not counted more, the card did not fall.
		// (Every sent card without the board's word is a suspect then, the newest first; an older
		// figure that came late may have cleared one wrongly.)
		// (a card already on the red list for this very reason explains one of them: it is not charged to an older card as well)
		for (const e of [...this.overRed]) if (!this.doubts.includes(e) || e.doneSlot !== null) this.overRed.delete(e);
		let over = count - mine - ahead - this.overRed.size;
		// A figure below the page's own is no verdict: it is an old line, or the board was restarted
		// (then `status` says so and the suspects go to the red list there).
		const waiting = count < mine ? [] : this.entries.filter((e) => e !== this.current && e.sent > 0 && (e.pending || (over > 0 && (e.closed || e.refused || e.doneSlot === null) && !e.absent)));
		let red = false;
		for (const e of waiting.reverse()) {
			e.pending = false;
			if (e.doneSlot !== null || e.undone || e.restarted || this.doubts.includes(e)) continue;
			if (over-- > 0) {
				this.toRed(e, 'sent, never confirmed, and the machine has counted one card more than this page');
				this.overRed.add(e);
				red = true;
			}
		}
		if (red && !this.linkLost && this.mine) void this.send(command.count());
		if (count === mine || count === mine + ahead) this.drift = '';
		else this.drift = `The machine has counted ${count} cards in this run, this page ${mine}. Check the drawers against the list.`;
	}

	/**
	 * The board's `count:` line names the newest card that counts, with its slot. Only THAT card is
	 * booked from it (its `card done` line was lost while the link was down). An older entry that
	 * was sent and never confirmed is never booked from a number: its `to` may not have arrived,
	 * and the board may be one ahead for another reason (its own reject).
	 */
	private bookLast(card: number, slot: number, counted: number) {
		if (card > 0 && slot >= 1 && slot <= 10) {
			const entry = this.entries.findLast((e) => e.card === card && !e.restarted);
			if (entry && entry.doneSlot === null && !entry.undone) {
				if (entry.sent !== slot) {
					entry.reason += entry.sent > 0 ? `; the machine put it into drawer ${slot} instead of ${entry.sent}` : `; the machine put it into drawer ${slot} by itself`;
					entry.kind = 'reject';
					entry.sent = slot;
				}
				entry.doneSlot = slot;
				entry.assumed = true;
				this.lastDone = entry;
				entry.refused = entry.closed = false;
				entry.reason = entry.reason.replace(' (never confirmed by the machine)', '');
				entry.reason += ' (booked from the machine\'s "count" line: its "card done" did not arrive)';
				entry.pending = false;
				this.unRed(entry);
				if (this.current === entry) this.current = null;
			} else if (!entry && !this.adopted && this.confirmed && card > this.floorCard && counted > this.done().length) {
				// A1: only in a run the board has confirmed, and only a card number of this run.
				// A card the board dropped by itself while the phone was away (it did not lie flat).
				const own = this.blank(card);
				own.kind = 'reject';
				own.sent = own.doneSlot = slot;
				own.assumed = true;
				own.reason = 'machine: dropped by itself while the connection was down (from its "count" line)';
				this.entries.push(own);
			}
		}
		if (this.confirmed) this.squareCount(counted);
	}

	/** Into the red "look by hand" list: sent to a drawer, and nobody can say whether it fell. */
	private toRed(e: Entry, why: string, restarted = false) {
		e.pending = false;
		if (this.doubts.includes(e)) return;
		e.doubt = true;
		e.closed = true;
		e.restarted = restarted;
		e.reason = `${e.reason.replace(' (never confirmed by the machine)', '')} (${why})`;
		e.run ??= this.runId ?? this.carriedRun;
		this.doubts.push(e);
	}

	/** The board has spoken on a card of the red list. */
	private unRed(e: Entry) {
		const at = this.doubts.indexOf(e);
		if (at >= 0) this.doubts.splice(at, 1);
		e.doubt = false;
	}

	/**
	 * For storing: what must outlive a reload (R5-1). `open`: sent and not confirmed. `held`: sent,
	 * and a pause came instead of `card done` (that line may still be on its way). `doubts`: the red list.
	 */
	snapshot(): Stored {
		const plain = (e: Entry): Entry => ({ ...e, tag: typeof e.tag === 'number' || typeof e.tag === 'string' ? e.tag : undefined });
		const open = this.unsettled();
		// The card of a pause at which no sensor sees it: after a reload the new page cannot know that
		// pause's reason, so the card is stored as "never confirmed" (red list at once), not as "held".
		const card = this.stuck ?? this.asked;
		if (this.ask === 'unknown' && card && !open.includes(card)) open.push(card);
		const held = this.entries.filter((e) => e.sent > 0 && e.doneSlot === null && !e.undone && !e.restarted && !open.includes(e) && !this.doubts.includes(e)).slice(-4);
		// The cards booked last: the board may still take such a count back (`card undone`).
		const last = this.entries.filter((e) => e.doneSlot !== null && !e.restarted).slice(-2);
		return { open: open.map(plain), held: held.map(plain), last: last.map(plain), doubts: this.doubts.map(plain), run: this.runId ?? this.carriedRun };
	}

	/**
	 * After a reload: the red list comes back; a card that was on its way joins it until the board
	 * names it; the others wait unseen for a late `card done`. The board's word on any of them is
	 * taken even before a run is taken over.
	 */
	restore(saved: Partial<Stored> | null): void {
		if (!saved || this.mine || this.entries.length) return;
		this.carriedRun = saved.run ?? null;
		for (const e of saved.doubts ?? []) {
			const entry = { ...e, doubt: true };
			this.doubts.push(entry);
			if (!entry.restarted) this.carried.push(entry);
		}
		for (const e of saved.open ?? []) {
			const entry = { ...e, anew: true };
			this.toRed(entry, 'sent, never confirmed; the page was loaded anew');
			this.carried.push(entry);
		}
		for (const e of saved.held ?? []) this.carried.push({ ...e });
		// Already in the stored log; here only so that a late `card undone` finds its line.
		for (const e of saved.last ?? []) this.carried.push({ ...e, stored: true });
		this.carried.sort((a, b) => a.time - b.time);
		this.entries = [...this.carried];
		this.lastDone = this.entries.findLast((e) => e.doneSlot !== null) ?? null;
		for (const e of this.entries) this.maxCard = Math.max(this.maxCard, e.card);
		this.hooks.changed?.();
	}

	/** Cards per slot, the board's against the page's: only said, never booked. */
	private squareSlots(perSlot: number[], sincePowerOn = true) {
		if (!this.mine || this.adopted || this.state === 'idle' || this.state === 'finished') return;
		if (sincePowerOn && (!this.baseline || !this.entries.length)) {
			if (!this.entries.length) this.baseline = perSlot;
			return;
		}
		const base = sincePowerOn ? this.baseline! : new Array<number>(11).fill(0);
		const mine = new Array<number>(11).fill(0);
		for (const e of this.done()) mine[e.boardSlot ?? e.doneSlot!]++;
		const off: string[] = [];
		for (let d = 1; d <= 10; d++) {
			const diff = perSlot[d] - base[d] - mine[d];
			if (diff !== 0 && !(diff === 1 && this.current?.sent === d && this.current.doneSlot === null)) off.push(`drawer ${d}: machine ${perSlot[d] - base[d]}, page ${mine[d]}`);
		}
		this.drift = off.length ? `Counts differ (${off.join('; ')}). Check those drawers against the list.` : '';
	}

	/** Unsettled, or closed while the board has not yet said whether it counted the card. */
	private loose(): Entry[] {
		return this.entries.filter((e) => e.doneSlot === null && e.sent > 0 && !e.undone && !e.refused && (!e.closed || e.pending) && !this.doubts.includes(e));
	}

	/** Cards that were sent to a drawer and are neither confirmed nor refused nor announced again. */
	private unsettled(): Entry[] {
		return this.entries.filter((e) => e.doneSlot === null && e.sent > 0 && !e.undone && !e.refused && !e.closed);
	}

	/**
	 * The board holds no run any more while this page thought one was going: it ended while the
	 * link was down, or the board restarted and forgot it.
	 */
	private runGone(why: string) {
		if (!this.mine || this.state === 'idle' || this.state === 'finished') return;
		this.turn++;
		this.endWaits();
		this.current = null;
		this.mine = false;
		this.drift = '';
		const open = this.loose();
		const done = this.done().length;
		const all = this.settings.count > 0 ? done >= this.settings.count : done > 0;
		// The board said that it restarted in this run: that run did not end, it was cut off.
		const cutOff = [...this.restartedSeen].some((k) => k.startsWith(`${this.runId}:`) || k.startsWith('null:'));
		if (!open.length && all && this.boardCount === done && !cutOff) {
			// The last card fell while the link was down; "Run finished" was lost with it.
			this.finishedLine = `The run ended while the connection was down: ${done} cards counted by the machine and by this page.`;
			this.message = '';
			return this.set('finished');
		}
		// A card that was on its way when the board forgot the run: nobody counted it.
		for (const e of open) this.toRed(e, 'sent, never confirmed: the machine restarted', true);
		this.message = `${why}\nThe machine holds no run any more (it was restarted, or the run was dropped). ${open.length || cutOff ? 'See the card to check by hand below. ' : ''}Take any card off the platform and start again.`;
		this.set('idle');
	}

	/**
	 * C1: in pass 2 or later of a full order the stack is already in order. The feeder takes from the
	 * bottom, a card put back goes on top: it would be fed last and land out of place. So it stays out.
	 */
	private inOrder(text: string): string {
		const pass = this.settings.orderPass ?? 0;
		if (pass < 2 || !/back on the stack/i.test(text) || /PASS \d+ OF A FULL ORDER/.test(text)) return text;
		this.aside++;
		return `${text}\nPASS ${pass} OF A FULL ORDER: do NOT put the card back on the stack (it would be fed last and end out of place). Lay it aside and sort it in by hand at the end.`;
	}

	/** A line that carries a run number belongs to this run? Without a number: yes (the strict rules apply instead). */
	private sameRun(run: number | null, names = true): boolean {
		if (run === null) return true;
		if (!this.mine) return this.carriedRun === null || run === this.carriedRun || !this.carried.length;
		if (this.runId === null) {
			// The first numbered line after the board confirmed the start names this run.
			// (never a `sorter:` line: it may be the answer to the `status` of BEFORE the start and name the run before)
			if (!names) return true;
			if (this.confirmed) this.runId = run;
			return this.confirmed;
		}
		return run === this.runId;
	}

	/** The owner looked into the drawer of a card in doubt: `fell` = it lies there. */
	settleDoubt(entry: Entry, fell: boolean): void {
		const at = this.doubts.indexOf(entry);
		if (at < 0) return;
		this.doubts.splice(at, 1);
		entry.doubt = false;
		if (fell) {
			entry.doneSlot = entry.sent;
			if (entry.undone) {
				entry.undone = false;
				entry.kind = entry.wasKind ?? entry.kind;
			}
			entry.assumed = true;
			entry.reason += '; found in the drawer by hand';
		} else {
			entry.closed = true;
			entry.absent = true;
			entry.reason += '; not in the drawer';
		}
		this.hooks.changed?.();
	}

	/** H3: the board took a count back. */
	private uncount(card: number | null, below = Infinity) {
		// A2: only the card the board names (`card undone <n>`). If that line was lost, its PAUSED
		// text stands alone: then it is the newest counted card before the card of that PAUSED line.
		// Each PAUSED line is used once (its second copy is dropped before it gets here).
		const entry = card !== null ? this.entries.findLast((e) => e.card === card && e.doneSlot !== null) : this.entries.findLast((e) => e.doneSlot !== null && !e.restarted && e.card < below);
		if (!entry || entry.doneSlot === null) {
			// Its `card done` never came, so it was not booked: but the board's word stands, the
			// card is back on the platform. It leaves the red list and no late line books it.
			const open = card !== null ? this.entries.findLast((e) => e.card === card && !e.restarted && !e.undone && e.sent > 0) : undefined;
			if (open) {
				open.undone = true;
				open.pending = false;
				open.reason += ' (the machine says it slid back onto the platform: not counted)';
				this.unRed(open);
			}
			return;
		}
		entry.reason += ` (was counted in drawer ${entry.doneSlot}; the machine took the count back: the card slid back)`;
		entry.sent = entry.doneSlot;
		entry.doneSlot = null;
		entry.undone = true;
		entry.wasKind = entry.kind;
		entry.kind = 'stop';
		this.tookBack = entry;
		this.boardCount = Math.max(0, this.boardCount - 1);
	}

	private async onLine(line: string) {
		this.note(line);
		const event = parseLine(line);
		if (this.quiet) this.watchQuiet();
		// The feeder's own line before a pause "The feeder stopped": it names the empty stack as one of two causes.
		if (event.kind === 'other' && /No card reached sensor 1/.test(event.text)) this.feederNoCard = true;
		switch (event.kind) {
			case 'long':
				// Before its `card ready` (or its PAUSED line, with the board's default long_chk 2).
				if (this.mine) this.longCards.add(event.card);
				this.lastOther = event.text;
				this.hooks.changed?.();
				return;
			case 'unpaired':
				// Over the cable the board wants no code: the same as `paired`, the first questions follow.
				this.locked = false;
				this.paired = true;
				this.refusedCode = false;
				this.hooks.changed?.();
				await this.afterConnect();
				return;
			case 'ready':
				this.alive();
				// a run is going on: the board no longer repeats its restart note (the `status` answer of the start may have brought it once more)
				this.restartNote = '';
				return this.onReady(event.card);
			case 'done': {
				this.alive();
				// S5: a run this page does not own (typed on USB, the BOOT demo) is not booked here.
				// (Its own card that was on its way when the run was forgotten or the page reloaded is.)
				if (!this.mine && !this.entries.some((e) => e.card === event.card && e.sent === event.slot && e.doneSlot === null && !e.undone && !e.restarted)) return void this.note(`# card done ${event.card}: not this page's run, not booked`);
				// The card that had just left when the run before was stopped: its line can come directly before the
				// new run's "Sorting ..." line. It is booked by its run number, into the entry that waits on the red list.
				if (event.run !== null && event.run !== this.runId) {
					const old = this.doubts.find((e) => e.card === event.card && e.run === event.run && e.doneSlot === null && e.sent > 0 && !e.undone);
					if (old) {
						if (event.slot !== old.sent) {
							old.reason += `; machine: dropped into drawer ${event.slot} instead of ${old.sent}`;
							if (event.byBoard) old.kind = 'reject';
						}
						old.doneSlot = event.slot;
						old.machineMs = event.ms;
						old.restarted = false;
						this.unRed(old);
						if (!this.entries.includes(old)) this.entries.unshift(old);
						this.note(`# card done ${event.card} of run ${event.run}: the run before, booked`);
						this.hooks.changed?.();
						return;
					}
				}
				// S1: the line names its run (newer boards): a card of another run is not booked.
				if (!this.sameRun(event.run)) return void this.note(`# card done ${event.card} of run ${event.run}: not this page's run, not booked`);
				this.maxCard = Math.max(this.maxCard, event.card);
				// M5: the same line twice (two listeners after a bad reconnect) books nothing new.
				if (this.entries.some((e) => e.card === event.card && e.doneSlot === event.slot && !e.assumed)) return;
				// S4: a late copy of the line after the board took this count back.
				// (Not after this page's 'resume counted': then the owner said the card lies in its drawer and the board counts it again.)
				{
					const back = this.entries.findLast((e) => e.card === event.card && e.undone);
					if (back && !(this.recount && back.sent > 0)) return;
					if (back) {
						this.recount = false;
						back.undone = false;
						back.kind = back.wasKind ?? 'sorted';
						back.reason += '; counted again by the machine on your word: it lies in its drawer';
					}
				}
				// Over Bluetooth `card ready` of the next card can overtake this line; the entry may
				// then already be booked as "assumed done" (see onReady).
				let entry = this.entries.findLast((e) => e.card === event.card && (e.doneSlot === null || e.assumed) && !e.undone && !e.restarted);
				if (!entry) {
					// A card number from before this run: not ours to book (A1).
					if (event.card <= this.floorCard) return void this.note(`# card done ${event.card}: a card of an earlier run, not booked`);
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
				this.lastDone = entry;
				entry.pending = false;
				this.unRed(entry);
				if (entry.closed) {
					entry.closed = false;
					entry.reason = entry.reason.replace(' (never confirmed by the machine)', '');
				}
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
			case 'started':
				this.lastOther = event.text;
				if (this.mine) {
					this.confirmed = true;
					// The start line of a run this page started names it, whatever came before.
					if (event.run !== null && (this.runId === null || this.entries.every((e) => e.doneSlot === null))) this.runId = event.run;
				}
				this.alive();
				this.hooks.changed?.();
				return;
			case 'drawers':
				this.boardDrawers = { fill: event.fill, fullAt: event.fullAt };
				this.hooks.drawers?.(event.fill, event.fullAt);
				this.hooks.changed?.();
				return;
			case 'drawerSet':
				if (this.boardDrawers) for (let d = 1; d <= 10; d++) if (event.slot === 0 || event.slot === d) this.boardDrawers.fill[d] = event.count;
				if (this.boardDrawers) this.hooks.drawers?.(this.boardDrawers.fill, this.boardDrawers.fullAt);
				this.hooks.changed?.();
				return;
			case 'drawerFull': {
				if (this.boardDrawers) this.boardDrawers.fill[event.slot] = event.count;
				if (!this.mine) return void this.hooks.changed?.();
				const entry = this.current;
				if (event.card !== null && entry && entry.card === event.card && entry.doneSlot === null) {
					// The board did not take the `to`: the card lies where it lay and waits. Like a drawer
					// the page itself finds full: `pause`, the owner empties it, `resume` announces the card again.
					this.turn++;
					entry.reason = `drawer ${event.slot} is full (${entry.reason})`;
					entry.kind = 'stop';
					entry.sent = 0;
					entry.full = true;
					this.message = `Card ${event.card}: drawer ${event.slot} is full (the machine counts ${event.count} cards in it, full at ${event.fullAt}). Take that drawer out, empty it, put it back, press "I emptied drawer ${event.slot}", then resume. The card stays on the platform.`;
					this.waitForPause();
					this.hooks.changed?.();
					await this.send(command.pause());
					return;
				}
				// The board's own target (its reject slot): its PAUSED line follows and says what to do.
				this.message = event.text;
				this.hooks.changed?.();
				return;
			}
			case 'undone':
				if (!this.sameRun(event.run)) return void this.note('# card undone of another run: not followed');
				this.uncount(event.card);
				this.undoBooked = true;
				if (event.count !== null) this.boardCount = event.count;
				this.hooks.changed?.();
				return;
			case 'status': {
				// An answer to a `status` asked BEFORE this run was started: it describes the board as it was
				// then (idle, the card number and the run of before). `sorter:` is an ordinary line and may
				// come after the first cards of the new run; it says nothing about this run (review 6, finding 2).
				if (this.statusOwed > 0) this.statusOwed--;
				if (this.staleStatus > 0 && this.now() < this.staleUntil) {
					this.staleStatus--;
					return void this.hooks.changed?.();
				}
				this.staleStatus = 0;
				// The board's card number only falls when the board was restarted: its numbers begin anew.
				if (event.card !== null) {
					if (event.card < this.maxCard) this.floorCard = Math.min(this.floorCard, event.card);
					this.maxCard = event.card;
				}
				// S1: within a run the board's card number never falls: it was restarted and is in a run
				// this page did not start. Nothing of that run is booked here.
				if (this.mine && event.card !== null && event.card < this.runMax - 1) {
					this.checking = false;
					return this.runGone(`The machine is at card ${event.card}, this page's run was at card ${this.runMax}: the machine was restarted.`);
				}
				if (this.mine && this.checking && /^idle/.test(event.state)) {
					this.checking = false;
					return this.runGone('The machine is idle.');
				}
				// After a reload: a card that was held at a pause ("did not leave"), and the board holds no run
				// any more or is in another one. Nobody counted that card and nobody will: it is to be looked for.
				if (!this.mine && this.carried.length && (/^idle/.test(event.state) || (event.run !== null && this.carriedRun !== null && event.run !== this.carriedRun))) {
					for (const e of this.carried) if (e.sent > 0 && e.doneSlot === null && !e.undone && !this.doubts.includes(e)) this.toRed(e, 'not confirmed when the page was loaded anew, and the machine holds no run any more');
				}
				if (!this.sameRun(event.run, false)) {
					// The board is in another run than the one this page sorts: this page's run is gone.
					if (this.mine && this.runId !== null && this.checking) {
						this.checking = false;
						return this.runGone('The machine is in another run.');
					}
					return void this.hooks.changed?.();
				}
				this.boardPaused = !this.mine && /paus/.test(event.state);
				const asked = this.checking;
				this.checking = false;
				const probing = this.probing;
				const limbo = this.limbo;
				this.probing = this.limbo = false;
				// "Nothing is paused." came for a Resume, and the board is neither idle nor paused: it went on by
				// itself (the link was back before its pause was due). The page goes on with it.
				if (limbo && this.mine && this.state === 'paused' && !/^(idle|paus)/.test(event.state)) {
					this.message = '';
					this.note('# the machine runs on: no pause was owed any more');
					this.set('feeding');
				} else if (limbo && this.mine && this.state === 'paused' && /^paus/.test(event.state)) {
					this.message = 'The machine is paused now. Press Resume.';
				}
				// The board stands paused while this page waits for a card or a drop: its PAUSED line did not arrive.
				if (probing && this.mine && /^paus/.test(event.state) && ['feeding', 'looking', 'moving'].includes(this.state) && !(this.awaiting && this.state === 'feeding')) {
					if (event.counted !== null && this.entries.length) this.squareCount(event.counted);
					this.note('# the machine is paused and its PAUSED line did not arrive');
					await this.onLine(`PAUSED at card ${event.card ?? this.runMax}: ${LOST_PAUSE}`);
					await this.send(command.count());
					return;
				}
				// Asked after a reconnect, and the board is idle: the run ended or was forgotten meanwhile.
				if (asked && /^idle/.test(event.state)) return this.runGone('The machine is idle.');
				if (event.counted !== null && this.mine && this.state !== 'idle' && this.state !== 'finished' && this.entries.length) this.squareCount(event.counted);
				this.hooks.changed?.();
				return;
			}
			case 'count':
				this.maxCard = Math.max(this.maxCard, event.card);
				// (`count:` is a priority line: it cannot be the late answer to a question of before the start)
				if (!this.sameRun(event.run)) return void this.hooks.changed?.();
				this.countCard = event.card;
				// After "Forget this run": the board's word on a card of the red list is noted for the owner.
				if (!this.mine) {
					// (Only noted: the owner looks and says. A run that was forgotten cannot be asked again.)
					const named = this.doubts.find((e) => e.card === event.card && e.sent === event.slot && !e.restarted);
					if (named && !/the machine's count names it/.test(named.reason)) named.reason += `; the machine's count names it in drawer ${event.slot}`;
				}
				if (this.mine && this.state !== 'idle' && this.state !== 'finished') {
					this.bookLast(event.card, event.slot, event.counted);
					if (!this.drift) this.squareSlots(event.perSlot, false);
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
				// One of them may have been a PAUSED line: the board's state is asked, not assumed.
				await this.probe(`the machine lost ${event.lines} line(s) on the way to the phone`);
				return;
			case 'restarted': {
				// The board restarted while this card was in work; it did not count it. Look by hand.
				const key = `${event.run}:${event.card}`;
				if (this.restartedSeen.has(key)) return;
				this.restartedSeen.add(key);
				const where = event.leaving ? `the gate was open: it is probably in drawer ${event.slot}, look there and under the gate` : `the gate was shut: it lies on the platform, or slid into drawer ${event.slot} or a flatter one on that side`;
				let entry = [...this.entries, ...this.doubts].findLast((e) => e.card === event.card && e.doneSlot === null && !e.undone && (e.run === undefined || e.run === null || event.run === null || e.run === event.run));
				if (!entry) {
					// Booked already (its `card done` came): the board's line is about a card that counts. Nothing to look for.
					if ([...this.entries].some((e) => e.card === event.card && e.doneSlot !== null && (event.run === null || this.runId === null || this.runId === event.run))) return;
					entry = this.blank(event.card);
					entry.sent = event.slot;
					entry.kind = 'sorted';
					entry.reason = 'a card this page has no line for';
					entry.run = event.run;
				}
				if (this.doubts.includes(entry)) {
					if (!/the machine restarted while/.test(entry.reason)) entry.reason += `; the machine restarted while it was in work, ${where}`;
				} else this.toRed(entry, `the machine restarted while this card was in work and did not count it; ${where}`, true);
				entry.restarted = true;
				this.hooks.changed?.();
				return;
			}
			case 'proto': {
				this.boardProto = event.version;
				this.protoSilent = false;
				if (this.protoTimer) clearTimeout(this.protoTimer);
				this.protoTimer = null;
				const go = this.afterProto;
				this.afterProto = null;
				if (this.protoProblem) {
					if (this.state === 'idle' || this.state === 'finished' || go) this.message = this.protoProblem;
				} else if (go) go();
				this.hooks.changed?.();
				return;
			}
			case 'askTo':
				if (event.ms >= 1000) this.askToMs = event.ms;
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
				// `slot <n>` typed at the board's console (this page never sends it): not a pause of a sorting run.
				if (/^PAUSED during the drop into slot/.test(event.text)) {
					this.lastOther = event.text;
					return void this.hooks.changed?.();
				}
				// A pause of another run (the board was restarted and runs something else) is not this run's.
				if (event.run !== null && this.runId !== null && event.run !== this.runId) return void this.note('# PAUSED line of another run: not followed');
				// "The card is gone from the platform ... back on the stack: 'resume' again": the owner said so already.
				if (this.goneAnswer && /The card is gone from the platform/.test(event.text) && this.state !== 'paused') {
					this.goneAnswer = false;
					this.pausedSeen.add(event.text);
					this.note('# the card is gone, and the owner said they took it off: resume again');
					this.expect('resume');
					await this.send(command.resume());
					return;
				}
				this.goneAnswer = false;
				// A2: the same line again (two listeners) is not a second pause and takes no second count back.
				if (this.state === 'paused' && event.text === this.lastPaused) return;
				// A late copy of an older pause line (it names a card before the newest one).
				// (It was seen before, and another pause has come since.)
				if (this.pausedSeen.has(event.text) && event.text !== this.newestPaused) return void this.note('# a late copy of an old PAUSED line: not a new pause');
				this.pausedSeen.add(event.text);
				this.pauseReason = event.text.replace(/^PAUSED[^:]*:\s*/, '');
				this.hints = [];
				this.limbo = this.probing = false;
				this.before = null;
				this.recount = false;
				this.tookBack = this.tookBack?.undone ? this.tookBack : null;
				this.requested = /: Paused on request\.$/.test(event.text);
				this.feederStopped = /^The feeder stopped/.test(this.pauseReason);
				if (!this.feederStopped) this.feederNoCard = false;
				this.newestPaused = event.text;
				this.lastPaused = event.text;
				this.turn++;
				this.pauses++;
				this.silent = false;
				this.endWaits();
				// The card in work did not get done (a `card done` would have come first).
				if (this.current && this.current.doneSlot === null) {
					this.current.refused = true;
					if (this.current.sent > 0) {
						this.stuck = this.current;
						// Its `card done` may have been lost: the count in this very line tells.
						this.current.pending = true;
					}
				}
				this.current = null;
				// H3: the card counted before the pause is back on the platform.
				// (The board names the card in `card undone <n>`; only an older board without that line is taken by its text.)
				if (/is NOT counted any more/.test(event.text) && !this.undoBooked) {
					this.undoBooked = true;
					this.uncount(null, event.card ?? Infinity);
				}
				// The board's own count stands in every PAUSED line: it is followed, never an assumption of the page.
				if (event.count !== null) this.squareCount(event.count);
				// Keep a CHECK line that came just before; it says where to look. And keep this page's
				// own reason when the pause is only the answer to its `stop` or `pause`.
				this.offerCounted = false;
				if (this.message.startsWith('CHECK')) this.message = `${this.message}\n${this.inOrder(event.text)}`;
				else if (!(this.message && /: (Stopped|Paused on request)\.$/.test(event.text))) this.message = this.inOrder(event.text);
				this.set('paused');
				return;
			case 'finished':
				this.finishedLine = event.text;
				this.current = null;
				if (event.count !== null && this.mine) this.squareCount(event.count);
				// Whatever is still open at the end is not on its way any more.
				for (const e of this.loose()) this.toRed(e, 'sent, never confirmed when the run ended');
				this.mine = false;
				this.endWaits();
				this.set('finished');
				return;
			case 'resuming':
				// May arrive after the `card ready` it belongs to (that line is sent first).
				// It is an ordinary line and can even come after the PAUSED line that followed it: it never changes the state.
				if (this.awaiting === 'resume') this.alive();
				// The board's own word: the card that waited for its drawer when the page was loaded anew was
				// never tilted, it lies flat and is asked for again under this number. It is not to be looked
				// for (and must not be counted by hand on top of its new booking). Only the card announced
				// directly before, and only when the board's `count:` line named an older card as its newest.
				if (event.still && this.mine) {
					const waited = this.doubts.find((e) => e.anew && e.card === event.card - 1 && e.doneSlot === null && !e.restarted && !e.undone);
					if (waited && this.countCard !== null && this.countCard < waited.card) {
						this.unRed(waited);
						waited.anew = false;
						waited.closed = true;
						waited.reason += `; the machine says it never left the platform: asked for again as card ${event.card}`;
						this.note(`# card ${waited.card} still lay on the platform: off the red list`);
					}
				}
				this.hooks.changed?.();
				return;
			case 'resumeRefused': {
				// Nothing moved. Show the board's words, do nothing else (M1, M2).
				const was = this.awaiting;
				const pausing = this.pausing;
				// `drop` right after a card left: the board still watches that card and says "'drop' again in a second".
				// The page has ended the run already; the board must forget it too, so the page asks again by itself.
				if (/still watched: 'drop' again/.test(event.text) && !this.mine && this.dropTries > 0) {
					this.dropTries--;
					this.note('# drop refused for a moment: sent again in 1.2 s');
					setTimeout(() => {
						if (this.mine || this.linkLost) return;
						void this.send(command.count());
						void this.send(command.drop());
					}, 1200);
					return void this.hooks.changed?.();
				}
				// The board's first-moves guard: said plainly, the board's words after it. Nothing to work around.
				const said = /^Not started: the servo directions are not confirmed/.test(event.text)
					? `The machine's first-moves test is not done, so it starts no sorting. It is done once, at the machine's own console (cable), not from this page. The machine says: ${event.text}`
					: /^Not started: the phone page/.test(event.text)
						? `The machine refused: it and this page do not speak the same wording of the lines, or the page's first line on this connection was lost (${event.text.replace(/^Not started: /, '')}). Nothing moved. Press "Connect again"; if this stays, load the page anew while the phone has internet, or update the machine's firmware.`
					: /^Not started: the saved settings are from older firmware/.test(event.text)
						? `The machine's saved settings are from older firmware, so it starts no sorting until they were looked at. That is done once at the machine's own console (cable), not from this page. The machine says: ${event.text}`
						: event.text;
				// The board's first-moves guard: said plainly, the board's words after it. Nothing to work around.
				this.lastOther = said;
				// `resume` and the board knows of no pause: its run is over or forgotten.
				this.endWaits();
				// A Resume the board did not take because a card is still seen ("... Nothing moved."): the pause stands
				// exactly as before, with its question and its buttons; what the Resume put on the red list comes off again.
				if (was === 'resume' && this.before && /Nothing (moved|started)\.?$/.test(event.text) && this.state === 'feeding') {
					const b = this.before;
					this.before = null;
					this.pauseReason = b.reason;
					this.hints = b.hints;
					this.offerCounted = b.offer;
					this.stuck = b.stuck;
					this.asked = b.asked;
					this.tookBack = b.tookBack;
					this.requested = b.requested;
					this.feederStopped = b.feeder;
					this.recount = false;
					for (const e of [...this.doubts]) if (!b.red.includes(e)) {
						this.unRed(e);
						e.closed = false;
						e.reason = e.reason.replace(/ \((no sensor saw this card|the machine could not say whether it left|the machine took its count back)[^)]*\)$/, '');
					}
					this.lastPaused = this.newestPaused;
					this.message = `${said.replace(/'resume'/g, 'Resume')}\n${b.message}`;
					this.set('paused');
					return;
				}
				// `resume`, and the board knows of no pause: it still finishes the card in work (a PAUSED
				// line follows), or its run is over or forgotten. Its `status` tells which.
				if (/^Nothing is paused/.test(said) && was === 'resume' && this.mine) {
					this.message = 'The machine was not paused yet (it was still finishing a card, or it went on by itself when the connection came back). Asking what it does now…';
					this.limbo = true;
					this.set('paused');
					this.checking = true;
					this.statusOwed++;
					await this.send(command.status());
					return;
				}
				if (was === 'start' && this.state === 'feeding' && !this.entries.length) {
					this.message = said;
					this.mine = false;
					this.set('idle');
				} else if (this.state === 'feeding' || this.state === 'paused' || pausing) {
					this.message = said;
					if (this.state !== 'idle' && this.state !== 'finished') this.set('paused');
					else this.hooks.changed?.();
				} else this.hooks.changed?.();
				return;
			}
			case 'level':
				// Only a board that was switched on anew asks for this: its card numbers begin at 1 again.
				this.maxCard = this.floorCard = 0;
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
				// First the wording, then (after a reconnect) the board's word on the last card, before anything else is done.
				{
					// (both begun in this turn, hello first: the board's answers may come before either is through)
					const hi = this.hello();
					// (no run of this page: `status` all the same, it carries the board's restart note, its drawer counts and its set-up)
					const counts = this.needCounts && this.mine ? this.askCounts() : this.askStatus();
					await hi;
					await counts;
				}
				return;
			default:
				if (event.kind === 'other') {
					// The lines the board prints under a PAUSED line (they begin with two blanks) say where the
					// card is and what the buttons mean: they belong to the pause, not to a line that is gone
					// with the next one. The trailer says nothing.
					if (this.state === 'paused' && this.pauseReason && /^(?:> ?)?\s{2,}\S/.test(line) && !this.hints.includes(event.text)) {
						if (!TRAILER.test(event.text)) {
							this.hints.push(event.text);
							if (!this.message.includes(event.text)) this.message = `${this.message}\n${event.text}`;
						}
						if (/'resume counted'/.test(event.text)) this.offerCounted = true;
						return void this.hooks.changed?.();
					}
					if (/^DRAWER COUNTS UNSURE/.test(event.text)) this.countsUnsure = true;
					if (/^WARNING: far_chk 0/.test(event.text)) {
						this.warning = event.text;
						return void this.hooks.changed?.();
					}
					if (/^RESTARTED during the drop into slot \d+/.test(event.text)) {
						this.restartNote = event.text;
						return void this.hooks.changed?.();
					}
					// A levelling outside a run was stopped (a card was read, a sensor fault): no pause, nothing to resume.
					// The servos stand somewhere: Home is needed before the next start, as the board says.
					if (/^STOPPED while the servos went level/.test(event.text)) {
						this.needsHome = true;
						this.lastOther = event.text;
						if (this.state !== 'feeding' && this.state !== 'paused') this.message = event.text;
						return void this.hooks.changed?.();
					}
					if (/^(Shell: \d+ degree|Note: the FAR level)/.test(event.text)) {
						const head = event.text.slice(0, 6);
						this.boardSetup = [...this.boardSetup.filter((l) => !l.startsWith(head)), event.text];
						return void this.hooks.changed?.();
					}
					// After a stop: the card that had just left is back (its count is gone). It belongs to the pause, not to a line the next one wipes.
					if (this.state === 'paused' && /^Card \d+ is back on the platform after the stop/.test(event.text) && !this.message.includes(event.text)) this.message = this.message ? `${this.message}\n${event.text}` : event.text;
					this.lastOther = event.text;
					// A hint under the PAUSED line: the card may have fallen by itself.
					if (this.state === 'paused' && /'resume counted'/.test(event.text)) this.offerCounted = true;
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
		// S3: a late or doubled copy of a line this page has dealt with: a card whose `card done`
		// (or `card undone`) is in, or a number below the newest one. One look, one answer, one entry.
		if (this.mine) {
			const known = this.entries.findLast((e) => e.card === card && !e.restarted);
			if (card < this.runMax || (known && (known.doneSlot !== null || known.undone))) return void this.note(`# card ready ${card}: a late copy, not answered again`);
		}
		// H7: only a run this page started or resumed, in a state that expects a card, is answered.
		// A `pause` is on its way to the board and this card was announced meanwhile: the board pauses with
		// the card lying flat ("Paused on request."); it is simply not answered, and nothing is stopped.
		if (this.mine && this.pausing && !this.linkLost && !this.locked) {
			this.turn++;
			this.runMax = Math.max(this.runMax, card);
			this.maxCard = Math.max(this.maxCard, card);
			this.confirmed = true;
			this.note(`# card ready ${card} while the pause is awaited: not answered, the machine pauses with it on the platform`);
			return void this.hooks.changed?.();
		}
		const expected = this.mine && !this.linkLost && !this.locked && (['feeding', 'looking', 'moving'].includes(this.state) || (this.state === 'paused' && (this.silent || this.limbo)));
		this.silent = false;
		if (expected && this.limbo) {
			// "Nothing is paused." and the board feeds on: this card is the run's next one.
			this.limbo = false;
			this.checking = false;
			this.message = '';
		}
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
		this.confirmed = true;
		this.runMax = Math.max(this.runMax, card);
		// A CHECK line of a card before (left_chk 1: the run went on) is not the head of a later pause; it stays with its card in the log.
		if (this.message.startsWith('CHECK')) this.message = '';
		// A number at or below the floor: the board was restarted and counts from 1 again.
		if (card <= this.floorCard) this.floorCard = card - 1;
		this.maxCard = Math.max(this.maxCard, card);
		// S3: the same line again for a card that is being looked at or was answered: one look, one answer.
		if ((this.state === 'looking' && this.looking === card) || (this.current?.card === card && this.current.sent > 0)) return;
		const turn = ++this.turn;
		// A new card is announced: whatever was sent before and never confirmed is not on its way
		// any more (its `to` did not arrive and the card comes again under this number, or it was
		// taken off). It is closed, NOT booked: only the board's `card done` or `count` line books.
		let closed = false;
		for (const e of this.unsettled()) {
			if (e.card === card) continue;
			e.closed = closed = true;
			e.pending = true;
			e.reason += ' (never confirmed by the machine)';
		}
		// If its `card done` was merely lost, the board's `count` line names it and it is booked after all.
		if (closed) void this.send(command.count());
		this.current = null;
		this.looking = card;
		this.set('looking');
		// H5: the card must be answered well before the board gives up waiting (`ask_to_ms`).
		const t0 = this.now();
		const wanted = () => turn === this.turn && this.now() - t0 < this.budgetMs;
		let look: Look = { code: null, card: null, faults: null, ms: 0 };
		let looks = 0;
		let lookMs = 0;
		// The time limit must act even when ONE look hangs (the reader still loading, a slow phone): the
		// board gives up at `ask_to_ms`, and by then this page must have spoken. A look that is still
		// running at `hardMs` is left behind; the machine is stopped with the reason.
		let over: ReturnType<typeof setTimeout> | null = null;
		const tooLong = new Promise<'over'>((done) => (over = setTimeout(() => done('over'), this.hardMs)));
		try {
			const looking = (async () => {
				do {
					const one = await this.hooks.look(wanted);
					if (turn !== this.turn) return;
					look = one;
					looks++;
					lookMs += one.ms;
					// A card that lies wrong is not worth another look; an unread code is.
				} while (wanted() && !look.card && !look.faults?.length && looks <= this.settings.retries);
			})();
			const first = await Promise.race([looking.then(() => 'done' as const), tooLong]);
			if (over) clearTimeout(over);
			if (first === 'over' && turn === this.turn && this.state === 'looking') {
				looking.catch(() => {});
				this.turn++;
				const entry = this.blank(card);
				entry.reason = `the look was not finished after ${(this.hardMs / 1000).toFixed(1)} s, too long`;
				this.entries.push(entry);
				this.current = entry;
				this.message = this.inOrder(`Card ${card}: reading it took too long (more than ${(this.hardMs / 1000).toFixed(1)} s: the text reader was still busy, or the phone is too slow just now). The machine is stopped before it gives up by itself. Take the card off the platform, put it back on the stack, then resume.`);
				this.set('paused');
				await this.send(command.stop());
				return;
			}
		} catch (e) {
			if (over) clearTimeout(over);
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

		// Full order, pass 2+: what the stack should hold at this place (sequence.ts). It may speak FOR a
		// card the reader was not sure of, and it notices a stack that was not built as the page said.
		// It never names a drawer for a card the evidence does not fit: then nothing changes.
		let listed = '';
		let orderLost: string | null = null;
		const seq = this.seq;
		if (seq && !seq.off && this.now() - t0 <= this.hardMs) {
			if (look.card) {
				const seen = seq.sure(look.card.id);
				if (seen.kind === 'miss' && seen.lost) orderLost = seen.expected ?? '';
				// The card before was taken as this very card on the list's word: it was another one.
				if (seq.wrongWord) {
					const wrong = this.entries.findLast((e) => e.listed && e.id === seq.wrongWord);
					seq.wrongWord = null;
					if (wrong) {
						const note = `Card ${wrong.card} was taken as ${(wrong.name ?? wrong.id ?? '').toString()} on the word of the stack list, but that card itself came right after it: card ${wrong.card} is ANOTHER card. It lies in drawer ${wrong.doneSlot ?? wrong.sent}, on or near the top: take it out and sort it in by hand.`;
						wrong.check = [wrong.check, 'taken on the list\'s word, WRONGLY: the expected card came after it'].filter(Boolean).join('; ');
						this.listWrong.push(note);
					}
				}
			} else if (!look.faults?.length && this.settings.listWord === true && seq.trusted && this.hooks.witness) {
				let word: { card: Card; why: string } | null = null;
				try {
					word = await this.hooks.witness(seq.neighbours(), look, wanted);
				} catch {
					word = null;
				}
				if (turn !== this.turn || this.state !== 'looking') return;
				if (word && seq.take(word.card.id)) {
					look = { ...look, card: word.card, code: look.code ?? `(list) ${word.card.id.toUpperCase()}`, oneOf: undefined };
					listed = word.why;
					this.listed++;
				} else seq.blind();
			} else seq.blind();
		}

		// The same question without a book: do the piles of the pass before follow each other as gathered?
		this.pileAlarm = false;
		if (orderLost === null && look.card && !this.pileOff && (this.settings.orderPass ?? 0) >= 2 && this.now() - t0 <= this.hardMs && this.hooks.pileCheck?.(look.card.id)) {
			orderLost = '';
			this.pileAlarm = this.pileOff = true;
		}

		const entry = this.blank(card);
		if (listed) entry.listed = listed;
		entry.code = look.code;
		entry.id = look.card?.id ?? null;
		entry.name = look.card?.name ?? null;
		entry.oneOf = look.oneOf;
		entry.lookMs = Math.round(lookMs);
		entry.looks = looks;
		entry.tag = look.tag;
		const { onFault, rejectDrawer } = this.settings;
		const long = this.longCards.has(card);
		this.longCards.clear();
		const late = this.now() - t0 > this.hardMs;
		if (late) {
			// The board is about to pause for want of an answer. An answer now could cross its
			// PAUSED line: the page would say "take the card off" while the platform tilts.
			entry.reason = `the look took ${((this.now() - t0) / 1000).toFixed(1)} s, too long`;
		} else if (orderLost !== null) {
			entry.reason = 'the stack is not in the order the page built';
			entry.hold = true;
		} else if (look.faults?.length) {
			entry.reason = `lies wrong: ${look.faults.join(', ')}`;
			// Owner's rule: a double always stops, whatever is set for other faults.
			if (onFault === 'reject' && !look.faults.includes('double') && rejectDrawer >= 1 && rejectDrawer <= 10) {
				entry.kind = 'reject';
				entry.sent = rejectDrawer;
			}
		} else if (long) {
			// The board measured it long at the feeder (its setting long_chk 1: say it, do not pause): a second card
			// may lie under or on it. Whatever was read, it is not sorted as read: reject drawer, or stop without one.
			entry.long = true;
			entry.reason = `measured long at the feeder, two cards may have come as one${look.card ? ` (read: ${look.card.name})` : ''}`;
			entry.check = 'two cards may lie in the reject drawer as one';
			if (rejectDrawer >= 1 && rejectDrawer <= 10) {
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
		} else if (entry.hold) {
			// The card may stay where it lies; `pause`, and "safe" only when the board says so.
			this.turn++;
			const pass = this.settings.orderPass ?? 0;
			this.message = this.pileAlarm
				? `Card ${card}: THIS STACK DOES NOT LOOK LIKE THE ONE PASS ${pass - 1} BUILT. In that stack the piles of pass ${pass - 1} follow each other as you gathered them; here cards of an earlier pile came after cards of a later one, three times. ` +
					`Did this stack go through another pass last (pass ${pass - 1} left out, or pass ${pass} already done), or were the piles shuffled or put together in another order? Then this pass cannot end in order: stop here, take ALL cards together and begin a new full order with pass 1. ` +
					'If you are sure the stack is right, press Resume: the page goes on without this check. The card stays on the platform.'
				: `Card ${card}: THE STACK IS NOT IN THE ORDER THE PAGE BUILT in the pass before. Expected here: ${(orderLost || 'the end of the stack').toUpperCase()}; the last ${seq?.rules.strikes ?? 3} cards read with certainty were others. ` +
				'Were the piles put together in another order than the page said, a pile left out, a pile turned over, or the reject pile put on the stack? Then this pass cannot end in order: stop here, take ALL cards together and start again with pass 1. ' +
				'If you are sure the stack is right, press Resume: the page goes on without this check. The card stays on the platform.';
			this.waitForPause();
			this.hooks.changed?.();
			await this.send(command.pause());
		} else if (entry.long) {
			this.turn++;
			this.message = this.inOrder(`Card ${card}: ${entry.reason}. No reject drawer is set. Take ALL cards off the platform, put them back on the stack one by one, then resume.`);
			this.set('paused');
			await this.send(command.stop());
		} else if (!late && !look.faults?.length) {
			// Nothing is wrong with how the card lies: it cannot be sorted (not read, not in the list, outside the
			// chosen sets) and no reject drawer is set. Fed again it would stop the machine again, for ever.
			this.turn++;
			this.aside++;
			this.message = `Card ${card}: ${entry.reason}. No reject drawer is set and this card cannot be sorted: take it out and LAY IT ASIDE (not back on the stack, it would only stop the machine again), then resume.`;
			this.set('paused');
			await this.send(command.stop());
		} else {
			this.turn++;
			this.message = this.inOrder(`Card ${card}: ${entry.reason}. Take it out, put it back on the stack, then resume.`);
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
		// (Twins: the place after the number must have shown the same in both looks.)
		if (look.card && last?.card && last.card.id === look.card.id && quiet) return { ...look, ms, mark: look.mark === undefined || look.mark === last.mark ? look.mark : 'unknown' };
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
