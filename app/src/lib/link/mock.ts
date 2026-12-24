// A pretend machine that answers like the board, as strictly as the board: the sort cycle of
// firmware/src/sort_logic.cpp, the console of console.cpp and the Bluetooth guard of
// ble_logic.h, as far as the phone can see them, with the same wording. It also keeps track of
// where every pretend card physically is (stack, platform, drawers), so tests can prove what a
// run did.
//
// What it plays: pairing (6 digits, wrong codes, lock-out, the 30 s limit), `home` (needed after
// power-on, takes time, refused during a run), `sort ask`, `card ready`, `to <slot> <card>`,
// `card done ... | k of n`, every refusal, `pause`, `stop`, `resume` (never moves a card by
// itself), `resume counted`, `drop`, `status`, the time-out, the board's own rejects (before
// `card ready`, while the card waits, during the tilt), the time-window CHECK and the count the
// board takes back, a lost connection, a reset of the board, and Bluetooth's line order (the
// protocol lines overtake ordinary ones; ordinary ones can be lost).
//
// Two things here are NOT in the firmware yet (asked for; off unless switched on):
//   `count`        answer `count: <k> done, last card <n> slot <s>, slots <c1> ... <c10>`
//   `card undone`  a fixed line `card undone <n> slot <s> | <k> so far` when a count is taken back
import type { MachineLink } from './link';

export interface MockFaults {
	/** Chance per fed card that it does not lie flat (pause, or the board's own reject). */
	notFlat: number;
	/** Chance per feed that no card reaches the platform. */
	jam: number;
	/** Chance per drop that the card does not leave. */
	stuck: number;
	/** Chance per drop that the card leaves at an unusual time (rule R2: CHECK line). */
	odd: number;
	/** Chance per drop that a card is still seen afterwards (not counted). */
	stillSeen: number;
	/** Chance per waiting card that it moves before an answer came. */
	movedAsk: number;
	/** Chance per answer that the card moves during the tilt, before the gate opens. */
	movedTilt: number;
	/** Chance, after a time-window pause, that the counted card slid back onto the platform. */
	slidBack: number;
	/** Chance per ordinary line that Bluetooth loses it. */
	lostLine: number;
}

export interface MockOptions {
	/** Time to feed a card and let it settle, ms. */
	feedMs: number;
	/** Time to tilt, drop and come back, ms. */
	cycleMs: number;
	/** The board's `ask_to_ms`: no `to` within this pauses. 0 = 5 minutes, as on the board. */
	askToMs: number;
	/** Cards in the pretend stack. */
	stack: number;
	/** The board's `reject_slot`: where it sends a card that does not lie flat. 0 = pause instead. */
	rejectSlot: number;
	/** The board's `left_chk`: 0 no check, 1 CHECK line only, 2 CHECK line and pause. */
	leftChk: 0 | 1 | 2;
	/** Pairing code, 6 digits. Null = `ble_guard 0`, no code needed. */
	pairCode: string | null;
	/** A phone that has not paired within this is disconnected, ms. */
	pairWithinMs: number;
	/** First lock-out after three wrong codes, ms; doubles up to 16 minutes. */
	lockMs: number;
	/** Like after power-on: everything is refused with `home needed:` until `home` came. */
	needHome: boolean;
	/** `home` takes this long; a start during it is refused. */
	homeMs: number;
	/** Rollers run this long before the first card and after each resume, ms. */
	rollMs: number;
	/** Lines typed on USB: `to` needs no card number. */
	usb: boolean;
	/** Ordinary lines arrive this much later than protocol lines (which overtake them), ms. */
	lateMs: number;
	/** The asked-for `count` command and `card undone` line exist. */
	hasCount: boolean;
	faults: MockFaults;
	seed: number;
}

export const noFaults: MockFaults = { notFlat: 0, jam: 0, stuck: 0, odd: 0, stillSeen: 0, movedAsk: 0, movedTilt: 0, slidBack: 0, lostLine: 0 };
export const defaultMock: MockOptions = {
	feedMs: 700,
	cycleMs: 1200,
	askToMs: 10_000,
	stack: 500,
	rejectSlot: 0,
	leftChk: 2,
	pairCode: null,
	pairWithinMs: 30_000,
	lockMs: 30_000,
	needHome: false,
	homeMs: 0,
	rollMs: 0,
	usb: false,
	lateMs: 0,
	hasCount: false,
	faults: noFaults,
	seed: 1
};

type State = 'IDLE' | 'FEED' | 'ASK' | 'MOVE' | 'PAUSED';

const ON_REQUEST = 'Paused on request.';
const LOST = 'The Bluetooth connection to the phone was lost.';
const HOME_NEEDED = "home needed: the servos have not been set level since power-on (or 'servo off'), nobody knows where they stand. Empty the platform, then 'home' (or BOOT): both servos JUMP to level together.";
const MOVING = 'The servos are still moving. Wait a moment.';
const ON_PLATFORM = "A card lies on the platform, so no new card is fed. Take it off, put it back on the stack, then 'resume'.";
/** The lines Bluetooth sends first (firmware ble_logic.h). */
const PROTOCOL = ['card ready', 'card done', 'card undone', 'PAUSED', 'CHECK drawer', 'Run finished', 'to: card', 'paired', 'LOCKED', 'pair: wrong', 'count:'];

export class MockMachine implements MachineLink {
	readonly name = 'Pretend machine';
	onLine: ((line: string) => void) | null = null;
	onClose: ((why: string) => void) | null = null;
	options: MockOptions;

	/** Everything that was sent to the machine. */
	received: string[] = [];
	/** Physical cards, by number. The top of the stack is the end of the list. */
	stack: number[] = [];
	/** The card on the platform, if any. */
	platform: number | null = null;
	/** drawers[1..10]: the physical cards that fell into each. */
	drawers: number[][] = Array.from({ length: 11 }, () => []);
	/** Every drop: the board's card number, the slot, the physical card, and whether the board itself chose the slot. */
	dropped: { card: number; slot: number; physical: number; byBoard: boolean; flagged: boolean }[] = [];
	/** Every `to` the board acted on. */
	answered: { card: number; slot: number; physical: number; afterTimeout: boolean }[] = [];
	/** `to` lines the board refused, with its answer. */
	refused: { line: string; answer: string }[] = [];
	/** Counts the board took back. */
	uncounted: { card: number; slot: number; physical: number }[] = [];
	/** For tests: the person takes the card off and puts it under the stack instead of on top. */
	returnToBottom = false;

	private state: State = 'IDLE';
	private isOpen = false;
	private paired = false;
	/** Cards counted in this run, and how many were asked for (0 = until stopped). */
	private idx = 0;
	private total = 0;
	private sorted = 0;
	private rejected = 0;
	private flagged = 0;
	private pauses = 0;
	private perSlotRun = new Array<number>(11).fill(0);
	private perSlotEver = new Array<number>(11).fill(0);
	private lastDone = { card: 0, slot: 0 };
	private waitingSlot = false;
	private target = 0;
	private wrongCodes = 0;
	private lockUntil = 0;
	private nextLock: number;
	private pairTimer: ReturnType<typeof setTimeout> | null = null;
	/** Card numbers: never reused until power-off, a new one for every card fed and after every resume. */
	private serial = 0;
	private no = 0;
	private homed = false;
	private homingUntil = 0;
	/** The pause came from a card that did not leave the tilted platform. */
	private stuckPause = false;
	/** The pause came from the time-window check: the card is counted, and may slide back. */
	private oddPause = false;
	/** A stop or a lost link hit while a card was being fed. */
	private onItsWay = false;
	/** `pause` came, or the phone is gone: pause as soon as the card in work is finished. */
	private pausePending: string | null = null;
	/** After stop or pause a waiting card takes no `to`; `resume` announces it again. */
	private noTo = false;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private rnd: number;
	private lostLines = 0;

	constructor(options: Partial<Omit<MockOptions, 'faults'>> & { faults?: Partial<MockFaults> } = {}) {
		this.options = { ...defaultMock, ...options, faults: { ...noFaults, ...options.faults } };
		this.rnd = this.options.seed;
		this.nextLock = this.options.lockMs;
		for (let i = this.options.stack; i >= 1; i--) this.stack.push(i);
	}

	get busy(): boolean {
		return this.state === 'FEED' || this.state === 'ASK' || this.state === 'MOVE';
	}
	get paused(): boolean {
		return this.state === 'PAUSED';
	}
	/** The board's number of the card in work. */
	get cardNumber(): number {
		return this.no;
	}
	/** Cards the board has counted in this run. */
	get counted(): number {
		return this.idx;
	}

	private chance(p: number): boolean {
		if (p <= 0) return false;
		this.rnd = (this.rnd * 1103515245 + 12345) & 0x7fffffff;
		return this.rnd / 0x7fffffff < p;
	}

	// --- the connection ----------------------------------------------------------------------------

	async open(): Promise<void> {
		this.isOpen = true;
		this.paired = this.options.pairCode === null;
		// Wrong codes are counted over all connections: a new connection gives no fresh tries.
		if (this.pairTimer) clearTimeout(this.pairTimer);
		this.pairTimer = null;
		if (!this.paired && this.options.pairWithinMs > 0) {
			this.pairTimer = setTimeout(() => {
				if (!this.isOpen || this.paired) return;
				this.say('LOCKED: not paired in time, connection ended');
				this.endLink();
			}, this.options.pairWithinMs);
		}
	}

	reconnect(): Promise<void> {
		return this.open();
	}

	async close(): Promise<void> {
		// The board treats a closed connection like a lost one.
		if (this.isOpen) this.lost();
		this.isOpen = false;
	}

	/** The connection drops without the phone having closed it. */
	drop(): void {
		if (!this.isOpen) return;
		this.lost();
		this.isOpen = false;
		this.onClose?.('Bluetooth connection lost');
	}

	/** The board ends the connection after its last line went out. */
	private endLink() {
		setTimeout(() => this.drop(), 0);
	}

	/** The board's side of a lost connection: finish the card in work, then pause level. */
	private lost() {
		if (this.state === 'ASK') this.pause(LOST);
		else if (this.busy) this.pausePending = LOST;
	}

	/** The board resets (a brown-out when a servo starts): everything is as after power-on. */
	reset(): void {
		this.clear();
		this.state = 'IDLE';
		this.serial = this.no = this.idx = this.total = 0;
		this.sorted = this.rejected = this.flagged = this.pauses = 0;
		this.perSlotRun.fill(0);
		this.perSlotEver.fill(0);
		this.lastDone = { card: 0, slot: 0 };
		this.homed = false;
		this.waitingSlot = this.noTo = this.stuckPause = this.oddPause = this.onItsWay = false;
		this.pausePending = null;
		if (this.isOpen) {
			this.isOpen = false;
			this.onClose?.('Bluetooth connection lost');
		}
	}

	async send(line: string): Promise<void> {
		if (!this.isOpen) throw new Error('Not connected.');
		this.received.push(line);
		const [word, ...args] = line.trim().split(/\s+/);
		if (word === 'pair') return this.pair(args[0] ?? '');
		// Before pairing only `pair` and `stop` do anything.
		if (!this.paired && word !== 'stop') return this.say("LOCKED. Send 'pair <code>' first; the code is on the board's USB console.");
		const running = () => this.say("Sorting is running. Type 'stop' first.");
		switch (word) {
			case 'home':
				if (this.busy) return this.say("Not while a motor is running (a card may be on its way to the platform). Type 'stop' first.");
				if (this.state === 'PAUSED') return this.say("A sort is paused: 'resume' levels the servos safely, 'drop' forgets the run.");
				if (this.homing) return this.say("'home' is already running.");
				if (!this.homed && this.platform !== null) return this.say('A card lies on the platform. Take it off first: the servos will JUMP to level and would throw it.');
				// After power-on the servos are limp and nobody knows where they stand: the owner's word is needed.
				if (!this.homed && args[0] !== 'level') return this.say("home: nobody knows where the servos stand (power-on or 'servo off'), and their first pulse makes them JUMP. Turn platform and gate level BY HAND (they are limp), then 'home level' (or press BOOT again).");
				this.homingUntil = Date.now() + this.options.homeMs;
				this.say(this.homed ? 'Both servos go level (the gate first goes back to the platform).' : "First 'home' since power-on: both servos get their pulse for level together (a JUMP if they do not stand level).");
				this.homed = true;
				return;
			case 'drop':
				if (this.busy) return running();
				if (this.state !== 'PAUSED') return this.say('No sort is paused.');
				this.state = 'IDLE';
				return this.say("The paused run is forgotten. The servos stand where they are: 'home' levels them (gate first).");
			case 'pause':
				if (this.state === 'PAUSED') return this.say("Already paused. 'resume' goes on.");
				if (!this.busy) return this.say('Nothing to pause: no sort is running.');
				this.say("pause: the card in work is finished, then the run pauses (line 'PAUSED at card ...').");
				if (this.state === 'ASK') {
					this.noTo = true;
					return this.pause(ON_REQUEST);
				}
				this.pausePending = ON_REQUEST;
				return;
			case 'sort':
				if (args[0] !== 'ask') return this.say(`Unknown command '${word}'. Type 'help'.`);
				if (this.busy) return running();
				if (this.homing) return this.say(MOVING);
				if (this.options.needHome && !this.homed) return this.say(HOME_NEEDED);
				return this.startAsk(Math.max(0, parseInt(args[1] ?? '0', 10) || 0));
			case 'to': {
				if (!this.options.usb && args[1] === undefined) {
					const answer = "to: card number missing. Send 'to <slot> <card>' with the number of the 'card ready' line.";
					this.refused.push({ line, answer });
					return this.say(answer);
				}
				// Like the board's atoi: "3.7" is 3, rubbish is 0.
				return this.answer(line, parseInt(args[0] ?? '', 10) || 0, args[1] === undefined ? null : parseInt(args[1], 10) || 0);
			}
			case 'resume':
				if (this.homing) return this.say(MOVING);
				if (args.length && args[0] !== 'counted') return this.say('Use: resume   or   resume counted');
				return this.resume(args[0] === 'counted');
			case 'stop':
			case 's':
				return this.stop();
			case 'status':
				this.say(
					this.total > 0
						? `sorter: ${this.state.toLowerCase()}, card number ${this.no}, ${this.idx} of ${this.total} done, ${this.sorted} sorted, ${this.rejected} rejected, ${this.flagged} flagged, ${this.pauses} pause${this.pauses === 1 ? '' : 's'}`
						: `sorter: ${this.state.toLowerCase()}, card number ${this.no}, ${this.sorted} sorted, ${this.rejected} rejected, ${this.flagged} flagged, ${this.pauses} pause${this.pauses === 1 ? '' : 's'}`
				);
				return this.say(`cards per slot since power-on: ${this.perSlotEver.slice(1, 6).join(' ')} | ${this.perSlotEver.slice(6).join(' ')}`);
			case 'count':
				if (this.options.hasCount) return this.say(`count: ${this.idx} done, last card ${this.lastDone.card} slot ${this.lastDone.slot}, slots ${this.perSlotRun.slice(1).join(' ')}`);
				return this.say(`Unknown command '${word}'. Type 'help'.`);
			default:
				return this.say(`Unknown command '${word}'. Type 'help'.`);
		}
	}

	private get homing(): boolean {
		return Date.now() < this.homingUntil;
	}

	private pair(code: string) {
		const o = this.options;
		if (o.pairCode === null) return this.say('paired (no code needed: ble_guard is 0)');
		if (this.paired) return this.say('paired');
		if (Date.now() < this.lockUntil) {
			this.say(`LOCKED: too many wrong codes, wait ${Math.ceil((this.lockUntil - Date.now()) / 1000)} s`);
			return this.endLink();
		}
		if (/^\d{6}$/.test(code) && code === o.pairCode) {
			this.paired = true;
			this.wrongCodes = 0;
			this.nextLock = o.lockMs;
			return this.say('paired');
		}
		if (++this.wrongCodes >= 3) {
			this.wrongCodes = 0;
			this.lockUntil = Date.now() + this.nextLock;
			this.say(`LOCKED: wrong code three times, wait ${Math.round(this.nextLock / 1000)} s`);
			this.nextLock = Math.min(this.nextLock * 2, 960_000);
			return this.endLink();
		}
		this.say("pair: wrong code (6 digits, printed on the USB line at start-up; 'ble' on USB shows it)");
	}

	/**
	 * A line to the phone. Never inside the call that sent the command. A phone that has not
	 * paired gets only the pairing answers. Protocol lines go first; ordinary ones can be late
	 * (`lateMs`) or lost (`lostLine`), and a lost one is reported with the next that gets through.
	 */
	private say(line: string) {
		const protocol = PROTOCOL.some((p) => line.startsWith(p));
		const pairing = /^(paired|LOCKED|pair: wrong)/.test(line);
		const deliver = (text: string) => this.isOpen && (this.paired || pairing) && this.onLine?.(text);
		if (protocol) return void setTimeout(() => deliver(line), 0);
		if (this.chance(this.options.faults.lostLine)) {
			this.lostLines++;
			return;
		}
		setTimeout(() => {
			if (this.lostLines) {
				deliver(`(Bluetooth: ${this.lostLines} lines lost, the phone took them too slowly)`);
				this.lostLines = 0;
			}
			deliver(line);
		}, this.options.lateMs);
	}

	// --- the sort cycle ----------------------------------------------------------------------------

	private clear() {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}

	private after(ms: number, what: () => void) {
		this.clear();
		this.timer = setTimeout(() => {
			this.timer = null;
			what();
		}, ms);
	}

	private pauseSelf(why: string, kind: 'plain' | 'stuck' | 'odd' = 'plain') {
		this.clear();
		this.pausePending = null;
		this.stuckPause = kind === 'stuck';
		this.oddPause = kind === 'odd';
		this.state = 'PAUSED';
		this.pauses++;
		this.say(`PAUSED at card ${this.no} (${this.sorted} sorted, ${this.rejected} rejected so far): ${why}`);
	}

	/** A pause from outside (stop, pause, lost link). */
	private pause(why: string, hint = false) {
		if (!this.busy) return;
		this.onItsWay = this.state === 'FEED' && this.timer !== null;
		// A card that waits for its slot stays where it lies.
		this.waitingSlot = this.state === 'ASK';
		this.pauseSelf(why);
		if (hint) {
			if (this.onItsWay) this.say("  A card was on its way: take it off the platform or out of the rollers and put it back on the stack before 'resume'.");
			this.say("  'resume' goes on; a new 'sort' starts afresh.");
		}
	}

	private startAsk(n: number) {
		if (this.state === 'PAUSED') this.say('The paused run is dropped.');
		this.say(n > 0 ? `Sorting ${n} card${n === 1 ? '' : 's'}; each waits for 'to <slot>'.` : "Sorting until stopped; each card waits for 'to <slot>'.");
		this.total = n;
		this.idx = 0;
		this.sorted = this.rejected = this.flagged = this.pauses = 0;
		this.perSlotRun.fill(0);
		this.lastDone = { card: 0, slot: 0 };
		this.waitingSlot = this.stuckPause = this.oddPause = this.onItsWay = false;
		this.beginCard(true);
	}

	private beginCard(spinUp = false) {
		this.noTo = false;
		this.no = ++this.serial;
		if (this.platform !== null) return this.pauseSelf(ON_PLATFORM);
		this.state = 'FEED';
		this.after(this.options.feedMs + (spinUp ? this.options.rollMs : 0), () => {
			if (this.stack.length === 0) {
				this.say('Feeder: no card came (stack empty?).');
				return this.pauseSelf("The feeder stopped (its message is above). Clear it, then 'resume'.");
			}
			if (this.chance(this.options.faults.jam)) {
				return this.pauseSelf("No card reached the platform (both corner sensors empty). Look between rollers and platform, then 'resume'.");
			}
			this.platform = this.stack.pop()!;
			if (this.chance(this.options.faults.notFlat)) {
				const { rejectSlot } = this.options;
				if (rejectSlot >= 1 && rejectSlot <= 10) {
					this.say(`card ${this.no} does not lie flat (left corner sees a card, right corner empty): rejected into slot ${rejectSlot}`);
					this.target = rejectSlot;
					return this.move(true);
				}
				return this.pauseSelf("The card lies crooked or short: only the LEFT corner sensor sees it. Take it off, put it back on the stack, then 'resume'.");
			}
			this.announce();
		});
	}

	/** A card lies flat and waits for its slot. */
	private announce() {
		this.state = 'ASK';
		this.say(`card ready ${this.no}`);
		if (this.pausePending) {
			// The card in work has arrived: now the pause that was asked for (or the lost link).
			const why = this.pausePending;
			this.noTo = why === ON_REQUEST;
			return this.pause(why);
		}
		const waitMs = this.options.askToMs > 0 ? this.options.askToMs : 300_000;
		if (this.chance(this.options.faults.movedAsk)) {
			return this.after(Math.min(5, waitMs / 2), () => this.cardMoved());
		}
		this.after(waitMs, () => {
			this.waitingSlot = true;
			this.pauseSelf("No slot was named for the waiting card in time. Send 'to <slot>' to go on with it, or take it off and 'resume'.");
		});
	}

	/** The card moved before the gate opened: the board's own reject, or a pause with the gate shut. */
	private cardMoved() {
		const { rejectSlot } = this.options;
		if (rejectSlot >= 1 && rejectSlot <= 10) {
			this.say(`card ${this.no} moved on the platform before the gate opened: rejected into slot ${rejectSlot}`);
			this.target = rejectSlot;
			return this.move(true);
		}
		this.say(`  card ${this.no} moved on the platform before the gate opened (LEFT corner sensor empty): levelling, gate stays shut`);
		this.waitingSlot = false;
		this.pauseSelf("The card moved on the platform before the gate opened. Take it off, put it back on the stack, then 'resume'.");
	}

	private answer(line: string, slot: number, card: number | null) {
		const refuse = (answer: string) => {
			this.refused.push({ line, answer });
			this.say(answer);
		};
		const waitsPaused = this.state === 'PAUSED' && this.waitingSlot;
		if (waitsPaused && this.noTo) return refuse("No card is waiting for a slot: the run is paused. 'resume' announces the card again.");
		if (!(this.state === 'ASK' || waitsPaused)) return refuse('No card is waiting for a slot.');
		if (card !== null && card !== this.no) return refuse(`to: card ${card} is not the waiting card (${this.no}).`);
		if (slot < 1 || slot > 10) return refuse('Slots are numbered 1 to 10 (1-5 L side, 6-10 R side).');
		if (this.platform === null) return refuse("The card no longer lies flat on the platform. Take it off, then 'resume'.");
		if (this.options.needHome && !this.homed) return refuse(HOME_NEEDED);
		this.answered.push({ card: this.no, slot, physical: this.platform, afterTimeout: this.state === 'PAUSED' });
		this.waitingSlot = false;
		this.target = slot;
		if (this.chance(this.options.faults.movedTilt)) {
			this.state = 'MOVE';
			return this.after(this.options.cycleMs / 3, () => this.cardMoved());
		}
		this.move(false);
	}

	private doneLine(card: number, slot: number, byBoard: boolean): string {
		return `card done ${card} slot ${slot}${byBoard ? ' (rejected)' : ''} | ${this.options.cycleMs} ms | ${this.total > 0 ? `${this.idx} of ${this.total}` : `${this.idx} so far`}`;
	}

	private count(card: number, slot: number, byBoard: boolean) {
		if (byBoard) this.rejected++;
		else this.sorted++;
		this.idx++;
		this.perSlotRun[slot]++;
		this.perSlotEver[slot]++;
		this.lastDone = { card, slot };
		this.say(this.doneLine(card, slot, byBoard));
	}

	private move(byBoard: boolean) {
		this.state = 'MOVE';
		const card = this.no;
		const slot = this.target;
		const f = this.options.faults;
		this.after(this.options.cycleMs, () => {
			if (this.chance(f.stuck)) {
				this.pauseSelf("The card did not leave the platform. Gate is open and the platform tilted: take the card out from the top, put it back on the stack, then 'resume'.", 'stuck');
				return this.say(`  If it has fallen into slot ${slot} by itself meanwhile: 'resume counted'.`);
			}
			if (this.chance(f.stillSeen)) {
				return this.pauseSelf("After the drop a card is still seen on the platform; this card was NOT counted. Take it off, put it back on the stack, then 'resume'.");
			}
			const odd = this.options.leftChk > 0 && this.chance(f.odd);
			const physical = this.platform!;
			this.platform = null;
			this.drawers[slot].push(physical);
			this.dropped.push({ card, slot, physical, byBoard, flagged: odd });
			if (odd) {
				const k = (slot - 1) % 5;
				const near = k === 0 ? `${slot + 1}` : k === 4 ? `${slot - 1}` : `${slot - 1} and ${slot + 1}`;
				this.flagged++;
				this.say(`CHECK drawer ${slot} and its neighbour${k === 0 || k === 4 ? '' : 's'} ${near}: card ${card} left the platform after 410 ms, usual is 150 to 260 ms`);
				if (this.options.leftChk >= 2) {
					this.count(card, slot, byBoard);
					return this.pauseSelf("The card left at an unusual time (line above). Platform and gate stay as they are: look into the pipe and the drawers, then 'resume'.", 'odd');
				}
			}
			this.count(card, slot, byBoard);
			if (this.total > 0 && this.idx >= this.total) return this.endOfRun();
			if (this.pausePending) {
				const why = this.pausePending;
				this.state = 'FEED'; // between two cards
				return this.pause(why);
			}
			this.beginCard();
		});
	}

	private endOfRun() {
		this.pausePending = null;
		this.say(`Run finished: ${this.sorted} sorted, ${this.rejected} rejected, ${this.flagged} flagged, ${this.pauses} pause${this.pauses === 1 ? '' : 's'}.`);
		this.state = 'IDLE';
	}

	private stop() {
		if (!this.busy) return this.say('Stopped.');
		this.noTo = true;
		this.pause('Stopped.', true);
	}

	/** The person takes the card off the platform and puts it back on the stack. */
	takeCardOff(): void {
		if (this.platform === null) return;
		if (this.returnToBottom) this.stack.unshift(this.platform);
		else this.stack.push(this.platform);
		this.platform = null;
	}

	/** The card that "did not leave" fell into its slot after all (the test's hand). */
	fellIn(): void {
		if (this.platform === null || !this.stuckPause) return;
		this.drawers[this.target].push(this.platform);
		this.dropped.push({ card: this.no, slot: this.target, physical: this.platform, byBoard: false, flagged: false });
		this.platform = null;
	}

	private resume(counted: boolean) {
		if (this.state !== 'PAUSED') return this.say('Nothing is paused.');
		// Never level a platform that still carries a card while the gate is open.
		if (this.stuckPause && this.platform !== null) {
			return this.say("A card is still on the tilted platform and the gate is open. Take it out from the top first, then 'resume'. Nothing moved.");
		}
		if (this.options.needHome && !this.homed) return this.say(HOME_NEEDED);
		if (counted) {
			if (!this.stuckPause) {
				return this.say("'resume counted' is only for a pause \"The card did not leave\" when the card then fell into its slot after all and the platform is empty. Use 'resume'.");
			}
			this.say(`Card ${this.no} is taken as fallen into slot ${this.target}.`);
			this.count(this.no, this.target, false);
		}
		const wasOdd = this.oddPause;
		this.stuckPause = this.oddPause = false;
		this.noTo = false;
		// The card counted at a time-window pause slid back: its count is taken back.
		if (wasOdd && this.chance(this.options.faults.slidBack)) {
			const last = this.dropped.pop()!;
			this.drawers[last.slot].pop();
			this.platform = last.physical;
			this.uncounted.push({ card: last.card, slot: last.slot, physical: last.physical });
			if (last.byBoard) this.rejected--;
			else this.sorted--;
			this.idx--;
			this.flagged--;
			this.perSlotRun[last.slot]--;
			this.perSlotEver[last.slot]--;
			this.lastDone = { card: 0, slot: 0 };
			this.no = ++this.serial;
			this.say(`Resuming at card ${this.no}.`);
			if (this.options.hasCount) this.say(`card undone ${last.card} slot ${last.slot} | ${this.total > 0 ? `${this.idx} of ${this.total}` : `${this.idx} so far`}`);
			return this.pauseSelf("The card counted before the pause is back on the platform: it is NOT counted any more. Take it off, put it back on the stack, then 'resume'.");
		}
		if (this.total > 0 && this.idx >= this.total) return this.endOfRun();
		// A card that waited for its slot and still lies flat is announced again, under a new number.
		if (this.waitingSlot && this.platform !== null) {
			this.waitingSlot = false;
			this.no = ++this.serial;
			this.say(`Resuming at card ${this.no}, which still lies on the platform.`);
			return this.announce();
		}
		this.waitingSlot = false;
		// A card that was on its way when the run stopped and is seen nowhere: one more look by the owner.
		if (this.onItsWay && this.platform === null) {
			this.onItsWay = false;
			this.no = ++this.serial;
			this.say(`Resuming at card ${this.no}.`);
			return this.pauseSelf("A card was on its way when the run stopped, and no sensor sees one now. Make sure the platform and the gap behind the rollers are empty, then 'resume' again.");
		}
		this.onItsWay = false;
		// The board never moves a card by itself: one that still lies there pauses again (in beginCard).
		this.beginCard(true);
		this.say(`Resuming at card ${this.no}.`);
	}
}
