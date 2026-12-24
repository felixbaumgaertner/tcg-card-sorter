// Bluetooth back-end: the "Nordic UART" service that most ESP32 serial-over-Bluetooth examples
// use. One characteristic to write lines to, one that notifies with what the board prints.
//
// WRITTEN, NEVER RUN: the firmware has no Bluetooth yet. Works only in browsers with Web
// Bluetooth (Chrome on Android and desktop; not on iPhones).
import { LineBuffer, type MachineLink } from './link';

export const UART_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
/** Phone writes here. */
export const UART_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
/** Board notifies here. */
export const UART_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

// The few parts of Web Bluetooth used here (TypeScript does not ship its types).
interface Characteristic extends EventTarget {
	value?: DataView;
	startNotifications(): Promise<unknown>;
	writeValueWithoutResponse(data: Uint8Array): Promise<void>;
	writeValue(data: Uint8Array): Promise<void>;
}
interface Device extends EventTarget {
	name?: string;
	gatt?: {
		connected: boolean;
		connect(): Promise<{ getPrimaryService(id: string): Promise<{ getCharacteristic(id: string): Promise<Characteristic> }> }>;
		disconnect(): void;
	};
}

/** Cuts a line into pieces that fit one Bluetooth packet (20 bytes always fit). */
export function packets(line: string, size = 20): Uint8Array[] {
	const bytes = new TextEncoder().encode(`${line}\n`);
	const out: Uint8Array[] = [];
	for (let i = 0; i < bytes.length; i += size) out.push(bytes.slice(i, i + size));
	return out;
}

export class BleLink implements MachineLink {
	readonly name = 'Bluetooth';
	onLine: ((line: string) => void) | null = null;
	onClose: ((why: string) => void) | null = null;
	private device: Device | null = null;
	private rx: Characteristic | null = null;
	private buffer = new LineBuffer();
	private closing = false;
	/** Writes must not overlap; each waits for the one before. */
	private queue: Promise<void> = Promise.resolve();

	static available(): boolean {
		return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
	}

	/** Asks which device (must be called from a tap) and connects. */
	async open(): Promise<void> {
		if (!BleLink.available()) throw new Error('This browser has no Web Bluetooth.');
		const bluetooth = (navigator as unknown as { bluetooth: { requestDevice(o: object): Promise<Device> } }).bluetooth;
		this.device = await bluetooth.requestDevice({ filters: [{ services: [UART_SERVICE] }] });
		this.device.addEventListener('gattserverdisconnected', () => {
			this.rx = null;
			if (!this.closing) this.onClose?.('Bluetooth connection lost');
		});
		await this.connect();
	}

	/** The same board again, without the device list. The board wants its pairing code again afterwards. */
	async reconnect(): Promise<void> {
		if (!this.device) return this.open();
		// A board that was switched off and on needs a moment before it answers.
		let last: unknown;
		for (let attempt = 0; attempt < 3; attempt++) {
			try {
				return await this.connect();
			} catch (e) {
				last = e;
				await new Promise((done) => setTimeout(done, 700));
			}
		}
		throw last;
	}

	private unlisten: (() => void) | null = null;

	private async connect(): Promise<void> {
		this.closing = false;
		this.buffer = new LineBuffer();
		this.queue = Promise.resolve();
		const server = await this.device!.gatt!.connect();
		const service = await server.getPrimaryService(UART_SERVICE);
		const tx = await service.getCharacteristic(UART_TX);
		// Exactly one listener: a browser may hand out the same object again after a reconnect, and
		// two listeners would deliver every line twice.
		this.unlisten?.();
		const heard = () => {
			if (tx.value) for (const line of this.buffer.push(tx.value)) this.onLine?.(line);
		};
		tx.addEventListener('characteristicvaluechanged', heard);
		this.unlisten = () => tx.removeEventListener('characteristicvaluechanged', heard);
		await tx.startNotifications();
		this.rx = await service.getCharacteristic(UART_RX);
	}

	async close(): Promise<void> {
		this.closing = true;
		this.unlisten?.();
		this.unlisten = null;
		this.device?.gatt?.disconnect();
		this.rx = null;
	}

	send(line: string): Promise<void> {
		const rx = this.rx;
		if (!rx) return Promise.reject(new Error('Not connected.'));
		this.queue = this.queue
			.catch(() => {})
			.then(async () => {
				for (const packet of packets(line)) await rx.writeValueWithoutResponse(packet);
			});
		return this.queue;
	}
}
