import { describe, expect, it } from 'vitest';
import { advice, chromeVersion, defaultKind, isIos, isPrivateAddress, linkChoices, machineAddress, makeLink, type Env } from './choose';
import { WsLink } from './ws';

const base: Env = { userAgent: '', maxTouchPoints: 0, hasBluetooth: false, hasSerial: false, hasWebSocket: true, hasServiceWorker: true, pageProtocol: 'https:', pageHost: 'example.github.io', standalone: false };
const iphone: Env = { ...base, maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' };
const chromeOnIphone: Env = { ...iphone, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/148.0.0.0 Mobile/15E148 Safari/604.1' };
const ipad: Env = { ...base, maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' };
const mac: Env = { ...ipad, maxTouchPoints: 0 };
const bluefy: Env = { ...iphone, hasBluetooth: true, userAgent: `${iphone.userAgent} Bluefy/3.9.3` };
const pixel = (v: number): Env => ({ ...base, maxTouchPoints: 5, hasBluetooth: true, hasSerial: v >= 148, userAgent: `Mozilla/5.0 (Linux; Android 16; Pixel 7a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Mobile Safari/537.36` });
const firefox: Env = { ...base, userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0' };
const bench: Env = { ...pixel(148), pageProtocol: 'http:', pageHost: 'localhost' };

describe('which phone this is', () => {
	it('knows iPhones, iPads that call themselves a Mac, and Chrome on an iPhone', () => {
		expect([iphone, chromeOnIphone, ipad, bluefy].map(isIos)).toEqual([true, true, true, true]);
		expect([mac, pixel(148), firefox].map(isIos)).toEqual([false, false, false]);
		expect(chromeVersion(pixel(148))).toBe(148);
		// "CriOS" is Safari inside: no Chrome rules apply.
		expect(chromeVersion(chromeOnIphone)).toBe(0);
		expect(chromeVersion(iphone)).toBe(0);
	});

	it('knows numbers of a home network', () => {
		expect(['192.168.4.1', '10.0.0.7', '172.16.0.1', '172.31.9.9', '127.0.0.1', '169.254.1.1'].map(isPrivateAddress)).toEqual([true, true, true, true, true, true]);
		expect(['172.32.0.1', '8.8.8.8', '192.169.1.1', 'sorter.local', '1.2.3'].map(isPrivateAddress)).toEqual([false, false, false, false, false]);
	});
});

describe('the list of ways to the machine', () => {
	it('on the Pixel: Bluetooth first, everything usable', () => {
		expect(defaultKind(pixel(148))).toBe('ble');
		expect(linkChoices(pixel(148)).map((c) => [c.kind, c.usable])).toEqual([
			['ble', true],
			['ws', true],
			['serial', true],
			['mock', true]
		]);
		expect(advice(pixel(148))).toEqual([]);
	});

	it('on an iPhone in Safari: no Bluetooth, no cable, and the reason is the phone, not "this browser"', () => {
		const c = linkChoices(iphone);
		expect(c.find((x) => x.kind === 'ble')).toMatchObject({ usable: false, why: 'not in Safari on iPhone' });
		expect(c.find((x) => x.kind === 'serial')).toMatchObject({ usable: false, why: 'not on iPhone' });
		expect(c.find((x) => x.kind === 'ws')!.usable).toBe(true);
		expect(defaultKind(iphone)).toBe('mock');
	});

	it('tells an iPhone owner both ways, in plain words', () => {
		const text = advice(iphone).join('\n');
		expect(text).toContain('Bluefy');
		expect(text).toContain('Safari extension');
		expect(text).toContain('Wi-Fi');
		expect(text).toContain('Chrome and Firefox on an iPhone');
		expect(advice(chromeOnIphone)).toEqual(advice(iphone));
		expect(advice(iphone).some((l) => l.includes('home screen'))).toBe(false);
		expect(advice({ ...iphone, standalone: true }).at(-1)).toContain('home screen');
	});

	it('in a helper browser on the iPhone Bluetooth is simply there', () => {
		expect(defaultKind(bluefy)).toBe('ble');
		expect(advice(bluefy)[0]).toContain('Choose "Bluetooth"');
		expect(advice(bluefy)).toHaveLength(1);
		// A helper browser that cannot keep the page: the owner is told that it needs internet to open.
		expect(advice({ ...bluefy, hasServiceWorker: false })[1]).toContain('needs internet each time the page is opened');
	});

	it('elsewhere without Bluetooth: use Chrome', () => {
		expect(advice(firefox)).toHaveLength(1);
		expect(advice(firefox)[0]).toContain('Chrome');
	});
});

describe("the machine's Wi-Fi address", () => {
	const url = (typed: string, env: Env) => {
		const a = machineAddress(typed, env);
		return a.ok ? a.url : `NO: ${a.error}`;
	};

	it('a name gets wss:// and /ws on an https page, everywhere', () => {
		for (const env of [iphone, pixel(148), firefox, bluefy]) {
			expect(url('sorter.example.org', env)).toBe('wss://sorter.example.org/ws');
			expect(url('  wss://sorter.example.org:8443/ws ', env)).toBe('wss://sorter.example.org:8443/ws');
			expect(url('https://sorter.example.org/', env)).toBe('wss://sorter.example.org/ws');
		}
	});

	it('keeps a path that was typed', () => {
		expect(url('wss://sorter.example.org/line', iphone)).toBe('wss://sorter.example.org/line');
	});

	it('iPhone on an https page: a number or ws:// is refused with the reason', () => {
		expect(url('192.168.4.1', iphone)).toMatch(/^NO: 192\.168\.4\.1 is a number.*iPhone/);
		expect(url('ws://192.168.4.1/ws', iphone)).toMatch(/^NO: .*Safari on an iPhone then only connects to wss:\/\//);
		expect(url('ws://cardsorter-1a2b.local', iphone)).toMatch(/^NO: .*Safari/);
		expect(url('ws://localhost:8787', iphone)).toMatch(/^NO: .*Safari/);
		expect(url('ws://192.168.4.1', chromeOnIphone)).toMatch(/^NO: .*Safari/);
	});

	it('Chrome 147+ on an https page: a number or .local name goes by ws:// with the note about the question', () => {
		const a = machineAddress('192.168.4.1', pixel(148));
		expect(a).toMatchObject({ ok: true, url: 'ws://192.168.4.1/ws' });
		expect(a.ok && a.note).toContain('local network');
		expect(url('ws://cardsorter-1a2b.local', pixel(147))).toBe('ws://cardsorter-1a2b.local/ws');
		expect(url('192.168.4.1', pixel(146))).toMatch(/^NO: .*version 147 on; this is 146/);
		expect(url('ws://sorter.example.org', pixel(148))).toMatch(/^NO: .*use wss:\/\//);
		expect(url('192.168.4.1', firefox)).toMatch(/^NO: .*Use Chrome/);
		expect(url('wss://192.168.4.1', pixel(148))).toMatch(/^NO: 192\.168\.4\.1 is a number.*ws:\/\/192\.168\.4\.1/);
	});

	it('on an http page (the bench) plain ws:// is the rule and needs no note', () => {
		expect(machineAddress('192.168.4.1', bench)).toEqual({ ok: true, url: 'ws://192.168.4.1/ws', note: '' });
		expect(url('localhost:8787', bench)).toBe('ws://localhost:8787/ws');
		expect(url('192.168.4.1', { ...iphone, pageProtocol: 'http:' })).toBe('ws://192.168.4.1/ws');
	});

	it('refuses rubbish in plain words', () => {
		expect(url('', iphone)).toMatch(/^NO: Type the machine's Wi-Fi address first/);
		expect(url('ftp://x', iphone)).toMatch(/^NO: .*must begin with wss:\/\/ or ws:\/\//);
		expect(url('wss://me:secret@sorter.example.org', iphone)).toMatch(/^NO: .*name and password/);
		expect(url('http://', iphone)).toMatch(/^NO: .*is not an address/);
	});
});

describe('making the link', () => {
	it('Wi-Fi needs its address', () => {
		expect(() => makeLink('ws')).toThrow('address is missing');
		const l = makeLink('ws', 'wss://sorter.example.org/ws');
		expect(l).toBeInstanceOf(WsLink);
		expect(l.name).toBe('Wi-Fi');
		expect(makeLink('mock').name).toBeTruthy();
		expect(makeLink('ble').name).toBe('Bluetooth');
		expect(makeLink('serial').name).toBe('USB cable');
	});
});
