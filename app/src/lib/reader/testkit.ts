// Helpers for tests that run on a computer (Node): the text-reader models and the test photos.
// Not used by the app.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDictionary, type Model, type Models, type Picture } from './reader';

/** The real test photos. They are not in the repository; tests that need them are skipped without. */
export const photoDir = join(__dirname, '../../../../test-photos/2026-11-26');
export const havePhotos = existsSync(photoDir);
const modelDir = join(__dirname, '../../../node_modules/@gutenye/ocr-models/assets');

/** Photo file -> code printed on the card. */
export const photoCodes: Record<string, string> = {
	'IMG_20261126_130135_373.jpg': 'sfd-221-221', // battlefield: printed sideways
	'IMG_20261126_130154_496.jpg': 'sfd-001-221',
	'IMG_20261126_130217_537.jpg': 'rad-sp3-005', // full art
	'IMG_20261126_130244_117.jpg': 'rad-091a-167', // full art, tilted
	'IMG_20261126_130326_960.jpg': 'ven-088a-166',
	'IMG_20261126_130353_201.jpg': 'sfd-043-221',
	'IMG_20261126_130416_472.jpg': 'unl-r05a',
	'IMG_20261126_130440_892.jpg': 'ogn-040-298',
	'IMG_20261126_130456_606.jpg': 'ogn-040-298', // no flash, blurry
	'IMG_20261126_130546_776.jpg': 'ogs-007-024',
	'IMG_20261126_130630_521.jpg': 'ogn-310-298',
	'IMG_20261126_162802_168.jpg': 'ogn-259-298' // in a sleeve, on a dark table
};

let loaded: Promise<Models> | null = null;
export function loadModels(): Promise<Models> {
	loaded ??= (async () => {
		const ort = await import('onnxruntime-node');
		const load = async (file: string): Promise<Model> => {
			const session = await ort.InferenceSession.create(join(modelDir, file));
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
	})();
	return loaded;
}

/** A photo as pixels, upright as the camera noted, optionally shrunk to `width`. */
export async function loadPhoto(file: string, width?: number): Promise<Picture> {
	const sharp = (await import('sharp')).default;
	const { data, info } = await sharp(join(photoDir, file))
		.rotate()
		.resize(width ?? null)
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	return { data: new Uint8Array(data), width: info.width, height: info.height };
}

/** Writes a picture as PNG, to look at what a test saw. */
export async function savePicture(pic: Picture, file: string): Promise<void> {
	const sharp = (await import('sharp')).default;
	await sharp(Buffer.from(pic.data.buffer, pic.data.byteOffset, pic.data.length), { raw: { width: pic.width, height: pic.height, channels: 4 } })
		.png()
		.toFile(file);
}

// --- made-up dock pictures -----------------------------------------------------------------------
import { CARD, PLATFORM, type Dock } from './geometry';
import { apply, fromFourPoints, invert, similarity, type Matrix } from './plane';
import type { Box } from './reader';

export interface Scene {
	width: number;
	height: number;
	/** Pixels per millimetre on the platform. */
	pxPerMm: number;
	/** The camera is turned by this against the platform, degrees. */
	turn?: number;
	/** Keystone: the far end of the platform appears this much narrower (0.05 = 5 %). */
	keystone?: number;
	platform?: [number, number, number];
	table?: [number, number, number];
}

/** The dock as a camera would see it: the platform in the middle of the picture. */
export function sceneDock(scene: Scene): Dock {
	const { width, height, pxPerMm, turn = 0, keystone = 0 } = scene;
	const a = (turn * Math.PI) / 180;
	const flat = similarity(pxPerMm, a, 0, 0);
	const mid = apply(flat, PLATFORM.width / 2, PLATFORM.length / 2);
	const place = similarity(pxPerMm, a, width / 2 - mid.x, height / 2 - mid.y);
	const from = [
		{ x: 0, y: 0 },
		{ x: PLATFORM.width, y: 0 },
		{ x: PLATFORM.width, y: PLATFORM.length },
		{ x: 0, y: PLATFORM.length }
	];
	const squeeze = (keystone * PLATFORM.width) / 2;
	const to = [
		apply(place, squeeze, 0),
		apply(place, PLATFORM.width - squeeze, 0),
		apply(place, PLATFORM.width, PLATFORM.length),
		apply(place, 0, PLATFORM.length)
	];
	return { platform: PLATFORM, card: CARD, toPicture: fromFourPoints(from, to)! };
}

/** The empty dock: table colour with the platform on it. */
export function paintDock(scene: Scene, dock: Dock): Picture {
	const { width, height, platform = [60, 150, 170], table = [90, 90, 100] } = scene;
	const data = new Uint8Array(width * height * 4);
	const back = invert(dock.toPicture);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const p = apply(back, x + 0.5, y + 0.5);
			const on = p.x >= 0 && p.y >= 0 && p.x <= PLATFORM.width && p.y <= PLATFORM.length;
			const c = on ? platform : table;
			const o = (y * width + x) * 4;
			data[o] = c[0];
			data[o + 1] = c[1];
			data[o + 2] = c[2];
			data[o + 3] = 255;
		}
	}
	return { data, width, height };
}

export interface Placed {
	/** The card's top left corner on the platform, mm. Default: centred, against the end stop. */
	x?: number;
	y?: number;
	/** Turned around its own middle, degrees. */
	angle?: number;
	/** How the print lies on the card: 180 = upside down, 90 and 270 = a battlefield. */
	turn?: 0 | 180 | 90 | 270;
	/** A plain card: face colour and border colour. */
	colour?: [number, number, number];
	border?: [number, number, number];
	/** Or a photo of a real card, with the matrix from the print's own millimetres to photo pixels. */
	photo?: Picture;
	layoutToPhoto?: Matrix;
}

/** Paints one card into a dock picture (changes the picture). */
export function paintCard(frame: Picture, dock: Dock, card: Placed): void {
	const W = CARD.width;
	const L = CARD.length;
	const x0 = card.x ?? (PLATFORM.width - W) / 2;
	const y0 = card.y ?? PLATFORM.length - L;
	const a = ((card.angle ?? 0) * Math.PI) / 180;
	const cos = Math.cos(a);
	const sin = Math.sin(a);
	const turn = card.turn ?? 0;
	const back = invert(dock.toPicture);
	const colour = card.colour ?? [40, 40, 60];
	const border = card.border ?? colour;
	const radius = 3;
	const taps = 3;
	const data = frame.data;
	for (let y = 0; y < frame.height; y++) {
		for (let x = 0; x < frame.width; x++) {
			let r = 0;
			let g = 0;
			let b = 0;
			let n = 0;
			for (let ty = 0; ty < taps; ty++) {
				for (let tx = 0; tx < taps; tx++) {
					const p = apply(back, x + (tx + 0.5) / taps, y + (ty + 0.5) / taps);
					// Into the card's own millimetres: undo its turn around its middle.
					const dx = p.x - (x0 + W / 2);
					const dy = p.y - (y0 + L / 2);
					const cx = dx * cos + dy * sin + W / 2;
					const cy = -dx * sin + dy * cos + L / 2;
					if (cx < 0 || cy < 0 || cx > W || cy > L) continue;
					// Round corners.
					const ex = Math.min(cx, W - cx);
					const ey = Math.min(cy, L - cy);
					if (ex < radius && ey < radius && Math.hypot(radius - ex, radius - ey) > radius) continue;
					n++;
					if (card.photo && card.layoutToPhoto) {
						const [lx, ly] = turn === 0 ? [cx, cy] : turn === 180 ? [W - cx, L - cy] : turn === 90 ? [cy, W - cx] : [L - cy, cx];
						const q = apply(card.layoutToPhoto, lx, ly);
						const px = Math.min(card.photo.width - 1, Math.max(0, Math.round(q.x - 0.5)));
						const py = Math.min(card.photo.height - 1, Math.max(0, Math.round(q.y - 0.5)));
						const i = (py * card.photo.width + px) * 4;
						r += card.photo.data[i];
						g += card.photo.data[i + 1];
						b += card.photo.data[i + 2];
					} else {
						const c = Math.min(ex, ey) < 2.5 ? border : colour;
						r += c[0];
						g += c[1];
						b += c[2];
					}
				}
			}
			if (!n) continue;
			const o = (y * frame.width + x) * 4;
			const all = taps * taps;
			data[o] = (r + data[o] * (all - n)) / all;
			data[o + 1] = (g + data[o + 1] * (all - n)) / all;
			data[o + 2] = (b + data[o + 2] * (all - n)) / all;
		}
	}
}

/** Camera noise: every channel of every pixel moved by up to ±amount. Repeatable. */
export function addNoise(pic: Picture, amount: number, seed = 1): void {
	let s = seed;
	for (let i = 0; i < pic.data.length; i++) {
		if (i % 4 === 3) continue;
		s = (s * 1103515245 + 12345) & 0x7fffffff;
		pic.data[i] = Math.min(255, Math.max(0, pic.data[i] + ((s / 0x7fffffff) * 2 - 1) * amount));
	}
}

/** Where the code line starts on a card, measured on the clean test photos (box start, line middle). */
export const CODE_AT = { x: 3.3, fromBottom: 2.9, boxHeight: 2.22 };

/**
 * From where a photo's code line was found to the whole card: the matrix from the print's own
 * millimetres to photo pixels. The scale comes from the height of the line's box (±10 %).
 */
export function layoutFromCode(box: Box, flip: boolean, sideways: boolean): Matrix {
	const angle = box.angle + (flip ? Math.PI : 0);
	const k = box.h / CODE_AT.boxHeight;
	const sx = box.cx - (Math.cos(angle) * box.w) / 2;
	const sy = box.cy - (Math.sin(angle) * box.w) / 2;
	const ax = CODE_AT.x;
	const ay = (sideways ? CARD.width : CARD.length) - CODE_AT.fromBottom;
	const m = similarity(k, angle, 0, 0);
	const at = apply(m, ax, ay);
	return similarity(k, angle, sx - at.x, sy - at.y);
}

import { INK, SHEET, templateShapes } from './template';

/** Paints the paper template onto the platform of a dock picture (changes the picture). */
export function paintTemplate(frame: Picture, dock: Dock, light = 1): void {
	const back = invert(dock.toPicture);
	const shapes = templateShapes();
	const paper = [245, 245, 240].map((v) => v * light);
	const ink = INK.map((v) => v * light);
	const taps = 2;
	// Only the part of the picture the sheet covers.
	const edge = [apply(dock.toPicture, 0, 0), apply(dock.toPicture, SHEET.width, 0), apply(dock.toPicture, SHEET.width, SHEET.length), apply(dock.toPicture, 0, SHEET.length)];
	const x0 = Math.max(0, Math.floor(Math.min(...edge.map((e) => e.x))));
	const x1 = Math.min(frame.width, Math.ceil(Math.max(...edge.map((e) => e.x))) + 1);
	const y0 = Math.max(0, Math.floor(Math.min(...edge.map((e) => e.y))));
	const y1 = Math.min(frame.height, Math.ceil(Math.max(...edge.map((e) => e.y))) + 1);
	for (let y = y0; y < y1; y++) {
		for (let x = x0; x < x1; x++) {
			let r = 0;
			let g = 0;
			let b = 0;
			let n = 0;
			for (let ty = 0; ty < taps; ty++) {
				for (let tx = 0; tx < taps; tx++) {
					const p = apply(back, x + (tx + 0.5) / taps, y + (ty + 0.5) / taps);
					if (p.x < 0 || p.y < 0 || p.x > SHEET.width || p.y > SHEET.length) continue;
					let dark = false;
					for (const s of shapes) {
						if (s.kind === 'circle') dark ||= Math.hypot(p.x - s.x, p.y - s.y) <= s.r;
						else if (s.kind === 'rect') {
							const w = (s.width ?? 0.2) / 2;
							const inside = p.x >= s.x - w && p.x <= s.x + s.w + w && p.y >= s.y - w && p.y <= s.y + s.h + w;
							const core = p.x > s.x + w && p.x < s.x + s.w - w && p.y > s.y + w && p.y < s.y + s.h - w;
							dark ||= inside && !core;
						} else if (s.kind === 'line') {
							const dx = s.x2 - s.x1;
							const dy = s.y2 - s.y1;
							const t = Math.min(1, Math.max(0, ((p.x - s.x1) * dx + (p.y - s.y1) * dy) / (dx * dx + dy * dy)));
							dark ||= Math.hypot(p.x - s.x1 - t * dx, p.y - s.y1 - t * dy) <= (s.width ?? 0.2) / 2;
						} else {
							// Words: a grey band about as dark as small print looks from afar.
							const half = s.text.length * s.size * 0.25;
							if (Math.abs(p.x - s.x) < half && p.y < s.y && p.y > s.y - s.size * 0.7 && Math.floor(p.x * 2) % 2 === 0) dark = true;
						}
					}
					const c = dark ? ink : paper;
					r += c[0];
					g += c[1];
					b += c[2];
					n++;
				}
			}
			if (!n) continue;
			const o = (y * frame.width + x) * 4;
			const all = taps * taps;
			frame.data[o] = (r + frame.data[o] * (all - n)) / all;
			frame.data[o + 1] = (g + frame.data[o + 1] * (all - n)) / all;
			frame.data[o + 2] = (b + frame.data[o + 2] * (all - n)) / all;
		}
	}
}
