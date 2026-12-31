// The line to the machine.
//
// The board talks in lines of text (firmware/README.md, "For the phone"): with `sort ask` it
// prints `card ready <n>` when a card lies flat on the platform, waits for `to <slot>`, and then
// prints `card done <n> slot <s> | <ms> ms` or a line that starts with `PAUSED`.
//
// Everything above this file only sees `MachineLink`: lines out, lines in. How the lines travel
// is a back-end's business:
//   mock.ts    a pretend machine inside the page (works today, needs nothing)
//   ble.ts     Bluetooth, "Nordic UART" style (written to firmware/README.md "Bluetooth"; never
//              run against a board)
//   serial.ts  USB cable through Web Serial (written, never run against a board)
// A relay for iPhones (wss:// to a small server that holds the serial port) would be one more
// class with the same five members; nothing else would change.

export interface MachineLink {
	/** For the page: "Pretend machine", "Bluetooth", ... */
	readonly name: string;
	/** Connects. In a browser this must be called from a tap (the browser asks which device). */
	open(): Promise<void>;
	close(): Promise<void>;
	/** Connects again to the same device after the line dropped, without asking which one. */
	reconnect(): Promise<void>;
	/** Sends one line; the line end is added here. */
	send(line: string): Promise<void>;
	/** Called for every complete line from the machine, without its line end. */
	onLine: ((line: string) => void) | null;
	/** Called when the line drops without `close()` having been called. */
	onClose: ((why: string) => void) | null;
}

/** Collects pieces of text as they arrive and hands out whole lines. */
export class LineBuffer {
	private rest = '';
	private decoder = new TextDecoder();

	push(piece: string | Uint8Array | DataView): string[] {
		this.rest += typeof piece === 'string' ? piece : this.decoder.decode(piece, { stream: true });
		const lines = this.rest.split(/\r?\n/);
		this.rest = lines.pop() ?? '';
		// Never keep more than a line's worth of rubbish.
		if (this.rest.length > 2000) this.rest = '';
		return lines.map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '');
	}
}

export type MachineEvent =
	| { kind: 'ready'; card: number }
	/** `count`: how many cards of this run the board has counted, this one included (null: an older board). */
	| { kind: 'done'; card: number; slot: number; ms: number | null; byBoard: boolean; count: number | null; run: number | null }
	| { kind: 'paused'; text: string; card: number | null; count: number | null; run: number | null }
	/** "Sorting ...": the board has begun the run; `run` is its number, if the board gives one. */
	| { kind: 'started'; text: string; run: number | null }
	/**
	 * `DRAWER FULL <slot>: <n> cards, full at <f>.` The board counts the cards per drawer since
	 * `emptied` and takes none above its limit. `card`: the card that still waits (after a `to`); null: the
	 * board's own target (its reject slot), a PAUSED line follows.
	 */
	| { kind: 'drawerFull'; text: string; slot: number; count: number; fullAt: number; card: number | null }
	/** `drawers: n1 ... n10 | full at f1 ... f10` (from `drawers` and `status`), index 1..10; full at 0 = no limit. */
	| { kind: 'drawers'; fill: number[]; fullAt: number[] }
	/** `drawer <slot>: <n> cards now.` / `drawer all: <n> cards each now.` (answer to `emptied` and `drawer`); slot 0 = all. */
	| { kind: 'drawerSet'; slot: number; count: number }
	/**
	 * `RESTARTED at card <n> slot <s> (leaving|tilted): ...`: the board's program restarted while this
	 * card was in work. Not counted by the board: the card is to be looked for by hand. Repeated in
	 * front of every `count:` and `status` answer until the next run starts.
	 */
	| { kind: 'restarted'; text: string; card: number; slot: number; leaving: boolean; run: number | null }
	/** Rule R2: the card left at an unusual time; the named drawers should be looked at. */
	| { kind: 'check'; text: string; card: number | null; drawer: number }
	| { kind: 'finished'; text: string; count: number | null }
	/** `still`: the board's word that the card which waited for its drawer still lies flat on the platform and is asked for again. */
	| { kind: 'resuming'; card: number; still: boolean }
	/** `card long <n> | ...`: the card measured long at the feeder (two as one?). Comes before its `card ready`. */
	| { kind: 'long'; card: number; text: string }
	/** The board's answer to `pair` over the cable: nothing needs pairing there. */
	| { kind: 'unpaired'; text: string }
	/** The board did not take a `to`. */
	| { kind: 'refused'; text: string; card: number | null }
	/** The board did not take a `resume`: nothing moved, the run is still paused. */
	| { kind: 'resumeRefused'; text: string }
	/** The servos are not homed since power-on: empty platform, then `home`. */
	| { kind: 'home'; text: string }
	/** After power-on nobody knows where the servos stand: the owner levels them BY HAND, then `home level`. */
	| { kind: 'level'; text: string }
	/** Pairing guard. */
	| { kind: 'locked'; text: string }
	| { kind: 'paired' }
	/** The board took a count back (asked-for line `card undone <n> slot <s>`). */
	| { kind: 'undone'; card: number; slot: number; count: number | null; run: number | null }
	/** From `status`: the sorter's state and its counts for this run (null: no run). */
	| { kind: 'status'; state: string; card: number | null; counted: number | null; run: number | null }
	/** Asked-for line `count: <k> done, last card <n> slot <s>, slots <c1> ... <c10>`: this run's counts. */
	| { kind: 'count'; counted: number; card: number; slot: number; perSlot: number[]; run: number | null }
	/** From `status`: cards per slot since power-on, index 1..10. */
	| { kind: 'slots'; perSlot: number[] }
	/** `pause` was taken: the PAUSED line follows when the card in work is done. */
	| { kind: 'pausing'; text: string }
	/** The board threw away lines because the phone took them too slowly. */
	| { kind: 'lost'; lines: number; text: string }
	/** `proto <n>`: which wording of the lines the board speaks (see PROTO). */
	| { kind: 'proto'; version: number; text: string }
	/** `ask_to_ms <n>` in a `status` answer: how long the board waits for `to` before it pauses. */
	| { kind: 'askTo'; ms: number; text: string }
	| { kind: 'other'; text: string };

/**
 * The wording of the lines this page understands. Right after every connection (after `paired`)
 * the page sends `hello <PROTO>`; the board answers `proto <its number>` (and says the same line
 * in front of `sorter:` in every `status`). The check FAILS CLOSED: other number, or no answer,
 * and the page starts nothing, resumes nothing and takes no run over; the board on its side
 * refuses `sort` and `to` until a matching hello came on this connection. The
 * number goes up by one, on both sides together, whenever a line the page reads changes its
 * wording or its meaning.
 * 1 = the wording after the firmware's third review (2026-12-24).
 */
export const PROTO = 1;

/** Plain words when page and board speak different wordings; '' when they agree or the board did not say. */
/** The board gave no answer to `hello`: firmware from before the check. */
export const PROTO_SILENT = `The machine did not answer the page's question which wording of the lines it speaks ("hello ${PROTO}"). Its firmware is older than this page, so the page could misread the machine. No run is started and none is resumed from this page. Update the machine's firmware (or press "Connect again" if the connection was just made and is bad).`;

export function protoMismatch(board: number | null): string {
	if (board === null || board === PROTO) return '';
	return board > PROTO
		? `This page is older than the machine's firmware (the page speaks wording ${PROTO}, the machine ${board}), so it could misread the machine. No run is started. Load the page anew while the phone has internet: close it completely, open it again, and if this message stays, once more (the phone keeps an old copy for use without internet).`
		: `The machine's firmware is older than this page (the machine speaks wording ${board}, the page ${PROTO}), so the page could misread the machine. No run is started. Update the machine's firmware.`;
}

/** The run's number in a `count:` or `sorter:` line (field `run <id>`, asked of the firmware), if it is there. */
function runId(text: string): number | null {
	const m = text.match(/\brun (\d+)\b/);
	return m ? Number(m[1]) : null;
}

/** What a line from the board means. A console prompt in front of it ("> ") is ignored. */
export function parseLine(line: string): MachineEvent {
	const whole = line.replace(/^[>\s]+/, '').trimEnd();
	// The run's number at the end of a line ("... | run 4711") is taken off and handed on by itself.
	const tail = whole.match(/\s*\|\s*run (\d+)$/);
	const run = tail ? Number(tail[1]) : null;
	const text = tail ? whole.slice(0, tail.index) : whole;
	let m = text.match(/^card ready (\d+)$/);
	if (m) return { kind: 'ready', card: Number(m[1]) };
	m = text.match(/^card done (\d+) slot (\d+)( \(rejected\))?(?:\s*\|\s*(\d+) ms)?(?:\s*\|\s*(\d+) (?:of \d+|so far))?/);
	if (m) return { kind: 'done', card: Number(m[1]), slot: Number(m[2]), ms: m[4] ? Number(m[4]) : null, byBoard: Boolean(m[3]), count: m[5] ? Number(m[5]) : null, run };
	m = text.match(/^card undone (\d+) slot (\d+)(?:\s*\|\s*(\d+) (?:of \d+|so far))?/);
	if (m) return { kind: 'undone', card: Number(m[1]), slot: Number(m[2]), count: m[3] ? Number(m[3]) : null, run };
	m = text.match(/^sorter: ([^,]+)(?:, run \d+)?(?:, card number (\d+),.*?(\d+) sorted, (\d+) rejected)?/);
	if (m) return { kind: 'status', state: m[1].trim().toLowerCase().replace(/ run \d+$/, ''), card: m[2] ? Number(m[2]) : null, counted: m[3] ? Number(m[3]) + Number(m[4]) : null, run: run ?? runId(text) };
	m = text.match(/^count: (?:run \d+, )?(\d+) done, last card (\d+) slot (\d+), slots ((?:\d+ ){9}\d+)/);
	if (m) return { kind: 'count', counted: Number(m[1]), card: Number(m[2]), slot: Number(m[3]), perSlot: [0, ...m[4].split(' ').map(Number)], run: run ?? runId(text) };
	m = text.match(/^cards per slot since power-on: ((?:\d+ ){4}\d+) \| ((?:\d+ ){4}\d+)/);
	if (m) return { kind: 'slots', perSlot: [0, ...`${m[1]} ${m[2]}`.split(' ').map(Number)] };
	if (text.startsWith('PAUSED')) {
		m = text.match(/^PAUSED at card (\d+)(?: \((\d+) sorted, (\d+) rejected so far\))?/);
		return { kind: 'paused', text, card: m ? Number(m[1]) : null, count: m?.[2] ? Number(m[2]) + Number(m[3]) : null, run };
	}
	m = text.match(/^RESTARTED at card (\d+) slot (\d+) \((leaving|tilted)\)/);
	if (m) return { kind: 'restarted', text, card: Number(m[1]), slot: Number(m[2]), leaving: m[3] === 'leaving', run };
	// `slot <s>` typed at the board's console (this page never sends it): the drawer's count, nothing of a run.
	m = text.match(/^Drop into slot (\d+) done: drawer \d+ holds (\d+) cards? now/);
	if (m) return { kind: 'drawerSet', slot: Number(m[1]), count: Number(m[2]) };
	if (/^DRAWER FULL \d+: .*Not dropped/.test(text)) return { kind: 'other', text };
	m = text.match(/^DRAWER FULL (\d+): (\d+) cards?, full at (\d+)\.(?: Card (\d+) still waits)?/);
	if (m) return { kind: 'drawerFull', text, slot: Number(m[1]), count: Number(m[2]), fullAt: Number(m[3]), card: m[4] ? Number(m[4]) : null };
	m = text.match(/^drawers: ((?:\d+ ){9}\d+) \| full at ((?:\d+ ){9}\d+)/);
	if (m) return { kind: 'drawers', fill: [0, ...m[1].split(' ').map(Number)], fullAt: [0, ...m[2].split(' ').map(Number)] };
	m = text.match(/^drawer (\d+|all): (\d+) cards? (?:each )?now/);
	if (m) return { kind: 'drawerSet', slot: m[1] === 'all' ? 0 : Number(m[1]), count: Number(m[2]) };
	if (/^Sorting (\d+ cards?|until stopped)/.test(text)) return { kind: 'started', text, run };
	m = text.match(/^CHECK drawer (\d+)/);
	if (m) {
		const card = text.match(/card (\d+) left/);
		return { kind: 'check', text, card: card ? Number(card[1]) : null, drawer: Number(m[1]) };
	}
	if (text.startsWith('Run finished')) {
		m = text.match(/(\d+) sorted, (\d+) rejected/);
		return { kind: 'finished', text, count: m ? Number(m[1]) + Number(m[2]) : null };
	}
	m = text.match(/^Resuming at card (\d+)(, which still lies on the platform)?/);
	if (m) return { kind: 'resuming', card: Number(m[1]), still: Boolean(m[2]) };
	m = text.match(/^card long (\d+)\b/);
	if (m) return { kind: 'long', card: Number(m[1]), text };
	if (/^'pair <code>' is for the phone/.test(text)) return { kind: 'unpaired', text };
	if (/^(No card is waiting for a slot|The card no longer lies flat|Slots are numbered|to: )/.test(text)) {
		const c = text.match(/^to: card (\d+) is not/);
		return { kind: 'refused', text, card: c ? Number(c[1]) : null };
	}
	if (/^(pair refused|not paired|pair: wrong|LOCKED)/.test(text)) return { kind: 'locked', text };
	if (text.startsWith('pause:')) return { kind: 'pausing', text };
	if (text.startsWith('Nothing to pause')) return { kind: 'resumeRefused', text };
	if (text.startsWith('home needed:') || /^Not started \(hub 1\): the servos are not homed/.test(text) || text.startsWith("Type 'home' first")) return { kind: 'home', text };
	if (text.startsWith('home: nobody knows')) return { kind: 'level', text };
	// Refusals of a start, a resume, a pause, a drop or a home: nothing moved.
	if (/^(Not started|Sensor 1 sees a card|A card is caught under the gate|A card lies on the platform\. Take it off first|A card is still on the tilted platform|A card is still seen at the tilted platform|A card is still read at the tilted platform|A second card came in\. Is EVERY card out|Not dropped:|A card is still read at the platform|Card \d+ left just before the stop and is still watched|Slot \d+:|Cannot sort:|'resume counted' is only|Nothing is paused|The servos are still moving|Not while a motor is running|Sorting is running|Already paused|A sort is paused|A run is paused:|No sort is paused|Use: resume|'home' is)/.test(text)) return { kind: 'resumeRefused', text };
	m = text.match(/^\(Bluetooth: (\d+) lines? lost/);
	if (m) return { kind: 'lost', lines: Number(m[1]), text };
	m = text.match(/^ask_to_ms (\d+)\b/);
	if (m) return { kind: 'askTo', ms: Number(m[1]), text };
	m = text.match(/^proto (\d+)\b/);
	if (m) return { kind: 'proto', version: Number(m[1]), text };
	if (/^paired\b/.test(text)) return { kind: 'paired' };
	return { kind: 'other', text };
}

/** The commands this page sends. */
export const command = {
	/** First line on every connection (after `paired`): the wording this page reads. The board answers `proto <its own>`. */
	hello: () => `hello ${PROTO}`,
	/** The board's own limit of one drawer (firmware review 5, `cap1` .. `cap10`): full AT that many cards; 0 = the board's general limit. Not while cards are sorted. */
	cap: (slot: number, cards: number) => `set cap${slot} ${Math.max(0, Math.min(250, Math.round(cards)))}`,
	/** Keeps the board's settings over a power-off. */
	save: () => 'save',
	/** Feed; every card waits for `to`. count 0 = until stopped. */
	start: (count = 0) => (count > 0 ? `sort ask ${count}` : 'sort ask'),
	/** The second number is the card's number from its `card ready` line; the board refuses any other. */
	to: (slot: number, card: number) => `to ${slot} ${card}`,
	pair: (code: string) => `pair ${code}`,
	/** Before a drawer is taken out: the board finishes the card in work, then pauses. */
	pause: () => 'pause',
	resume: () => 'resume',
	/** After "the card did not leave": it fell into its slot after all, count it and go on. */
	resumeCounted: () => 'resume counted',
	/** Forgets a paused run. */
	drop: () => 'drop',
	/** Once after power-on, platform empty: both servos jump to level. */
	home: () => 'home',
	/** Only after the owner said that platform and gate stand level and the platform is empty. */
	homeLevel: () => 'home level',
	stop: () => 'stop',
	status: () => 'status',
	/** This run's figures and the newest card that counts; answered when idle too. */
	count: () => 'count',
	/** The owner has emptied a drawer (or all): the board's count for it starts at 0 again. Moves nothing. */
	emptied: (slot: number | 'all') => `emptied ${slot}`,
	/** So many cards lie in the drawer now (after a power-off the board has forgotten). Moves nothing. */
	drawer: (slot: number, cards: number) => `drawer ${slot} ${Math.max(0, Math.min(250, Math.round(cards)))}`,
	drawers: () => 'drawers'
};
