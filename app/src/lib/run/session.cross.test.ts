// Cross-test: this page's REAL run and link code (session.ts, link.ts, ble.ts) against the REAL firmware
// (all of firmware/src) running on a PC with a pretend ESP32 and a pretend machine
// (firmware/pctest/cross_host.cpp). Nothing of mock.ts is used: every line travels as on Bluetooth, in
// pieces of 20 bytes, through a pretend `navigator.bluetooth`.
//
// Run it:   cd app && CROSS=1 npx vitest run cross        (builds the host program first, about a minute)
// Without CROSS=1 the tests are skipped, so `npm test` needs no compiler.
//
// The property that every test ends with (`audit`): no card is counted by the page into a drawer the
// firmware's machine did not put it in.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cards, type Card } from '../cards';
import sample from '../data/prices.sample.json';
import { BleLink, UART_RX } from '../link/ble';
import { parseLine, PROTO } from '../link/link';
import { plainLine } from '../link/plain';
import { drawerInPass, gathering, goalOrder, places, planPasses } from '../sort/passes';
import { defaultSettings, passBySet, planCard, type Mode, type Plan, type Prices } from '../sort/planner';
import { agreeingLook, defaultRun, SortRun, type Entry, type Look, type RunSettings } from './session';

const ON = process.env.CROSS === '1';
// Strict unless CROSS_STRICT=0: no wrong booking is set aside by the audit, and the test sends no `count` for the page.
const STRICT = process.env.CROSS_STRICT !== '0';
const T = Number(process.env.CROSS_TIMEOUT ?? 120_000);

interface HostState {
	t: number;
	platform: number[];
	path: number[];
	/** [card, corners covered (bit 0 left, bit 1 right), 1 = short of the end stop] */
	lie: [number, number, number][];
	stack: number[];
	drawer: number[];
	landed: [number, number][];
	/** [card, drawer below]: off the corner sensors, in the air or still hanging under the gate bar. */
	falling: [number, number][];
	violations: string[];
	plat: number;
	gate: number;
	fw: string;
	fwDone: number;
	fwCard: number;
	fwSlots: number[];
	connected: boolean;
	kicks: number;
	boots: number;
}

/** The host program, talked to through two named pipes, one command at a time, without the event loop. */
class Host {
	private dir = mkdtempSync(join(tmpdir(), 'cross-'));
	private toHost: number;
	private fromHost: number;
	private child: ChildProcess;
	private rest = '';
	private last: string[] = [];

	constructor(program: string) {
		execFileSync('mkfifo', [join(this.dir, 'in'), join(this.dir, 'out')]);
		this.toHost = openSync(join(this.dir, 'in'), 'r+');
		// The program alone holds the writing end of 'out': if it dies, reading ends instead of waiting for ever.
		this.child = spawn('sh', ['-c', 'exec "$0" < "$1" > "$2"', program, join(this.dir, 'in'), join(this.dir, 'out')], { stdio: ['ignore', 'ignore', 'inherit'] });
		this.fromHost = openSync(join(this.dir, 'out'), 'r');
	}

	/** Sends one command, returns the answer's lines. */
	cmd(line: string): string[] {
		if (!line.startsWith('run ') && line !== 'state') this.last = [...this.last.slice(-5), line];
		writeSync(this.toHost, `${line}\n`);
		const out: string[] = [];
		const buf = Buffer.alloc(65536);
		for (;;) {
			let nl: number;
			while ((nl = this.rest.indexOf('\n')) >= 0) {
				const l = this.rest.slice(0, nl);
				this.rest = this.rest.slice(nl + 1);
				if (l === '.') return out;
				out.push(l);
			}
			const n = readSync(this.fromHost, buf, 0, buf.length, null);
			if (n === 0) throw new Error(`the host program died at '${line}' (after: ${this.last.join(' | ')})`);
			this.rest += buf.toString('latin1', 0, n);
		}
	}

	state(): HostState {
		return JSON.parse(this.cmd('state')[0]) as HostState;
	}

	/** Types a line on the board's USB console; returns what the board printed there. */
	usb(line: string): string[] {
		return this.cmd(`usb ${line}`).filter((l) => l.startsWith('U ')).map((l) => l.slice(2));
	}

	end() {
		try {
			writeSync(this.toHost, 'quit\n');
		} catch {
			/* gone already */
		}
		this.child.kill();
		closeSync(this.toHost);
		closeSync(this.fromHost);
		rmSync(this.dir, { recursive: true, force: true });
	}
}

/** Repeatable random numbers 0..1 (mulberry32). */
function rng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** A pretend `navigator.bluetooth` whose one device is the host program's board. */
class Radio {
	device: EventTarget & { name: string; gatt: { connected: boolean; connect(): Promise<unknown>; disconnect(): void } };
	private tx = Object.assign(new EventTarget(), { value: undefined as DataView | undefined, startNotifications: async () => {} });
	private rx: EventTarget & { writeValueWithoutResponse(d: Uint8Array): Promise<void>; writeValue(d: Uint8Array): Promise<void> };
	/** Packets the phone wrote, for the tests. */
	wrote: Uint8Array[] = [];
	/** > 0: the connection drops after this many more packets (in the middle of a line). */
	cutAfter = 0;
	/** Chance that a whole line from the board never reaches the page (0 = Bluetooth as it is: nothing is lost on a standing connection). */
	dropLine: ((line: string) => boolean) | null = null;
	dropped: string[] = [];
	/** Every whole line the board sent, as the page's parser sees it. */
	lines: string[] = [];
	private tail = '';

	constructor(private host: Host) {
		const write = async (data: Uint8Array) => {
			if (!this.device.gatt.connected) throw new Error('GATT Server is disconnected.');
			this.wrote.push(data);
			expect(data.length).toBeLessThanOrEqual(20);
			host.cmd(`w ${hex(data)}`);
			if (this.cutAfter > 0 && --this.cutAfter === 0) {
				this.lost();
				throw new Error('GATT Server is disconnected.');
			}
		};
		this.rx = Object.assign(new EventTarget(), { writeValueWithoutResponse: write, writeValue: write });
		const gatt = {
			connected: false,
			connect: async () => {
				const ok = host.cmd('connect 23')[0] === 'connected 1';
				if (!ok) throw new Error('The board does not answer.');
				gatt.connected = true;
				return { getPrimaryService: async () => ({ getCharacteristic: async (id: string) => (id === UART_RX ? this.rx : this.tx) }) };
			},
			disconnect: () => {
				if (gatt.connected) host.cmd('disconnect');
				gatt.connected = false;
			}
		};
		this.device = Object.assign(new EventTarget(), { name: 'CardSorter', gatt });
	}

	/** The connection drops (out of range, or the board restarted). */
	lost(tellHost = true) {
		if (!this.device.gatt.connected) return;
		if (tellHost) this.host.cmd('disconnect');
		this.device.gatt.connected = false;
		this.device.dispatchEvent(new Event('gattserverdisconnected'));
	}

	/** Lets up to `ms` of the machine's time pass; hands what the board sent to the page in 20-byte pieces. Returns the ms that passed. */
	pump(ms: number, t0: number): number {
		let t = t0;
		for (const l of this.host.cmd(`run ${ms}`)) {
			if (l.startsWith('N ')) {
				const bytes = Uint8Array.from(l.slice(2).match(/../g) ?? [], (h) => parseInt(h, 16));
				this.tail += new TextDecoder().decode(bytes);
				const whole = this.tail.split('\n');
				this.tail = whole.pop() ?? '';
				this.lines.push(...whole.filter((x) => x.trim() !== ''));
				let out = bytes;
				if (this.dropLine) {
					// Only whole lines inside one burst are dropped (keeps the framing of the others).
					const text = new TextDecoder().decode(bytes);
					const kept = text.split(/(?<=\n)/).filter((l) => !(l.endsWith('\n') && this.dropLine!(l.trim()) && this.dropped.push(l.trim())));
					out = new TextEncoder().encode(kept.join(''));
				}
				for (let i = 0; i < out.length; i += 20) {
					this.tx.value = new DataView(out.buffer, i, Math.min(20, out.length - i));
					this.tx.dispatchEvent(new Event('characteristicvaluechanged'));
				}
			} else if (l === 'K') this.lost(false);
			else if (l.startsWith('t ')) t = Number(l.slice(2));
		}
		return t - t0;
	}
}

interface BenchOptions {
	cards: number;
	plan: (card: Card | null) => Plan;
	/** Board settings typed on USB before the run. */
	board?: string[];
	run?: Partial<RunSettings>;
	guard?: boolean;
	seed?: number;
	/** Share of the deck that is in no card list. */
	unlisted?: number;
	lookMs?: number;
	/** The deck, if the test brings its own (physical card id = index + 1). */
	deck?: (Card | null)[];
}

/** One board, one machine, one phone, one person. */
class Bench {
	host: Host;
	radio: Radio;
	link: BleLink;
	run: SortRun;
	code = '';
	deck = new Map<number, Card | null>();
	/** Entries of runs that this page forgot (it starts a new list with every `start()`). */
	archive: Entry[] = [];
	/** Violations of the machine that a test expects (it injected them). */
	expected: RegExp[] = [];
	/** Called once per step, for faults at a certain moment. */
	onStep: ((s: Bench) => void) | null = null;
	/** The person clears pauses. */
	person = true;
	/** How often the person really takes the card off when a pause asks for it. */
	takes = 1;
	/** Called at every pause before the person acts. */
	onPause: ((b: Bench) => void) | null = null;
	pauses: string[] = [];
	t = 0;
	private pausedSince = -1;
	private stuck = 0;
	private idleSince = -1;
	powerCycles = 0;
	/** The person ended a run that could not reach its count (the feeder was empty). */
	droppedRun = false;
	/** Restarts of the board injected by the test. */
	restarts = 0;
	inDoubt = 0;
	/** Known app-side wrong bookings found by the last audit. */
	known: string[] = [];
	private lookMs: number;
	private rnd: () => number;

	constructor(program: string, private o: BenchOptions) {
		this.rnd = rng((o.seed ?? 1) * 7919 + 17);
		this.lookMs = o.lookMs ?? 120;
		this.host = new Host(program);
		const boot = this.host.cmd('boot').join('\n');
		this.code = boot.match(/pairing code (\d{6})/)?.[1] ?? '';
		// What the owner does once on the built machine: hub on, the three sensors calibrated.
		// (the board's drawer limits are on, 98 each: the person empties a drawer when the page says it is full)
		// ('confirmed': the direction test of the first moves is taken as done; the board lets only 'confirm ...' set that)
		this.host.cmd('confirmed');
		for (const l of ['set hub 1', 'set s1_empty 400', 'set s1_card 2900', 'set cl_empty 400', 'set cl_card 2900', 'set cr_empty 400', 'set cr_card 2900', `set ble_guard ${o.guard === false ? 0 : 1}`, ...(o.board ?? []), 'save'])
			this.host.usb(l);
		const first = Number(this.host.cmd(`cards ${o.cards}`)[0].split(' ')[1]);
		for (let i = 0; i < o.cards; i++) this.deck.set(first + i, o.deck ? o.deck[i] : this.rnd() < (o.unlisted ?? 0) ? null : cards[Math.floor(this.rnd() * cards.length)]);
		this.radio = new Radio(this.host);
		vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => this.radio.device } });
		this.link = new BleLink();
		this.run = new SortRun(this.link, { look: (wanted) => agreeingLook(() => this.once(), 8, undefined, wanted), plan: o.plan }, { ...defaultRun, count: o.cards, ...o.run });
		this.t = this.host.state().t;
	}

	/** Drawers the person emptied because the page said they were full. */
	emptiedDrawers: number[] = [];

	private sleep(ms: number) {
		return new Promise<void>((done) => setTimeout(done, ms));
	}

	/** One picture of the platform: the truth of the machine at this moment. */
	private async once(): Promise<Look> {
		await this.sleep(this.lookMs);
		const st = this.host.state();
		const ms = this.lookMs;
		if (st.platform.length === 0) return { code: null, card: null, faults: ['absent'], ms, tag: null };
		if (st.platform.length > 1) return { code: null, card: null, faults: ['double'], ms, tag: st.platform[0] };
		const [id, cover, short] = st.lie[0];
		if (cover !== 3) return { code: null, card: null, faults: ['crooked'], ms, tag: id };
		if (short) return { code: null, card: null, faults: ['short'], ms, tag: id };
		const truth = this.deck.get(id) ?? null;
		if (!truth) return { code: 'ZZZ 001/100', card: null, faults: [], ms, tag: id };
		return { code: truth.id.toUpperCase(), card: truth, faults: [], ms, tag: id };
	}

	/** Time passes for machine and page alike. */
	async step(ms = 20) {
		this.onStep?.(this);
		const dt = this.radio.pump(ms, this.t);
		if (dt <= 0 && ++this.stuck > 200) throw new Error('the host program lets no time pass');
		this.t += dt;
		await vi.advanceTimersByTimeAsync(Math.max(dt, 1));
	}

	async wait(ms: number) {
		for (const end = this.t + ms; this.t < end; ) await this.step(Math.min(20, end - this.t));
	}

	/** Connects, pairs, homes (levelling by hand first, as the board asks after power-on). */
	async connect(pair = true) {
		await this.link.open();
		await this.wait(50);
		if (pair && this.o.guard !== false) {
			await this.run.pair(this.code);
			await this.wait(100);
		}
	}

	async home() {
		await this.run.home();
		await this.wait(100);
		if (this.run.needsLevel) {
			this.host.cmd('level');
			await this.run.homeLevel();
		}
		await this.wait(1500);
	}

	/** The page's own reconnect (three tries, 0.7 s apart), with time passing meanwhile. */
	async reconnect(): Promise<boolean> {
		let ok: boolean | null = null;
		this.link.reconnect().then(() => (ok = true), () => (ok = false));
		for (let i = 0; i < 500 && ok === null; i++) await this.step();
		// (a board that restarted in this very moment is gone again)
		return ok === true && this.radio.device.gatt.connected;
	}

	/** What a person does at a pause: reads the message, does what it says, presses Resume. */
	async clearPause() {
		const run = this.run;
		this.pauses.push(run.message);
		this.onPause?.(this);
		if (run.linkLost) {
			if (!(await this.reconnect()) && !(await this.reconnect())) {
				// The board does not answer (after a brownout its radio stays off): the person switches it off and on.
				this.powerCycles++;
				this.host.cmd('reset poweron');
				if (!(await this.reconnect()) && !(await this.reconnect())) throw new Error('no connection after a power cycle');
			}
			run.reconnected();
			await this.wait(60);
		}
		if (!run.paired && this.o.guard !== false) {
			await run.pair(this.code);
			await this.wait(120);
		}
		// "If the stack is empty: ... 'drop' ends the run": the person sees the empty feeder and ends the run.
		{
			const all = this.radio.lines;
			const from = all.findLastIndex((l) => l.startsWith('PAUSED'));
			const st0 = this.host.state();
			if (from >= 0 && !run.linkLost && run.message.startsWith(all[from].slice(0, 30)) && all.slice(from + 1).some((l) => /'drop' ends the run/.test(l)) && st0.stack.length + st0.platform.length + st0.path.length === 0) {
				this.droppedRun = true;
				await run.drop();
				await this.wait(150);
				return;
			}
		}
		// Nobody reaches into a machine that still moves (after a lost link it finishes the card in work first).
		for (let i = 0; i < 600 && !['PAUSED', 'IDLE'].includes(this.host.state().fw); i++) await this.step();
		if (run.needsLevel || run.needsHome) {
			this.host.cmd('take');
			await this.home();
		}
		const st = this.host.state();
		// "The card did not leave ... If it has fallen into its slot by itself meanwhile: resume counted".
		// Also after a stop while the card was leaving: the board's hint line under the PAUSED line names 'resume counted'
		// (the run page offers its button only on "did not leave" today; see firmware/README.md, cross-test).
		let took = false;
		const lines = this.radio.lines;
		const at = lines.findLastIndex((l) => l.startsWith('PAUSED'));
		// (only the pause that is on the screen now, and only while its card is not booked)
		// (a card the board rejected by itself, crooked or moved, was never asked for: the page has no entry for it
		//  until its `card done`; the person then knows it by the board's own line "Card N was leaving for slot S")
		const pausedNo = at >= 0 ? Number(lines[at].match(/^PAUSED at card (\d+)/)?.[1] ?? NaN) : NaN;
		const inWork = run.entries.findLast((e) => e.card === pausedNo);
		const unbooked = inWork ? inWork.doneSlot === null : run.entries.at(-1)?.doneSlot !== null || run.entries.length === 0;
		const hint = at >= 0 && run.message.startsWith(lines[at].slice(0, 30)) && unbooked && lines.slice(at).some((l) => /If it (has fallen into|fell into|falls into|lies in|is in) (slot|drawer) \d+.*'resume counted'|into drawer \d+ by hand and 'resume counted'/.test(l));
		// The person looks into the drawer: only a card that really lies there is confirmed.
		const booked = new Set([...this.archive, ...run.entries].filter((e) => e.doneSlot !== null).map((e) => e.tag));
		const lastLanded = st.landed.at(-1)?.[0];
		const lastTag = inWork ? inWork.tag : lastLanded !== undefined && !booked.has(lastLanded) ? lastLanded : undefined;
		const fellByItself = hint && st.platform.length === 0 && st.path.length === 0 && st.landed.some(([id]) => id === lastTag);
		// "Platform and gate stay as they are: look into the pipe and the drawers": nothing is taken out then.
		// "... it is counted. If it still hangs at the gate, push it down": a counted card is not taken out either.
		const countedAtStop = at >= 0 && run.message.startsWith(lines[at].slice(0, 30)) && lines.slice(at + 1).some((l) => /before the stop: it is counted/.test(l));
		// "Drawer N is full": the person empties it and says so. Refused at `to`, the card stays where it lies.
		const fullDrawer = run.message.match(/drawer (\d+) is full/i);
		const stays = fullDrawer !== null && /stays on the platform/.test(run.message);
		if (fullDrawer) {
			this.emptiedDrawers.push(Number(fullDrawer[1]));
			await run.emptied(Number(fullDrawer[1]));
			await this.wait(80);
		}
		if (!stays && !fellByItself && !countedAtStop && !/unusual time/.test(run.message) && (this.takes >= 1 || this.rnd() < this.takes)) {
			this.host.cmd('take');
			took = st.platform.length > 0;
			await this.wait(300); // the hand needs a moment; the sensors too
		}
		// The page shows two buttons when the board cannot say whether the card left: "I took the card off" and "count it".
		const twoButtons = run.offerCounted || /did not leave|was leaving|is gone from the platform/.test(run.message);
		await run.resume(fellByItself, twoButtons && took && !fellByItself);
		await this.wait(150);
		// The board has no paused run (it was switched off and on): start anew; the page begins a new list.
		if (run.state === 'paused' && /^Nothing is paused/.test(run.message)) {
			await this.restart();
		}
	}

	/** The board has no run any more (it restarted): the person presses Start for the cards that are left. */
	unsureSeen: string[] = [];
	async restart() {
		const run = this.run;
		const st = this.host.state();
		const left = st.stack.length + st.platform.length + st.path.length;
		if (left === 0) return;
		// (the page may put a Start off until the board has said its wording: its list then stays for a moment,
		//  and a second Start must not file the same entries twice)
		for (const e of run.entries) if (!this.archive.includes(e)) this.archive.push(e);
		run.settings = { ...run.settings, count: left };
		await run.start();
		await this.wait(150);
		// Firmware review 6: after a power cut in a run the board refuses every start until the drawers are named. The
		// page stops with plain words and the person answers: the page's counts are right (small counts), or all emptied.
		if (run.state === 'idle' && run.unsureRefused && run.countsUnsure) {
			this.unsureSeen.push(run.message);
			const counts = new Array<number>(11).fill(0);
			for (const e of new Set([...this.archive, ...run.entries])) if (e.doneSlot !== null) counts[e.doneSlot]++;
			const small = Math.max(...counts) <= 5 && this.unsureSeen.length % 2 === 1;
			// (the connection may fall in this very moment: then nothing counts as said, and the refusal comes again)
			if (await run.nameUnsure(small ? counts : null)) {
				await this.wait(150);
				await run.start();
				await this.wait(150);
			}
		}
		if (run.needsLevel || run.needsHome || run.state === 'idle') {
			this.host.cmd('take');
			await this.wait(300);
			await this.home();
			await run.start();
			await this.wait(150);
		}
	}

	/** The page shows no run (a start was refused, or the board restarted before the first card). */
	async fromIdle() {
		const run = this.run;
		if (run.linkLost) {
			if (!(await this.reconnect()) && !(await this.reconnect())) {
				this.powerCycles++;
				this.host.cmd('reset poweron');
				if (!(await this.reconnect()) && !(await this.reconnect())) return;
			}
			run.reconnected();
			await this.wait(60);
		}
		if (!run.paired && this.o.guard !== false) {
			await run.pair(this.code);
			await this.wait(120);
		}
		for (let i = 0; i < 600 && !['PAUSED', 'IDLE'].includes(this.host.state().fw); i++) await this.step();
		if (this.host.state().fw === 'PAUSED') {
			// The board still holds a paused run which this page does not show: a new start replaces it.
			await run.stop();
			await this.wait(100);
		}
		await this.restart();
	}

	/** Runs until `until()` or until `maxMs` of machine time have passed. */
	async go(until: () => boolean, maxMs: number): Promise<boolean> {
		const end = this.t + maxMs;
		while (!until() && this.t < end) {
			await this.step();
			if (this.run.state !== 'paused') this.pausedSince = -1;
			else if (this.pausedSince < 0) this.pausedSince = this.t;
			else if (this.person && this.t - this.pausedSince > 600 && !until()) {
				this.pausedSince = -1;
				await this.clearPause();
			}
			if (this.run.state !== 'idle') this.idleSince = -1;
			else if (this.idleSince < 0) this.idleSince = this.t;
			else if (this.person && this.t - this.idleSince > 1500 && !until()) {
				this.idleSince = -1;
				await this.fromIdle();
			}
		}
		return until();
	}

	entries(): Entry[] {
		return [...this.archive, ...this.run.entries.filter((e) => !this.archive.includes(e))];
	}

	/** Everything that must not be: empty = the page's book and the machine's drawers agree. */
	audit(reject = 10, onlyProperty = false, strict = STRICT): string[] {
		const v: string[] = [];
		const st = this.host.state();
		// A card that has left the platform and hangs under the open gate bar for a moment is on its way into that drawer.
		const where = new Map<number, number>([...st.landed, ...(st.falling ?? [])].map(([id, slot]) => [id, slot]));
		for (const [, slot] of st.falling ?? []) st.drawer[slot]++;
		const counted = new Array<number>(11).fill(0);
		const seen = new Set<number>();
		this.known = [];
		for (const e of this.entries()) {
			if (e.doneSlot === null) continue;
			// KNOWN, app side (see the test "KNOWN app-side defect" below): the page books an old unanswered entry when
			// the board's count is one ahead. Unless CROSS_STRICT=1 these are set aside here, so that the storms can look
			// for other faults; the counts of such a run are not compared.
			if (!strict && e.assumed && /booked from the machine's count/.test(e.reason) && typeof e.tag === 'number' && (where.get(e.tag) !== e.doneSlot || seen.has(e.tag) || this.entries().some((o) => o !== e && o.tag === e.tag && o.card > e.card))) {
				this.known.push(`board card ${e.card} (physical ${e.tag}) booked into drawer ${e.doneSlot} from the count, it is ${where.has(e.tag) ? `in drawer ${where.get(e.tag)}` : 'in no drawer'}`);
				continue;
			}
			counted[e.doneSlot]++;
			if (typeof e.tag !== 'number') continue;
			// THE property: a card booked into a drawer lies in that drawer.
			if (where.get(e.tag) !== e.doneSlot) v.push(`board card ${e.card} (physical ${e.tag}): the page counts it in drawer ${e.doneSlot}, the machine put it ${where.has(e.tag) ? `in drawer ${where.get(e.tag)}` : 'nowhere'}${e.assumed ? ' [assumed]' : ''} [${e.reason}]`);
			if (seen.has(e.tag)) v.push(`physical card ${e.tag} is counted twice by the page`);
			seen.add(e.tag);
		}
		// The other way round (a card in a drawer that the page has not booked yet) is allowed while the link is down.
		const loose = onlyProperty || this.known.length > 0 || this.restarts > 0;
		for (let d = 1; d <= 10; d++) if (loose ? counted[d] > st.drawer[d] : counted[d] !== st.drawer[d]) v.push(`drawer ${d}: the page counts ${counted[d]}, the machine holds ${st.drawer[d]}`);
		// Cards the board dropped by itself (its own reject of a card that did not lie flat) are booked without a look.
		const blind = new Array<number>(11).fill(0);
		for (const e of this.entries()) if (e.doneSlot !== null && typeof e.tag !== 'number') blind[e.doneSlot]++;
		if (!loose) for (const [id, slot] of st.landed) if (!seen.has(id) && --blind[slot] < 0) v.push(`physical card ${id} lies in drawer ${slot}, booked by nobody`);
		// After a restart of the board in the middle of a drop the card falls and nobody counts it (the board has
		// forgotten the run). The page must at least still hold it as "sent, not confirmed" for that drawer.
		this.inDoubt = 0;
		if (this.restarts > 0 && !onlyProperty && !this.known.length)
			for (const [id, slot] of st.landed) {
				if (seen.has(id)) continue;
				const mine = this.entries().filter((e) => e.tag === id);
				if (mine.some((e) => e.doneSlot === null && e.sent === slot)) this.inDoubt++;
				else if (mine.length || slot !== reject) v.push(`physical card ${id} lies in drawer ${slot}; the page has no open entry for it there`);
			}
		// And every card lies where its face says (or in the reject drawer).
		for (const [id, slot] of st.landed) {
			const truth = this.deck.get(id) ?? null;
			const want = this.o.plan(truth).drawer;
			if (slot !== reject && slot !== want) v.push(`physical card ${id} lies in drawer ${slot} but belongs in ${want}`);
		}
		for (const x of st.violations) if (!this.expected.some((r) => r.test(x))) v.push(`machine: ${x}`);
		if (this.run.drift && !loose) v.push(`left unsquared: ${this.run.drift}`);
		return v;
	}

	end() {
		this.host.end();
		vi.unstubAllGlobals();
	}
}

describe.skipIf(!ON)('the page against the real firmware (cross-test)', () => {
	let program = '';
	let bench: Bench | null = null;
	const make = (o: BenchOptions) => (bench = new Bench(program, o));
	const byMode = (mode: Mode) => {
		const settings = defaultSettings();
		if (mode === 'setnum') settings.setnum.rows = passBySet(['OGN', 'SFD', 'UNL', 'VEN', 'RAD'], settings);
		return (card: Card | null) => planCard(card, mode, settings, sample as Prices);
	};

	beforeAll(() => {
		program = process.env.CROSS_HOST ?? execFileSync(resolve(__dirname, '../../../../firmware/pctest/cross_build.sh'), { encoding: 'utf8' }).trim().split('\n').pop()!;
	}, 300_000);
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => {
		// CROSS_DEBUG=1: what the page logged (lines sent with "> ") at the end of each test.
		if (process.env.CROSS_DEBUG && bench) console.log(bench.run.log.slice(-Number(process.env.CROSS_DEBUG_LINES ?? 60)).join('\n') + `\nstate ${bench.run.state}: ${bench.run.message}\n` + bench.host.cmd('state')[0]);
		bench?.end();
		bench = null;
		vi.useRealTimers();
	});
	afterAll(() => vi.unstubAllGlobals());

	/** Connect, pair, home, start; then run with the person until the board says "Run finished". */
	async function whole(b: Bench, maxMs: number) {
		await b.connect();
		await b.home();
		await b.run.start();
		const over = () => b.run.state === 'finished' || (!b.run.linkLost && b.host.state().stack.length === 0 && ((b.run.state === 'paused' && /^Nothing is paused/.test(b.run.message)) || (b.run.state === 'idle' && /holds no run any more/.test(b.run.message))));
		const ok = await b.go(over, maxMs);
		if (ok && b.run.state !== 'finished') await lateCount(b);
		return ok;
	}

	// App side: if the link is down while the LAST card falls, "Run finished" is lost; after the reconnect the page's
	// `status` finds an idle board (no count in that line) and `resume` gets "Nothing is paused.": the page stays
	// "paused" with the last card not booked. The board's `count` line would tell it; the test sends it here.
	let lateCounts = 0;
	async function lateCount(b: Bench) {
		lateCounts++;
		// (strict: the page must have asked by itself)
		if (STRICT || !b.radio.device.gatt.connected) return;
		await b.link.send('count').catch(() => {});
		await b.wait(100);
	}

	for (const mode of ['domain', 'rarity', 'value', 'setnum'] as Mode[]) {
		it(`300 cards sorted by ${mode}: every card where the page says, counts agree`, { timeout: 600_000 }, async () => {
			const b = make({ cards: 300, plan: byMode(mode), unlisted: 0.04, seed: 3 });
			const finished = await whole(b, 1_500_000);
			expect(b.audit()).toEqual([]);
			expect(finished, b.run.message).toBe(true);
			const st = b.host.state();
			expect(st.landed.length).toBe(300);
			expect(b.run.boardCount).toBe(300);
			expect(b.run.finishedLine).toMatch(/Run finished/);
			if (process.env.REPORT) console.log(mode, 'pauses', b.pauses.length, 'machine time', Math.round(st.t / 1000), 's');
		});
	}

	it('full order by set and number in several passes: the stack ends in the wanted order', { timeout: 900_000 }, async () => {
		// 60 cards of 40 kinds with 4 sort drawers: 3 passes.
		const goal = goalOrder(cards, ['OGN', 'SFD']).slice(0, 40);
		const plan = planPasses(goal.map((c) => c.id), [1, 2, 3, 4]);
		const place = places(plan);
		expect(plan.passes).toBe(3);
		const rnd = rng(99);
		const deck = Array.from({ length: 60 }, () => goal[Math.floor(rnd() * goal.length)]);
		let pass = 1;
		const b = make({ cards: 60, deck, plan: (card) => (card ? { drawer: drawerInPass(plan, place, card.id, pass), kind: 'sorted', reason: `pass ${pass}`, row: '' } : { drawer: 10, kind: 'reject', reason: 'not read', row: '' }) });
		await b.connect();
		await b.home();
		for (pass = 1; pass <= plan.passes; pass++) {
			await b.run.start();
			expect(await b.go(() => b.run.state === 'finished', 400_000), `pass ${pass}: ${b.run.message}`).toBe(true);
			expect(b.audit(), `pass ${pass}`).toEqual([]);
			expect(b.host.state().landed.length, `pass ${pass}`).toBe(60);
			// The person puts the piles together as the page says.
			b.archive.push(...b.run.entries);
			b.archive = [];
			const order = gathering(plan, pass).order;
			if (pass < plan.passes) expect(b.host.cmd(`gather ${order.join(' ')}`)[0]).toBe('gathered 60');
			else {
				// After the last pass: read the piles in the gathering order; the kinds must rise.
				const st = b.host.state();
				const stack = order.flatMap((d) => st.landed.filter(([, slot]) => slot === d).map(([id]) => place.get(b.deck.get(id)!.id)!));
				expect(stack).toEqual([...stack].sort((x, y) => x - y));
				expect(stack.length).toBe(60);
			}
		}
	});

	it('pause for a drawer and resume, in every moment of a card: nothing moves while paused, counts stay', { timeout: 300_000 }, async () => {
		for (const at of [0, 200, 500, 900, 1300, 1700, 2100]) {
			const b = make({ cards: 8, plan: byMode('rarity') });
			await b.connect();
			await b.home();
			await b.run.start();
			await b.go(() => b.host.state().landed.length >= 2, 60_000);
			await b.wait(at);
			b.person = false;
			await b.run.pause();
			expect(b.run.pausing || b.run.state === 'paused', `pause at +${at}`).toBe(true);
			expect(await b.go(() => b.run.state === 'paused' && !b.run.pausing, 20_000), `pause at +${at}: not confirmed (${b.run.message})`).toBe(true);
			const before = b.host.state();
			expect(Math.abs(before.plat), `pause at +${at}: platform level`).toBeLessThan(1);
			await b.wait(4000); // the drawer is out
			const after = b.host.state();
			expect(after.landed.length, `pause at +${at}: a card fell during the pause`).toBe(before.landed.length);
			expect(Math.abs(after.plat)).toBeLessThan(1);
			expect(b.audit(), `pause at +${at}, paused`).toEqual([]);
			b.person = true;
			// The card that waits stays on the platform: the person takes nothing off here.
			await b.run.resume();
			expect(await b.go(() => b.run.state === 'finished', 120_000), `pause at +${at}: ${b.run.message}`).toBe(true);
			expect(b.audit(), `pause at +${at}`).toEqual([]);
			expect(b.host.state().landed.length).toBe(8);
			b.end();
			bench = null;
		}
	});

	it('drawers fill up (limit 7 and 5 on the board): the page pauses, the person empties and says so, every card lands once', { timeout: 600_000 }, async () => {
		const b = make({ cards: 60, plan: byMode('rarity'), seed: 5, board: ['set cap_a 9', 'set cap_b 7'] });
		b.takes = 1;
		const finished = await whole(b, 1_500_000);
		expect(b.audit()).toEqual([]);
		expect(finished, b.run.message).toBe(true);
		expect(b.host.state().landed.length).toBe(60);
		expect(b.radio.lines.filter((l) => l.startsWith('DRAWER FULL')).length).toBeGreaterThan(2);
		expect(b.emptiedDrawers.length).toBeGreaterThan(2);
		expect(b.pauses.filter((m) => /drawer \d+ is full/i.test(m)).length).toBe(b.emptiedDrawers.length);
		// After a power-off the board has forgotten; the page's `drawer <slot> <n>` sets it again.
		await b.run.setDrawer(3, 4);
		await b.wait(80);
		await b.link.send('drawers');
		await b.wait(80);
		expect(b.radio.lines.findLast((l) => l.startsWith('drawers:'))).toMatch(/^drawers: \d+ \d+ 4 /);
		expect(b.run.boardDrawers?.fill[3]).toBe(4);
	});

	it("'count' and 'status' agree with the page in the middle of a run", { timeout: T }, async () => {
		const b = make({ cards: 12, plan: byMode('domain') });
		await b.connect();
		await b.home();
		await b.run.start();
		await b.go(() => b.host.state().landed.length >= 5, 60_000);
		await b.link.send('count');
		await b.wait(60);
		const line = b.radio.lines.findLast((l) => l.startsWith('count:'))!;
		const ev = parseLine(line);
		expect(ev.kind).toBe('count');
		const st = b.host.state();
		if (ev.kind === 'count') {
			expect(ev.counted).toBe(st.fwDone);
			expect(ev.perSlot).toEqual(st.fwSlots);
		}
		expect(b.run.drift).toBe('');
		await b.run.askStatus();
		await b.wait(60);
		expect(b.run.drift).toBe('');
		expect(await b.go(() => b.run.state === 'finished', 120_000)).toBe(true);
		expect(b.audit()).toEqual([]);
	});

	it("a count the board takes back ('card undone'): the page takes it back too", { timeout: T }, async () => {
		// (Firmware review 4, 2026-12-29: a card that "leaves at an unusual time" is not counted before its pause any
		// more, so that road to `card undone` is gone.) The card counted last stays on probation until the next one
		// lies flat: card 2 falls back into the pipe after it was counted, before sensor 1 sees the next card: the board
		// prints `card undone` and pauses at card 2 again.
		const b = make({ cards: 4, plan: () => ({ drawer: 3, kind: 'sorted', reason: 'test', row: '' }) });
		b.host.cmd(`fault card 2 fallback ${process.env.CROSS_FB ?? '875'}`);
		await whole(b, 200_000);
		if (process.env.REPORT) console.log(b.radio.lines.join('\n'));
		expect(b.radio.lines.some((l) => /^card undone \d+ slot 3/.test(l)), 'no card undone line').toBe(true);
		expect(b.run.entries.some((e) => e.undone), 'the page did not take the count back').toBe(true);
		expect(b.audit()).toEqual([]);
		expect(b.host.state().landed.length).toBe(4);
	});

	// Hold rule (firmware, 2026-12-29): cards that stay in reach of the corner sensors (far band, to about 7 mm) for a
	// while after leaving them. The gate waits; no pause, nothing for the page to do, every card counted once.
	it('cards that linger at the slot mouth and then leave: the gate waits, no pause, all counted', { timeout: T }, async () => {
		const b = make({ cards: 8, plan: byMode('rarity') });
		for (const [card, ms] of [[2, 300], [3, 600], [5, 150], [6, 900]]) b.host.cmd(`fault card ${card} linger ${ms}`);
		const finished = await whole(b, 300_000);
		expect(b.pauses, b.pauses.join(' | ')).toEqual([]);
		expect(b.audit()).toEqual([]);
		expect(finished, b.run.message).toBe(true);
		expect(b.host.state().landed.length).toBe(8);
	});

	// Fall-back rule, firmware review of 2026-12-29 (A4): the card DID reach its drawer, a corner only read its tail for
	// 30 ms on the platform's way level. The board pauses ("After the drop a card is still seen ... NOT counted"), 'resume'
	// with nothing read asks where it went, 'resume counted' books it: the page ends with every card in its drawer.
	it('a card that reached its drawer but is read once more on the way level: asked, then counted', { timeout: T }, async () => {
		const b = make({ cards: 8, plan: byMode('rarity') });
		expect(b.host.cmd('fault card 3 tail 30')).toEqual([]);
		const finished = await whole(b, 300_000);
		expect(b.pauses.some((p) => /After the drop a card is read at the platform/.test(p)), `pauses: ${JSON.stringify(b.pauses)}`).toBe(true);
		expect(b.run.log.some((l) => l === '> resume counted'), 'no resume counted').toBe(true);
		expect(b.audit()).toEqual([]);
		expect(finished, b.run.message).toBe(true);
		expect(b.host.state().landed.length).toBe(8);
	});

	// App review 1, item 3: the card was COUNTED before the pause (a stop just after it left), and the fall-back watch
	// of the levelling after `resume` reads its tail: `card undone <n>`, pause "After the drop a card is still seen".
	// The card lies in its drawer. The page asks, the person finds nothing in the pipe, the board asks "gone from the
	// platform: in drawer n?", "count it" sends `resume counted`, and the board's SECOND `card done <n>` is taken.
	it('a count taken back for a card that lies in its drawer: asked, counted again with the same number, every card in its list', { timeout: T }, async () => {
		const b = make({ cards: 6, plan: byMode('rarity') });
		expect(b.host.cmd('fault card 3 tail 30')).toEqual([]);
		let done = false;
		b.onStep = (x) => {
			if (done || x.host.state().landed.length < 3 || x.host.state().fw !== 'CLOSE') return;
			done = true;
			x.host.usb('stop');
		};
		const finished = await whole(b, 300_000);
		const lines = b.radio.lines;
		if (process.env.REPORT) console.log(lines.filter((l) => /^(card (done|undone)|PAUSED|  |Card |Resuming)/.test(l)).join('\n') + '\nLOG ' + b.run.log.filter((l) => /^> (resume|stop|drop)/.test(l)).join(' | '));
		expect(done).toBe(true);
		const undone = lines.map((l) => l.match(/^card undone (\d+) /)?.[1]).filter(Boolean);
		expect(undone.length, 'the board took no count back').toBe(1);
		// the same card number was counted twice by the board, and once by the page
		expect(lines.filter((l) => new RegExp(`^card done ${undone[0]} `).test(l)).length).toBe(2);
		expect(b.run.log.some((l) => l === '> resume counted'), 'no resume counted').toBe(true);
		expect(b.audit()).toEqual([]);
		expect(b.run.doubts).toEqual([]);
		expect(finished, b.run.message).toBe(true);
		expect(b.host.state().landed.length).toBe(6);
	});

	// Firmware after its third review (2026-12-29): a stop while the card is leaving; Resume while that card is still
	// read at the platform is refused ("A card is still read at the platform ... Nothing moved."). The page keeps the
	// pause as it was and shows the board's words; nothing goes to the red list for it; the run ends with every card booked.
	it('Resume while the card of the pause is still read at the platform: refused, the pause stands, then every card in its list', { timeout: T }, async () => {
		const b = make({ cards: 6, plan: byMode('rarity') });
		// the stop comes in the first moment of the gate's opening: the gate is still shut within 5 degree, the card
		// lies on both corners of the tilted platform
		let done = false;
		b.person = false;
		await b.connect();
		await b.home();
		await b.run.start();
		expect(await b.go(() => b.host.state().landed.length >= 2 && ['TILT', 'SLIDE'].includes(b.host.state().fw), 120_000), b.run.message).toBe(true);
		for (let i = 0; i < 3000 && !done; i++) {
			await b.step(2);
			if (b.host.state().fw !== 'OPEN') continue;
			done = true;
			b.host.usb('stop');
		}
		expect(done, b.host.state().fw).toBe(true);
		expect(await b.go(() => b.run.state === 'paused', 60_000), b.run.message).toBe(true);
		await b.wait(300);
		const red = b.run.doubts.length;
		const pause = b.run.message.split('\n')[0];
		await b.run.resume(false, false);
		await b.wait(400);
		if (process.env.REPORT) console.log(b.radio.lines.slice(-8).join('\n') + '\nMSG ' + b.run.message);
		expect(b.radio.lines.some((l) => /^A card is still read at the platform: it lies on it, in a slot mouth or in the pipe/.test(l)), b.radio.lines.slice(-6).join(' / ')).toBe(true);
		expect(b.run.state).toBe('paused');
		expect(b.run.message).toMatch(/^A card is still read at the platform/);
		expect(b.run.message).toContain(pause);
		expect(b.run.doubts.length).toBe(red);
		b.person = true;
		expect(await b.go(() => b.run.state === 'finished', 300_000), b.run.message).toBe(true);
		expect(b.audit()).toEqual([]);
		expect(b.host.state().landed.length).toBe(6);
	});

	// A single drop typed at the board's console ('slot 4'), and the board restarts while its card is leaving: at the
	// next connection the board says "RESTARTED during the drop into slot 4: ...". No card of the page: a note, no red
	// list; the run that follows books every card, and the note is gone with it.
	it('the board restarts during a single drop typed at its console: the page shows the note, the next run is clean', { timeout: T }, async () => {
		const b = make({ cards: 6, plan: byMode('rarity') });
		await b.connect();
		await b.home();
		const fed = b.host.usb('feed');
		for (let i = 0; i < 400 && b.host.state().platform.length === 0; i++) await b.step();
		expect(b.host.state().platform.length, fed.join(' / ')).toBe(1);
		await b.wait(300);
		const said = b.host.usb('slot 4');
		let at = '';
		for (let i = 0; i < 600 && !at; i++) {
			await b.step(5);
			const fw = b.host.state().fw;
			if (fw === 'LEAVE' || fw === 'OPEN') at = fw;
		}
		expect(at, said.join(' / ')).not.toBe('');
		b.host.cmd('reset wdt');
		b.restarts++;
		b.radio.lost(false);
		await b.wait(1500);
		expect(await b.reconnect()).toBe(true);
		b.run.reconnected();
		await b.wait(200);
		if (!b.run.paired) await b.run.pair(b.code);
		await b.wait(3000);
		if (process.env.REPORT) console.log(b.radio.lines.slice(-10).join('\n') + '\nLOG ' + b.run.log.slice(-14).join(' / ') + '\nUSB ' + b.host.usb('status').join(' / ').slice(0, 900) + '\nNOTE ' + b.run.restartNote + '\nSTATE ' + JSON.stringify(b.host.state()).slice(0, 400));
		expect(b.run.restartNote).toMatch(/^RESTARTED during the drop into slot 4: the board restarted/);
		expect(b.run.doubts).toEqual([]);
		// the person looks, as the note says: the card of the drop is taken out of the machine or lies in drawer 4
		const dropped = b.host.state().landed.length;
		b.host.cmd('take');
		await b.home();
		await b.run.start();
		expect(await b.go(() => b.run.state === 'finished', 300_000), b.run.message).toBe(true);
		expect(b.run.restartNote).toBe('');
		expect(b.run.doubts).toEqual([]);
		expect(b.run.entries.filter((e) => e.doneSlot !== null).length).toBe(6 - dropped);
		expect(b.host.state().landed.length).toBe(6);
	});

	it("'resume counted' after a card that fell by itself: booked where it lies", { timeout: T }, async () => {
		const b = make({ cards: 5, plan: byMode('rarity') });
		b.host.cmd('fault card 2 stick2');
		b.person = false;
		await b.connect();
		await b.home();
		await b.run.start();
		expect(await b.go(() => b.run.state === 'paused', 60_000)).toBe(true);
		expect(b.run.message).toMatch(/did not leave/);
		// It lets go a moment later and falls into the drawer it was tilted for.
		b.host.cmd('fault card 2 free');
		await b.wait(500);
		expect(b.host.state().landed.some(([id]) => id === 2)).toBe(true);
		b.person = true;
		expect(await b.go(() => b.run.state === 'finished', 120_000), b.run.message).toBe(true);
		expect(b.run.log.some((l) => l === '> resume counted')).toBe(true);
		expect(b.audit()).toEqual([]);
		expect(b.host.state().landed.length).toBe(5);
	});

	describe('faults of the machine', () => {
		const cases: { name: string; faults: string[]; expected?: RegExp[]; pause: RegExp; board?: string[] }[] = [
			{ name: 'a card does not arrive (jam before the rollers)', faults: ['fault card 3 jam -12'], pause: /feeder stopped|No card reached|did not reach|not flat|sensor 1/i },
			{ name: 'a card stops in the rollers', faults: ['fault card 3 jam 30'], pause: /feeder stopped|Sensor 1 sees a card|rollers/i },
			{ name: 'the corner sensors disagree (card lies crooked)', faults: ['fault card 3 left'], pause: /not flat|corner/i },
			{ name: 'the same with a reject slot on the board', faults: ['fault card 3 right'], pause: /./, board: ['set reject_slot 10'] },
			{ name: 'a card stops short of the end stop', faults: ['fault card 3 short 20'], pause: /not flat|did not arrive|no sensor|corner|No card reached the platform/i },
			{ name: 'a double, 25 mm apart (the feeder sees it)', faults: ['fault card 3 double'], pause: /feeder stopped|A second card came in behind this one/i },
			{ name: 'a double, nearly exactly stacked (only the phone sees it)', faults: ['fault card 3 double 2'], pause: /double|two cards/i },
			{ name: 'a card that does not leave', faults: ['fault card 3 stick2'], pause: /did not leave/ },
			{ name: 'a card that leaves only at the steeper retry', faults: ['fault card 3 stick1'], pause: /./ },
			// firmware 2026-12-27 (far_chk): a card curled along its length sticks in the slot mouth; the board stops where it stands
			{ name: 'a card sticks in the slot mouth, both corners see it far only', faults: ['fault card 3 mouth 1'], pause: /card in the slot mouth/ },
			{ name: 'a card sticks in the slot mouth, one side still on its corner', faults: ['fault card 3 mouth 2'], pause: /card in the slot mouth/ },
			{ name: 'a card shows over a corner when the closing gate meets it', faults: ['fault card 3 mouth 3'], pause: /card in the slot mouth/ },
			// firmware 2026-12-29 (fallback_ms): a card that left and falls back into the pipe is read by the corners while the
			// gate closes (far only, platform at its slot: the mouth pause, the gate stops at once) or on the way to level
			{ name: 'a card falls back into the pipe while the gate closes', faults: ['fault card 3 fallback 60'], pause: /card in the slot mouth/ },
			{ name: 'a card falls back into the pipe as the platform comes level', faults: ['fault card 5 fallback 450'], pause: /After the drop a card is read at the platform/ }
		];
		for (const c of cases) {
			it(c.name, { timeout: T }, async () => {
				const b = make({ cards: 8, plan: byMode('rarity'), board: c.board });
				for (const f of c.faults) expect(b.host.cmd(f)).toEqual([]);
				if (c.expected) b.expected = c.expected;
				const finished = await whole(b, 300_000);
				expect(b.audit()).toEqual([]);
				expect(finished, b.run.message).toBe(true);
				expect(b.host.state().landed.length).toBe(8);
				if (c.pause.source !== '.') expect(b.pauses.some((p) => c.pause.test(p)), `pauses: ${JSON.stringify(b.pauses)}`).toBe(true);
			});
		}

		it('the exit motor stalls for a moment', { timeout: T }, async () => {
			const b = make({ cards: 8, plan: byMode('rarity') });
			let done = false;
			b.onStep = (x) => {
				const st = x.host.state();
				if (!done && st.landed.length >= 3 && st.fw === 'FEED') {
					done = true;
					x.host.cmd('fault stall exit 1');
				}
				if (done && x.run.state === 'paused') x.host.cmd('fault stall exit 0');
			};
			const finished = await whole(b, 300_000);
			expect(b.pauses.length).toBeGreaterThan(0);
			expect(b.audit()).toEqual([]);
			expect(finished, b.run.message).toBe(true);
			expect(b.host.state().landed.length).toBe(8);
		});

		// Found by the storms, mended in the firmware (sort_logic.cpp, pause()): a safety stop in the half second
		// between "the card has left" and its count left the card in the drawer and in nobody's book.
		it('a safety stop just after the card left: it is counted before the PAUSED line', { timeout: T }, async () => {
			for (const fw of ['CLOSE', 'RETURN', 'LEAVE', 'OPEN']) {
				const b = make({ cards: 6, plan: byMode('rarity') });
				// (12 degree shell: with releases of 24 / 25 the model's card is gone before the open move ends, the step
				// LEAVE lasts one tick and the 20 ms look never meets it; a card that takes 400 ms to leave keeps it open)
				if (fw === 'LEAVE') for (let i = 1; i <= 6; i++) b.host.cmd(`fault card ${i} leave 400`);
				let done = false;
				b.onStep = (x) => {
					if (done || x.host.state().landed.length < 2 || x.host.state().fw !== fw) return;
					done = true;
					x.host.usb('stop'); // BOOT or a safety stop do the same
				};
				const finished = await whole(b, 300_000);
				expect(done, fw).toBe(true);
				expect(b.audit(), `stop in ${fw}`).toEqual([]);
				expect(finished, `stop in ${fw}: ${b.run.message}`).toBe(true);
				expect(b.host.state().landed.length, `stop in ${fw}`).toBe(6);
				b.end();
				bench = null;
			}
		});

		// Also found here and mended in the firmware: `pause` while a card was being fed was followed by
		// `card ready`, which the page (waiting for PAUSED) took for a run started by somebody else and answered with `stop`.
		it("'pause' while a card is on its way in: no card is announced, the page sends no stop", { timeout: T }, async () => {
			const b = make({ cards: 6, plan: byMode('rarity') });
			let asked = false;
			b.onStep = (x) => {
				if (asked || x.host.state().landed.length < 2 || x.host.state().fw !== 'FEED') return;
				asked = true;
				void x.run.pause();
			};
			const finished = await whole(b, 300_000);
			expect(asked).toBe(true);
			expect(b.run.log.filter((l) => /was not expected here|^> stop/.test(l))).toEqual([]);
			expect(b.audit()).toEqual([]);
			expect(finished, b.run.message).toBe(true);
			expect(b.host.state().landed.length).toBe(6);
		});

		for (const [why, fw] of [['brownout', 'TILT'], ['brownout', 'LEAVE'], ['wdt', 'ASK'], ['poweron', 'ASK'], ['poweron', 'TILT'], ['poweron', 'FEED'], ['panic', 'SLIDE']]) {
			it(`the board restarts (${why}) while the card is in step ${fw}`, { timeout: T }, async () => {
				const b = make({ cards: 8, plan: byMode('rarity') });
				if (fw === 'LEAVE') for (let i = 1; i <= 8; i++) b.host.cmd(`fault card ${i} leave 400`);   // (see the safety-stop test above)
				let done = false;
				b.onStep = (x) => {
					if (done) return;
					const st = x.host.state();
					if (st.landed.length >= 3 && st.fw === fw) {
						done = true;
						x.host.cmd(`reset ${why}`);
						x.restarts++;
						x.radio.lost(false);
					}
				};
				const finished = await whole(b, 400_000);
				expect(done).toBe(true);
				expect(b.audit()).toEqual([]);
				if (why === 'poweron') {
					// Firmware review 6 (2026-12-31): after a power cut in a run the drawer counts are UNSURE and the board
					// starts nothing until the owner has named them ('emptied all', or 'drawer <slot> <n>' each). The page
					// stops with plain words (and the board's line), the person confirms the page's counts, the start is
					// repeated and the run ends as after any other restart; nothing is sent before the person's word.
					expect(b.unsureSeen.length).toBeGreaterThanOrEqual(1);
					expect(b.unsureSeen[0]).toMatch(/lost power in the middle of a run.*I emptied all pockets.*DRAWER COUNTS UNSURE since the power cut \(drawer 1 2 3 4 5 6 7 8 9 10\)/);
					expect(b.run.countsUnsure).toBe(false);
					const usb = b.host.usb('drawers');
					expect(usb.slice(usb.findLastIndex((l) => l.startsWith('drawers:'))).join(' / ')).not.toMatch(/UNSURE/);
				}
				expect(finished, b.run.message).toBe(true);
				expect(b.host.state().landed.length).toBe(8);
			});
		}

		for (const cut of [1, 2]) {
			it(`Bluetooth drops in the middle of a line (after packet ${cut})`, { timeout: T }, async () => {
				const b = make({ cards: 8, plan: byMode('rarity') });
				let done = false;
				const send = b.link.send.bind(b.link);
				b.link.send = (line: string) => {
					// `to 10 4` is one packet; a pause is short too. Cut inside a longer line: resume counted / sort ask.
					if (!done && /^to /.test(line) && b.host.state().landed.length >= 3) {
						done = true;
						// Make the line longer than one packet, as a slot with a long card number would be.
						b.radio.cutAfter = cut;
						return send(`${line}                    `.slice(0, 19 + cut));
					}
					return send(line);
				};
				const finished = await whole(b, 300_000);
				expect(done).toBe(true);
				expect(b.audit()).toEqual([]);
				expect(finished, b.run.message).toBe(true);
				expect(b.host.state().landed.length).toBe(8);
			});
		}

		it('Bluetooth drops at random moments of a 60-card run', { timeout: 300_000 }, async () => {
			const b = make({ cards: 60, plan: byMode('domain'), unlisted: 0.05, seed: 7 });
			const rnd = rng(4711);
			b.onStep = (x) => {
				if (x.run.state !== 'paused' && !x.run.linkLost && x.radio.device.gatt.connected && rnd() < 0.0015) x.radio.lost();
			};
			const finished = await whole(b, 900_000);
			expect(b.pauses.length).toBeGreaterThan(5);
			expect(b.audit()).toEqual([]);
			expect(finished, b.run.message).toBe(true);
			expect(b.host.state().landed.length).toBe(60);
		});

		it('every fault at once, at random, 120 cards', { timeout: 600_000 }, async () => {
			const b = make({ cards: 120, plan: byMode('rarity'), unlisted: 0.05, seed: 5, board: ['set reject_slot 10'] });
			const rnd = rng(31337);
			const kinds = ['left', 'right', 'short 20', 'double', 'stick1', 'stick2', 'jam -12', 'jam 30', 'hang 300', 'back 200'];
			for (let id = 2; id <= 120; id++) if (rnd() < 0.12) b.host.cmd(`fault card ${id} ${kinds[Math.floor(rnd() * kinds.length)]}`);
			b.onStep = (x) => {
				if (x.run.state !== 'paused' && !x.run.linkLost && x.radio.device.gatt.connected && rnd() < 0.0004) x.radio.lost();
			};
			const finished = await whole(b, 2_000_000);
			if (process.env.REPORT) console.log('pauses', b.pauses.length, [...new Set(b.pauses.map((p) => p.replace(/\d+/g, 'N').slice(0, 90)))]);
			expect(b.audit()).toEqual([]);
			expect(finished, b.run.message).toBe(true);
			expect(b.host.state().landed.length).toBe(120);
		});
	});

	/** Many short runs in which everything goes wrong at random moments. */
	async function storm(seed: number, o: { resets: boolean; drops: boolean; loseLines?: RegExp }) {
		const rnd = rng(seed * 2654435 + 99);
		const n = 30;
		const b = make({ cards: n, plan: byMode(seed % 2 ? 'rarity' : 'domain'), unlisted: 0.06, seed, board: [...(seed % 3 === 0 ? ['set reject_slot 10'] : []), ...(seed % 3 !== 1 ? ['set cap_a 9', 'set cap_b 7'] : [])], run: seed % 4 === 0 ? { onFault: 'reject' } : {} });
		const kinds = ['left', 'right', 'short 20', 'double', 'double 2', 'stick1', 'stick2', 'jam -12', 'jam 30', 'hang 300', 'hang 2500', 'back 200', 'leave 400'];
		for (let id = 2; id <= n; id++) if (rnd() < 0.2) b.host.cmd(`fault card ${id} ${kinds[Math.floor(rnd() * kinds.length)]}`);
		b.expected = [/gate CLOSED ON card/, /fed onto a card already on the platform/];
		b.takes = 0.8;
		const events: string[] = [];
		const send = b.link.send.bind(b.link);
		b.link.send = (line: string) => {
			if (o.drops && rnd() < 0.02 && b.radio.device.gatt.connected) {
				events.push(`${b.t} cut in '${line}'`);
				b.radio.cutAfter = 1;
			}
			return send(line);
		};
		if (o.loseLines) b.radio.dropLine = (l) => o.loseLines!.test(l) && rnd() < 0.15;
		let stalled = false;
		b.onStep = (x) => {
			const r = rnd();
			if (x.run.state === 'paused' || x.run.state === 'finished') {
				if (stalled) x.host.cmd('fault stall exit 0');
				stalled = false;
				return;
			}
			if (o.drops && r < 0.0012 && x.radio.device.gatt.connected) {
				events.push(`${x.t} link lost`);
				x.radio.lost();
			} else if (o.resets && r < 0.0018) {
				const why = ['poweron', 'brownout', 'wdt', 'panic', 'sw'][Math.floor(rnd() * 5)];
				events.push(`${x.t} reset ${why} in ${x.host.state().fw}`);
				x.host.cmd(`reset ${why}`);
				x.restarts++;
				x.radio.lost(false);
			} else if (r < 0.0024 && !x.run.pausing) {
				events.push(`${x.t} pause`);
				void x.run.pause();
			} else if (r < 0.0027) {
				stalled = true;
				x.host.cmd('fault stall exit 1');
			}
		};
		b.onPause = (x) => {
			// At every pause the book must be right already: the person may pull the drawers now.
			const st = x.host.state();
			events.push(`${x.t} at pause "${x.run.message.slice(0, 70)}": platform ${st.plat.toFixed(1)}, gate ${st.gate.toFixed(1)}, on it ${JSON.stringify(st.platform)}, in the rollers ${JSON.stringify(st.path)}, landed ${st.landed.length}, last ${JSON.stringify(st.landed.at(-1))}`);
			const v = x.audit(10, true);
			if (v.length && process.env.CROSS_LOG) writeFileSync(process.env.CROSS_LOG, [...x.run.log, '', ...events, '', ...v, x.host.cmd('state')[0], '', ...x.host.cmd('usblog')].join('\n'));
			if (v.length) throw new Error(`seed ${seed} at a pause (${x.run.message}):\n${v.join('\n')}\nevents:\n${events.slice(-8).join('\n')}\n${x.run.log.slice(-25).join('\n')}`);
		};
		await b.connect();
		await b.home();
		await b.run.start();
		const all = () => b.host.state().landed.length === n && !b.run.linkLost && (b.run.state === 'finished' || (b.run.state === 'paused' && /^Nothing is paused/.test(b.run.message)) || (b.run.state === 'idle' && (b.droppedRun || /holds no run any more/.test(b.run.message))));
		const ok = await b.go(all, 1_500_000);
		b.onStep = null;
		if (b.run.state !== 'finished') {
			await lateCount(b);
		}
		const v = b.audit();
		if ((v.length || !ok) && process.env.CROSS_LOG) writeFileSync(process.env.CROSS_LOG, [...b.run.log, '', ...events, '', ...v, b.host.cmd('state')[0], '', ...b.host.cmd('usblog')].join('\n'));
		if (v.length || !ok) throw new Error(`seed ${seed}${ok ? '' : ' (not all cards sorted: ' + b.run.state + ' ' + b.run.message + ')'}:\n${v.join('\n')}\nevents:\n${events.slice(-10).join('\n')}\n${b.run.log.slice(-30).join('\n')}\n${b.host.cmd('state')[0]}`);
		const pauses = b.pauses.length;
		knownSeen.push(...b.known.map((k) => `seed ${seed}: ${k}`));
		b.end();
		bench = null;
		return pauses;
	}
	// KNOWN, app side (for the page's designer; nothing in the firmware can prevent it). `it.fails`: this test
	// passes as long as the defect is there and fails once session.ts is mended; then make it a plain `it`.
	// The page keeps an entry "sent to drawer d, not confirmed" for a card whose `to` never reached the board
	// (the link dropped while it was sent; the board announced the card again under a new number). When the
	// board's count is later one ahead for another reason (here: the board rejected a crooked card into its own
	// reject slot while the link was down), squareCount/squareSlots book that OLD entry as "done in drawer d".
	// The board's line `count: <k> done, last card <n> slot <s>, ...` names the card; the page does not use n and s.
	it('an old unanswered entry is NOT booked from the count (was: KNOWN app-side defect)', { timeout: T }, async () => {
		const b = make({ cards: 8, plan: byMode('rarity'), board: ['set reject_slot 10'] });
		b.host.cmd('fault card 5 left');
		const send = b.link.send.bind(b.link);
		let cut = false;
		b.link.send = (line: string) => {
			// the answer for physical card 3 goes out and the link drops with it
			if (!cut && /^to /.test(line) && b.host.state().platform[0] === 3) {
				cut = true;
				b.radio.cutAfter = 1;
			}
			return send(line);
		};
		let dropped = false;
		b.onStep = (x) => {
			// while the crooked card 5 is on its way the phone is out of reach
			if (!dropped && x.host.state().path.includes(5) && x.radio.device.gatt.connected) {
				dropped = true;
				x.radio.lost();
				x.person = false; // ... and stays there until the machine stands
			}
			if (dropped && !x.person && x.host.state().fw === 'PAUSED') x.person = true;
		};
		const finished = await whole(b, 300_000);
		expect(cut && dropped).toBe(true);
		expect(finished, b.run.message).toBe(true);
		expect(b.audit(10, false, true)).toEqual([]);
	});

	const knownSeen: string[] = [];
	afterAll(() => {
		if (lateCounts) console.log(`runs whose last card fell while the link was down (the page needed a 'count' sent by the test): ${lateCounts}`);
		if (knownSeen.length) console.log(`KNOWN app-side wrong bookings set aside in the storms (${knownSeen.length}):\n${knownSeen.join('\n')}`);
	});
	const SEEDS = Number(process.env.CROSS_SEEDS ?? 12);
	const FIRST = Number(process.env.CROSS_FIRST_SEED ?? 1);

	it('storm: card faults, pauses, stalls and Bluetooth drops at random, many seeds', { timeout: T * 8 }, async () => {
		let pauses = 0;
		for (let seed = FIRST; seed < FIRST + SEEDS; seed++) pauses += await storm(seed, { resets: false, drops: true });
		expect(pauses).toBeGreaterThan(SEEDS * 3);
	});

	it('storm with board restarts of every kind at random moments', { timeout: T * 8 }, async () => {
		let pauses = 0;
		for (let seed = FIRST; seed < FIRST + SEEDS; seed++) pauses += await storm(seed, { resets: true, drops: true });
		expect(pauses).toBeGreaterThan(SEEDS * 3);
	});

	describe('pairing', () => {
		it('the right code pairs; lines come in pieces of at most 20 bytes', { timeout: 60_000 }, async () => {
			const b = make({ cards: 1, plan: byMode('rarity') });
			await b.connect(false);
			expect(b.run.paired).toBe(false);
			// Before pairing nothing but `pair` and `stop` does anything.
			await b.link.send('status');
			await b.wait(100);
			expect(b.run.locked).toBe(true);
			expect(b.run.refusedCode).toBe(false);
			await b.run.pair(b.code);
			await b.wait(100);
			expect(b.run.paired).toBe(true);
			expect(b.run.locked).toBe(false);
			expect(b.radio.wrote.every((p) => p.length <= 20)).toBe(true);
		});

		it('wrong codes: asked again twice, then locked out and disconnected; the lock outlives a reconnect', { timeout: 60_000 }, async () => {
			const b = make({ cards: 1, plan: byMode('rarity') });
			const wrong = String((Number(b.code) + 1) % 1_000_000).padStart(6, '0');
			await b.connect(false);
			for (let i = 0; i < 2; i++) {
				await b.run.pair(wrong);
				await b.wait(100);
				expect(b.run.paired).toBe(false);
				expect(b.run.refusedCode, `wrong code ${i + 1}`).toBe(true);
				expect(b.run.message).toMatch(/^pair: wrong code/);
			}
			await b.run.pair(wrong);
			await b.wait(600);
			// (The page's message is the lost connection by now; the LOCKED line came before it.)
			expect(b.radio.lines.at(-1)).toMatch(/^LOCKED/);
			expect(b.run.locked).toBe(true);
			expect(b.run.linkLost, 'the board ends the connection after the third wrong code').toBe(true);
			// At once again, with the right code: still locked.
			await b.link.reconnect();
			b.run.reconnected();
			await b.wait(50);
			await b.run.pair(b.code);
			await b.wait(600);
			expect(b.run.paired).toBe(false);
			expect(b.radio.lines.at(-1)).toMatch(/^LOCKED/);
			// After the 30 s the right code is taken.
			await b.wait(31_000);
			if (b.run.linkLost) {
				await b.link.reconnect();
				b.run.reconnected();
				await b.wait(50);
			}
			await b.run.pair(b.code);
			await b.wait(200);
			expect(b.run.paired).toBe(true);
			// And two wrong codes per connection, over many connections, lock as well.
			expect(b.host.state().kicks).toBeGreaterThanOrEqual(1);
		});

		it('a phone that does not pair is disconnected after 30 s and the page says so', { timeout: 60_000 }, async () => {
			const b = make({ cards: 1, plan: byMode('rarity') });
			await b.connect(false);
			await b.wait(31_500);
			expect(b.run.linkLost).toBe(true);
			expect(b.radio.lines.some((l) => /^LOCKED: not paired in time/.test(l))).toBe(true);
		});
	});

	describe('the wording check (hello / proto), fail closed', () => {
		const said = (b: { radio: Radio }) => b.radio.wrote.map((d) => new TextDecoder().decode(d)).join('').split('\n');

		it('the page says hello on every connection, the board answers, the run goes; ask_to_ms is read from status', { timeout: T }, async () => {
			const b = make({ cards: 4, plan: byMode('rarity'), board: ['set ask_to_ms 12000'] });
			await b.connect();
			await b.wait(300);
			const sent = said(b);
			expect(sent.filter((l) => /^hello /.test(l))).toEqual([`hello ${PROTO}`]);
			expect(sent.findIndex((l) => /^hello /.test(l))).toBeGreaterThan(sent.findIndex((l) => /^pair /.test(l)));
			expect(b.radio.lines).toContain(`proto ${PROTO}`);
			expect(b.run.boardProto).toBe(PROTO);
			await b.home();
			await b.link.send('status');
			await b.wait(600);
			const at = b.radio.lines.findIndex((l) => l.startsWith('sorter:'));
			expect(b.radio.lines.slice(0, at)).toContain(`proto ${PROTO}`);
			expect(b.radio.lines).toContain('ask_to_ms 12000');
			expect(b.run.askToMs).toBe(12000);
			await b.run.start();
			expect(await b.go(() => b.run.state === 'finished', 120_000)).toBe(true);
			expect(b.audit()).toEqual([]);
			expect(b.host.state().landed.length).toBe(4);
			// a new connection: the hello of the old one does not count, the page says it again by itself
			b.radio.lost();
			await b.wait(300);
			expect(await b.reconnect()).toBe(true);
			b.run.reconnected();
			await b.wait(60);
			expect(b.run.boardProto).toBe(null);
			await b.run.pair(b.code);
			await b.wait(400);
			expect(said(b).filter((l) => /^hello /.test(l)).length).toBe(2);
			expect(b.run.boardProto).toBe(PROTO);
		});

		it('a page that says no hello (older page) starts nothing on the board, and a wrong number neither', { timeout: T }, async () => {
			const b = make({ cards: 3, plan: byMode('rarity'), run: { needProto: false } });
			await b.connect();
			await b.home();
			expect(said(b).some((l) => /^hello/.test(l))).toBe(false);
			await b.run.start();
			await b.wait(3000);
			expect(b.radio.lines.some((l) => /^Not started: the phone page sent no 'hello <version>' on this connection, this firmware speaks version \d+: load the page anew or update the firmware$/.test(l))).toBe(true);
			expect(b.host.state().landed.length).toBe(0);
			expect(b.radio.lines.some((l) => /^card ready/.test(l))).toBe(false);
			expect(b.run.state).toBe('idle');
			expect(b.run.message).toMatch(/Nothing moved/);
			await b.link.send(`hello ${PROTO + 1}`);
			await b.wait(300);
			await b.link.send('sort ask 3');
			await b.wait(1500);
			expect(b.radio.lines).toContain(`Not started: the phone page speaks version ${PROTO + 1}, this firmware ${PROTO}: load the page anew or update the firmware`);
			expect(b.host.state().landed.length).toBe(0);
			expect(b.radio.lines.some((l) => /^card ready/.test(l))).toBe(false);
		});
	});

	it('every line the board sends in these runs has a meaning for the page, and none is longer than the board promises', { timeout: 300_000 }, async () => {
		const b = make({ cards: 40, plan: byMode('rarity'), unlisted: 0.1, seed: 9, board: ['set reject_slot 10'] });
		const rnd = rng(77);
		const kinds = ['left', 'short 20', 'double', 'stick1', 'stick2', 'jam -12', 'jam 30'];
		for (let id = 2; id <= 40; id++) if (rnd() < 0.3) b.host.cmd(`fault card ${id} ${kinds[Math.floor(rnd() * kinds.length)]}`);
		await whole(b, 900_000);
		const other = new Map<string, number>();
		let longest = '';
		for (const l of b.radio.lines) {
			if (l.length > longest.length) longest = l;
			if (parseLine(l).kind === 'other') {
				const k = l.replace(/\d+/g, 'N');
				other.set(k, (other.get(k) ?? 0) + 1);
			}
		}
		if (process.env.REPORT) console.log('lines without a meaning for the page:\n' + [...other].map(([k, n]) => `${n} x ${k}`).join('\n') + `\nlongest line: ${longest.length} characters`);
		// A line that is neither parsed nor on the list of lines the page knowingly only shows (link/plain.ts) fails here.
		const unknown = [...new Set(b.radio.lines.filter((l) => parseLine(l).kind === 'other' && !plainLine(l.replace(/^>\s?/, ''))).map((l) => l.replace(/\d+/g, 'N')))];
		expect(unknown, 'board lines the page neither reads nor lists as plain').toEqual([]);
		expect(other.size).toBeGreaterThan(5);
		// The board cuts its lines to 250 characters; the page keeps up to 2000.
		expect(longest.length).toBeLessThanOrEqual(250);
		expect(b.audit()).toEqual([]);
	});
});
