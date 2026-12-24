// A very small WebSocket server for the tests (Node only; never part of the page). It speaks
// just enough of RFC 6455: the handshake, text and binary messages up to 64 kB, ping, close.
// It stands where the board's Wi-Fi side will stand.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

export interface TestClient {
	/** One text message, exactly as given (the caller adds new-line signs). */
	send(text: string): void;
	sendBinary(bytes: Uint8Array): void;
	/** A proper close. */
	close(): void;
	/** The line breaks: the socket is torn down without a close message. */
	cut(): void;
	/** Everything the phone sent, message by message. */
	received: string[];
	path: string;
	origin: string | undefined;
}

export interface TestServer {
	port: number;
	url: string;
	clients: TestClient[];
	/** Called for every new phone. */
	onClient: ((client: TestClient) => void) | null;
	/** Called for every message of a phone. */
	onMessage: ((text: string, client: TestClient) => void) | null;
	/** Resolves when the next phone has connected. */
	nextClient(): Promise<TestClient>;
	stop(): Promise<void>;
}

function frame(opcode: number, payload: Uint8Array): Buffer {
	const n = payload.length;
	const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]);
	return Buffer.concat([head, payload]);
}

export async function startTestServer(path = '/ws', port = 0): Promise<TestServer> {
	const http: Server = createServer((_req, res) => {
		res.writeHead(404).end();
	});
	const sockets = new Set<Duplex>();
	const waiting: ((c: TestClient) => void)[] = [];
	const server: TestServer = {
		port: 0,
		url: '',
		clients: [],
		onClient: null,
		onMessage: null,
		nextClient: () => new Promise((resolve) => waiting.push(resolve)),
		stop: () =>
			new Promise((resolve) => {
				for (const s of sockets) s.destroy();
				http.close(() => resolve());
			})
	};

	http.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
		const key = req.headers['sec-websocket-key'];
		if (req.url !== path || typeof key !== 'string') {
			socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
			return;
		}
		const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
		socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
		socket.on('error', () => {});

		const client: TestClient = {
			send: (text) => void socket.write(frame(1, Buffer.from(text, 'utf8'))),
			sendBinary: (bytes) => void socket.write(frame(2, bytes)),
			close: () => void socket.end(frame(8, new Uint8Array())),
			cut: () => socket.destroy(),
			received: [],
			path: req.url ?? '',
			origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined
		};

		let pending: Buffer = Buffer.alloc(0);
		socket.on('data', (chunk: Buffer) => {
			pending = Buffer.concat([pending, chunk]);
			for (;;) {
				if (pending.length < 2) return;
				const opcode = pending[0] & 15;
				let length = pending[1] & 127;
				let at = 2;
				if (length === 126) {
					if (pending.length < 4) return;
					length = pending.readUInt16BE(2);
					at = 4;
				} else if (length === 127) return socket.destroy();
				// A browser always masks what it sends.
				if (pending.length < at + 4 + length) return;
				const mask = pending.subarray(at, at + 4);
				const body = Buffer.from(pending.subarray(at + 4, at + 4 + length));
				for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
				pending = pending.subarray(at + 4 + length);
				if (opcode === 8) {
					socket.end(frame(8, new Uint8Array()));
					return;
				}
				if (opcode === 9) socket.write(frame(10, body));
				if (opcode === 1 || opcode === 2) {
					const text = body.toString('utf8');
					client.received.push(text);
					server.onMessage?.(text, client);
				}
			}
		});

		server.clients.push(client);
		server.onClient?.(client);
		waiting.shift()?.(client);
	});

	await new Promise<void>((resolve) => http.listen(port, '127.0.0.1', resolve));
	server.port = (http.address() as AddressInfo).port;
	server.url = `ws://127.0.0.1:${server.port}${path}`;
	return server;
}
