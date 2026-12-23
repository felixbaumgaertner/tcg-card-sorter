// USB cable back-end through Web Serial: the board's own console at 115200 baud, so the firmware
// needs no change for it.
//
// WRITTEN, NEVER RUN against the board. Web Serial is in Chrome on desktop; on Android it is
// new (reported from Chrome 148 on) and needs a USB-C cable from the phone to the board. Not on
// iPhones.
import { LineBuffer, type MachineLink } from './link';

interface Port {
	open(options: { baudRate: number }): Promise<void>;
	close(): Promise<void>;
	readable: ReadableStream<Uint8Array> | null;
	writable: WritableStream<Uint8Array> | null;
}

export class SerialLink implements MachineLink {
	readonly name = 'USB cable';
	onLine: ((line: string) => void) | null = null;
	onClose: ((why: string) => void) | null = null;
	private port: Port | null = null;
	private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
	private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
	private closing = false;

	static available(): boolean {
		return typeof navigator !== 'undefined' && 'serial' in navigator;
	}

	async open(): Promise<void> {
		if (!SerialLink.available()) throw new Error('This browser has no Web Serial.');
		const serial = (navigator as unknown as { serial: { requestPort(): Promise<Port> } }).serial;
		this.port = await serial.requestPort();
		await this.port.open({ baudRate: 115200 });
		this.closing = false;
		this.writer = this.port.writable!.getWriter();
		this.reader = this.port.readable!.getReader();
		void this.pump(this.reader);
	}

	/** The cable was pulled and is back: the browser must be asked for the port again. */
	async reconnect(): Promise<void> {
		await this.close();
		await this.open();
	}

	private async pump(reader: ReadableStreamDefaultReader<Uint8Array>) {
		const buffer = new LineBuffer();
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				if (value) for (const line of buffer.push(value)) this.onLine?.(line);
			}
		} catch (e) {
			if (!this.closing) this.onClose?.(e instanceof Error ? e.message : 'USB connection lost');
			return;
		}
		if (!this.closing) this.onClose?.('USB connection closed');
	}

	async close(): Promise<void> {
		this.closing = true;
		await this.reader?.cancel().catch(() => {});
		this.reader?.releaseLock();
		this.writer?.releaseLock();
		await this.port?.close().catch(() => {});
		this.port = null;
		this.reader = null;
		this.writer = null;
	}

	async send(line: string): Promise<void> {
		if (!this.writer) throw new Error('Not connected.');
		await this.writer.write(new TextEncoder().encode(`${line}\n`));
	}
}
