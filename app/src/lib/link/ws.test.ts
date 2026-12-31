// The Wi-Fi link against a real WebSocket server on this computer (ws.testserver.ts), and
// against the pretend machine behind that server: the same lines as over Bluetooth.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { command, parseLine } from './link';
import { MockMachine } from './mock';
import { WsLink } from './ws';
import { startTestServer, type TestServer } from './ws.testserver';

const until = async (what: () => boolean, ms = 3000) => {
	const end = Date.now() + ms;
	while (!what()) {
		if (Date.now() > end) throw new Error('waited too long');
		await new Promise((done) => setTimeout(done, 5));
	}
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

let server: TestServer;
const links: WsLink[] = [];
function link(url = server.url, options: ConstructorParameters<typeof WsLink>[1] = {}) {
	const l = new WsLink(url, { retryMs: 20, ...options });
	links.push(l);
	const lines: string[] = [];
	const closed: string[] = [];
	l.onLine = (line) => lines.push(line);
	l.onClose = (why) => closed.push(why);
	return { l, lines, closed };
}

beforeEach(async () => {
	server = await startTestServer();
});
afterEach(async () => {
	for (const l of links.splice(0)) await l.close();
	await server.stop();
});

describe('Wi-Fi link (WebSocket)', () => {
	it('is there in this test', () => {
		expect(WsLink.available()).toBe(true);
	});

	it('sends every line as one message that ends with a new line', async () => {
		const { l } = link();
		const coming = server.nextClient();
		await l.open();
		const client = await coming;
		await l.send(command.pair('123456'));
		await l.send(command.to(4, 17));
		await until(() => client.received.length === 2);
		expect(client.received).toEqual(['pair 123456\n', 'to 4 17\n']);
		expect(client.path).toBe('/ws');
	});

	it('joins lines from pieces, takes several lines in one message, and binary messages', async () => {
		const { l, lines } = link();
		const coming = server.nextClient();
		await l.open();
		const client = await coming;
		client.send('card re');
		client.send('ady 3\r\ncard done 3 slot 7 | 1840 ms\nPAU');
		client.sendBinary(new TextEncoder().encode('SED x\n\n'));
		await until(() => lines.length === 3);
		expect(lines).toEqual(['card ready 3', 'card done 3 slot 7 | 1840 ms', 'PAUSED x']);
	});

	it('refuses to send when not connected', async () => {
		const { l } = link();
		await expect(l.send('status')).rejects.toThrow('Not connected.');
		await l.open();
		await l.close();
		await expect(l.send('status')).rejects.toThrow('Not connected.');
	});

	it('says so when nobody listens at the address', async () => {
		const dead = `ws://127.0.0.1:${server.port}/ws`;
		await server.stop();
		const { l, closed } = link(dead);
		await expect(l.open()).rejects.toThrow(/Could not connect to ws:\/\/127\.0\.0\.1/);
		// A failed connect is the caller's answer, not a lost line.
		expect(closed).toEqual([]);
		server = await startTestServer();
	});

	it('says so when the address is not the machine (wrong path)', async () => {
		const { l } = link(server.url.replace('/ws', '/other'));
		await expect(l.open()).rejects.toThrow(/Could not connect/);
	});

	it('gives up a connect that gets no answer', async () => {
		// A socket class that never opens, like an address nobody answers at.
		let made = 0;
		let closedByLink = 0;
		class Mute {
			readyState = 0;
			binaryType = '';
			onopen = null;
			onmessage = null;
			onclose = null;
			onerror = null;
			constructor() {
				made++;
			}
			close() {
				closedByLink++;
			}
			send() {}
		}
		const { l } = link('ws://10.255.255.1/ws', { connectMs: 30, socket: Mute as unknown as typeof WebSocket });
		await expect(l.open()).rejects.toThrow(/No answer from ws:\/\/10\.255\.255\.1\/ws within/);
		expect([made, closedByLink]).toEqual([1, 1]);
		await expect(l.send('status')).rejects.toThrow('Not connected.');
	});

	it('turns a refusal of the browser (ws:// from an https page in Safari) into plain words', async () => {
		class Forbidden {
			constructor() {
				throw new Error('The operation is insecure.');
			}
		}
		const { l } = link('ws://192.168.4.1/ws', { socket: Forbidden as unknown as typeof WebSocket });
		await expect(l.open()).rejects.toThrow('The browser does not allow a connection to ws://192.168.4.1/ws (The operation is insecure.).');
	});

	it('reports a lost line once, and not when the page itself closes', async () => {
		const a = link();
		let coming = server.nextClient();
		await a.l.open();
		(await coming).cut();
		await until(() => a.closed.length > 0);
		await sleep(30);
		expect(a.closed).toEqual(['Wi-Fi connection lost']);
		await expect(a.l.send('status')).rejects.toThrow('Not connected.');

		const b = link();
		coming = server.nextClient();
		await b.l.open();
		const client = await coming;
		await b.l.close();
		await sleep(50);
		expect(b.closed).toEqual([]);
		// Nothing of the old socket arrives after the close.
		client.send('card ready 1\n');
		await sleep(30);
		expect(b.lines).toEqual([]);
	});

	it('reports a proper close by the board (not paired in time) as a lost line', async () => {
		const { l, lines, closed } = link();
		const coming = server.nextClient();
		await l.open();
		const client = await coming;
		client.send('LOCKED: not paired in time, connection ended\n');
		client.close();
		await until(() => closed.length > 0);
		expect(lines).toEqual(['LOCKED: not paired in time, connection ended']);
		expect(closed).toEqual(['Wi-Fi connection lost']);
	});

	it('connects again to the same address, with a fresh line buffer and one listener', async () => {
		const { l, lines, closed } = link();
		let coming = server.nextClient();
		await l.open();
		const first = await coming;
		first.send('half a li');
		await sleep(20);
		first.cut();
		await until(() => closed.length === 1);
		coming = server.nextClient();
		await l.reconnect();
		const second = await coming;
		second.send('card ready 2\n');
		await until(() => lines.length > 0);
		await sleep(20);
		// Not "half a licard ready 2", and not twice.
		expect(lines).toEqual(['card ready 2']);
		expect(server.clients.length).toBe(2);
		await l.send('status');
		await until(() => second.received.length === 1);
		expect(first.received).toEqual([]);
	});

	it('reconnect on a line that still stands replaces it without a "lost" report', async () => {
		const { l, lines, closed } = link();
		let coming = server.nextClient();
		await l.open();
		const first = await coming;
		coming = server.nextClient();
		await l.reconnect();
		const second = await coming;
		first.send('card ready 1\n');
		second.send('card ready 2\n');
		await until(() => lines.length > 0);
		await sleep(30);
		expect(lines).toEqual(['card ready 2']);
		expect(closed).toEqual([]);
	});

	it('reconnect waits for a board that is switched off and on', async () => {
		const { l } = link(undefined, { attempts: 3, retryMs: 150 });
		await l.open();
		const port = server.port;
		await server.stop();
		const again = l.reconnect();
		await sleep(100);
		// The same port again, as the same board at the same address.
		const { createServer } = await import('node:net');
		const probe = createServer();
		await new Promise<void>((done) => probe.listen(port, '127.0.0.1', done));
		await new Promise<void>((done) => probe.close(() => done()));
		server = await startTestServerAt(port);
		await again;
		await l.send('status');
		await until(() => server.clients[0]?.received.length === 1);
	});

	it('reconnect gives up after its tries with the last reason', async () => {
		const { l } = link(undefined, { attempts: 2, retryMs: 10 });
		await l.open();
		await server.stop();
		await expect(l.reconnect()).rejects.toThrow(/Could not connect/);
		server = await startTestServer();
	});

	it('a board with a heartbeat that goes silent is called lost; one without is not', async () => {
		const quiet = link(undefined, { silenceMs: 80 });
		let coming = server.nextClient();
		await quiet.l.open();
		const noBeat = await coming;
		noBeat.send('card ready 1\n');
		await sleep(200);
		expect(quiet.closed).toEqual([]);

		const beat = link(undefined, { silenceMs: 600 });
		coming = server.nextClient();
		await beat.l.open();
		const client = await coming;
		for (let i = 0; i < 20; i++) {
			client.send('\n');
			await sleep(50);
		}
		// 1 s with a heartbeat every 50 ms: still up, and the empty lines are not handed on.
		expect(beat.closed).toEqual([]);
		expect(beat.lines).toEqual([]);
		await until(() => beat.closed.length > 0, 3000);
		expect(beat.closed).toEqual(['Wi-Fi connection lost (the machine went silent)']);
		await expect(beat.l.send('status')).rejects.toThrow('Not connected.');
		// The socket is let go of: the server sees it close.
		await sleep(50);
		client.send('card ready 9\n');
		await sleep(30);
		expect(beat.lines).toEqual([]);
	});
});

/** A test server on a given port (the board comes back at its old address). */
async function startTestServerAt(port: number): Promise<TestServer> {
	for (let i = 0; i < 200; i++) {
		const s = await startTestServer();
		if (s.port === port) return s;
		await s.stop();
	}
	// The system hands out ports as it likes; take what the caller can still use.
	return startTestServer('/ws', port);
}

describe('the pretend machine behind a WebSocket', () => {
	/** The server side: every phone's lines go into the machine, the machine's lines to the phone. */
	function board(machine: MockMachine) {
		server.onClient = (client) => {
			machine.onLine = (line) => client.send(`${line}\n`);
			machine.onClose = () => client.close();
			void machine.open();
		};
		let rest = '';
		server.onMessage = (text) => {
			rest += text;
			const parts = rest.split('\n');
			rest = parts.pop() ?? '';
			for (const line of parts) void machine.send(line);
		};
	}

	it('pairs, sorts two cards and finishes, line for line as over Bluetooth', async () => {
		const machine = new MockMachine({ feedMs: 10, cycleMs: 10, stack: 5, pairCode: '471100', runIds: false, proto: null });
		board(machine);
		const { l, lines } = link();
		await l.open();
		await l.send(command.start(2));
		await until(() => lines.length === 1);
		expect(parseLine(lines[0]).kind).toBe('locked');
		await l.send(command.pair('471100'));
		await until(() => lines.some((x) => parseLine(x).kind === 'paired'));
		await l.send(command.start(2));
		for (const [card, slot] of [
			[1, 4],
			[2, 10]
		]) {
			await until(() => lines.includes(`card ready ${card}`));
			await l.send(command.to(slot, card));
			await until(() => lines.some((x) => x.startsWith(`card done ${card} slot ${slot}`)));
		}
		await until(() => lines.some((x) => parseLine(x).kind === 'finished'));
		expect(machine.drawers[4]).toEqual([1]);
		expect(machine.drawers[10]).toEqual([2]);
	});

	it('a wrong code is answered, and a new connection must pair again', async () => {
		const machine = new MockMachine({ feedMs: 10, cycleMs: 10, stack: 5, pairCode: '471100', runIds: false, proto: null });
		board(machine);
		const { l, lines } = link();
		await l.open();
		await l.send(command.pair('000000'));
		await until(() => lines.length === 1);
		expect(lines[0]).toMatch(/^pair: wrong/);
		await l.send(command.pair('471100'));
		await until(() => lines.some((x) => parseLine(x).kind === 'paired'));
		await l.reconnect();
		lines.length = 0;
		await l.send(command.status());
		await until(() => lines.length > 0);
		expect(parseLine(lines[0]).kind).toBe('locked');
	});
});
