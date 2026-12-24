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
	| { kind: 'done'; card: number; slot: number; ms: number | null; byBoard: boolean; count: number | null }
	| { kind: 'paused'; text: string; card: number | null; count: number | null }
	/** Rule R2: the card left at an unusual time; the named drawers should be looked at. */
	| { kind: 'check'; text: string; card: number | null; drawer: number }
	| { kind: 'finished'; text: string }
	| { kind: 'resuming'; card: number }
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
	| { kind: 'undone'; card: number; slot: number; count: number | null }
	/** From `status`: the sorter's state and its counts for this run (null: no run). */
	| { kind: 'status'; state: string; card: number | null; counted: number | null }
	/** Asked-for line `count: <k> done, last card <n> slot <s>, slots <c1> ... <c10>`: this run's counts. */
	| { kind: 'count'; counted: number; perSlot: number[] }
	/** From `status`: cards per slot since power-on, index 1..10. */
	| { kind: 'slots'; perSlot: number[] }
	/** `pause` was taken: the PAUSED line follows when the card in work is done. */
	| { kind: 'pausing'; text: string }
	/** The board threw away lines because the phone took them too slowly. */
	| { kind: 'lost'; lines: number; text: string }
	| { kind: 'other'; text: string };

/** What a line from the board means. A console prompt in front of it ("> ") is ignored. */
export function parseLine(line: string): MachineEvent {
	const text = line.replace(/^[>\s]+/, '').trimEnd();
	let m = text.match(/^card ready (\d+)$/);
	if (m) return { kind: 'ready', card: Number(m[1]) };
	m = text.match(/^card done (\d+) slot (\d+)( \(rejected\))?(?:\s*\|\s*(\d+) ms)?(?:\s*\|\s*(\d+) (?:of \d+|so far))?/);
	if (m) return { kind: 'done', card: Number(m[1]), slot: Number(m[2]), ms: m[4] ? Number(m[4]) : null, byBoard: Boolean(m[3]), count: m[5] ? Number(m[5]) : null };
	m = text.match(/^card undone (\d+) slot (\d+)(?:\s*\|\s*(\d+) (?:of \d+|so far))?/);
	if (m) return { kind: 'undone', card: Number(m[1]), slot: Number(m[2]), count: m[3] ? Number(m[3]) : null };
	m = text.match(/^sorter: ([^,]+)(?:, card number (\d+),.*?(\d+) sorted, (\d+) rejected)?/);
	if (m) return { kind: 'status', state: m[1].trim().toLowerCase(), card: m[2] ? Number(m[2]) : null, counted: m[3] ? Number(m[3]) + Number(m[4]) : null };
	m = text.match(/^count: (\d+) done, last card \d+ slot \d+, slots ((?:\d+ ){9}\d+)/);
	if (m) return { kind: 'count', counted: Number(m[1]), perSlot: [0, ...m[2].split(' ').map(Number)] };
	m = text.match(/^cards per slot since power-on: ((?:\d+ ){4}\d+) \| ((?:\d+ ){4}\d+)/);
	if (m) return { kind: 'slots', perSlot: [0, ...`${m[1]} ${m[2]}`.split(' ').map(Number)] };
	if (text.startsWith('PAUSED')) {
		m = text.match(/^PAUSED at card (\d+)(?: \((\d+) sorted, (\d+) rejected so far\))?/);
		return { kind: 'paused', text, card: m ? Number(m[1]) : null, count: m?.[2] ? Number(m[2]) + Number(m[3]) : null };
	}
	m = text.match(/^CHECK drawer (\d+)/);
	if (m) {
		const card = text.match(/card (\d+) left/);
		return { kind: 'check', text, card: card ? Number(card[1]) : null, drawer: Number(m[1]) };
	}
	if (text.startsWith('Run finished')) return { kind: 'finished', text };
	m = text.match(/^Resuming at card (\d+)/);
	if (m) return { kind: 'resuming', card: Number(m[1]) };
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
	if (/^(Not started|Sensor 1 sees a card|A card is caught under the gate|A card lies on the platform\. Take it off first|A card is still on the tilted platform|Slot \d+:|Cannot sort:|'resume counted' is only|Nothing is paused|The servos are still moving|Not while a motor is running|Sorting is running|Already paused|A sort is paused|No sort is paused|Use: resume|'home' is)/.test(text)) return { kind: 'resumeRefused', text };
	m = text.match(/^\(Bluetooth: (\d+) lines? lost/);
	if (m) return { kind: 'lost', lines: Number(m[1]), text };
	if (/^paired\b/.test(text)) return { kind: 'paired' };
	return { kind: 'other', text };
}

/** The commands this page sends. */
export const command = {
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
	/** Asked of the firmware; not there yet. */
	count: () => 'count'
};
