// A flat surface seen by a camera: going between millimetres on the surface and pixels in the
// picture. Four known points are enough (the corner marks of the paper template).
import type { Picture } from './reader';

export interface Point {
	x: number;
	y: number;
}

/** 3 × 3 matrix, row by row. Maps (x, y, 1) to (X·w, Y·w, w). */
export type Matrix = number[];

/** The matrix that maps four points onto four others. Null if the points lie on one line. */
export function fromFourPoints(from: Point[], to: Point[]): Matrix | null {
	// Eight equations for the eight unknown entries (the ninth is 1).
	const a: number[][] = [];
	for (let i = 0; i < 4; i++) {
		const { x, y } = from[i];
		const { x: X, y: Y } = to[i];
		a.push([x, y, 1, 0, 0, 0, -X * x, -X * y, X]);
		a.push([0, 0, 0, x, y, 1, -Y * x, -Y * y, Y]);
	}
	for (let col = 0; col < 8; col++) {
		let best = col;
		for (let row = col + 1; row < 8; row++) if (Math.abs(a[row][col]) > Math.abs(a[best][col])) best = row;
		if (Math.abs(a[best][col]) < 1e-9) return null;
		[a[col], a[best]] = [a[best], a[col]];
		for (let row = 0; row < 8; row++) {
			if (row === col) continue;
			const f = a[row][col] / a[col][col];
			if (f === 0) continue;
			for (let k = col; k < 9; k++) a[row][k] -= f * a[col][k];
		}
	}
	return [...a.map((row, i) => row[8] / row[i]), 1];
}

export function apply(m: Matrix, x: number, y: number): Point {
	const w = m[6] * x + m[7] * y + m[8];
	return { x: (m[0] * x + m[1] * y + m[2]) / w, y: (m[3] * x + m[4] * y + m[5]) / w };
}

export function multiply(a: Matrix, b: Matrix): Matrix {
	const out = new Array<number>(9);
	for (let r = 0; r < 3; r++) {
		for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
	}
	return out;
}

export function invert(m: Matrix): Matrix {
	const [a, b, c, d, e, f, g, h, i] = m;
	const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
	return [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map(
		(v) => v / det
	);
}

/** Move by (tx, ty), after turning by `angle` (radians) and scaling by `scale`. */
export function similarity(scale: number, angle: number, tx: number, ty: number): Matrix {
	const c = Math.cos(angle) * scale;
	const s = Math.sin(angle) * scale;
	return [c, -s, tx, s, c, ty, 0, 0, 1];
}

/**
 * A straightened view of part of the surface. `toPicture` maps surface millimetres to picture
 * pixels. The view shows the rectangle that starts at (left, top), `width` × `height` mm, at
 * `pxPerMm`. `turn` (radians) turns the rectangle around its own middle first, so text that
 * lies upside down or sideways on the surface can be cut out upright.
 * Parts outside the picture are filled with `fill`.
 */
export function straighten(
	pic: Picture,
	toPicture: Matrix,
	left: number,
	top: number,
	width: number,
	height: number,
	pxPerMm: number,
	turn = 0,
	fill: [number, number, number] = [128, 128, 128]
): Picture {
	const W = Math.max(1, Math.round(width * pxPerMm));
	const H = Math.max(1, Math.round(height * pxPerMm));
	const out = new Uint8Array(W * H * 4);
	const src = pic.data;
	const cx = left + width / 2;
	const cy = top + height / 2;
	const cos = Math.cos(turn);
	const sin = Math.sin(turn);
	// How many picture pixels one view pixel covers, to average when the view is the smaller one.
	const p0 = apply(toPicture, cx, cy);
	const p1 = apply(toPicture, cx + 1, cy);
	const step = Math.hypot(p1.x - p0.x, p1.y - p0.y) / pxPerMm;
	const taps = Math.min(4, Math.max(1, Math.round(step)));
	for (let y = 0; y < H; y++) {
		for (let x = 0; x < W; x++) {
			let r = 0;
			let g = 0;
			let b = 0;
			let n = 0;
			for (let ty = 0; ty < taps; ty++) {
				for (let tx = 0; tx < taps; tx++) {
					const u = (x + (tx + 0.5) / taps) / pxPerMm - width / 2;
					const v = (y + (ty + 0.5) / taps) / pxPerMm - height / 2;
					const p = apply(toPicture, cx + u * cos - v * sin, cy + u * sin + v * cos);
					const fx = p.x - 0.5;
					const fy = p.y - 0.5;
					const x0 = Math.floor(fx);
					const y0 = Math.floor(fy);
					if (x0 < 0 || y0 < 0 || x0 >= pic.width - 1 || y0 >= pic.height - 1) continue;
					const ax = fx - x0;
					const ay = fy - y0;
					const i = (y0 * pic.width + x0) * 4;
					const j = i + pic.width * 4;
					const w00 = (1 - ax) * (1 - ay);
					const w10 = ax * (1 - ay);
					const w01 = (1 - ax) * ay;
					const w11 = ax * ay;
					r += src[i] * w00 + src[i + 4] * w10 + src[j] * w01 + src[j + 4] * w11;
					g += src[i + 1] * w00 + src[i + 5] * w10 + src[j + 1] * w01 + src[j + 5] * w11;
					b += src[i + 2] * w00 + src[i + 6] * w10 + src[j + 2] * w01 + src[j + 6] * w11;
					n++;
				}
			}
			const o = (y * W + x) * 4;
			// A pixel counts as outside when most of it is.
			if (n * 2 < taps * taps) {
				out[o] = fill[0];
				out[o + 1] = fill[1];
				out[o + 2] = fill[2];
			} else {
				out[o] = r / n;
				out[o + 1] = g / n;
				out[o + 2] = b / n;
			}
			out[o + 3] = 255;
		}
	}
	return { data: out, width: W, height: H };
}
