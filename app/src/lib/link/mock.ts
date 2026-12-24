// A pretend machine that answers like the board: the sort cycle of firmware/src/sort_logic.cpp
// as far as the phone can see it, with the same wording. It also keeps track of where every
// pretend card physically is (stack, platform, drawers), so tests can prove what a run did.
//
// Followed from the firmware: `sort ask [n]`, `card ready`, `to`, `card done ... (rejected)`,
// every PAUSED reason, the CHECK line of rule R2, `resume` (same card number, or the next one
// if the card was already counted), `stop` (a card waiting for its slot can still be sent on),
// the `ask_to_ms` time-out, `reject_slot`, "Run finished".
// From firmware/README.md "Bluetooth": the pairing code (`pair <code>` must come first after
// every connect; `paired` / `pair refused ...` / `not paired ...`; three wrong codes end the
// connection), and a lost connection (the card in work is finished, then the run pauses; after
// connecting and pairing again `resume` announces a card that still lies flat once more).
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
}

export interface MockOptions {
	/** Time to feed a card and let it settle, ms. */
	feedMs: number;
	/** Time to tilt, drop and come back, ms. */
	cycleMs: number;
	/** The board's `ask_to_ms`: no `to` within this pauses. 0 = wait for ever. */
	askToMs: number;
	/** Cards in the pretend stack. */
	stack: number;
	/** The board's `reject_slot`: where it sends a card that does not lie flat. 0 = pause instead. */
	rejectSlot: number;
	/** The board's `left_chk`: 0 no check, 1 CHECK line only, 2 CHECK line and pause. */
	leftChk: 0 | 1 | 2;
	/** Pairing guard: the code the phone must send first. Null = no guard. */
	pairCode: string | null;
	/** Like after power-on: everything is refused with `home needed:` until `home` came. */
	needHome: boolean;
	/** Rollers run this long before the first card and after each resume, ms. */
	rollMs: number;
	faults: MockFaults;
	seed: number;
}

export const noFaults: MockFaults = { notFlat: 0, jam: 0, stuck: 0, odd: 0, stillSeen: 0 };
export const defaultMock: MockOptions = {
	feedMs: 700,
	cycleMs: 1200,
	askToMs: 10_000,
	stack: 500,
	rejectSlot: 0,
	leftChk: 2,
	pairCode: null,
	needHome: false,
	rollMs: 0,
	faults: noFaults,
	seed: 1
};

type State = 'IDLE' | 'FEED' | 'ASK' | 'MOVE' | 'PAUSED';

const ON_REQUEST = 'Paused on request.';
const LOST = 'The Bluetooth connection to the phone was lost.';
const HOME_NEEDED = "home needed: the servos have not been set level since power-on (or 'servo off'), nobody knows where they stand. Empty the platform, then 'home' (or BOOT): both servos JUMP to level together.";
const RESUME_HINT = "  'resume' goes on with the same card number; a new 'sort' starts afresh.";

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
	/** For tests: the person takes the card off and puts it under the stack instead of on top. */
	returnToBottom = false;

	private state: State = 'IDLE';
	private isOpen = false;
	private paired = false;
	private idx = 0;
	private total = 0;
	private sorted = 0;
	private rejected = 0;
	private flagged = 0;
	private pauses = 0;
	private waitingSlot = false;
	private target = 0;
	private timedOut = false;
	private wrongCodes = 0;
	/** Card numbers: never reused, a new one for every card fed and after every resume. */
	private serial = 0;
	private no = 0;
	private homed = false;
	/** The pause came from a card that did not leave the tilted platform. */
	private stuckPause = false;
	/** `pause` came; pause as soon as the card in work is finished. */
	private pausePending = false;
	/** After stop or pause a waiting card takes no `to`; `resume` announces it again. */
	private noTo = false;
	/** The phone is gone; pause as soon as the card in work is finished. */
	private lostPending = false;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private rnd: number;

	constructor(options: Partial<Omit<MockOptions, 'faults'>> & { faults?: Partial<MockFaults> } = {}) {
		this.options = { ...defaultMock, ...options, faults: { ...noFaults, ...options.faults } };
		this.rnd = this.options.seed;
		for (let i = this.options.stack; i >= 1; i--) this.stack.push(i);
	}

	get busy(): boolean {
		return this.state === 'FEED' || this.state === 'ASK' || this.state === 'MOVE';
	}
	get paused(): boolean {
		return this.state === 'PAUSED';
	}
	/** The board's number of the card in work (1-based). */
	get cardNumber(): number {
		return this.no;
	}

	private chance(p: number): boolean {
		this.rnd = (this.rnd * 1103515245 + 12345) & 0x7fffffff;
		return this.rnd / 0x7fffffff < p;
	}

	async open(): Promise<void> {
		this.isOpen = true;
		this.paired = this.options.pairCode === null;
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

	/** The board's side of a lost connection: finish the card in work, then pause. */
	private lost() {
		if (this.state === 'ASK') this.pause(LOST, false);
		else if (this.busy) this.lostPending = true;
	}

	async send(line: string): Promise<void> {
		if (!this.isOpen) throw new Error('Not connected.');
		this.received.push(line);
		const [word, ...args] = line.trim().split(/\s+/);
		if (word === 'pair') {
			if (this.options.pairCode === null || args[0] === this.options.pairCode) {
				this.paired = true;
				this.wrongCodes = 0;
				this.say('paired', true);
			} else {
				this.say(`pair refused: wrong code (${++this.wrongCodes} of 3)`, true);
				if (this.wrongCodes >= 3) {
					this.wrongCodes = 0;
					setTimeout(() => this.drop(), 0);
				}
			}
			return;
		}
		// Before pairing only `pair` and `stop` do anything.
		if (!this.paired && word !== 'stop') return this.say("not paired: send 'pair <code>' first (the code is on the board's USB line)", true);
		if (word === 'home') {
			this.homed = true;
			return this.say("First 'home' since power-on: both servos JUMP to level together, at their own speed.");
		}
		if (word === 'drop') {
			if (this.state !== 'PAUSED') return this.say('Nothing is paused.');
			this.state = 'IDLE';
			return this.say("The paused run is forgotten. The servos stand where they are: 'home' levels them (gate first).");
		}
		if (this.options.needHome && !this.homed && ['sort', 'to', 'resume'].includes(word)) return this.say(HOME_NEEDED);
		if (word === 'pause') {
			if (!this.busy) return this.say('Nothing to pause: no sort is running.');
			this.say("pause: the card in work is finished, then the run pauses (line 'PAUSED at card ...').");
			if (this.state === 'ASK') {
				this.noTo = true;
				return this.pause(ON_REQUEST, false);
			}
			this.pausePending = true;
			return;
		}
		if (word === 'sort' && args[0] === 'ask') this.startAsk(Math.max(0, Number(args[1] ?? 0) || 0));
		else if (word === 'to') this.answer(line, Number(args[0]), args[1] === undefined ? null : Number(args[1]));
		else if (word === 'resume') this.resume(args[0] === 'counted');
		else if (word === 'stop' || word === 's') this.stop();
		else if (word === 'status') this.say(`sorter: ${this.state}, card ${this.no}, ${this.sorted} sorted, ${this.rejected} rejected, ${this.flagged} flagged, ${this.pauses} pause${this.pauses === 1 ? '' : 's'}`);
		else this.say(`Unknown command '${word}'. Type 'help'.`);
	}

	private say(line: string, evenUnpaired = false) {
		// Like a real line: the answer never arrives inside the call that sent the command.
		// A phone that has not paired gets none of the console text.
		setTimeout(() => this.isOpen && (this.paired || evenUnpaired) && this.onLine?.(line), 0);
	}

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

	private pauseSelf(why: string, stuck = false) {
		this.clear();
		this.lostPending = false;
		this.pausePending = false;
		this.stuckPause = stuck;
		this.state = 'PAUSED';
		this.pauses++;
		this.say(`PAUSED at card ${this.no} (${this.sorted} sorted, ${this.rejected} rejected so far): ${why}`);
	}

	private pause(why: string, hint: boolean) {
		if (!this.busy) return;
		// A card that waits for its slot can still be sent on with 'to <slot>'.
		this.waitingSlot = this.state === 'ASK';
		this.pauseSelf(why);
		if (hint) this.say(RESUME_HINT);
	}

	private startAsk(n: number) {
		if (this.busy) return this.say("Sorting is running. Type 'stop' first.");
		if (this.state === 'PAUSED') this.say('The paused run is dropped.');
		this.say(n > 0 ? `Sorting ${n} card${n === 1 ? '' : 's'}; each waits for 'to <slot>'.` : "Sorting until stopped; each card waits for 'to <slot>'.");
		this.total = n;
		this.idx = 0;
		this.sorted = this.rejected = this.flagged = this.pauses = 0;
		this.waitingSlot = false;
		this.beginCard(true);
	}

	private beginCard(spinUp = false) {
		this.timedOut = false;
		this.noTo = false;
		this.no = ++this.serial;
		if (this.platform !== null) {
			return this.pauseSelf("A card lies on the platform, so no new card is fed. Take it off, put it back on the stack, then 'resume'.");
		}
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
		{
			this.state = 'ASK';
			this.say(`card ready ${this.no}`);
			if (this.lostPending) {
				this.lostPending = false;
				return this.pause(LOST, false);
			}
			if (this.pausePending) {
				this.noTo = true;
				return this.pause(ON_REQUEST, false);
			}
			if (this.options.askToMs > 0) {
				this.after(this.options.askToMs, () => {
					this.waitingSlot = true;
					this.timedOut = true;
					this.pauseSelf("No slot was named for the waiting card in time. Send 'to <slot>' to go on with it, or take it off and 'resume'.");
				});
			}
		}
	}

	private answer(line: string, slot: number, card: number | null) {
		const refuse = (answer: string) => {
			this.refused.push({ line, answer });
			this.say(answer);
		};
		if (this.state === 'PAUSED' && this.waitingSlot && this.noTo) return refuse("No card is waiting for a slot: the run is paused. 'resume' announces the card again.");
		if (!(this.state === 'ASK' || (this.state === 'PAUSED' && this.waitingSlot))) return refuse('No card is waiting for a slot.');
		if (!Number.isInteger(slot) || slot < 1 || slot > 10) return refuse('Slots are numbered 1 to 10 (1-5 L side, 6-10 R side).');
		// Over Bluetooth the card number must be there.
		if (card === null && this.options.pairCode !== null) return refuse("to: card number missing. Send 'to <slot> <card>' with the number of the 'card ready' line.");
		if (card !== null && card !== this.no) return refuse(`to: card ${card} is not the waiting card (${this.no}).`);
		if (this.platform === null) return refuse("The card no longer lies flat on the platform. Take it off, then 'resume'.");
		this.answered.push({ card: this.no, slot, physical: this.platform, afterTimeout: this.state === 'PAUSED' });
		this.waitingSlot = false;
		this.target = slot;
		this.move(false);
	}

	private move(byBoard: boolean) {
		this.state = 'MOVE';
		const card = this.no;
		const slot = this.target;
		const f = this.options.faults;
		this.after(this.options.cycleMs, () => {
			if (this.chance(f.stuck)) {
				return this.pauseSelf("The card did not leave the platform. Gate is open and the platform tilted: take the card out from the top, put it back on the stack, then 'resume'.", true);
			}
			if (this.chance(f.stillSeen)) {
				return this.pauseSelf("After the drop a card is still seen on the platform; this card was NOT counted. Take it off, put it back on the stack, then 'resume'.");
			}
			const odd = this.options.leftChk > 0 && this.chance(f.odd);
			const physical = this.platform!;
			this.platform = null;
			this.drawers[slot].push(physical);
			this.dropped.push({ card, slot, physical, byBoard, flagged: odd });
			const count = () => {
				if (byBoard) this.rejected++;
				else this.sorted++;
				this.idx++;
				this.say(`card done ${card} slot ${slot}${byBoard ? ' (rejected)' : ''} | ${this.options.cycleMs} ms | ${this.total > 0 ? `${this.idx} of ${this.total}` : `${this.idx} so far`}`);
			};
			if (odd) {
				const k = (slot - 1) % 5;
				const near = k === 0 ? `${slot + 1}` : k === 4 ? `${slot - 1}` : `${slot - 1} and ${slot + 1}`;
				this.flagged++;
				this.say(`CHECK drawer ${slot} and its neighbour${k === 0 || k === 4 ? '' : 's'} ${near}: card ${card} left the platform after 410 ms, usual is 150 to 260 ms`);
				if (this.options.leftChk >= 2) {
					count();
					return this.pauseSelf("The card left at an unusual time (line above). Platform and gate stay as they are: look into the pipe and the drawers, then 'resume'.");
				}
			}
			count();
			if (this.total > 0 && this.idx >= this.total) return this.endOfRun();
			if (this.lostPending || this.pausePending) {
				const why = this.lostPending ? LOST : ON_REQUEST;
				this.lostPending = false;
				this.state = 'FEED'; // between two cards
				return this.pause(why, false);
			}
			this.beginCard();
		});
	}

	private endOfRun() {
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

	private resume(counted = false) {
		if (this.state !== 'PAUSED') return this.say('Nothing is paused.');
		// Never level a platform that still carries a card while the gate is open.
		if (this.stuckPause && this.platform !== null) {
			return this.say("A card is still on the tilted platform and the gate is open. Take it out from the top first, then 'resume'. Nothing moved.");
		}
		if (counted) {
			if (!this.stuckPause) {
				return this.say("'resume counted' is only for a pause \"The card did not leave\" when the card then fell into its slot after all and the platform is empty. Use 'resume'.");
			}
			this.say(`Card ${this.no} is taken as fallen into slot ${this.target}.`);
			this.sorted++;
			this.idx++;
			this.say(`card done ${this.no} slot ${this.target} | ${this.options.cycleMs} ms | ${this.total > 0 ? `${this.idx} of ${this.total}` : `${this.idx} so far`}`);
		}
		this.stuckPause = false;
		this.noTo = false;
		if (this.total > 0 && this.idx >= this.total) return this.endOfRun();
		// A card that waited for its slot and still lies flat is announced again, under a new number.
		if (this.waitingSlot && this.platform !== null) {
			this.waitingSlot = false;
			this.no = ++this.serial;
			this.say(`Resuming at card ${this.no}, which still lies on the platform.`);
			return this.announce();
		}
		this.waitingSlot = false;
		// Any other card on the platform: the board cannot move it; its instructions say the person does.
		this.takeCardOff();
		this.beginCard(true);
		this.say(`Resuming at card ${this.no}.`);
	}
}
