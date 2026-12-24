// Wi-Fi back-end: a WebSocket to the board, with the same lines as Bluetooth and USB.
//
// WRITTEN, NEVER RUN against a board: the firmware has no Wi-Fi yet. What it must offer is in
// scripts/iphone/FIRMWARE-NEEDS.txt. Tested on the PC against a small WebSocket server
// (ws.test.ts).
//
// Why it exists: Safari on iPhones has no Web Bluetooth and no Web Serial, but it has WebSocket.
// A page loaded with https may only open wss:// (with a certificate the phone trusts); plain
// ws:// is for a page loaded with http (the bench, `npm run dev`) and, in Chrome, for an address
// in the own network after Chrome's "devices on your local network" question. choose.ts says
// which of these holds in the browser at hand.
//
// Framing: every message in either direction is text that ends with a new line. A message may
// hold several lines or a part of one; lines are joined at the new-line signs, as on Bluetooth.
// The pairing code is not this file's business: as on Bluetooth the first line after every
// connect is `pair <code>`, sent by the run (src/lib/run/session.ts).
//
// Heartbeat: a dead Wi-Fi line tells the browser nothing for minutes. So the board sends an
// empty line every 2 s when it has nothing else to say. Once the first one came, this class
// calls the line lost when NOTHING came for `silenceMs`. A board that sends no heartbeat is
// never called lost for being quiet.
import { LineBuffer, type MachineLink } from './link';

/** Where the board listens. */
export const WS_PATH = '/ws';

export interface WsOptions {
	/** Give up a connect after this, ms. An address nobody answers at would hang for a minute. */
	connectMs: number;
	/** With a heartbeat seen: nothing at all for this long means the line is lost, ms. 0 = never. */
	silenceMs: number;
	/** `reconnect()` tries this often ... */
	attempts: number;
	/** ... with this pause in between, ms (a board that was switched off and on needs a moment). */
	retryMs: number;
	/** The WebSocket class to use (tests). */
	socket: typeof WebSocket | undefined;
}

const DEFAULTS: WsOptions = { connectMs: 5000, silenceMs: 7000, attempts: 3, retryMs: 700, socket: undefined };

export class WsLink implements MachineLink {
	readonly name = 'Wi-Fi';
	onLine: ((line: string) => void) | null = null;
	onClose: ((why: string) => void) | null = null;
	readonly url: string;
	private options: WsOptions;
	private ws: WebSocket | null = null;
	private buffer = new LineBuffer();
	private closing = false;
	private heartbeatSeen = false;
	private watchdog: ReturnType<typeof setTimeout> | null = null;

	constructor(url: string, options: Partial<WsOptions> = {}) {
		this.url = url;
		this.options = { ...DEFAULTS, ...options };
	}

	static available(): boolean {
		return typeof WebSocket !== 'undefined';
	}

	/** Connects once. No device list: the address is known. */
	open(): Promise<void> {
		return this.connect();
	}

	/** The same board again. The board wants its pairing code again afterwards. */
	async reconnect(): Promise<void> {
		let last: unknown;
		for (let attempt = 0; attempt < this.options.attempts; attempt++) {
			try {
				return await this.connect();
			} catch (e) {
				last = e;
				if (attempt + 1 < this.options.attempts) await new Promise((done) => setTimeout(done, this.options.retryMs));
			}
		}
		throw last;
	}

	private connect(): Promise<void> {
		this.drop();
		this.closing = false;
		this.buffer = new LineBuffer();
		this.heartbeatSeen = false;
		const Socket = this.options.socket ?? (typeof WebSocket !== 'undefined' ? WebSocket : undefined);
		if (!Socket) return Promise.reject(new Error('This browser has no WebSocket.'));
		return new Promise<void>((resolve, reject) => {
			let ws: WebSocket;
			try {
				ws = new Socket(this.url);
			} catch (e) {
				// Safari refuses ws:// from an https page right here.
				return reject(new Error(`The browser does not allow a connection to ${this.url}${e instanceof Error && e.message ? ` (${e.message})` : ''}.`));
			}
			ws.binaryType = 'arraybuffer';
			this.ws = ws;
			let opened = false;
			const timer = setTimeout(() => {
				if (opened || this.ws !== ws) return;
				this.ws = null;
				quiet(ws);
				reject(new Error(`No answer from ${this.url} within ${Math.round(this.options.connectMs / 1000)} s.`));
			}, this.options.connectMs);
			ws.onopen = () => {
				if (this.ws !== ws) return quiet(ws);
				opened = true;
				clearTimeout(timer);
				resolve();
			};
			ws.onmessage = (event: MessageEvent) => {
				// A socket that was replaced or closed delivers nothing any more: no line twice.
				if (this.ws !== ws) return;
				const data: unknown = event.data;
				const piece = typeof data === 'string' ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
				if (piece === null) return;
				if (typeof piece === 'string' ? /^[\r\n]*$/.test(piece) : piece.every((b) => b === 10 || b === 13)) this.heartbeatSeen = true;
				this.feedWatchdog(ws);
				for (const line of this.buffer.push(piece)) this.onLine?.(line);
			};
			const gone = (why: string) => {
				if (this.ws !== ws) return;
				clearTimeout(timer);
				this.ws = null;
				this.stopWatchdog();
				if (!opened) reject(new Error(`Could not connect to ${this.url}.`));
				else if (!this.closing) this.onClose?.(why);
			};
			ws.onclose = () => gone('Wi-Fi connection lost');
			ws.onerror = () => {
				// Before the open an error is the whole answer; after it a close event follows.
				if (!opened) gone('Wi-Fi connection lost');
			};
		});
	}

	private feedWatchdog(ws: WebSocket): void {
		this.stopWatchdog();
		if (!this.heartbeatSeen || this.options.silenceMs <= 0) return;
		this.watchdog = setTimeout(() => {
			if (this.ws !== ws) return;
			this.ws = null;
			quiet(ws);
			if (!this.closing) this.onClose?.('Wi-Fi connection lost (the machine went silent)');
		}, this.options.silenceMs);
	}

	private stopWatchdog(): void {
		if (this.watchdog) clearTimeout(this.watchdog);
		this.watchdog = null;
	}

	/** Lets go of the socket without telling anybody. */
	private drop(): void {
		this.stopWatchdog();
		const ws = this.ws;
		this.ws = null;
		if (ws) quiet(ws);
	}

	async close(): Promise<void> {
		this.closing = true;
		this.drop();
	}

	async send(line: string): Promise<void> {
		const ws = this.ws;
		// 1 = OPEN. A line handed to a socket that is not open would be thrown away silently.
		if (!ws || ws.readyState !== 1) throw new Error('Not connected.');
		ws.send(`${line}\n`);
	}
}

/** Closes a socket whose events nobody wants any more. */
function quiet(ws: WebSocket): void {
	ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
	try {
		ws.close();
	} catch {
		/* already gone */
	}
}
