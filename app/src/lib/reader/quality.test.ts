import { describe, expect, it } from 'vitest';
import { calibrate } from './calibrate';
import { edgeWidth, heightAdvice, heightGuess, light, sharpness } from './quality';
import type { Picture } from './reader';
import { paintDock, paintTemplate, sceneDock, type Scene } from './testkit';

/** Blurs a picture with a box of the given half-width, twice (close to a soft lens). */
function blur(pic: Picture, half: number): Picture {
	let src = pic.data;
	for (let pass = 0; pass < 2; pass++) {
		for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
			const out = new Uint8Array(src.length);
			for (let y = 0; y < pic.height; y++) {
				for (let x = 0; x < pic.width; x++) {
					for (let c = 0; c < 3; c++) {
						let sum = 0;
						let n = 0;
						for (let k = -half; k <= half; k++) {
							const xx = x + k * dx;
							const yy = y + k * dy;
							if (xx < 0 || yy < 0 || xx >= pic.width || yy >= pic.height) continue;
							sum += src[(yy * pic.width + xx) * 4 + c];
							n++;
						}
						out[(y * pic.width + x) * 4 + c] = sum / n;
					}
					out[(y * pic.width + x) * 4 + 3] = 255;
				}
			}
			src = out;
		}
	}
	return { data: src, width: pic.width, height: pic.height };
}

const scene: Scene = { width: 900, height: 1200, pxPerMm: 10 };
function template(s: Scene = scene) {
	const dock = sceneDock(s);
	const pic = paintDock(s, dock);
	paintTemplate(pic, dock);
	return { pic, dock };
}

describe('sharpness', { timeout: 60_000 }, () => {
	it('a blurred picture has wider edges than a sharp one', () => {
		const { pic } = template();
		const found = calibrate(pic)!;
		expect(found).not.toBeNull();
		const sharp = sharpness(pic, found)!;
		const soft = sharpness(blur(pic, 2), calibrate(blur(pic, 2))!)!;
		const softer = sharpness(blur(pic, 5), calibrate(blur(pic, 5))!)!;
		expect(sharp).toBeLessThan(0.2);
		expect(soft).toBeGreaterThan(sharp * 1.5);
		expect(softer).toBeGreaterThan(soft * 1.5);
	});

	it('no edge, no number', () => {
		const flat: Picture = { data: new Uint8Array(100 * 100 * 4).fill(128), width: 100, height: 100 };
		expect(edgeWidth(flat, { x: 50, y: 50 }, 20)).toBeNull();
	});
});

describe('light', () => {
	it('counts burnt-out and black pixels', () => {
		const data = new Uint8Array(10 * 10 * 4).fill(120);
		for (let i = 0; i < 20; i++) data.fill(255, i * 4, i * 4 + 4);
		for (let i = 20; i < 25; i++) data.fill(0, i * 4, i * 4 + 3);
		const l = light({ data, width: 10, height: 10 });
		expect(l.glare).toBeCloseTo(0.2);
		expect(l.dark).toBeCloseTo(0.05);
		expect(l.mean).toBeGreaterThan(120);
	});
});

describe('height advice', () => {
	const advise = (s: Scene) => heightAdvice(sceneDock(s), s.pxPerMm, s.width, s.height);
	it('good when the platform fills the picture at 10 px/mm or more', () => {
		expect(advise({ width: 900, height: 1200, pxPerMm: 11 }).move).toBe('stay');
	});
	it('lower when the card is small in the picture', () => {
		expect(advise({ width: 900, height: 1200, pxPerMm: 6 }).move).toBe('lower');
		expect(advise({ width: 900, height: 1200, pxPerMm: 9 }).text).toMatch(/Nearly/);
	});
	it('raise when the platform does not fit', () => {
		expect(advise({ width: 900, height: 1200, pxPerMm: 14 }).move).toBe('raise');
	});
	it('centre when it would fit but lies at the edge', () => {
		const s: Scene = { width: 1200, height: 1600, pxPerMm: 11 };
		const dock = sceneDock(s);
		const m = [...dock.toPicture];
		m[2] += 250; // shoved to the right
		expect(heightAdvice({ ...dock, toPicture: m }, 11, s.width, s.height).move).toBe('centre');
	});
	it('guesses the height', () => {
		// 3840 px at 12 px/mm = 320 mm seen; at 68 degrees that is about 237 mm up.
		expect(heightGuess(12, 3840)).toBeGreaterThan(220);
		expect(heightGuess(12, 3840)).toBeLessThan(250);
	});
});
