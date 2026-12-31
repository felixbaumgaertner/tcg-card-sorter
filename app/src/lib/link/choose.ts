// Which ways to the machine this browser has, and what to tell the owner in plain words when
// the wanted one is missing (an iPhone above all). No browser needed to test it: everything is
// decided from a small description of the browser (`Env`).
//
// Facts behind the words (looked up 2026-12-24, sources in scripts/iphone/FIRMWARE-NEEDS.txt):
//   - Safari on iPhone / iPad: no Web Bluetooth (WebKit: "won't fix"), no Web Serial. Every
//     browser on iOS is Safari inside, also in the EU: no other engine has shipped.
//   - Web Bluetooth on an iPhone exists only through a helper from the App Store: the browser
//     "Bluefy", or a Safari extension that adds it to Safari itself.
//   - A page loaded with https may open wss:// only. Chrome (147 and newer) lets it open ws://
//     to an address in the own network (IP number or a .local name) after asking the owner;
//     Safari never does, not even for localhost.
import { BleLink } from './ble';
import type { MachineLink } from './link';
import { MockMachine } from './mock';
import { SerialLink } from './serial';
import { WS_PATH, WsLink } from './ws';

export type LinkKind = 'mock' | 'ble' | 'serial' | 'ws';

/** Where the page keeps the machine's Wi-Fi address. */
export const ADDRESS_KEY = 'machine-address';

export interface Env {
	userAgent: string;
	/** iPads call themselves "Macintosh"; touch points tell them from a Mac. */
	maxTouchPoints: number;
	hasBluetooth: boolean;
	hasSerial: boolean;
	hasWebSocket: boolean;
	/** The browser can keep the page for use without internet. */
	hasServiceWorker: boolean;
	/** `location.protocol` of the page: "https:" or "http:". */
	pageProtocol: string;
	/** `location.hostname` of the page. */
	pageHost: string;
	/** Started from the home screen icon. */
	standalone: boolean;
}

/** The browser the page runs in. */
export function readEnv(): Env {
	const nav = navigator as Navigator & { standalone?: boolean };
	return {
		userAgent: nav.userAgent,
		maxTouchPoints: nav.maxTouchPoints ?? 0,
		hasBluetooth: 'bluetooth' in nav,
		hasSerial: 'serial' in nav,
		hasWebSocket: typeof WebSocket !== 'undefined',
		hasServiceWorker: 'serviceWorker' in nav,
		pageProtocol: location.protocol,
		pageHost: location.hostname,
		standalone: nav.standalone === true || (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches)
	};
}

export function isIos(env: Env): boolean {
	return /iPhone|iPad|iPod/.test(env.userAgent) || (/Macintosh/.test(env.userAgent) && env.maxTouchPoints > 1);
}

/** Chrome's main version on Android or desktop; 0 when it is not Chrome (Chrome on iPhone says "CriOS" and is Safari inside). */
export function chromeVersion(env: Env): number {
	const m = env.userAgent.match(/\bChrom(?:e|ium)\/(\d+)/);
	return m ? Number(m[1]) : 0;
}

export type Address = { ok: true; url: string; note: string } | { ok: false; error: string };

const LOCAL_NAME = /^(localhost|.*\.local|.*\.localhost)$/i;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** An IP number of a home network, of the board's own Wi-Fi, or of this device. */
export function isPrivateAddress(host: string): boolean {
	const m = host.match(IPV4);
	if (!m) return false;
	const [a, b] = [Number(m[1]), Number(m[2])];
	return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/**
 * Turns what the owner typed ("192.168.4.1", "sorter.example.org", "wss://...") into the address
 * to connect to, or says in plain words why this browser will not go there.
 */
export function machineAddress(typed: string, env: Env): Address {
	const text = typed.trim();
	if (!text) return { ok: false, error: "Type the machine's Wi-Fi address first (for example 192.168.4.1, or the name it was given)." };
	const secure = env.pageProtocol === 'https:';
	const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `${secure ? 'wss' : 'ws'}://${text}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		return { ok: false, error: `"${text}" is not an address. Type it like 192.168.4.1 or sorter.example.org.` };
	}
	// Chrome takes blanks and odd signs in a name and writes them as %20: that is no address a machine has.
	if (/\s/.test(text) || !/^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9.-]*[a-z0-9])?)$/i.test(url.hostname)) return { ok: false, error: `"${text}" is not an address. Type it like 192.168.4.1 or sorter.example.org.` };
	if (url.protocol === 'http:') url = new URL(withScheme.replace(/^http/i, 'ws'));
	if (url.protocol === 'https:') url = new URL(withScheme.replace(/^https/i, 'wss'));
	if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return { ok: false, error: `"${text}" must begin with wss:// or ws://, or with nothing at all.` };
	if (url.username || url.password) return { ok: false, error: 'An address with a name and password in it is not taken.' };
	if (url.pathname === '/' || url.pathname === '') url.pathname = WS_PATH;
	url.hash = '';
	const host = url.hostname;
	const typedScheme = withScheme !== text ? null : url.protocol;
	const numberOrLocal = isPrivateAddress(host) || LOCAL_NAME.test(host);

	// Nothing was typed in front and the address is a bare number: no certificate can be made out
	// to a number of a home network, so only plain ws:// can work.
	if (typedScheme === null && secure && isPrivateAddress(host) && !isIos(env)) url.protocol = 'ws:';

	if (url.protocol === 'wss:') {
		if (isPrivateAddress(host)) {
			return { ok: false, error: `${host} is a number, and a secure connection (wss://) needs a name with a certificate. ${isIos(env) ? 'On an iPhone the machine must be reached by such a name (see "iPhone" below), or over Bluetooth with a helper app.' : 'Type the name the machine was given, or ws://' + host + ' to try without.'}` };
		}
		return { ok: true, url: url.href, note: '' };
	}
	// Plain ws:// from here on.
	if (!secure) return { ok: true, url: url.href, note: '' };
	if (isIos(env)) {
		return { ok: false, error: 'This page was loaded with https, and Safari on an iPhone then only connects to wss:// addresses (a name with a certificate). Plain ws:// is refused by Safari, there is no setting for it.' };
	}
	const chrome = chromeVersion(env);
	if (!numberOrLocal) {
		return { ok: false, error: `This page was loaded with https. The browser then connects to ws:// only for a number of the own network (like 192.168.4.1) or a name that ends in .local. For ${host} use wss://.` };
	}
	if (chrome === 0) return { ok: false, error: 'This page was loaded with https, and this browser does not connect from it to a plain ws:// address. Use Chrome, or a wss:// address.' };
	if (chrome < 147) return { ok: false, error: `This page was loaded with https. Chrome connects from it to ws:// in the own network only from version 147 on; this is ${chrome}. Update Chrome, or use Bluetooth.` };
	return { ok: true, url: url.href, note: 'Chrome will ask whether this page may "look for and connect to devices on your local network". Answer Allow.' };
}

export interface Choice {
	kind: LinkKind;
	label: string;
	usable: boolean;
	/** Why not, in a few words (for the list entry). */
	why: string;
}

/** The entries of the "Machine" list. */
export function linkChoices(env: Env): Choice[] {
	const ios = isIos(env);
	return [
		{ kind: 'ble', label: 'Bluetooth', usable: env.hasBluetooth, why: env.hasBluetooth ? '' : ios ? 'not in Safari on iPhone' : 'not in this browser' },
		{ kind: 'ws', label: 'Wi-Fi', usable: env.hasWebSocket, why: env.hasWebSocket ? '' : 'not in this browser' },
		{ kind: 'serial', label: 'USB cable', usable: env.hasSerial, why: env.hasSerial ? '' : ios ? 'not on iPhone' : 'not in this browser' },
		{ kind: 'mock', label: 'Pretend machine', usable: true, why: '' }
	];
}

/** What the list should stand on at first. */
export function defaultKind(env: Env): LinkKind {
	return env.hasBluetooth ? 'ble' : 'mock';
}

/**
 * Plain words for the connect screen: what to do on this phone to reach the machine. Empty when
 * Bluetooth is there and nothing needs saying.
 */
export function advice(env: Env): string[] {
	if (!isIos(env)) {
		if (env.hasBluetooth) return [];
		return ['This browser has no Bluetooth for web pages. Open this page in Chrome (Android, Windows, Mac, Linux), or use a USB cable in Chrome.'];
	}
	if (env.hasBluetooth) {
		// A helper browser, or Safari with the extension.
		const lines = ['Bluetooth is there on this iPhone (through a helper app). Choose "Bluetooth", then pick CardSorter-XXXX in the list.'];
		if (!env.hasServiceWorker) lines.push('This browser does not keep the page for use without internet: the phone needs internet each time the page is opened. Once it is open, sorting needs none.');
		return lines;
	}
	const lines = [
		'Safari on an iPhone cannot use Bluetooth from a web page; that is the same in Chrome and Firefox on an iPhone. There are two ways to reach the machine:',
		'1. Bluetooth with a helper app (nothing to change on the machine). Install the free browser "Bluefy" from the App Store, open this same page in Bluefy, allow camera and Bluetooth, and choose "Bluetooth" here. Or install a Safari extension that adds Web Bluetooth to Safari, switch it on for this page (Safari: "aA" or the puzzle sign in the address bar), and reload.',
		'2. Wi-Fi, if the machine has its Wi-Fi part set up with a name and certificate: join the same Wi-Fi as the machine, choose "Wi-Fi" here and type the machine\'s name.'
	];
	if (env.standalone) lines.push('You started this page from the home screen. A Safari extension does not work there: for way 1 open the page in Safari itself, or in Bluefy.');
	return lines;
}

/** Makes the link for a list entry. `address`: the checked Wi-Fi address (`machineAddress(...).url`). */
export function makeLink(kind: LinkKind, address = ''): MachineLink {
	switch (kind) {
		case 'ble':
			return new BleLink();
		case 'serial':
			return new SerialLink();
		case 'ws':
			if (!address) throw new Error("The machine's Wi-Fi address is missing.");
			return new WsLink(address);
		default:
			return new MockMachine();
	}
}
