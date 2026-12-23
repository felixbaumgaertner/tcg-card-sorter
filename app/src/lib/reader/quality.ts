// How good is the camera's picture for reading? Three plain measures for setting up the arm:
// how sharp (the width of the edge of a printed mark, in mm), how much glare (the share of
// burnt-out pixels) and whether the phone hangs at a good height (pixels per millimetre and
// whether the whole platform is in the picture). Pure; the "arm" page shows them live.
import type { Calibration } from './calibrate';
import type { Dock } from './geometry';
import { apply, type Point } from './plane';
import type { Picture } from './reader';
import { MARKS } from './template';

const grey = (pic: Picture, x: number, y: number): number => {
	// Between four pixels.
	const x0 = Math.max(0, Math.min(pic.width - 2, Math.floor(x)));
	const y0 = Math.max(0, Math.min(pic.height - 2, Math.floor(y)));
	const fx = Math.max(0, Math.min(1, x - x0));
	const fy = Math.max(0, Math.min(1, y - y0));
	const at = (xx: number, yy: number) => {
		const i = (yy * pic.width + xx) * 4;
		return 0.299 * pic.data[i] + 0.587 * pic.data[i + 1] + 0.114 * pic.data[i + 2];
	};
	return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
};

const median = (values: number[]): number => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted.length ? sorted[sorted.length >> 1] : NaN;
};

/**
 * Width of the edge of a round printed mark: the distance over which the picture goes from
 * 10 % to 90 % of the way from ink to paper, in pixels. A sharp picture: 1 to 2 pixels.
 * `radius` is the mark's radius in pixels. Null if there is no clear edge.
 */
export function edgeWidth(pic: Picture, centre: Point, radius: number): number | null {
	const widths: number[] = [];
	const step = 0.25;
	for (let k = 0; k < 24; k++) {
		const a = (k / 24) * 2 * Math.PI;
		const profile: number[] = [];
		for (let r = radius * 0.4; r <= radius * 1.6; r += step) profile.push(grey(pic, centre.x + r * Math.cos(a), centre.y + r * Math.sin(a)));
		const n = Math.max(2, Math.round(profile.length * 0.15));
		const dark = profile.slice(0, n).reduce((s, v) => s + v, 0) / n;
		const light = profile.slice(-n).reduce((s, v) => s + v, 0) / n;
		if (light - dark < 40) continue;
		const lo = dark + (light - dark) * 0.1;
		const hi = dark + (light - dark) * 0.9;
		// Last sample still below 10 %, first sample above 90 % after it.
		let a10 = -1;
		for (let i = 0; i < profile.length; i++) if (profile[i] <= lo) a10 = i;
		let a90 = -1;
		for (let i = Math.max(0, a10); i < profile.length; i++) {
			if (profile[i] >= hi) {
				a90 = i;
				break;
			}
		}
		if (a10 >= 0 && a90 > a10) widths.push((a90 - a10) * step);
	}
	return widths.length >= 8 ? median(widths) : null;
}

/** Sharpness from the template's four marks: edge width in mm (smaller is sharper). */
export function sharpness(pic: Picture, found: Calibration): number | null {
	const widths = found.marks
		.map((m, i) => edgeWidth(pic, m, (MARKS[i].d / 2) * found.pxPerMm))
		.filter((w): w is number => w !== null);
	return widths.length >= 2 ? median(widths) / found.pxPerMm : null;
}

export interface Light {
	/** Share of pixels that are burnt out (every colour at the top), 0..1. */
	glare: number;
	/** Share of pixels that are nearly black, 0..1. */
	dark: number;
	/** Mean brightness, 0..255. */
	mean: number;
}

/** Glare, darkness and brightness of a picture (pass a top view or a cut-out strip). */
export function light(pic: Picture): Light {
	let glare = 0;
	let dark = 0;
	let sum = 0;
	const n = pic.width * pic.height;
	for (let i = 0; i < n * 4; i += 4) {
		const r = pic.data[i];
		const g = pic.data[i + 1];
		const b = pic.data[i + 2];
		if (r >= 250 && g >= 250 && b >= 250) glare++;
		if (r < 20 && g < 20 && b < 20) dark++;
		sum += 0.299 * r + 0.587 * g + 0.114 * b;
	}
	return { glare: n ? glare / n : 0, dark: n ? dark / n : 0, mean: n ? sum / n : 0 };
}

export interface HeightAdvice {
	/** What to do with the phone. */
	move: 'lower' | 'raise' | 'centre' | 'stay';
	text: string;
	/** Smallest distance of a platform corner from the picture's edge, as a share of the picture's shorter side. Negative: outside. */
	margin: number;
}

/** Where the readings were good on the test photos: 10 px/mm and up; 8 lost a few, 6 many. */
export const GOOD_PX_PER_MM = 10;
export const LEAST_PX_PER_MM = 8;

/** Says whether the phone should go up or down, from the scale and from where the platform lies in the picture. */
export function heightAdvice(dock: Dock, pxPerMm: number, width: number, height: number): HeightAdvice {
	const corners = [apply(dock.toPicture, 0, 0), apply(dock.toPicture, dock.platform.width, 0), apply(dock.toPicture, dock.platform.width, dock.platform.length), apply(dock.toPicture, 0, dock.platform.length)];
	const short = Math.min(width, height);
	const margin = Math.min(...corners.map((c) => Math.min(c.x, c.y, width - c.x, height - c.y))) / short;
	const px = pxPerMm.toFixed(1);
	// Would the platform fit at all at this height if it were in the middle?
	const along = Math.hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y);
	const across = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y);
	const fits = Math.max(along, across) <= Math.max(width, height) * 0.96 && Math.min(along, across) <= short * 0.96;
	if (margin < 0.02) {
		return fits
			? { move: 'centre', margin, text: `The platform touches the edge of the picture. Move the phone sideways until it lies in the middle (${px} px/mm).` }
			: { move: 'raise', margin, text: `The platform does not fit into the picture. Raise the phone (${px} px/mm).` };
	}
	if (pxPerMm < LEAST_PX_PER_MM) return { move: 'lower', margin, text: `Too far away: ${px} px/mm, the code needs ${GOOD_PX_PER_MM} or more. Lower the phone.` };
	if (pxPerMm < GOOD_PX_PER_MM) return { move: 'lower', margin, text: `Nearly: ${px} px/mm, better ${GOOD_PX_PER_MM} or more. Lower the phone a little if the platform still fits.` };
	return { move: 'stay', margin, text: `Good height: ${px} px/mm, the whole platform is in the picture.` };
}

/** Rough height of the camera above the platform in mm, from the scale and the camera's angle of view across the picture's long side. */
export function heightGuess(pxPerMm: number, longSide: number, viewAngle = 68): number {
	const seen = longSide / pxPerMm; // mm of table along the long side
	return Math.round(seen / 2 / Math.tan((viewAngle * Math.PI) / 360));
}
