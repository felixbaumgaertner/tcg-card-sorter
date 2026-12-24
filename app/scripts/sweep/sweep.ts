// Robustness sweep of the dock reader on rendered cards (no photos, no network).
//
// Every printing of cards.json is drawn as a card in a made-up dock picture (code line, name,
// type line, a little rules text, frame line and rarity gem; fonts: Liberation Sans / Narrow),
// degraded, and sent through the app's own decision code: readDock with the default settings
// (certainty limits, variant cut on every other look), agreeingLook (two looks must name the same
// card), readNameZone + nameWitness (name check) and secondOpinion with Strict on and off.
// Each look gets a fresh picture (new sensor noise, new JPEG), as a camera would give.
//
// Run: see run.mjs. Writes results.json, results.txt, wrong.txt here.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { cardByPrint, cards, familyMarks, lookalikeCards, type Card } from '../../src/lib/cards';
import { codeSpan, type PrintedCode } from '../../src/lib/code';
import { defaultDock, readDock, readNameZone, type DockSettings, type Turn } from '../../src/lib/reader/dock';
import { CARD, PLATFORM, type Dock } from '../../src/lib/reader/geometry';
import { nameWitness, plain, secondOpinion, STRICT_CHAR, twinOpinion, type NameWitness } from '../../src/lib/reader/name';
import { apply, fromFourPoints, similarity, type Matrix } from '../../src/lib/reader/plane';
import { parseDictionary, type Model, type Models, type Picture } from '../../src/lib/reader/reader';
import { agreeingLook, type Look } from '../../src/lib/run/session';

sharp.concurrency(1);
sharp.cache(false);

// --- models on one thread ----------------------------------------------------------------------
const modelDir = join(process.cwd(), 'node_modules/@gutenye/ocr-models/assets');
export async function loadModels(): Promise<Models> {
	const ort = await import('onnxruntime-node');
	const opts = { intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: 'sequential' as const };
	const load = async (file: string): Promise<Model> => {
		const session = await ort.InferenceSession.create(join(modelDir, file), opts);
		return async (input, dims) => {
			const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, dims) });
			const tensor = out[session.outputNames[0]];
			return { data: tensor.data as Float32Array, dims: tensor.dims };
		};
	};
	return {
		detection: await load('ch_PP-OCRv4_det_infer.onnx'),
		recognition: await load('ch_PP-OCRv4_rec_infer.onnx'),
		chars: parseDictionary(readFileSync(join(modelDir, 'ppocr_keys_v1.txt'), 'utf8'))
	};
}

// --- the dock (same as testkit.sceneDock, without keystone) --------------------------------------
function sceneDock(width: number, height: number, pxPerMm: number, turnDeg: number): Dock {
	const a = (turnDeg * Math.PI) / 180;
	const flat = similarity(pxPerMm, a, 0, 0);
	const mid = apply(flat, PLATFORM.width / 2, PLATFORM.length / 2);
	const place = similarity(pxPerMm, a, width / 2 - mid.x, height / 2 - mid.y);
	const from = [
		{ x: 0, y: 0 },
		{ x: PLATFORM.width, y: 0 },
		{ x: PLATFORM.width, y: PLATFORM.length },
		{ x: 0, y: PLATFORM.length }
	];
	const to = from.map((p) => apply(place, p.x, p.y));
	return { platform: PLATFORM, card: CARD, toPicture: fromFourPoints(from, to)! };
}

const mul = (a: Matrix, b: Matrix): Matrix => {
	const r = new Array(9).fill(0);
	for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
	return r;
};
const svgMatrix = (m: Matrix) => `matrix(${m[0]} ${m[3]} ${m[1]} ${m[4]} ${m[2]} ${m[5]})`;

// --- random ----------------------------------------------------------------------------------------
export function rng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
export type Rand = ReturnType<typeof rng>;
const pick = <T>(r: Rand, a: readonly T[]): T => a[Math.floor(r() * a.length)];

// --- what is printed -------------------------------------------------------------------------------
const NO_TOTAL: Record<string, string> = { RAD: '167', VEN: '166', OGN: '298', ARC: '006' };
interface Printed {
	set: string;
	number: string;
	total: string | null;
	text: string;
}
export function printed(card: Card): Printed {
	const [s, n, t] = card.id.split('-');
	const set = s.toUpperCase();
	const number = n.replace(/^([a-z]+)/, (m) => m.toUpperCase());
	let total = t ?? null;
	if (!total && /^\d/.test(number)) total = NO_TOTAL[set] ?? null;
	if (!total && /^SP/.test(number)) total = '005';
	const tail = set === 'VEN' || set === 'RAD' ? ' • EN' : '';
	return { set, number, total, text: `${set} • ${number}${total ? `/${total}` : ''}${tail}` };
}
const SUFFIX = / (Alternate Art|Overnumbered|Signature|Metal|Showcase|Promo)$/;
function printedName(card: Card): { small: string | null; big: string } {
	const name = card.name.replace(SUFFIX, '').replace(SUFFIX, '');
	const comma = name.indexOf(',');
	if (comma > 0) return { small: name.slice(0, comma), big: name.slice(comma + 1).trim().toUpperCase() };
	return { small: null, big: name };
}

// Advance widths (em) of Liberation Sans Narrow (= 0.82 × Arial), for placing each character.
const ARIAL: Record<string, number> = { A: 0.667, B: 0.667, C: 0.722, D: 0.722, E: 0.667, F: 0.611, G: 0.778, H: 0.722, I: 0.278, J: 0.5, K: 0.667, L: 0.556, M: 0.833, N: 0.722, O: 0.778, P: 0.667, Q: 0.778, R: 0.722, S: 0.667, T: 0.611, U: 0.722, V: 0.667, W: 0.944, X: 0.667, Y: 0.667, Z: 0.611, '/': 0.278, '*': 0.389, ' ': 0.278, '•': 0.35, a: 0.556, b: 0.556 };
const adv = (ch: string) => 0.82 * (/[0-9]/.test(ch) ? 0.556 : (ARIAL[ch] ?? 0.556));

const FILLER = ['When you play this, deal 2 to', 'an enemy unit here.', 'Draw 1, then discard 1.', 'Ready a friendly unit.', 'Give a unit +2 this turn.', 'You may pay 1 to recall it.'];
const ARTISTS = ['Kudos Productions', 'Polar Engine Studio', 'Envar Studio', 'Six More Vodka', 'Dao Le'];
const DOMAIN_RGB: Record<string, string> = { Fury: '#c23a3a', Calm: '#3a9a6a', Mind: '#3a6ac2', Body: '#d08a2a', Chaos: '#8a3ac2', Order: '#c2b23a', Colorless: '#8a8a8a' };
const GEM: Record<string, string> = { Common: '#9a9a9a', Uncommon: '#3aa0c2', Rare: '#c23a8a', Epic: '#e07a20', Showcase: '#e0c040', Promo: '#e0c040' };
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// --- conditions ------------------------------------------------------------------------------------
const KINDS = ['blur', 'motion', 'rot', 'shift', 'contrast', 'glare', 'jpeg', 'cover', 'foilname'] as const;
type Kind = (typeof KINDS)[number];
export interface Cond {
	res: number;
	s: Record<Kind, number>; // strength 0..3
}
const BLUR_MM = [0, 0.08, 0.15, 0.25];
const MOTION_MM = [0, 0.2, 0.4, 0.7];
const ROT_DEG = [0, 0.7, 1.3, 2];
const SHIFT_MM = [0, 0.35, 0.7, 1];
const CONTRAST = [
	[1, 0],
	[0.6, 20],
	[0.4, 40],
	[0.25, 60]
];
const GLARE = [
	[0, 0],
	[0.5, 0.6],
	[0.75, 1],
	[0.95, 1.5]
];
const JPEG = [
	[0, 0],
	[8, 60],
	[14, 35],
	[22, 15]
];
const COVER = [0, 0.3, 0.5, 0.7];
// Foil glare over the name: share of the name's length washed out, peak whiteness.
const FOILNAME = [
	[0, 0],
	[0.4, 0.9],
	[0.7, 0.95],
	[1.1, 1]
];
export const zero = (): Record<Kind, number> => Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<Kind, number>;
const SINGLES: { label: string; cond: Cond }[] = [
	...[6, 8, 10, 12].map((res) => ({ label: res === 10 ? 'clean 10 px/mm' : `res ${res} px/mm`, cond: { res, s: zero() } })),
	...KINDS.flatMap((k) => [1, 2, 3].map((v) => ({ label: `${k} ${v}`, cond: { res: 10, s: { ...zero(), [k]: v } } })))
];
function comboCond(r: Rand): Cond {
	const s = zero();
	const n = 2 + Math.floor(r() * 3);
	const ks = [...KINDS].sort(() => r() - 0.5).slice(0, n);
	for (const k of ks) s[k] = 1 + Math.floor(r() * 3);
	return { res: pick(r, [6, 8, 10, 12]), s };
}
export const condText = (c: Cond) => `${c.res} px/mm` + KINDS.filter((k) => c.s[k]).map((k) => ` ${k} ${c.s[k]}`).join('');

// --- drawing -----------------------------------------------------------------------------------------
export interface Drawn {
	base: Picture;
	dock: Dock;
	turn: Turn;
	params: Record<string, unknown>;
}
export async function draw(card: Card, cond: Cond, r: Rand): Promise<Drawn> {
	const px = cond.res;
	const width = Math.round(px * 80);
	const height = Math.round(px * 110);
	const camTurn = (r() * 2 - 1) * 1.5;
	const dock = sceneDock(width, height, px, camTurn);
	const side = card.landscape;
	const turn: Turn = side ? pick(r, [90, 270] as const) : pick(r, [0, 180] as const);
	const W = CARD.width;
	const L = CARD.length;
	const LW = side ? L : W; // print's own width and height
	const LH = side ? W : L;
	// Placement: as in the app, centred against the end stop, with a little play.
	const play = 0.25;
	const sh = SHIFT_MM[cond.s.shift];
	const sa = r() * Math.PI * 2;
	const dx = (r() * 2 - 1) * play + sh * Math.cos(sa);
	const dy = (r() * 2 - 1) * play + sh * Math.sin(sa);
	const angle = ((r() < 0.5 ? -1 : 1) * ROT_DEG[cond.s.rot] + (r() * 2 - 1) * 0.2) * (Math.PI / 180);
	const x0 = (PLATFORM.width - W) / 2 + dx;
	const y0 = PLATFORM.length - L + Math.min(0, dy); // the end stop: never further down
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	// card mm -> platform mm: p = mid0 + R(c - mid)
	const cardToPlat: Matrix = [cos, -sin, x0 + W / 2 - (cos * W) / 2 + (sin * L) / 2, sin, cos, y0 + L / 2 - (sin * W) / 2 - (cos * L) / 2, 0, 0, 1];
	const layoutToCard: Matrix = turn === 0 ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : turn === 180 ? [-1, 0, W, 0, -1, L, 0, 0, 1] : turn === 90 ? [0, -1, W, 1, 0, 0, 0, 0, 1] : [0, 1, 0, -1, 0, L, 0, 0, 1];
	const layoutToPic = mul(dock.toPicture, mul(cardToPlat, layoutToCard));

	const face = [20 + r() * 45, 18 + r() * 40, 22 + r() * 45].map(Math.round);
	const faceRgb = `rgb(${face.join(',')})`;
	const ink = Math.round(185 + r() * 50);
	const p = printed(card);
	// Code line, character by character.
	const size = 1.72; // mm: cap height about 1.25 mm, as on the sample cards
	const codeX = 2.3 + (r() * 2 - 1) * 0.3;
	const base = LH - 2.9 + 0.62;
	let x = codeX;
	const chars: { ch: string; x: number; w: number }[] = [];
	for (const ch of p.text) {
		chars.push({ ch, x, w: adv(ch) * size });
		x += adv(ch) * size;
	}
	const codeSvg = chars
		.filter((c) => c.ch !== ' ')
		.map((c) => `<text x="${c.x.toFixed(3)}" y="${base.toFixed(3)}" font-family="Liberation Sans Narrow" font-size="${size}" fill="rgb(${ink},${ink},${ink})">${esc(c.ch)}</text>`)
		.join('');
	const artist = pick(r, ARTISTS);
	const artistX = 33.5;
	const artistSvg = `<text x="${artistX}" y="${base.toFixed(3)}" font-family="Liberation Sans Narrow" font-size="${size}" fill="rgb(${ink},${ink},${ink})">✎ ${esc(artist)} • ©2025RGI</text>`;
	const gem = GEM[card.rarity] ?? '#aaa';
	const gx = side ? 44 : 29.6;
	const gy = LH - 3.3;
	const gemSvg = `<polygon points="${[0, 1, 2, 3, 4].map((i) => `${(gx + 0.7 * Math.sin((i * 2 * Math.PI) / 5)).toFixed(2)},${(gy - 0.7 * Math.cos((i * 2 * Math.PI) / 5)).toFixed(2)}`).join(' ')}" fill="${gem}"/>`;
	const frameLine = `<polyline points="2.5,${LH - 5.6} 18,${LH - 5.6} 20,${LH - 5.0} 26,${LH - 5.0}" fill="none" stroke="#b8963c" stroke-width="0.3"/>`;
	// Art: a few soft shapes in the upper half.
	let art = '';
	for (let i = 0; i < 5; i++) {
		const c = [r(), r(), r()].map((v) => Math.round(40 + v * 180));
		art += `<ellipse cx="${(r() * LW).toFixed(1)}" cy="${(5 + r() * LH * 0.38).toFixed(1)}" rx="${(4 + r() * 14).toFixed(1)}" ry="${(3 + r() * 10).toFixed(1)}" fill="rgb(${c.join(',')})" opacity="0.7"/>`;
	}
	const params: Record<string, unknown> = { camTurn: +camTurn.toFixed(2), turn, dx: +dx.toFixed(2), dy: +dy.toFixed(2), angleDeg: +((angle * 180) / Math.PI).toFixed(2), code: p.text };
	// Name, type line, rules text.
	const nm = printedName(card);
	const nameY = LH * 0.585;
	const domain = DOMAIN_RGB[card.domains[0] ?? 'Colorless'] ?? '#8a8a8a';
	const bigSize = Math.min(3.2, (LW - 12) / (0.62 * Math.max(4, nm.big.length)));
	let nameSvg = `<rect x="0" y="${(nameY - bigSize * 1.15).toFixed(2)}" width="${(LW * 0.7).toFixed(1)}" height="${(bigSize * 1.6).toFixed(2)}" fill="${domain}" opacity="0.85"/>`;
	nameSvg += `<text x="5" y="${nameY.toFixed(2)}" font-family="Liberation Sans" font-weight="bold" font-size="${bigSize.toFixed(2)}" fill="#f4f0e8">${esc(nm.big)}</text>`;
	if (nm.small) nameSvg += `<text x="5" y="${(nameY - bigSize * 1.45).toFixed(2)}" font-family="Liberation Sans" font-weight="bold" font-size="2.2" fill="#f4f0e8">${esc(nm.small)}</text>`;
	const typeY = nameY - bigSize * (nm.small ? 2.6 : 1.6);
	nameSvg += `<text x="5" y="${typeY.toFixed(2)}" font-family="Liberation Sans" font-style="italic" font-weight="bold" font-size="1.8" fill="#d8c890">${esc(card.type.toUpperCase())}</text>`;
	if (cond.s.foilname) {
		const [share, alpha] = FOILNAME[cond.s.foilname];
		const nameW = 0.62 * bigSize * nm.big.length;
		const fw = Math.max(4, nameW * share);
		const fx = 5 + (nameW - fw) * r();
		params.foilname = { share, alpha, x: +fx.toFixed(1), w: +fw.toFixed(1) };
		const top = nameY - bigSize * (nm.small ? 2.4 : 1.3);
		const h = nameY + bigSize * 0.5 - top;
		nameSvg += `<defs><linearGradient id="fn" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.15" stop-color="#fff" stop-opacity="${alpha}"/><stop offset="0.85" stop-color="#fff" stop-opacity="${alpha}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect x="${(fx - 1).toFixed(2)}" y="${top.toFixed(2)}" width="${(fw + 2).toFixed(2)}" height="${h.toFixed(2)}" fill="url(#fn)"/>`;
	}
	const f1 = pick(r, FILLER);
	const f2 = pick(r, FILLER);
	nameSvg += `<text x="6" y="${(LH * 0.68).toFixed(2)}" font-family="Liberation Sans" font-size="2.1" fill="#eeeeee">${esc(f1)}</text>`;
	nameSvg += `<text x="6" y="${(LH * 0.68 + 3).toFixed(2)}" font-family="Liberation Sans" font-size="2.1" fill="#eeeeee">${esc(f2)}</text>`;
	// Glare band across some characters of the code.
	const codeChars = chars.filter((c) => /[A-Za-z0-9]/.test(c.ch));
	let glare = '';
	if (cond.s.glare) {
		const [alpha, gw] = GLARE[cond.s.glare];
		const at = pick(r, codeChars);
		const gxm = at.x + at.w * r();
		const tilt = (r() * 2 - 1) * 30;
		params.glare = { at: at.ch, x: +gxm.toFixed(2), tilt: +tilt.toFixed(1), alpha, width: gw };
		glare = `<defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.5" stop-color="#fff" stop-opacity="${alpha}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect x="${(gxm - gw).toFixed(3)}" y="${(base - 4).toFixed(2)}" width="${(2 * gw).toFixed(3)}" height="6" fill="url(#g)" transform="rotate(${tilt.toFixed(1)} ${gxm.toFixed(2)} ${(base - 0.6).toFixed(2)})"/>`;
	}
	let cover = '';
	if (cond.s.cover) {
		const f = COVER[cond.s.cover];
		const at = pick(r, codeChars);
		const sideC = pick(r, ['top', 'bottom', 'left', 'right'] as const);
		const top = base - 1.3;
		const h = 1.4;
		const [cx, cy, cw, ch] = sideC === 'top' ? [at.x - 0.05, top, at.w + 0.1, h * f] : sideC === 'bottom' ? [at.x - 0.05, top + h * (1 - f), at.w + 0.1, h * f] : sideC === 'left' ? [at.x - 0.05, top, at.w * f + 0.05, h] : [at.x + at.w * (1 - f), top, at.w * f + 0.05, h];
		params.cover = { at: at.ch, index: chars.indexOf(at), side: sideC, share: f };
		cover = `<rect x="${cx.toFixed(3)}" y="${cy.toFixed(3)}" width="${cw.toFixed(3)}" height="${ch.toFixed(3)}" fill="${faceRgb}"/>`;
	}
	const platToPic = dock.toPicture;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<rect width="${width}" height="${height}" fill="rgb(90,90,100)"/>
<g transform="${svgMatrix(platToPic)}"><rect x="0" y="0" width="${PLATFORM.width}" height="${PLATFORM.length}" fill="rgb(60,150,170)"/></g>
<g transform="${svgMatrix(layoutToPic)}">
<clipPath id="c"><rect x="0" y="0" width="${LW}" height="${LH}" rx="3"/></clipPath>
<g clip-path="url(#c)"><rect x="0" y="0" width="${LW}" height="${LH}" fill="${faceRgb}"/>${art}${nameSvg}${frameLine}${gemSvg}${codeSvg}${artistSvg}${cover}${glare}</g>
</g></svg>`;
	// Optics: a little blur always (a camera is never perfectly sharp), more for "blur", and motion.
	const sigma = Math.sqrt(0.5 ** 2 + (BLUR_MM[cond.s.blur] * px) ** 2);
	let img = sharp(Buffer.from(svg)).blur(sigma);
	if (cond.s.motion) {
		const len = MOTION_MM[cond.s.motion] * px;
		const th = r() * Math.PI;
		params.motionDeg = +((th * 180) / Math.PI).toFixed(0);
		const n = 2 * Math.ceil(len / 2) + 1;
		const k = new Array(n * n).fill(0);
		const steps = Math.max(8, Math.round(len * 6));
		for (let i = 0; i <= steps; i++) {
			const t = (i / steps - 0.5) * len;
			const fx = (n - 1) / 2 + t * Math.cos(th);
			const fy = (n - 1) / 2 + t * Math.sin(th);
			const ix = Math.floor(fx);
			const iy = Math.floor(fy);
			const ax = fx - ix;
			const ay = fy - iy;
			for (const [ox, oy, w] of [
				[0, 0, (1 - ax) * (1 - ay)],
				[1, 0, ax * (1 - ay)],
				[0, 1, (1 - ax) * ay],
				[1, 1, ax * ay]
			]) {
				const X = ix + ox;
				const Y = iy + oy;
				if (X >= 0 && Y >= 0 && X < n && Y < n) k[Y * n + X] += w;
			}
		}
		const sum = k.reduce((a, b) => a + b, 0);
		img = img.convolve({ width: n, height: n, kernel: k.map((v) => v / sum), scale: 1 });
	}
	const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	const pic: Picture = { data: new Uint8Array(data), width: info.width, height: info.height };
	if (cond.s.contrast) {
		const [c, b0] = CONTRAST[cond.s.contrast];
		const b = r() < 0.5 ? -b0 : b0;
		params.contrast = { factor: c, offset: b };
		for (let i = 0; i < pic.data.length; i++) if (i % 4 !== 3) pic.data[i] = Math.max(0, Math.min(255, 128 + (pic.data[i] - 128) * c + b));
	}
	return { base: pic, dock, turn, params };
}

/** One camera picture of the drawn card: fresh sensor noise, then JPEG if the condition has it. */
export async function shot(d: Drawn, cond: Cond, seed: number): Promise<Picture> {
	const pic: Picture = { data: new Uint8Array(d.base.data), width: d.base.width, height: d.base.height };
	const [extra, q] = JPEG[cond.s.jpeg];
	let s = seed * 7919 + 1;
	const amount = 3 + extra;
	for (let i = 0; i < pic.data.length; i++) {
		if (i % 4 === 3) continue;
		s = (s * 1103515245 + 12345) & 0x7fffffff;
		pic.data[i] = Math.min(255, Math.max(0, pic.data[i] + ((s / 0x7fffffff) * 2 - 1) * amount));
	}
	if (!q) return pic;
	const jpg = await sharp(Buffer.from(pic.data.buffer, pic.data.byteOffset, pic.data.length), { raw: { width: pic.width, height: pic.height, channels: 4 } }).jpeg({ quality: q }).toBuffer();
	const { data, info } = await sharp(jpg).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	return { data: new Uint8Array(data), width: info.width, height: info.height };
}

// --- one card through the decision ---------------------------------------------------------------
export const known = (code: PrintedCode) => cardByPrint(code.set, code.number, code.total) !== undefined;
interface LookRec {
	variant: 0 | 1;
	text: string | null;
	raw: string | null; // code id read, before the certainty limits
	rawCard: string | null;
	conf: number;
	weakest: number;
	card: string | null; // taken (after limits)
	why: string | null;
}
type Outcome = 'right' | 'unread' | 'wrong';
interface Trial {
	i: number;
	card: Card;
	label: string;
	combo: boolean;
	cond: Cond;
	looks: LookRec[];
	agreed: string | null;
	witness: NameWitness | null;
	nameLines: string[];
	weakest: number | null;
	strictWhy: string | null;
	plainWhy: string | null;
	on: Outcome;
	off: Outcome;
	onCard: string | null;
	offCard: string | null;
	params: Record<string, unknown>;
	ms: number;
}

async function trial(i: number, card: Card, label: string, combo: boolean, cond: Cond, models: Models, r: Rand): Promise<Trial> {
	const t0 = performance.now();
	const d = await draw(card, cond, r);
	// Twins ("039" / "039a"): the place after the number is looked at, as on the run page.
	const settings: DockSettings = { ...defaultDock, fallback: false, known, markCheck: (code) => {
		const c = cardByPrint(code.set, code.number, code.total);
		return c ? familyMarks(c) : null;
	} };
	const looks: LookRec[] = [];
	let lastRead: { pic: Picture; turn: Turn | null; weakest: number } | null = null;
	let n = 0;
	const once = async (): Promise<Look> => {
		const k = n++;
		const pic = await shot(d, cond, i * 31 + k);
		if (process.env.SWEEP_DUMP && k === 0) await sharp(Buffer.from(pic.data.buffer, pic.data.byteOffset, pic.data.length), { raw: { width: pic.width, height: pic.height, channels: 4 } }).png().toFile(join(process.env.SWEEP_DUMP, `t${i}.png`));
		const variant = (k % 2 ? 1 : 0) as 0 | 1;
		// Limits off here and applied below exactly as readDock does: it stops at the same line either way.
		const raw = await readDock(pic, d.dock, models, { ...settings, minConfidence: 0, minChar: 0, variant });
		let code = raw.code;
		let why: string | null = null;
		if (code && (raw.confidence < settings.minConfidence || raw.weakest < settings.minChar)) {
			why = `too unsure (${raw.confidence.toFixed(2)}, ${raw.weakest.toFixed(2)})`;
			code = null;
		}
		const rawCard = raw.code ? (cardByPrint(raw.code.set, raw.code.number, raw.code.total) ?? null) : null;
		const c = code ? (cardByPrint(code.set, code.number, code.total) ?? null) : null;
		if (c) lastRead = { pic, turn: raw.turn, weakest: raw.weakest };
		const line = raw.code ? raw.lines.find((l) => codeSpan(l.text)?.code.id === raw.code!.id) : null;
		looks.push({ variant, text: line?.text ?? (raw.lines.map((l) => l.text).join(' | ') || null), raw: raw.code?.id ?? null, rawCard: rawCard?.id ?? null, conf: +raw.confidence.toFixed(3), weakest: +raw.weakest.toFixed(3), card: c?.id ?? null, why });
		return { code: code?.id ?? null, card: c, faults: [], ms: raw.ms, mark: raw.mark?.verdict, markNote: raw.mark?.why };
	};
	const look = await agreeingLook(once, 8);
	let witness: NameWitness | null = null;
	let nameLines: string[] = [];
	let strictWhy: string | null = null;
	let plainWhy: string | null = null;
	const lr = lastRead as { pic: Picture; turn: Turn | null; weakest: number } | null;
	if (look.card && lr) {
		if (lr.turn !== null) {
			const zone = await readNameZone(lr.pic, d.dock, models, settings, lr.turn);
			nameLines = zone.lines.map((l) => l.text);
			witness = nameWitness(nameLines, look.card, cards);
		}
		strictWhy = secondOpinion(look.card, lr.weakest, witness, { strict: true });
		plainWhy = secondOpinion(look.card, lr.weakest, witness, { strict: false });
		// The twin rule, for the plan in which it bites: twins go to different drawers (SWEEP_TWINS_SAME=1: the same).
		const twin = twinOpinion(look.card, { sameDrawer: process.env.SWEEP_TWINS_SAME === '1', mark: look.mark ?? null, note: look.markNote });
		if (twin.refuse) {
			strictWhy ??= twin.refuse;
			plainWhy ??= twin.refuse;
		}
	}
	const onCard = look.card && !strictWhy ? look.card.id : null;
	const offCard = look.card && !plainWhy ? look.card.id : null;
	const out = (id: string | null): Outcome => (id === null ? 'unread' : id === card.id ? 'right' : 'wrong');
	return { i, card, label, combo, cond, looks, agreed: look.card?.id ?? null, witness, nameLines, weakest: lr && look.card ? lr.weakest : null, strictWhy, plainWhy, on: out(onCard), off: out(offCard), onCard, offCard, params: d.params, ms: Math.round(performance.now() - t0) };
}

// --- book-keeping -------------------------------------------------------------------------------
interface Row {
	n: number;
	right: number;
	unread: number;
	wrong: number;
	wrongOff: number;
	looks: number;
	rawWrongLooks: number; // a look whose code (before the limits) names another real card
	limitCaught: number; // ... refused by the certainty limits
	agreedWrong: number; // two looks agreed on a wrong card (before name / strict)
	nameCaught: number; // ... the name spoke against it
	strictCaught: number; // ... Strict rejected it (and nothing else did)
	strictRejectRight: number; // Strict rejected a right card
	nameAgainstRight: number; // the name spoke against the right card
	ms: number;
}
const newRow = (): Row => ({ n: 0, right: 0, unread: 0, wrong: 0, wrongOff: 0, looks: 0, rawWrongLooks: 0, limitCaught: 0, agreedWrong: 0, nameCaught: 0, strictCaught: 0, strictRejectRight: 0, nameAgainstRight: 0, ms: 0 });
function book(row: Row, t: Trial) {
	row.n++;
	row[t.on]++;
	if (t.off === 'wrong') row.wrongOff++;
	row.looks += t.looks.length;
	row.ms += t.ms;
	for (const l of t.looks) {
		if (l.rawCard && l.rawCard !== t.card.id) {
			row.rawWrongLooks++;
			if (!l.card) row.limitCaught++;
		}
	}
	if (t.agreed && t.agreed !== t.card.id) {
		row.agreedWrong++;
		if (t.witness?.verdict === 'contradicted') row.nameCaught++;
		else if (t.strictWhy) row.strictCaught++;
	}
	if (t.agreed === t.card.id) {
		if (t.witness?.verdict === 'contradicted') row.nameAgainstRight++;
		else if (t.strictWhy) row.strictRejectRight++;
	}
}

function guardFor(t: Trial, named: string, strictOn: boolean): string {
	const truth = t.card;
	const other = cards.find((c) => c.id === named)!;
	const twin = lookalikeCards(truth).some((c) => c.id === named);
	const sameName = plain(printedName(truth).big) === plain(printedName(other).big) || plain(truth.name.replace(SUFFIX, '')) === plain(other.name.replace(SUFFIX, ''));
	const parts: string[] = [];
	parts.push(twin ? 'pair IS in the look-alike table' : 'pair is NOT in the look-alike table (Strict cannot apply)');
	parts.push(sameName ? 'same printed name (name check cannot tell them apart)' : `name check: ${t.witness?.verdict ?? 'not run'}`);
	parts.push(`weakest character ${t.weakest?.toFixed(2)} (Strict needs < ${STRICT_CHAR} to act)`);
	const lks = t.looks.filter((l) => l.card === named);
	const minConf = Math.min(...lks.map((l) => l.conf));
	const minWeak = Math.min(...lks.map((l) => l.weakest));
	let should: string;
	if (!sameName && t.witness?.verdict === 'unseen') should = 'name check (#1): the name line was not read with 0.75 certainty';
	else if (!sameName && t.witness?.verdict === 'confirmed') should = 'name check (#1): it CONFIRMED a different name (matching too loose)';
	else if (sameName && twin && (t.weakest ?? 1) >= STRICT_CHAR) should = 'certainty limits / Strict: the misread was certain (>= 0.9 every character); only a check of the art or the variant mark could';
	else if (sameName && twin) should = strictOn ? 'Strict should have (it is a look-alike with a weak character) but the name confirmed the twin, and a confirmed name lets Strict pass' : 'Strict (off here)';
	else if (!twin) should = 'look-alike table: add this confusion pair so Strict applies';
	else should = 'Strict';
	parts.push(`lowest line / character certainty of the agreeing looks ${minConf.toFixed(2)} / ${minWeak.toFixed(2)} (limits ${defaultDock.minConfidence} / ${defaultDock.minChar})`);
	return `${should}. [${parts.join('; ')}]`;
}

// --- main ----------------------------------------------------------------------------------------
export async function main(opt: { minutes: number; maxTrials: number; out: string }) {
	const start = Date.now();
	const deadline = start + opt.minutes * 60_000;
	const models = await loadModels();
	// Every printing: is it found again by what would be printed on it?
	const usable: Card[] = [];
	const unusable: string[] = [];
	for (const c of cards) {
		const p = printed(c);
		const back = codeSpan(p.text);
		const found = back ? cardByPrint(back.code.set, back.code.number, back.code.total) : undefined;
		if (found === c) usable.push(c);
		else unusable.push(`${c.id} printed "${p.text}" -> ${found?.id ?? 'nothing'}`);
	}
	// Filler lines must not speak for or against any card.
	for (const f of [...FILLER, ...new Set(cards.map((c) => c.type.toUpperCase()))]) {
		const v = nameWitness([f], cards[0], cards);
		if (v.verdict !== 'unseen') console.log(`filler "${f}" is not neutral: ${v.verdict} ${v.other?.id ?? ''}`);
	}
	const withTwin = new Set(usable.filter((c) => lookalikeCards(c).length).map((c) => c.id));
	const R = rng(20261224);
	const cycle: Card[] = [];
	for (const c of usable) {
		cycle.push(c);
		if (withTwin.has(c.id)) cycle.push(c, c);
	}
	for (let i = cycle.length - 1; i > 0; i--) {
		const j = Math.floor(R() * (i + 1));
		[cycle[i], cycle[j]] = [cycle[j], cycle[i]];
	}
	// Every printing once before any is repeated: put the first occurrence of each card first.
	const seen = new Set<string>();
	const first: Card[] = [];
	const rest: Card[] = [];
	for (const c of cycle) (seen.has(c.id) ? rest : first).push(c), seen.add(c.id);
	const order = [...first, ...rest];

	const rows = new Map<string, Row>();
	const rowOf = (k: string) => rows.get(k) ?? (rows.set(k, newRow()), rows.get(k)!);
	const wrongs: string[] = [];
	const wrongJson: unknown[] = [];
	const nearMiss: string[] = [];
	let done = 0;
	let looksTotal = 0;
	let nameReads = 0;
	const cardsSeen = new Set<string>();
	const save = (final: boolean) => {
		const mins = (Date.now() - start) / 60000;
		const all = rows.get('ALL') ?? newRow();
		const tableRows = [...rows.entries()].sort((a, b) => order2(a[0]) - order2(b[0]) || a[0].localeCompare(b[0]));
		const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) : '-');
		const head = 'condition                          n   right  unread  unread%  WRONG(strict on)  WRONG(strict off) | looks  raw-wrong-looks  caught:limits  agreed-wrong  caught:name  caught:strict | strict-rejects-right  name-against-right  ms/card';
		const lines = tableRows.map(([k, v]) => `${k.padEnd(32)} ${String(v.n).padStart(5)} ${String(v.right).padStart(7)} ${String(v.unread).padStart(7)} ${pct(v.unread, v.n).padStart(8)} ${String(v.wrong).padStart(17)} ${String(v.wrongOff).padStart(18)} | ${String(v.looks).padStart(5)} ${String(v.rawWrongLooks).padStart(16)} ${String(v.limitCaught).padStart(14)} ${String(v.agreedWrong).padStart(13)} ${String(v.nameCaught).padStart(12)} ${String(v.strictCaught).padStart(14)} | ${String(v.strictRejectRight).padStart(20)} ${String(v.nameAgainstRight).padStart(19)} ${String(Math.round(v.ms / Math.max(1, v.n))).padStart(8)}`);
		const txt = [
			`Dock reader robustness sweep on rendered cards (${final ? 'final' : 'in progress'}), ${new Date().toISOString()}, ${mins.toFixed(0)} min on one core`,
			`Cards decided: ${done} (each: up to 8 looks of the dock strips with the real agreeingLook, then the name band once). Dock reads (looks): ${looksTotal}. Name-band reads: ${nameReads}. Text-reader passes in all: ${looksTotal + nameReads}.`,
			`Printings: ${usable.length} of ${cards.length} usable (${unusable.length} cannot be found again from what would be printed on them: listed in results.json); ${cardsSeen.size} different printings read; ${withTwin.size} have a look-alike neighbour and are drawn 3 times as often.`,
			`Settings: defaultDock (strips 20 px/mm, limits ${defaultDock.minConfidence} line / ${defaultDock.minChar} character, variant cut on every other look), fallback off, two looks must agree, name check on; WRONG given with Strict on (default) and off.`,
			'Single conditions: one degradation at 10 px/mm (on top of: 0.5 px camera blur, sensor noise ±3, camera turned up to 1.5 deg, card play ±0.25 mm). Combos: 2 to 4 degradations at random strengths at 6 to 12 px/mm.',
			'Strengths 1/2/3: blur sigma 0.08/0.15/0.25 mm; motion 0.2/0.4/0.7 mm; rot 0.7/1.3/2.0 deg; shift 0.35/0.7/1.0 mm; contrast x0.6±20 / x0.4±40 / x0.25±60; glare band peak 50/75/95 % white, 0.6/1.0/1.5 mm wide; jpeg noise ±8 q60 / ±14 q35 / ±22 q15; cover 30/50/70 % of one code character (top, bottom, left or right part); foilname: foil glare washing out 40/70/100 % of the name line (90/95/100 % white).',
			'',
			head,
			...lines,
			'',
			`ALL: ${all.n} cards, right ${all.right}, unread ${all.unread} (${pct(all.unread, all.n)} %), WRONG with Strict ${all.wrong}, WRONG without Strict ${all.wrongOff}.`
		].join('\n');
		writeFileSync(join(opt.out, 'results.txt'), txt + '\n');
		writeFileSync(join(opt.out, 'wrong.txt'), (wrongs.length ? wrongs.join('\n\n') : 'No wrong reads (neither with nor without Strict).') + '\n\n--- caught misreads (two looks agreed on a wrong card, then name or Strict rejected it) ---\n' + (nearMiss.join('\n') || 'none') + '\n');
		writeFileSync(join(opt.out, 'results.json'), JSON.stringify({ final, minutes: +mins.toFixed(1), done, looksTotal, nameReads, printingsUsable: usable.length, printingsRead: cardsSeen.size, unusable, rows: Object.fromEntries(rows), wrong: wrongJson }, null, 1));
	};
	const order2 = (k: string) => (k === 'ALL' ? 0 : k.startsWith('ALL') ? 1 : k.startsWith('clean') || k.startsWith('res') ? 2 : k.startsWith('combo') ? 4 : 3);

	const from = Number(process.env.SWEEP_START ?? 0);
	for (let i = from; i < from + opt.maxTrials && Date.now() < deadline; i++) {
		const card = order[i % order.length];
		const r = rng(1000003 * (i + 1));
		const combo = i % 2 === 1;
		const single = SINGLES[(i >> 1) % SINGLES.length];
		const cond = combo ? comboCond(r) : single.cond;
		const label = combo ? 'combo' : single.label;
		let t: Trial;
		try {
			t = await trial(i, card, label, combo, cond, models, r);
		} catch (e) {
			console.log(`trial ${i} ${card.id} failed: ${e instanceof Error ? e.stack : e}`);
			continue;
		}
		done++;
		if (process.env.SWEEP_VERBOSE) console.log(`trial ${i} ${card.id} ${label} ${condText(cond)}: ${t.on}/${t.off} looks ${t.looks.length} ${t.ms} ms, cpu ${Math.round(process.cpuUsage().user / 1000)} ms total; ${t.looks.map((l) => `"${l.text}" ${l.conf}/${l.weakest}`).join(' ; ')} name ${t.witness?.verdict} ${t.nameLines.join('|')}`);
		cardsSeen.add(card.id);
		looksTotal += t.looks.length;
		if (t.witness) nameReads++;
		book(rowOf('ALL'), t);
		book(rowOf(withTwin.has(card.id) ? 'ALL, with look-alike' : 'ALL, no look-alike'), t);
		book(rowOf(combo ? 'ALL combos' : 'ALL single'), t);
		if (!combo) book(rowOf(label), t);
		else {
			book(rowOf(`combo res ${cond.res}`), t);
			for (const k of KINDS) if (cond.s[k]) book(rowOf(`combo with ${k}`), t);
			const n = KINDS.filter((k) => cond.s[k]).length;
			book(rowOf(`combo ${n} degradations`), t);
		}
		if (t.on === 'wrong' || t.off === 'wrong') {
			const named = (t.on === 'wrong' ? t.onCard : t.offCard)!;
			const other = cards.find((c) => c.id === named)!;
			const entry = {
				trial: i,
				truth: `${card.id} "${card.name}"`,
				named: `${named} "${other.name}"`,
				wrongWithStrict: t.on === 'wrong',
				wrongWithoutStrict: t.off === 'wrong',
				condition: `${label}: ${condText(cond)}`,
				params: t.params,
				looks: t.looks,
				name: { verdict: t.witness?.verdict ?? null, line: t.witness?.line ?? null, lines: t.nameLines },
				strictWhy: t.strictWhy,
				guard: guardFor(t, named, t.on === 'wrong')
			};
			wrongJson.push(entry);
			wrongs.push(
				[
					`#${wrongs.length + 1} trial ${i}: ${entry.truth} NAMED AS ${entry.named}; WRONG with Strict: ${entry.wrongWithStrict ? 'yes' : 'no (Strict rejected it)'}, without Strict: ${entry.wrongWithoutStrict ? 'yes' : 'no'}`,
					`  condition: ${entry.condition}; ${JSON.stringify(t.params)}`,
					...t.looks.map((l, k) => `  look ${k + 1} (cut ${l.variant}): "${l.text}" -> ${l.raw ?? '-'} conf ${l.conf} weakest ${l.weakest}${l.card ? ` TAKEN ${l.card}` : l.why ? ` refused: ${l.why}` : ''}`),
					`  name band: ${t.nameLines.map((s) => `"${s}"`).join(', ') || '(nothing read)'} -> ${t.witness?.verdict ?? 'not run'}`,
					`  strict: ${t.strictWhy ?? 'passed'}`,
					`  guard: ${entry.guard}`
				].join('\n')
			);
			console.log(`WRONG trial ${i}: ${card.id} -> ${named} (${entry.condition}) strict ${t.on}`);
		} else if (t.agreed && t.agreed !== card.id) {
			nearMiss.push(`trial ${i}: ${card.id} agreed as ${t.agreed} under ${label}: ${condText(cond)}; looks ${t.looks.map((l) => `"${l.text}" ${l.conf}/${l.weakest}`).join(', ')}; name ${t.witness?.verdict} ${t.witness?.line ? `"${t.witness.line}"` : ''}; strict: ${t.strictWhy ?? 'passed'}`);
		}
		if (done % 25 === 0) save(false);
		if (done % 100 === 0) {
			const a = rows.get('ALL')!;
			console.log(`${new Date().toISOString()} ${done} cards, ${looksTotal} looks, right ${a.right} unread ${a.unread} wrong ${a.wrong}/${a.wrongOff}, ${Math.round(a.ms / a.n)} ms/card`);
		}
	}
	save(true);
	console.log(`done: ${done} cards in ${((Date.now() - start) / 60000).toFixed(1)} min`);
}
