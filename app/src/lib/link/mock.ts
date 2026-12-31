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
import { PROTO } from './link';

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
	/** Of the cards that moved during the tilt: this share slid off the sensors and FELL early, into the slot or a flatter one (the servo250 case). */
	movedFell?: number;
	/** Chance, after a time-window pause, that the counted card slid back onto the platform. */
	slidBack: number;
	/** After a stop just after the card left, the card comes back onto the platform (not counted). */
	cameBack: number;
	/** Chance per ordinary line that Bluetooth loses it. */
	lostLine: number;
	/** Chance per drop that the card hangs in the slot mouth: the board stops where it stands ("card in the slot mouth"). */
	mouth?: number;
	/** Chance per drop that a corner reads the card's tail once more after it was counted (fall-back watch): `card undone`, pause; the card IS in its drawer. */
	tailRead?: number;
	/** Chance per fed card that it measures long at sensor 1 (two as one): `card long <n>`, then a pause (long_chk 2) or the usual `card ready` (long_chk 1). */
	long?: number;
	/** Firmware 51cef40, probation: chance per counted card that it is read at the platform again before the next card is fed (or, for the last card, within 30 s after "Run finished"): `card undone`, pause at that card. */
	fallLate?: number;
	/** Firmware 51cef40: chance per answered card that sensor 1 sees a second card come in behind it: pause, nothing counted, the first `resume` is refused once. */
	second?: number;
	/** Firmware review 5: of the readings after "Run finished" (fallLate), this share is only a hand: the card stays in its drawer, and `resume` asks. */
	hand?: number;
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
	/** The board's `long_chk`: 1 says `card long` and goes on, 2 (the board's default) pauses. */
	longChk?: 1 | 2;
	/** The board refuses every start with this line (firmware: canStart, "Cannot sort: ..."). */
	cannotSort?: string;
	/** The board's `far_chk 0`: 'refuse' = no run starts or resumes (far_off_ok 0), 'ok' = it warns at every start and resume (far_off_ok 1). */
	farOff?: 'refuse' | 'ok';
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
	/** The board's `cap_a` (drawers 1-4, 6-9), `cap_b` (5, 10) and `cap_margin`: a drawer is full at cap - margin; cap 0 = no limit. */
	capA: number;
	capB: number;
	capMargin: number;
	/** Firmware review 5, `cap1` .. `cap10` (index 1..10): a drawer is full AT that many cards; 0 or missing = as capA / capB and capMargin say. Changed by `set cap<n> <k>`. */
	caps?: number[];
	/** Lines carry the run's number ("| run 4711"), as the newer firmware does. */
	runIds: boolean;
	/** The wording the board says in its `proto <n>` line; null: older firmware, no such line. */
	proto: number | null;
	/** Over Bluetooth the board starts no run and takes no `to` until the page said `hello <its proto>` on this connection. */
	needHello: boolean;
	faults: MockFaults;
	seed: number;
}

export const noFaults: MockFaults = { notFlat: 0, jam: 0, stuck: 0, odd: 0, stillSeen: 0, movedAsk: 0, movedTilt: 0, slidBack: 0, cameBack: 0, lostLine: 0 };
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
	needHello: true,
	hasCount: true,
	capA: 100,
	capB: 100,
	capMargin: 2,
	runIds: true,
	proto: PROTO,
	faults: noFaults,
	seed: 1
};

type State = 'IDLE' | 'FEED' | 'ASK' | 'MOVE' | 'PAUSED';

const ON_REQUEST = 'Paused on request.';
const LOST = 'The Bluetooth connection to the phone was lost.';
const FAR_REFUSED = "Cannot sort: far_chk is 0. The far reading is what catches a card hanging in a slot mouth or lying in the pipe: 'set far_chk 1'. Only if a sensor cannot read far at all: 'set far_off_ok 1' (holds until power-off). Nothing started.";
const FAR_WARNING = 'WARNING: far_chk 0 (far_off_ok 1): a card hanging in a slot mouth or lying in the pipe is NOT noticed. Look into the pipe after every pause.';
const HOME_NEEDED = "home needed: the servos have not been set level since power-on (or 'servo off'), nobody knows where they stand. Empty the platform, then 'home' (or BOOT): both servos JUMP to level together.";
const MOVING = 'The servos are still moving. Wait a moment.';
// sort_logic.h mouthRefusal()
const MOUTH = "A card is still read at the tilted platform: in a slot mouth, under the gate bar or in the pipe (look in from above). Take it out, back on the stack, then 'resume'. Nothing moved.";
const HELD = "A card is still read at the tilted platform and the gate is open: on the platform, in a slot mouth or in the pipe (look in from above). Take it out, back on the stack, then 'resume'. Nothing moved.";
const SECOND = "A second card came in behind this one (sensor 1). Take EVERY card off the platform, out of the slot mouths, the pipe (look in from above) and the rollers, then 'resume'.";
const SECOND_ASK = "A second card came in. Is EVERY card out of the platform, the slot mouths, the pipe (look in from above) and the rollers? Then 'resume' again. Nothing moved.";
const READ_AGAIN = "Take it out (platform, slot mouth, or pipe: look in from above), back on the stack, then 'resume'.";
const ON_PLATFORM = "A card is read at the platform (on it, in a slot mouth or in the pipe: look in from above), so no new card is fed. Take it out, back on the stack, then 'resume'.";
/** The lines Bluetooth sends first (firmware ble_logic.h). */
const PROTOCOL = ['card ready', 'card done', 'card undone', 'card long', 'PAUSED', 'CHECK drawer', 'DRAWER FULL', 'RESTARTED', 'proto ', 'Run finished', 'to: card', 'paired', 'LOCKED', 'pair: wrong', 'count:'];

export class MockMachine implements MachineLink {
	readonly name = 'Pretend machine';
	onLine: ((line: string) => void) | null = null;
	onClose: ((why: string) => void) | null = null;
	options: MockOptions;

	/** Everything that was sent to the machine. */
	received: string[] = [];
	/** The `hello <n>` lines the page sent (not in `received`). */
	hellos: string[] = [];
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
	/** Cards that fell early during the tilt (gate shut): in a drawer, counted by nobody. `sent`: the slot the page named. */
	fellEarly: { card: number; sent: number; slot: number; physical: number }[] = [];
	private fellUnseen = false;
	/** The pause that stands is "card in the slot mouth". */
	private mouthPause = false;
	/** Cards whose count the fall-back watch took back although they lie in their drawer. */
	tailReads: { card: number; slot: number; physical: number }[] = [];
	/** Cards the board called long. */
	longSeen: { card: number; physical: number }[] = [];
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
	/** The counted card before `lastDone` (firmware: prevNo_): after a count is taken back, `count:` names this one. */
	private prevDone = { card: 0, slot: 0 };
	/** Cards in each drawer since `emptied` (index 1..10); forgotten at power-off. */
	fill = new Array<number>(11).fill(0);
	/** Drawers whose count is unsure since a power cut in a run (firmware review 6): nothing starts until each is named. */
	unsure: number[] = [];
	private unsureLines() {
		if (!this.unsure.length) return;
		this.say("DRAWER COUNTS UNSURE: the board lost power before a run had ended. The drawers may hold MORE cards than the counts say. Nothing sorts until each is named: 'emptied all', or 'emptied <slot>' / 'drawer <slot> <n>' drawer by drawer.");
		this.say(`  Still unsure: drawer ${this.unsure.join(' ')}.`);
	}
	private runId = 1000;
	private get run(): string {
		return this.options.runIds ? ` | run ${this.runId}` : '';
	}
	private fullAt(slot: number): number {
		const own = this.options.caps?.[slot] ?? 0;
		if (own > 0) return own;
		const cap = slot === 5 || slot === 10 ? this.options.capB : this.options.capA;
		return cap <= 0 ? 0 : Math.max(1, cap - this.options.capMargin);
	}
	private drawerFull(slot: number): boolean {
		const f = this.fullAt(slot);
		return f > 0 && this.fill[slot] >= f;
	}
	private drawersLine(): string {
		const all = Array.from({ length: 10 }, (_, i) => i + 1);
		return `drawers: ${all.map((d) => this.fill[d]).join(' ')} | full at ${all.map((d) => this.fullAt(d)).join(' ')}`;
	}
	/** The board's own target is full: no tilt, a pause. */
	private ownFull(slot: number) {
		this.say(`DRAWER FULL ${slot}: ${this.fill[slot]} cards, full at ${this.fullAt(slot)}.`);
		this.pauseSelf(`Drawer ${slot} is full. Empty it and type 'emptied ${slot}'. Take the card off the platform, back on the stack, then 'resume'.`);
	}
	private waitingSlot = false;
	/** Cards dropped by `slot <s>` (in no run's count). */
	byHand: { slot: number; physical: number }[] = [];
	/** After a restart with a card in work: said again in front of every `count:` and `status` until the next run starts. */
	private restartNote: { card: number; slot: number; leaving: boolean; drop?: boolean } | null = null;
	/** The test's hand: this many `resume` are refused because the card of the pause is still read at the platform (firmware: resume()). */
	stillRead = 0;
	/** The test's hand: a card was on its way when the run stopped and nothing is seen now: the next `slot <n>` is refused once. */
	unseen = false;
	/** Cards that fell at a restart: in a drawer, in nobody's count. */
	lostAtRestart: { card: number; slot: number; physical: number }[] = [];
	private sayRestart() {
		const r = this.restartNote;
		if (!r) return;
		if (r.drop)
			return this.say(
				`RESTARTED during the drop into slot ${r.slot}: the board restarted ${r.leaving ? 'while its card was leaving' : 'with its card on the tilted platform'}. It is NOT counted: ${r.leaving ? 'look into that drawer and under the gate.' : 'it lies there or slid into that slot or a flatter one.'}`
			);
		this.say(
			r.leaving
				? `RESTARTED at card ${r.card} slot ${r.slot} (leaving): the board restarted while this card was leaving. It is NOT counted: look into drawer ${r.slot} and under the gate.${this.run}`
				: `RESTARTED at card ${r.card} slot ${r.slot} (tilted): the board restarted with this card on the tilted platform. It is NOT counted: it lies there or slid into slot ${r.slot} or a flatter one.${this.run}`
		);
	}
	/**
	 * The test's hand: the board's program restarts (watchdog, crash, dip of the supply). No run is
	 * going on afterwards, but `count` still answers for the run that was, under its number; card
	 * numbers and drawer counts go on (the board keeps them over a restart, not over a power-off:
	 * that is `reset()`). A card that was in the tilt: `fell` says whether it dropped into its drawer
	 * (nobody counts it) or stays on the platform. The connection is gone, as with the real board.
	 */
	/** The test's hand: the board restarted during a single drop (`slot <n>` typed at its console). The connection is gone. */
	restartInDrop(slot: number, leaving: boolean): void {
		this.restart();
		this.restartNote = { card: 0, slot, leaving, drop: true };
	}
	/**
	 * The test's hand: something stopped the servos while they went level and no run was going on
	 * (firmware: pauseSelf with no run): no pause, the servos stand until they are homed again.
	 */
	levelStop(why = 'A card is seen on the platform.'): void {
		this.homed = false;
		this.say(`STOPPED while the servos went level (no run is going on): ${why} The servos stand where they are until they are homed again.`);
	}
	restart(fell = true): void {
		if (this.timer) clearTimeout(this.timer);
		if (this.settleTimer) clearTimeout(this.settleTimer);
		this.timer = this.settleTimer = null;
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = null;
		// (a card read again lies on the LEVEL platform, gate shut: it is not in work and nothing falls at a restart)
		const inWork = (this.state === 'MOVE' || (this.state === 'PAUSED' && this.stuckPause && !this.levelPause)) && this.target >= 1;
		this.secondAsk = this.secondCame = this.levelPause = false;
		this.doubt = null;
		this.probation = 0;
		this.restartNote = null;
		if (inWork) {
			// The gate was open when the card had gone or hung at the open gate.
			const leaving = this.platform === null || this.stuckPause || this.gone !== null;
			this.restartNote = { card: this.no, slot: this.target, leaving };
			if (this.platform !== null && fell) {
				this.drawers[this.target].push(this.platform);
				this.lostAtRestart.push({ card: this.no, slot: this.target, physical: this.platform });
				this.platform = null;
			}
		}
		this.state = 'IDLE';
		this.total = 0;
		this.sorted = this.rejected = this.flagged = this.pauses = 0;
		this.waitingSlot = this.stuckPause = this.oddPause = this.onItsWay = this.backCheck = this.noTo = false;
		this.gone = null;
		this.settle = null;
		this.pausePending = null;
		this.homed = false;
		// (the line printed at start-up goes to the cable only: no phone is connected then)
		if (this.isOpen) {
			this.isOpen = false;
			this.onClose?.('Bluetooth connection lost');
		}
	}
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
	/** The question "taken out or fallen?" was put at this pause already. */
	private askedGone = false;
	private settle: { card: number; slot: number; byBoard: boolean; odd: boolean } | null = null;
	private settleTimer: ReturnType<typeof setTimeout> | null = null;
	/** The pause came from the time-window check: the card is counted, and may slide back. */
	private oddPause = false;
	/** The card in work has left the platform and is not counted yet (the last third of the drop). */
	private gone: { card: number; slot: number; byBoard: boolean; odd: boolean } | null = null;
	/** The card counted at this pause may show up on the platform again; `resume` then takes the count back. */
	private backCheck = false;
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
		this.helloVer = -1;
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

	/** The board is switched off and on: everything is as after power-on (numbers begin anew, nothing is remembered). A restart of the program is `restart()`. */
	reset(): void {
		// (a power cut while a run was open: the counts are unsure, see `unsure`)
		if (this.state !== 'IDLE') this.unsure = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
		this.clear();
		if (this.settleTimer) clearTimeout(this.settleTimer);
		this.settleTimer = null;
		this.settle = null;
		this.state = 'IDLE';
		this.serial = this.no = this.idx = this.total = 0;
		this.secondAsk = this.secondCame = this.levelPause = false;
		this.doubt = null;
		this.probation = 0;
		this.sorted = this.rejected = this.flagged = this.pauses = 0;
		this.perSlotRun.fill(0);
		this.perSlotEver.fill(0);
		this.lastDone = { card: 0, slot: 0 };
		this.fill.fill(0);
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
		// (the page's first line on a connection is kept apart: the tests' lists of commands begin with the owner's)
		if (line.startsWith('hello')) this.hellos.push(line);
		else this.received.push(line);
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
			case 'hello':
				this.helloVer = args[0] === undefined ? -1 : parseInt(args[0], 10) || 0;
				if (this.options.proto !== null) this.say(`proto ${this.options.proto}`);
				else this.say(`Unknown command '${word}'. Type 'help'.`);
				return;
			case 'sort':
				if (args[0] !== 'ask') return this.say(`Unknown command '${word}'. Type 'help'.`);
				if (!this.pageSpeaksOurs(line)) return;
				if (this.busy) return running();
				if (this.homing) return this.say(MOVING);
				if (this.options.needHome && !this.homed) return this.say(HOME_NEEDED);
				if (this.options.cannotSort) return this.say(this.options.cannotSort);
				if (this.unsure.length) return this.say(`Not started: DRAWER COUNTS UNSURE since the power cut (drawer ${this.unsure.join(' ')}). Empty them and 'emptied all', or count and 'drawer <slot> <n>' for each.`);
				if (this.options.farOff === 'refuse') return this.say(FAR_REFUSED);
				if (this.options.farOff === 'ok') this.say(FAR_WARNING);
				// canStart(): a card hangs in a slot mouth, no start may close the gate on it
				if (this.state === 'PAUSED' && this.mouthPause && this.platform !== null) return this.say(MOUTH);
				return this.startAsk(Math.max(0, parseInt(args[1] ?? '0', 10) || 0));
			case 'to': {
				if (!this.pageSpeaksOurs(line)) return;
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
				this.sayRestart();
				if (this.options.proto !== null) this.say(`proto ${this.options.proto}`);
				this.say(
					this.total > 0
						? `sorter: ${this.state.toLowerCase()}, card number ${this.no}, ${this.idx} of ${this.total} done, ${this.sorted} sorted, ${this.rejected} rejected, ${this.flagged} flagged, ${this.pauses} pause${this.pauses === 1 ? '' : 's'}${this.options.runIds ? `, run ${this.runId}` : ''}`
						: `sorter: ${this.state.toLowerCase()}, card number ${this.no}, ${this.sorted} sorted, ${this.rejected} rejected, ${this.flagged} flagged, ${this.pauses} pause${this.pauses === 1 ? '' : 's'}${this.options.runIds ? `, run ${this.runId}` : ''}`
				);
				if (this.options.proto !== null) this.say(`ask_to_ms ${this.options.askToMs}`);
				this.say(this.drawersLine());
				this.unsureLines();
				return this.say(`cards per slot since power-on: ${this.perSlotEver.slice(1, 6).join(' ')} | ${this.perSlotEver.slice(6).join(' ')}`);
			case 'feed':
				// Typed at the board's console (hand feed): never while a run stands. Outside a run one card comes onto the platform.
				if (this.busy) return running();
				if (this.state === 'PAUSED') return this.say("A sort is paused (the platform may be tilted, the gate open): cards fed now would go where it points. 'resume' it, or 'drop' it and 'home' first.");
				if (this.platform === null && this.stack.length) this.platform = this.stack.pop()!;
				return;
			case 'slot': {
				// Typed at the board's console: one drop, in no run's count; the drawer's counter counts it.
				const to = parseInt(args[0] ?? '', 10);
				if (this.busy) return running();
				if (!(to >= 1 && to <= 10)) return this.say('Slots are numbered 1 to 10.');
				if (this.state === 'PAUSED') return this.say(`A run is paused: 'resume' it or 'drop' it first, then 'slot ${to}'. Nothing moved.`);
				if (this.unseen) {
					this.unseen = false;
					return this.say(`A card was on its way when the run stopped, and no sensor sees one now. Make sure the platform and the gap behind the rollers are empty, then 'slot ${to}' again. Nothing moved.`);
				}
				// firmware 51cef40: `slot <n>` with far_chk 0 is refused like a run; with far_off_ok 1 it warns before it moves
				if (this.options.farOff === 'refuse') return this.say("Not dropped: far_chk is 0. The far reading is what catches a card hanging in the slot mouth before the gate closes: 'set far_chk 1'. Only if a sensor cannot read far at all: 'set far_off_ok 1' (until power-off). Nothing moved.");
				if (this.options.farOff === 'ok') this.say('WARNING: far_chk 0 (far_off_ok 1): a card hanging in the slot mouth is NOT noticed and the gate closes on it. Look into the slot mouth and the pipe after this drop.');
				if (this.drawerFull(to)) return this.say(`DRAWER FULL ${to}: ${this.fill[to]} cards, full at ${this.fullAt(to)}. Not dropped. Empty drawer ${to}, type 'emptied ${to}', then 'slot ${to}' again (or another slot).`);
				this.say(`Drop into slot ${to}.`);
				if (this.platform === null) return this.say(`Drop into slot ${to} done.`);
				this.drawers[to].push(this.platform);
				this.byHand.push({ slot: to, physical: this.platform });
				this.platform = null;
				this.fill[to]++;
				return this.say(`Drop into slot ${to} done: drawer ${to} holds ${this.fill[to]} cards now (the card is in no run's count).`);
			}
			case 'set': {
				// Only the drawer limits (firmware review 5); the other settings are the console's.
				const cap = (args[0] ?? '').match(/^cap(\d+)$/);
				if (!cap || Number(cap[1]) < 1 || Number(cap[1]) > 10) return this.say("No setting with that name. Type 'set' to see them all.");
				if (this.busy) return this.say("Not while a motor is running or cards are being sorted. Type 'stop' first.");
				const k = Number(args[1]);
				if (!(k >= 0 && k <= 250)) return this.say('Not changed: out of range (allowed 0.00 to 250.00).');
				const caps = [...(this.options.caps ?? new Array<number>(11).fill(0))];
				caps[Number(cap[1])] = Math.floor(k);
				this.options.caps = caps;
				return this.say(`  cap${cap[1]} = ${Math.floor(k).toFixed(2)} (not saved yet; 'save' keeps it)`);
			}
			case 'save':
				if (this.busy) return this.say("Not while a motor is running or cards are being sorted. Type 'stop' first.");
				return this.say('Settings saved to flash.');
			case 'emptied':
			case 'drawer':
			case 'drawers': {
				if (word === 'drawers' || (word === 'drawer' && !args.length)) {
					this.say(this.drawersLine());
					return this.unsureLines();
				}
				const slot = args[0] === 'all' ? 0 : parseInt(args[0] ?? '', 10) >= 1 ? parseInt(args[0], 10) : -1;
				const n = word === 'emptied' ? 0 : parseInt(args[1] ?? '', 10);
				if ((word === 'emptied' && args.length !== 1) || (word === 'drawer' && args.length !== 2) || slot < 0 || slot > 10 || !(n >= 0 && n <= 250)) return this.say('Use: emptied <slot 1-10 | all>   or   drawer <slot> <cards in it now, 0-250>');
				for (let d = 1; d <= 10; d++) if (slot === 0 || slot === d) this.fill[d] = n;
				this.unsure = slot === 0 ? [] : this.unsure.filter((d) => d !== slot);
				return this.say(slot === 0 ? `drawer all: ${n} cards each now.` : `drawer ${slot}: ${n} cards now.`);
			}
			case 'count':
				this.sayRestart();
				if (this.options.hasCount) return this.say(`count: ${this.idx} done, last card ${this.lastDone.card} slot ${this.lastDone.slot}, slots ${this.perSlotRun.slice(1).join(' ')}${this.options.runIds ? `, run ${this.runId}` : ''}`);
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
	/** The test's hand: the board prints this line (something typed at its own console, e.g. `servo cal`). */
	console(line: string): void {
		this.say(line);
	}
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
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = null;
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
		this.mouthPause = false;
		this.askedGone = false;
		this.oddPause = kind === 'odd';
		this.state = 'PAUSED';
		this.pauses++;
		this.say(`PAUSED at card ${this.no} (${this.sorted} sorted, ${this.rejected} rejected so far): ${why}${this.run}`);
	}

	/** A pause from outside (stop, pause, lost link). */
	private pause(why: string, hint = false) {
		if (!this.busy) return;
		this.onItsWay = this.state === 'FEED' && this.timer !== null;
		// A card that waits for its slot stays where it lies.
		this.waitingSlot = this.state === 'ASK';
		this.pauseSelf(why);
		if (hint) {
			if (this.onItsWay) this.say("  A card was on its way: take it off the platform or out of the rollers (look into the pipe too) and put it back on the stack before 'resume'.");
			this.say("  'resume' goes on; a new 'sort' starts afresh.");
		}
	}

	/** What the page said in `hello <n>` on this connection; -1: nothing. */
	private helloVer = -1;
	/** As console.cpp pageSpeaksOurs(): no run and no `to` for a page that reads the lines differently. */
	private pageSpeaksOurs(line: string): boolean {
		const mine = this.options.proto;
		if (!this.options.needHello || this.options.usb || mine === null || this.helloVer === mine) return true;
		const answer =
			this.helloVer < 0
				? `Not started: the phone page sent no 'hello <version>' on this connection, this firmware speaks version ${mine}: load the page anew or update the firmware`
				: `Not started: the phone page speaks version ${this.helloVer}, this firmware ${mine}: load the page anew or update the firmware`;
		this.refused.push({ line, answer });
		this.say(answer);
		return false;
	}

	private startAsk(n: number) {
		if (this.state === 'PAUSED') this.say('The paused run is dropped.');
		// A new run: a new number, never the one before.
		this.restartNote = null;
		this.runId = 1000 + ((this.runId - 1000 + 1 + Math.floor(this.rnd % 97)) % 9000);
		this.say((n > 0 ? `Sorting ${n} card${n === 1 ? '' : 's'}; each waits for 'to <slot>'.` : "Sorting until stopped; each card waits for 'to <slot>'.") + this.run);
		this.total = n;
		this.idx = 0;
		this.sorted = this.rejected = this.flagged = this.pauses = 0;
		this.perSlotRun.fill(0);
		this.lastDone = { card: 0, slot: 0 };
		this.probation = 0;
		this.waitingSlot = this.stuckPause = this.oddPause = this.onItsWay = this.backCheck = false;
		this.gone = null;
		this.beginCard(true);
	}

	private beginCard(spinUp = false) {
		this.noTo = false;
		// Probation (firmware 51cef40): the card counted last falls back before sensor 1 has seen the next one.
		if (this.platform === null && this.idx > 0 && this.dropped.length && this.dropped.at(-1)!.card === this.probation && this.chance(this.options.faults.fallLate ?? 0)) return this.readAgain(false);
		this.no = ++this.serial;
		if (this.platform !== null) return this.pauseSelf(ON_PLATFORM);
		this.state = 'FEED';
		this.after(this.options.feedMs + (spinUp ? this.options.rollMs : 0), () => {
			if (this.stack.length === 0) {
				// feeder.cpp jam(): the feeder cannot tell an empty stack from a bottom card that did not get under the gate
				this.say(`FAULT in step FEED after ${this.options.feedMs} ms (card ${this.idx + 1} of this run): No card reached sensor 1. The stack is empty, or the bottom card did not get under the gate.`);
				this.say("  sensor 1: empty, sensor 2: empty, retries 0, rescues 0. Motors are off. Clear the card, then 'feed' again.");
				return this.pauseSelf("The feeder stopped (its message is above). Clear it, then 'resume'.");
			}
			if (this.chance(this.options.faults.jam)) {
				return this.pauseSelf("No card reached the platform. Look on the platform, under the gate bar, behind the rollers and into the pipe (from above); take it out, then 'resume'.");
			}
			this.platform = this.stack.pop()!;
			this.probation = 0; // the next card lies at the platform: the probation of the card counted last is over
			// sort_logic.cpp, case FEED and longPause(): measured long at sensor 1
			if (this.chance(this.options.faults.long ?? 0)) {
				this.say(`card long ${this.no} | 5.3 mm longer over sensor 1 than usual (limit 4.0): two cards may have come as one`);
				this.longSeen.push({ card: this.no, physical: this.platform });
				if ((this.options.longChk ?? 2) === 2)
					return this.pauseSelf("The card measured 5.3 mm too long at sensor 1: two cards may lie on each other. Take ALL off the platform, back on the stack one by one, then 'resume'.");
			}
			if (this.chance(this.options.faults.notFlat)) {
				const { rejectSlot } = this.options;
				if (rejectSlot >= 1 && rejectSlot <= 10) {
					if (this.drawerFull(rejectSlot)) return this.ownFull(rejectSlot);
					this.say(`card ${this.no} does not lie flat (left corner sees a card, right corner empty): rejected into slot ${rejectSlot}`);
					this.target = rejectSlot;
					return this.move(true);
				}
				return this.pauseSelf("The card lies crooked or short: only the LEFT corner sensor sees it. Take it off, look under it, into the slot mouths and the pipe: all back on the stack. Then 'resume'.");
			}
			this.announce();
		});
	}

	/** A card lies flat and waits for its slot. */
	private announce() {
		this.state = 'ASK';
		if (this.pausePending) {
			// The card in work has arrived: now the pause that was asked for (or the lost link). It is
			// NOT announced: the phone waits for PAUSED and would take a `card ready` for a run gone wild.
			// `resume` announces it.
			const why = this.pausePending;
			this.noTo = true;
			return this.pause(why);
		}
		this.say(`card ready ${this.no}`);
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
			if (this.drawerFull(rejectSlot)) return this.ownFull(rejectSlot);
			this.say(`card ${this.no} moved on the platform before the gate opened: rejected into slot ${rejectSlot}`);
			this.target = rejectSlot;
			return this.move(true);
		}
		this.waitingSlot = false;
		// The card slid off both sensors and fell past the gate bar: into its slot or a flatter one. Not counted.
		const fell = this.target >= 1 && this.platform !== null && this.chance(this.options.faults.movedFell ?? 0);
		if (fell) {
			const side = this.target <= 5 ? [1, 2, 3, 4, 5] : [6, 7, 8, 9, 10];
			const flatter = side.filter((s) => s >= this.target);
			const into = flatter[this.no % flatter.length] ?? this.target;
			this.drawers[into].push(this.platform!);
			this.fellEarly.push({ card: this.no, sent: this.target, slot: into, physical: this.platform! });
			this.platform = null;
			this.fellUnseen = true;
		}
		this.pauseSelf(`The card moved before the gate opened (${fell ? 'both' : 'left'} corner sensor went empty). Gate NOT opened, platform level. Take the card off, put it back on the stack, then 'resume'.`);
		if (fell) this.say(`  No corner sensor sees the card now. It may have FALLEN during the tilt, into slot ${this.target} or a flatter one on that side: look there. If this repeats, the platform servo is slower than tilt_dps: lower tilt_dps.`);
	}

	private answer(line: string, slot: number, card: number | null) {
		const refuse = (answer: string) => {
			this.refused.push({ line, answer });
			this.say(answer);
		};
		if (this.state === 'PAUSED' && this.secondCame) return refuse("No card is waiting for a slot: a second card came in. Take EVERY card off the platform and out of the rollers, then 'resume'.");
		const waitsPaused = this.state === 'PAUSED' && this.waitingSlot;
		if (waitsPaused && this.noTo) return refuse("No card is waiting for a slot: the run is paused. 'resume' announces the card again.");
		if (!(this.state === 'ASK' || waitsPaused)) return refuse('No card is waiting for a slot.');
		if (card !== null && card !== this.no) return refuse(`to: card ${card} is not the waiting card (${this.no}).`);
		if (slot < 1 || slot > 10) return refuse('Slots are numbered 1 to 10 (1-5 L side, 6-10 R side).');
		if (this.platform === null) return refuse("The card no longer lies flat on the platform. Take it off, then 'resume'.");
		if (this.options.needHome && !this.homed) return refuse(HOME_NEEDED);
		// The card stays where it lies and goes on waiting: another slot may be named, or the drawer emptied.
		if (this.drawerFull(slot)) return refuse(`DRAWER FULL ${slot}: ${this.fill[slot]} cards, full at ${this.fullAt(slot)}. Card ${this.no} still waits. Empty drawer ${slot}, send 'emptied ${slot}', then 'to ${slot} ${this.no}' again.`);
		// Firmware 51cef40: sensor 1 sees a second card come in behind this one. Everything stops as at 'stop'; the
		// card in work lies flat and is not tilted, nothing is counted, and the first 'resume' is refused once.
		if (this.state === 'ASK' && this.chance(this.options.faults.second ?? 0)) {
			this.secondAsk = this.secondCame = true;
			this.pause(SECOND);
			return this.say("  'resume' goes on; a new 'sort' starts afresh.");
		}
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
		return `card done ${card} slot ${slot}${byBoard ? ' (rejected)' : ''} | ${this.options.cycleMs} ms | ${this.total > 0 ? `${this.idx} of ${this.total}` : `${this.idx} so far`}${this.run}`;
	}

	private count(card: number, slot: number, byBoard: boolean) {
		this.probation = card;
		if (byBoard) this.rejected++;
		else this.sorted++;
		this.idx++;
		this.perSlotRun[slot]++;
		this.perSlotEver[slot]++;
		this.fill[slot]++;
		this.prevDone = this.lastDone;
		this.lastDone = { card, slot };
		this.say(this.doneLine(card, slot, byBoard));
	}

	private move(byBoard: boolean) {
		this.state = 'MOVE';
		const card = this.no;
		const slot = this.target;
		const f = this.options.faults;
		this.gone = null;
		this.after(this.options.cycleMs * 0.7, () => {
			if (this.chance(f.stuck)) {
				return this.pauseSelf("The card did not leave the platform at the first tilt (no retry). Take it out from the top (or out of the slot mouth or the pipe), back on the stack, then 'resume'.", 'stuck');
			}
			if (this.chance(f.mouth ?? 0)) {
				this.pauseSelf(`Slot ${slot}: card in the slot mouth, or in the pipe beside it (look in from above): take it out, back on the stack, then 'resume'. Platform and gate stay where they are.`, 'stuck');
				this.mouthPause = true;
				return;
			}
			if (this.chance(f.stillSeen)) {
				return this.pauseSelf("After the drop a card is read at the platform; this card was NOT counted. Take it out (platform, slot mouth, pipe: look in from above), back on the stack, then 'resume'.");
			}
			const odd = this.options.leftChk > 0 && this.chance(f.odd);
			const physical = this.platform!;
			this.platform = null;
			this.drawers[slot].push(physical);
			this.dropped.push({ card, slot, physical, byBoard, flagged: odd });
			// The card has left; it is counted when the platform is level again.
			this.gone = { card, slot, byBoard, odd };
			this.after(this.options.cycleMs * 0.3, () => this.landed());
		});
	}

	/** The card of a "left at an unusual time" pause was the board's own reject. */
	private oddBoard = false;
	/** The first `resume` after a second-card pause is refused once. */
	private secondAsk = false;
	/** A second card was reported in the pause that stands: `to` is refused (review 5). */
	private secondCame = false;
	/** The card counted last, while it is on probation (until the next card is fed, a command, or it was taken back); 0 = none. */
	private probation = 0;
	/** The pause stands with the platform level (a card read again): a refused `resume` says so. */
	private levelPause = false;
	/** The run whose last card is still watched after "Run finished" (30 s on the board). */
	private idleTimer: ReturnType<typeof setTimeout> | null = null;

	/**
	 * Firmware 51cef40, probation: the card counted last is read at the platform again. Its count is taken back
	 * (`card undone`) and the board pauses AT that card; 'resume' with nothing read asks where it is.
	 */
	private readAgain(afterRun: boolean) {
		if (afterRun) {
			// Firmware review 5: a reading alone changes no count (it may be a hand). The run is open again as a pause at
			// its last card, which stays counted; 'resume' takes the count back if the card is still read, else it asks.
			const last = this.dropped.at(-1)!;
			this.probation = 0;
			this.no = last.card;
			this.target = last.slot;
			this.doubt = { card: last.card, slot: last.slot, asked: false, idle: true };
			if (!this.chance(this.options.faults.hand ?? 0)) {
				// the card really came back: it lies at the platform now
				const lies = this.drawers[last.slot].lastIndexOf(last.physical);
				if (lies >= 0) this.drawers[last.slot].splice(lies, 1);
				this.platform = last.physical;
			}
			this.pauseSelf(`A corner sensor read something after the run had ended (card ${last.card} coming back, or a hand): the run is open again. Look at platform, slot mouths and pipe, then 'resume'.`);
			return;
		}
		this.takeBack(true);
		const last = this.uncounted.at(-1)!;
		this.pauseSelf(`Card ${last.card} is read at the platform again: it is NOT counted any more. ${READ_AGAIN}`, 'stuck');
		this.levelPause = true;
	}

	/** A corner sensor read something in this pause while a counted card was on probation (review 5): `resume` asks. */
	private doubt: { card: number; slot: number; asked: boolean; idle?: boolean } | null = null;
	/** The test's hand: something passes a corner sensor during a pause. Only noted when the card counted last is still on probation. */
	handOver() {
		const last = this.dropped.at(-1);
		if (this.state !== 'PAUSED' || !last || last.card !== this.probation || this.doubt) return;
		this.doubt = { card: last.card, slot: last.slot, asked: false };
		this.say(`  A corner sensor read something during the pause (card ${last.card} coming back, or a hand). Nothing is changed: 'resume' asks.`);
	}

	/** The count of the card counted last is taken back (`card undone`). `toPlatform`: the card itself lies at the platform. */
	private takeBack(toPlatform: boolean) {
		const last = this.dropped.pop()!;
		this.probation = 0;
		if (toPlatform) {
			const lies = this.drawers[last.slot].lastIndexOf(last.physical);
			if (lies >= 0) this.drawers[last.slot].splice(lies, 1);
			this.platform = last.physical;
		}
		this.uncounted.push({ card: last.card, slot: last.slot, physical: last.physical });
		if (last.byBoard) this.rejected--;
		else this.sorted--;
		this.idx--;
		if (last.flagged) this.flagged--;
		this.perSlotRun[last.slot]--;
		this.perSlotEver[last.slot]--;
		this.fill[last.slot] = Math.max(0, this.fill[last.slot] - 1);
		this.lastDone = this.prevDone;
		this.prevDone = { card: 0, slot: 0 };
		this.no = last.card;
		this.target = last.slot;
		this.say(`card undone ${last.card} slot ${last.slot} | ${this.total > 0 ? `${this.idx} of ${this.total}` : `${this.idx} so far`}${this.run}`);
	}

	private landed() {
		const { card, slot, byBoard, odd } = this.gone!;
		this.gone = null;
		{
			if (odd) {
				const k = (slot - 1) % 5;
				const near = k === 0 ? `${slot + 1}` : k === 4 ? `${slot - 1}` : `${slot - 1} and ${slot + 1}`;
				this.flagged++;
				this.say(`CHECK drawer ${slot} and its neighbour${k === 0 || k === 4 ? '' : 's'} ${near}: card ${card} left the platform after 410 ms, usual is 150 to 260 ms`);
				if (this.options.leftChk >= 2) {
					// Firmware 51cef40: it left the corners, but nobody knows where to. NOT counted here: 'resume counted'
					// counts it, a plain 'resume' asks once where it is (as after "did not leave").
					this.target = slot;
					this.oddBoard = byBoard;
					this.pauseSelf("The card left at an unusual time (line above) and is NOT counted yet. Look at the platform, the slot mouths, the pipe (from above) and the drawers named; then 'resume'.", 'stuck');
					this.oddPause = true;
					return this.say(`  Platform and gate stay as they are. A card found outside the drawers: back on the stack, then 'resume'. None found (it is in drawer ${slot}): 'resume counted'.`);
				}
			}
			this.count(card, slot, byBoard);
			if (this.chance(this.options.faults.tailRead ?? 0)) {
				// sort_logic.cpp backPause(): a corner read a card after the release; the count is taken back and everything stands.
				const physical = this.dropped.at(-1)!.physical;
				this.tailReads.push({ card, slot, physical });
				this.probation = 0; // its count is taken back right here: nothing is left to take back later
				if (byBoard) this.rejected--;
				else this.sorted--;
				this.idx--;
				this.perSlotRun[slot]--;
				this.perSlotEver[slot]--;
				this.fill[slot] = Math.max(0, this.fill[slot] - 1);
				this.lastDone = this.prevDone;
				this.prevDone = { card: 0, slot: 0 };
				this.say(`card undone ${card} slot ${slot} | ${this.total > 0 ? `${this.idx} of ${this.total}` : `${this.idx} so far`}${this.run}`);
				this.pauseSelf("After the drop a card is read at the platform; this card was NOT counted. Take it out (platform, slot mouth, pipe: look in from above), back on the stack, then 'resume'.", 'stuck');
				this.say(`  Card ${card} was counted into drawer ${slot} before this; that count is taken back until you say where the card is.`);
				this.say(`  A corner sensor read a card (left far only, right empty) while the platform went level, after the card of slot ${slot} had left: it fell back into the pipe, or another card lies there. Platform at 12, gate at 30, nothing moves.`);
				this.say(`  Look at the platform, into the slot mouths and the pipe (from above). A card there: take it out, back on the stack. Nothing there: it is in drawer ${slot} (leave it there); 'resume' then asks which it was.`);
				return;
			}
			if (this.total > 0 && this.idx >= this.total) return this.endOfRun();
			if (this.pausePending) {
				const why = this.pausePending;
				this.state = 'FEED'; // between two cards
				return this.pause(why);
			}
			this.beginCard();
		}
	}

	private endOfRun() {
		this.pausePending = null;
		this.say(`Run finished: ${this.sorted} sorted, ${this.rejected} rejected, ${this.flagged} flagged, ${this.pauses} pause${this.pauses === 1 ? '' : 's'}.`);
		this.state = 'IDLE';
		// The last card stays on probation after "Run finished" (30 s on the board): read again, the run is open again.
		if (this.dropped.length && this.dropped.at(-1)!.card === this.probation && this.chance(this.options.faults.fallLate ?? 0)) {
			const run = this.runId;
			this.idleTimer = setTimeout(() => {
				this.idleTimer = null;
				if (this.state !== 'IDLE' || this.runId !== run || this.platform !== null || !this.dropped.length || this.dropped.at(-1)!.card !== this.probation) return;
				this.readAgain(true);
			}, this.options.cycleMs);
		}
	}

	private stop() {
		if (!this.busy) return this.say('Stopped.');
		this.noTo = true;
		if (this.state === 'MOVE' && this.gone) {
			// The card has left but is not counted yet. PAUSED comes first; the count follows once the
			// corners stayed empty for the gate's closing time, or "NOT counted" if the card comes back.
			const gone = this.gone;
			this.gone = null;
			this.state = 'FEED';
			this.clear();
			this.pause('Stopped.', false);
			this.say(`  Card ${gone.card} had just left for slot ${gone.slot}: it is counted in a moment if it stays away (a line follows).`);
			this.say("  'resume' goes on; a new 'sort' starts afresh.");
			this.settle = gone;
			this.settleTimer = setTimeout(() => this.settleNow(), this.options.cycleMs * 0.3);
			return;
		}
		// Stopped while the gate opened: the card may still fall during the pause.
		const leaving = this.state === 'MOVE' && this.platform !== null;
		const { no, target } = this;
		this.pause('Stopped.', false);
		if (leaving) {
			this.stuckPause = true;
			this.say(`  Card ${no} was leaving for slot ${target} when the run stopped. If it has fallen into slot ${target}: 'resume counted'. If it is on the platform, in a slot mouth or in the pipe (look in from above): take it out, back on the stack, then 'resume'.`);
		}
		if (this.onItsWay) this.say("  A card was on its way: take it off the platform or out of the rollers (look into the pipe too) and put it back on the stack before 'resume'.");
		this.say("  'resume' goes on; a new 'sort' starts afresh.");
	}

	/** After a stop just after the card left: counted if it stayed away, not counted if it is back. */
	private settleNow() {
		if (this.settleTimer) clearTimeout(this.settleTimer);
		this.settleTimer = null;
		const gone = this.settle;
		this.settle = null;
		if (!gone || this.state !== 'PAUSED') return;
		if (this.chance(this.options.faults.cameBack)) {
			const last = this.dropped.pop()!;
			this.drawers[last.slot].pop();
			this.platform = last.physical;
			this.stuckPause = true; // platform tilted, gate open: `resume` is refused until the card is out
			this.askedGone = false; // from here on a card that did not leave: `resume` asks if it is gone then
			return this.say(`Card ${gone.card} is read at the platform again after the stop: it is NOT counted. ${READ_AGAIN.replace(", then 'resume'.", ',')} then 'resume'. If it falls into slot ${last.slot} after all: 'resume counted'.`);
		}
		this.say(`Card ${gone.card} had left for slot ${gone.slot} before the stop: it is counted. If it still hangs in the mouth of slot ${gone.slot}, push it down into slot ${gone.slot}.`);
		this.count(gone.card, gone.slot, gone.byBoard);
		this.backCheck = true;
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
		this.settleNow(); // `resume` came first: decided at once
		// Never level a platform that still carries a card while the gate is open.
		if (this.secondAsk) {
			this.secondAsk = false;
			return this.say(SECOND_ASK);
		}
		this.secondCame = false;
		if (this.doubt) {
			const d = this.doubt;
			const lastIs = this.dropped.at(-1)?.card === d.card;
			if (!lastIs) this.doubt = null;
			else if (this.platform !== null) {
				// still read: it is the counted card, not in its drawer. Its count is taken back; 'resume' is not taken while it is read.
				this.doubt = null;
				const here = this.platform;
				this.takeBack(false);
				this.uncounted.at(-1)!.physical = here;
				this.stuckPause = this.levelPause = true;
			} else if (!d.asked) {
				d.asked = true;
				this.say(`PAUSED at card ${d.card} (${this.sorted} sorted, ${this.rejected} rejected so far): A corner sensor read something ${d.idle ? 'after the run. Card taken from the PLATFORM,' : 'in this pause. Did you take a card out of'} a SLOT MOUTH or the PIPE? No: 'resume counted'. If it is back on the stack: 'resume' again.${this.run}`);
				if (d.idle) return this.say(`  A card found on the platform, in a slot mouth or the pipe (look in from above) is card ${d.card}, the last of the run (sent to drawer ${d.slot}). Not sure: drawer ${d.slot} holds ${this.fill[d.slot]} cards with card ${d.card}.`);
				return this.say(`  A card found in a slot mouth or the pipe (look in from above) is card ${d.card} (sent to drawer ${d.slot} before this pause). A card you took off the platform or out of the rollers is NOT meant. Not sure: drawer ${d.slot} holds ${this.fill[d.slot]} cards with card ${d.card}.`);
			} else {
				this.doubt = null;
				if (counted) {
					this.say(`Card ${d.card} stays counted in drawer ${d.slot}.`);
					counted = false;
				} else this.takeBack(false); // the owner's word: it came out and is back on the stack
			}
		}
		if (this.stuckPause && this.platform !== null) {
			return this.say(this.mouthPause ? MOUTH : this.levelPause ? "A card is still read at the platform: it lies on it, in a slot mouth or in the pipe (look in from above). Take it out, back on the stack, then 'resume'. Nothing moved." : HELD);
		}
		if (this.options.needHome && !this.homed) return this.say(HOME_NEEDED);
		// the same checks as at a start
		if (this.options.farOff === 'refuse') return this.say(FAR_REFUSED);
		if (this.options.farOff === 'ok') this.say(FAR_WARNING);
		if (this.stillRead > 0) {
			this.stillRead--;
			return this.say("A card is still read at the platform: it lies on it, in a slot mouth or in the pipe (look in from above). Take it out, back on the stack, then 'resume'. Nothing moved.");
		}
		if (counted) {
			if (!this.stuckPause) {
				return this.say("'resume counted' is only for a pause whose card is NOT counted (did not leave, in the slot mouth, read again after the drop, a stop while it was leaving) when that card is in its drawer now and the platform is empty. Use 'resume'.");
			}
			this.say(`Card ${this.no} is taken as lying in slot ${this.target}.`);
			this.count(this.no, this.target, this.oddPause && this.oddBoard);
		} else if (this.stuckPause && this.platform === null && !this.askedGone) {
			// The card that did not leave is gone: taken out, or fallen into its slot? Asked once.
			this.askedGone = true;
			return this.say(`PAUSED at card ${this.no} (${this.sorted} sorted, ${this.rejected} rejected so far): The card is gone from the platform. If it is in drawer ${this.target} now (fell, or put there by hand): 'resume counted'. If it is back on the stack: 'resume' again.${this.run}`);
		}
		const wasOdd = this.backCheck;
		this.backCheck = false;
		this.stuckPause = this.oddPause = false;
		this.noTo = false;
		this.levelPause = false;
		// The card counted at the pause that is being left (a stop just after it left) is read again: its count is
		// taken back and the board pauses at that card again (firmware 51cef40; before: "... is back on the platform").
		if (wasOdd && this.dropped.length && this.dropped.at(-1)!.card === this.probation && this.chance(this.options.faults.slidBack)) return this.readAgain(false);
		if (this.total > 0 && this.idx >= this.total) return this.endOfRun();
		// A card that waited for its slot and still lies flat is announced again, under a new number.
		if (this.waitingSlot && this.platform !== null) {
			this.waitingSlot = false;
			this.no = ++this.serial;
			this.say(`Resuming at card ${this.no}, which still lies on the platform.`);
			return this.announce();
		}
		this.waitingSlot = false;
		// The card that moved off the sensors is seen nowhere: the owner must look, once.
		if (this.fellUnseen) {
			this.fellUnseen = false;
			if (this.platform === null) {
				this.no = ++this.serial;
				this.say(`Resuming at card ${this.no}.`);
				this.pauseSelf(`The card that moved before the gate opened is not seen. It may have FALLEN during the tilt, into slot ${this.target} or a flatter one on that side: look there. Then 'resume' again.`);
				return this.say('  Make sure the platform itself is empty too: a card lying off both corner sensors is not seen.');
			}
		}
		// A card that was on its way when the run stopped and is seen nowhere: one more look by the owner.
		if (this.onItsWay && this.platform === null) {
			this.onItsWay = false;
			this.no = ++this.serial;
			this.say(`Resuming at card ${this.no}.`);
			return this.pauseSelf("A card was on its way when the run stopped, and no sensor sees one now. Make sure the platform, the pipe and the gap behind the rollers are empty, then 'resume' again.");
		}
		this.onItsWay = false;
		// The board never moves a card by itself: one that still lies there pauses again (in beginCard).
		this.beginCard(true);
		this.say(`Resuming at card ${this.no}.`);
	}
}
