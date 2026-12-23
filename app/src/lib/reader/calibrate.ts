// Setting up the dock: finds the paper template's four round marks in a camera picture and
// answers with the matrix from platform millimetres to picture pixels.
import { CARD, PLATFORM, type Dock } from './geometry';
import { fromFourPoints, type Point } from './plane';
import type { Picture } from './reader';
import { MARKS } from './template';

export interface Mark extends Point {
	/** Pixels the mark covers. */
	area: number;
}

export interface Calibration {
	dock: Dock;
	/** The marks in the picture, in the order of MARKS (big one first). */
	marks: Mark[];
	/** Pixels per millimetre at the platform's middle. */
	pxPerMm: number;
}

/** Brightness 0..255 of a shrunk copy: longest side at most `side`. */
function grey(pic: Picture, side: number): { data: Uint8Array; width: number; height: number; scale: number } {
	const scale = Math.max(1, Math.ceil(Math.max(pic.width, pic.height) / side));
	const width = Math.floor(pic.width / scale);
	const height = Math.floor(pic.height / scale);
	const data = new Uint8Array(width * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			let sum = 0;
			for (let yy = 0; yy < scale; yy++) {
				let p = ((y * scale + yy) * pic.width + x * scale) * 4;
				for (let xx = 0; xx < scale; xx++, p += 4) sum += pic.data[p] * 2 + pic.data[p + 1] * 5 + pic.data[p + 2];
			}
			data[y * width + x] = sum / (8 * scale * scale);
		}
	}
	return { data, width, height, scale };
}

/** The brightness that best splits the picture into dark and bright (Otsu's rule). */
function split(data: Uint8Array): number {
	const counts = new Float64Array(256);
	for (const v of data) counts[v]++;
	let total = 0;
	for (let i = 0; i < 256; i++) total += i * counts[i];
	let below = 0;
	let sumBelow = 0;
	let best = 0;
	let bestAt = 127;
	for (let t = 0; t < 256; t++) {
		below += counts[t];
		sumBelow += t * counts[t];
		const above = data.length - below;
		if (!below || !above) continue;
		const diff = sumBelow / below - (total - sumBelow) / above;
		const score = below * above * diff * diff;
		if (score > best) {
			best = score;
			bestAt = t;
		}
	}
	return bestAt;
}

/** Dark, round blobs with bright paper around them. */
export function roundBlobs(pic: Picture, side = 960): Mark[] {
	const g = grey(pic, side);
	const { width: W, height: H, data } = g;
	const limit = split(data);
	const seen = new Uint8Array(W * H);
	const stack = new Int32Array(W * H);
	const out: Mark[] = [];
	for (let start = 0; start < data.length; start++) {
		if (seen[start] || data[start] > limit) continue;
		let top = 0;
		let count = 0;
		let sx = 0;
		let sy = 0;
		let minX = W;
		let maxX = 0;
		let minY = H;
		let maxY = 0;
		stack[top++] = start;
		seen[start] = 1;
		while (top) {
			const p = stack[--top];
			const x = p % W;
			const y = (p - x) / W;
			count++;
			sx += x;
			sy += y;
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
			for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W]) {
				if (q >= 0 && q < data.length && !seen[q] && data[q] <= limit) {
					seen[q] = 1;
					stack[top++] = q;
				}
			}
		}
		const bw = maxX - minX + 1;
		const bh = maxY - minY + 1;
		if (count < 20 || bw / bh > 1.6 || bh / bw > 1.6) continue;
		// A disc fills 79 % of the square around it.
		const fill = count / (bw * bh);
		if (fill < 0.62 || fill > 0.92) continue;
		// Bright all around, at 1.7 times the radius.
		const cx = sx / count;
		const cy = sy / count;
		const ring = (Math.max(bw, bh) / 2) * 1.7;
		let bright = 0;
		for (let i = 0; i < 16; i++) {
			const x = Math.round(cx + Math.cos((i * Math.PI) / 8) * ring);
			const y = Math.round(cy + Math.sin((i * Math.PI) / 8) * ring);
			if (x >= 0 && y >= 0 && x < W && y < H && data[y * W + x] > limit) bright++;
		}
		if (bright < 14) continue;
		out.push({ x: (cx + 0.5) * g.scale, y: (cy + 0.5) * g.scale, area: count * g.scale * g.scale });
	}
	return out;
}

/** Four blobs that lie like the template's marks: three alike, one bigger, on a 52 × 78 rectangle. */
export function pickMarks(blobs: Mark[]): Mark[] | null {
	const list = [...blobs].sort((a, b) => b.area - a.area).slice(0, 14);
	const wantRatio = (MARKS[0].y - MARKS[1].y) / (MARKS[2].x - MARKS[1].x);
	const wantArea = (MARKS[0].d / MARKS[1].d) ** 2;
	let best: { score: number; marks: Mark[] } | null = null;
	const n = list.length;
	for (let a = 0; a < n; a++)
		for (let b = a + 1; b < n; b++)
			for (let c = b + 1; c < n; c++)
				for (let d = c + 1; d < n; d++) {
					const four = [list[a], list[b], list[c], list[d]];
					const mx = (four[0].x + four[1].x + four[2].x + four[3].x) / 4;
					const my = (four[0].y + four[1].y + four[2].y + four[3].y) / 4;
					// Clockwise on the screen.
					four.sort((p, q) => Math.atan2(p.y - my, p.x - mx) - Math.atan2(q.y - my, q.x - mx));
					// The big one first (the list is sorted by size, so it is list[a]).
					const big = four.indexOf(list[a]);
					const m = [0, 1, 2, 3].map((i) => four[(big + i) % 4]);
					const small = [m[1].area, m[2].area, m[3].area];
					const mean = (small[0] + small[1] + small[2]) / 3;
					if (Math.max(...small) > mean * 1.6 || Math.min(...small) < mean / 1.6) continue;
					const areaRatio = m[0].area / mean;
					if (areaRatio < wantArea / 1.7 || areaRatio > wantArea * 1.7) continue;
					const len = (p: Mark, q: Mark) => Math.hypot(p.x - q.x, p.y - q.y);
					// Sides: big→1 runs along the platform, 1→2 across, 2→3 along, 3→big across.
					const along = [len(m[0], m[1]), len(m[2], m[3])];
					const across = [len(m[1], m[2]), len(m[3], m[0])];
					const pair = (v: number[]) => Math.abs(v[0] - v[1]) / Math.max(v[0], v[1]);
					if (pair(along) > 0.3 || pair(across) > 0.3) continue;
					const ratio = (along[0] + along[1]) / (across[0] + across[1]);
					const off = Math.abs(ratio / wantRatio - 1);
					if (off > 0.3) continue;
					const score = off + pair(along) + pair(across) + Math.abs(areaRatio / wantArea - 1) * 0.2;
					if (!best || score < best.score) best = { score, marks: m };
				}
	return best?.marks ?? null;
}

/** The dock from four points in the picture, in the order of MARKS. */
export function dockFromMarks(marks: Point[]): Dock | null {
	const toPicture = fromFourPoints(MARKS, marks);
	return toPicture ? { platform: PLATFORM, card: CARD, toPicture } : null;
}

/** Finds the template in a camera picture. Null: the four marks were not found. */
export function calibrate(pic: Picture): Calibration | null {
	const marks = pickMarks(roundBlobs(pic));
	if (!marks) return null;
	const dock = dockFromMarks(marks);
	if (!dock) return null;
	const along = Math.hypot(marks[0].x - marks[1].x, marks[0].y - marks[1].y) / (MARKS[0].y - MARKS[1].y);
	const across = Math.hypot(marks[1].x - marks[2].x, marks[1].y - marks[2].y) / (MARKS[2].x - MARKS[1].x);
	return { dock, marks, pxPerMm: (along + across) / 2 };
}
