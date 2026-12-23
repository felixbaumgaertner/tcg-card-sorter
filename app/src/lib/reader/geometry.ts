// Does the card lie right? Checked in the same camera picture the code is read from, with plain
// picture arithmetic (no model): is a card there, is it crooked, does it reach the end stop, and
// is a second card peeking out from under it.
//
// What this cannot see: two cards lying exactly on top of each other.
//
// How: the platform is cut out of the picture and straightened to a small top view (a few pixels
// per millimetre). Every pixel that does not look like the empty platform counts as "card". The
// smallest rectangle around those pixels is then compared with a card's size and place.
import { apply, straighten, type Matrix, type Point } from './plane';
import type { Picture } from './reader';

/** Sizes in millimetres. x runs across the platform, y along it; the end stop is at y = length. */
export interface Dock {
	platform: { width: number; length: number };
	card: { width: number; length: number };
	/** Platform millimetres to picture pixels. */
	toPicture: Matrix;
}

export const PLATFORM = { width: 66, length: 92 };
export const CARD = { width: 63, length: 88 };

export interface GeometrySettings {
	/** Resolution of the top view. */
	pxPerMm: number;
	/** How far around the platform the top view looks, in mm. Needs a picture of the empty dock to be useful. */
	margin: number;
	/** A pixel is "card" if its colour is further than this from the empty platform (0..441). */
	colourDistance: number;
	/** Below this share of a card's area there is no card. */
	minShare: number;
	/** Crooked above this angle, in degrees. */
	maxAngle: number;
	/** Short: the card's end is further than this from the end stop, in mm. */
	maxGap: number;
	/** Off to the side by more than this, in mm. */
	maxSide: number;
	/** Double: the outline is longer or wider than one card by more than this, in mm. */
	maxExtra: number;
	/** Double: the outline fills less than this share of its rectangle (two cards at an angle). */
	minFill: number;
}

export const defaultGeometry: GeometrySettings = {
	pxPerMm: 4,
	margin: 3,
	colourDistance: 60,
	minShare: 0.5,
	maxAngle: 2,
	maxGap: 1.5,
	maxSide: 2.5,
	maxExtra: 1.5,
	minFill: 0.96
};

export type Fault = 'absent' | 'crooked' | 'short' | 'offside' | 'double';

export interface Geometry {
	faults: Fault[];
	ok: boolean;
	/** Share of one card's area that looks like card. */
	share: number;
	/** The rest is only set when something was found. Angle in degrees, 0 = straight. */
	angle: number;
	/** Distance from the card's far end to the end stop, mm. Negative: over the stop. */
	gap: number;
	/** Middle of the card off the platform's middle line, mm. */
	side: number;
	/** Size of the rectangle around everything found, mm. */
	width: number;
	length: number;
	/** Share of that rectangle that the outline fills. */
	fill: number;
	/** The rectangle's corners in platform mm, for drawing. */
	corners: Point[];
}

/** What the empty platform looks like: one colour, or a top view taken when it was empty. */
export type Empty = [number, number, number] | Picture;

/** The top view the checks work on. Take one of the empty dock and pass it as `empty`. */
export function topView(pic: Picture, dock: Dock, settings: GeometrySettings = defaultGeometry): Picture {
	const m = settings.margin;
	return straighten(pic, dock.toPicture, -m, -m, dock.platform.width + 2 * m, dock.platform.length + 2 * m, settings.pxPerMm);
}

/** The usual colour of a picture: the middle value of each channel. */
export function medianColour(pic: Picture): [number, number, number] {
	const out: number[] = [];
	for (let ch = 0; ch < 3; ch++) {
		const counts = new Uint32Array(256);
		for (let i = ch; i < pic.data.length; i += 4) counts[pic.data[i]]++;
		let seen = 0;
		let v = 0;
		while (seen + counts[v] < pic.data.length / 8) seen += counts[v++];
		out.push(v);
	}
	return out as [number, number, number];
}

export interface Outline {
	/** Pixels in the biggest blob. */
	pixels: number;
	cx: number;
	cy: number;
	/** Short side and long side of the smallest rectangle around the blob. */
	width: number;
	length: number;
	/** Direction of the long side against "straight down the picture", radians, -π/2..π/2. */
	angle: number;
	/** Area of the blob's outline (holes filled, dents bridged). */
	hullArea: number;
	corners: Point[];
}

/** The biggest connected blob of a yes/no picture and the smallest rectangle around it. */
export function outline(mask: Uint8Array, W: number, H: number): Outline | null {
	// Biggest blob.
	const label = new Int32Array(W * H);
	const stack = new Int32Array(W * H);
	let bestLabel = 0;
	let bestCount = 0;
	let next = 0;
	for (let start = 0; start < mask.length; start++) {
		if (!mask[start] || label[start]) continue;
		const id = ++next;
		let count = 0;
		let top = 0;
		stack[top++] = start;
		label[start] = id;
		while (top) {
			const p = stack[--top];
			count++;
			const x = p % W;
			if (x > 0 && mask[p - 1] && !label[p - 1]) (label[p - 1] = id), (stack[top++] = p - 1);
			if (x < W - 1 && mask[p + 1] && !label[p + 1]) (label[p + 1] = id), (stack[top++] = p + 1);
			if (p >= W && mask[p - W] && !label[p - W]) (label[p - W] = id), (stack[top++] = p - W);
			if (p < W * (H - 1) && mask[p + W] && !label[p + W]) (label[p + W] = id), (stack[top++] = p + W);
		}
		if (count > bestCount) {
			bestCount = count;
			bestLabel = id;
		}
	}
	if (!bestCount) return null;

	// Its outline: leftmost and rightmost pixel of every row, as pixel corners.
	const pts: Point[] = [];
	for (let y = 0; y < H; y++) {
		let lo = -1;
		let hi = -1;
		for (let x = 0; x < W; x++) {
			if (label[y * W + x] === bestLabel) {
				if (lo < 0) lo = x;
				hi = x;
			}
		}
		if (lo >= 0) pts.push({ x: lo, y }, { x: lo, y: y + 1 }, { x: hi + 1, y }, { x: hi + 1, y: y + 1 });
	}
	const hull = convexHull(pts);
	let hullArea = 0;
	for (let i = 0; i < hull.length; i++) {
		const a = hull[i];
		const b = hull[(i + 1) % hull.length];
		hullArea += a.x * b.y - b.x * a.y;
	}
	hullArea = Math.abs(hullArea) / 2;

	// Smallest rectangle: one of its sides lies along one side of the outline.
	let best: { area: number; ux: number; uy: number; minU: number; maxU: number; minV: number; maxV: number } | null = null;
	for (let i = 0; i < hull.length; i++) {
		const a = hull[i];
		const b = hull[(i + 1) % hull.length];
		const len = Math.hypot(b.x - a.x, b.y - a.y);
		if (len < 1e-9) continue;
		const ux = (b.x - a.x) / len;
		const uy = (b.y - a.y) / len;
		let minU = Infinity;
		let maxU = -Infinity;
		let minV = Infinity;
		let maxV = -Infinity;
		for (const p of hull) {
			const u = p.x * ux + p.y * uy;
			const v = -p.x * uy + p.y * ux;
			if (u < minU) minU = u;
			if (u > maxU) maxU = u;
			if (v < minV) minV = v;
			if (v > maxV) maxV = v;
		}
		const area = (maxU - minU) * (maxV - minV);
		if (!best || area < best.area) best = { area, ux, uy, minU, maxU, minV, maxV };
	}
	if (!best) return null;
	let { ux, uy } = best;
	let du = best.maxU - best.minU;
	let dv = best.maxV - best.minV;
	const midU = (best.minU + best.maxU) / 2;
	const midV = (best.minV + best.maxV) / 2;
	const cx = midU * ux - midV * uy;
	const cy = midU * uy + midV * ux;
	const corner = (su: number, sv: number): Point => ({
		x: cx + (su * du * ux) / 2 - (sv * dv * uy) / 2,
		y: cy + (su * du * uy) / 2 + (sv * dv * ux) / 2
	});
	const corners = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
	// Make u the long side.
	if (du < dv) {
		[du, dv] = [dv, du];
		[ux, uy] = [-uy, ux];
	}
	// Angle of the long side against straight down, folded into -90..90 degrees.
	let angle = Math.atan2(-ux, uy);
	if (angle > Math.PI / 2) angle -= Math.PI;
	if (angle <= -Math.PI / 2) angle += Math.PI;
	return { pixels: bestCount, cx, cy, width: dv, length: du, angle, hullArea, corners };
}

function convexHull(points: Point[]): Point[] {
	const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
	const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
	const lower: Point[] = [];
	for (const q of p) {
		while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
		lower.push(q);
	}
	const upper: Point[] = [];
	for (let i = p.length - 1; i >= 0; i--) {
		const q = p[i];
		while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
		upper.push(q);
	}
	lower.pop();
	upper.pop();
	return lower.concat(upper);
}

/** Yes/no picture: which pixels do not look like the empty platform. */
export function cardMask(view: Picture, empty: Empty, colourDistance: number): Uint8Array {
	const n = view.width * view.height;
	const mask = new Uint8Array(n);
	const flat = Array.isArray(empty) ? empty : null;
	const ref = flat ? null : (empty as Picture);
	if (ref && (ref.width !== view.width || ref.height !== view.height)) throw new Error('The picture of the empty dock has another size.');
	const limit = colourDistance * colourDistance;
	for (let i = 0, p = 0; i < n; i++, p += 4) {
		const dr = view.data[p] - (flat ? flat[0] : ref!.data[p]);
		const dg = view.data[p + 1] - (flat ? flat[1] : ref!.data[p + 1]);
		const db = view.data[p + 2] - (flat ? flat[2] : ref!.data[p + 2]);
		if (dr * dr + dg * dg + db * db > limit) mask[i] = 1;
	}
	return mask;
}

/** All checks on one camera picture. */
export function checkCard(pic: Picture, dock: Dock, empty: Empty, settings: GeometrySettings = defaultGeometry): Geometry {
	return checkTopView(topView(pic, dock, settings), dock, empty, settings);
}

export function checkTopView(view: Picture, dock: Dock, empty: Empty, settings: GeometrySettings = defaultGeometry): Geometry {
	const s = settings.pxPerMm;
	const mask = cardMask(view, empty, settings.colourDistance);
	if (Array.isArray(empty)) {
		// One colour only describes the platform itself; what lies around it is not known.
		const lo = Math.ceil(settings.margin * s);
		const hiX = Math.floor((settings.margin + dock.platform.width) * s);
		const hiY = Math.floor((settings.margin + dock.platform.length) * s);
		for (let y = 0; y < view.height; y++) {
			for (let x = 0; x < view.width; x++) {
				if (x < lo || y < lo || x >= hiX || y >= hiY) mask[y * view.width + x] = 0;
			}
		}
	}
	const found = outline(mask, view.width, view.height);
	const cardArea = dock.card.width * dock.card.length;
	const none: Geometry = { faults: ['absent'], ok: false, share: 0, angle: 0, gap: 0, side: 0, width: 0, length: 0, fill: 0, corners: [] };
	if (!found) return none;
	const share = found.pixels / (s * s) / cardArea;
	if (share < settings.minShare) return { ...none, share };

	const mm = (p: Point): Point => ({ x: p.x / s - settings.margin, y: p.y / s - settings.margin });
	const corners = found.corners.map(mm);
	const width = found.width / s;
	const length = found.length / s;
	const angle = (found.angle * 180) / Math.PI;
	const far = Math.max(...corners.map((c) => c.y));
	const gap = dock.platform.length - far;
	const side = mm({ x: found.cx, y: found.cy }).x - dock.platform.width / 2;
	const fill = found.hullArea / (found.width * found.length);

	const faults: Fault[] = [];
	if (Math.abs(angle) > settings.maxAngle) faults.push('crooked');
	if (gap > settings.maxGap) faults.push('short');
	if (Math.abs(side) > settings.maxSide) faults.push('offside');
	if (width > dock.card.width + settings.maxExtra || length > dock.card.length + settings.maxExtra || fill < settings.minFill) faults.push('double');
	return { faults, ok: faults.length === 0, share, angle, gap, side, width, length, fill, corners };
}

/** The same dock for a picture of another size (the camera was switched to another resolution). */
export function scaleDock(dock: Dock, sx: number, sy: number): Dock {
	const m = dock.toPicture;
	return { ...dock, toPicture: [m[0] * sx, m[1] * sx, m[2] * sx, m[3] * sy, m[4] * sy, m[5] * sy, m[6], m[7], m[8]] };
}

/** A platform point in the camera picture, for drawing over the live view. */
export function inPicture(dock: Dock, p: Point): Point {
	return apply(dock.toPicture, p.x, p.y);
}
