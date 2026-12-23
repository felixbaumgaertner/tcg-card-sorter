import { describe, expect, it } from 'vitest';
import { apply, fromFourPoints, invert, multiply, similarity, straighten } from './plane';

describe('plane', () => {
	const from = [
		{ x: 0, y: 0 },
		{ x: 66, y: 0 },
		{ x: 66, y: 92 },
		{ x: 0, y: 92 }
	];
	const to = [
		{ x: 310, y: 120 },
		{ x: 905, y: 140 },
		{ x: 960, y: 1010 },
		{ x: 270, y: 980 }
	];

	it('maps four points onto four others, and back', () => {
		const m = fromFourPoints(from, to)!;
		const back = invert(m);
		for (let i = 0; i < 4; i++) {
			const p = apply(m, from[i].x, from[i].y);
			expect(p.x).toBeCloseTo(to[i].x, 6);
			expect(p.y).toBeCloseTo(to[i].y, 6);
			const q = apply(back, to[i].x, to[i].y);
			expect(q.x).toBeCloseTo(from[i].x, 6);
			expect(q.y).toBeCloseTo(from[i].y, 6);
		}
		const id = multiply(m, back);
		expect(id[0] / id[8]).toBeCloseTo(1, 9);
		expect(id[1] / id[8]).toBeCloseTo(0, 9);
	});

	it('refuses points on one line', () => {
		const line = [0, 1, 2, 3].map((i) => ({ x: i, y: i }));
		expect(fromFourPoints(line, to)).toBeNull();
	});

	it('cuts out a straightened, turned view', () => {
		// 100 × 100 picture, left half red, right half blue; top quarter brighter in green.
		const data = new Uint8Array(100 * 100 * 4);
		for (let y = 0; y < 100; y++) {
			for (let x = 0; x < 100; x++) {
				const o = (y * 100 + x) * 4;
				data[o] = x < 50 ? 255 : 0;
				data[o + 1] = y < 25 ? 200 : 0;
				data[o + 2] = x < 50 ? 0 : 255;
				data[o + 3] = 255;
			}
		}
		const pic = { data, width: 100, height: 100 };
		// Surface in "mm" = pixels / 2.
		const m = similarity(2, 0, 0, 0);
		const view = straighten(pic, m, 10, 10, 30, 30, 1);
		expect(view.width).toBe(30);
		const px = (v: typeof view, x: number, y: number) => [...v.data.slice((y * v.width + x) * 4, (y * v.width + x) * 4 + 3)];
		expect(px(view, 5, 20)).toEqual([255, 0, 0]);
		expect(px(view, 25, 20)).toEqual([0, 0, 255]);
		expect(px(view, 5, 0)).toEqual([255, 200, 0]);
		// Turned half round: left and right, top and bottom swap.
		const flipped = straighten(pic, m, 10, 10, 30, 30, 1, Math.PI);
		expect(px(flipped, 5, 20)).toEqual([0, 0, 255]);
		expect(px(flipped, 25, 29)).toEqual([255, 200, 0]);
		// Outside the picture: the fill colour.
		const out = straighten(pic, m, -20, -20, 10, 10, 1, 0, [1, 2, 3]);
		expect(px(out, 3, 3)).toEqual([1, 2, 3]);
	});
});
