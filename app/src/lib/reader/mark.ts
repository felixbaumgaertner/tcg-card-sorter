// Is there a letter or a star after the card's number?
//
// "OGN 039a/298" and "OGN 039/298" are two printings of the same card with the same name: the
// name check cannot tell them apart, and the text reader loses the small "a" or "*" in a soft
// picture while being sure of every other character. So the mark's place itself is looked at,
// in two ways that do not depend on the reader recognising the mark:
//   1. room: a mark needs room. The distance between the number's digits and the digits after the
//      slash, in digit widths, is longer by about one with a mark.
//   2. ink: the stretch between the last digit of the number and the first digit after the slash
//      holds the slash alone, or the slash and a mark: about twice the ink.
// The digits' places come from a second reading of just that part of the line, stretched to
// twice its width (finer places; also a second opinion on the mark). Only when room and ink both
// say the same, with a margin, is the answer "present" or "absent"; anything else is "unknown".
import { lineInput, decodeLine, type Box, type Line, type Models, type Picture } from './reader';

export type MarkVerdict = 'present' | 'absent' | 'unknown';

export interface MarkLook {
	verdict: MarkVerdict;
	/** What the reader itself saw after the number in the first reading: "a", "*", ... or "". */
	read: string;
	/** ... and in the stretched second reading; null if that did not show the same digits. */
	reread: string | null;
	/** Room between number and total beyond the digits, in digit widths; null if not measurable. */
	room: number | null;
	/** Ink between them, in units of one digit's ink. */
	ink: number | null;
	why: string;
}

/** The parts of a code as characters of the line. */
interface Parts {
	/** Indices of the number's digits, of the mark's characters, of the slash (or -1), of the total's digits. */
	digits: number[];
	mark: number[];
	slash: number;
	total: number[];
}

/** Finds number, mark, slash and total in a line of text. */
export function codeParts(text: string): Parts | null {
	// "SET • 039a/298", the slash sometimes read as 7 or 1; or "SET • R02a" (runes, tokens, specials).
	const m = text.match(/^(\s*[A-Z]{2,3}[^A-Za-z0-9]{0,3})(?:(\d{3})([a-z]?\*?)([\/17])(\d{3})(?![0-9])|([A-Z]{1,2})(\d{1,2})([a-z]?)(?:(\/)(\d{3}))?)/);
	if (!m) return null;
	const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
	let at = m[1].length;
	if (m[2] !== undefined) {
		const digits = range(at, 3);
		const mark = range(at + 3, m[3].length);
		const slash = at + 3 + m[3].length;
		return { digits, mark, slash, total: range(slash + 1, 3) };
	}
	at += m[6].length;
	const digits = range(at, m[7].length);
	const mark = range(at + digits.length, m[8].length);
	const slash = m[9] ? at + digits.length + mark.length : -1;
	return { digits, mark, slash, total: slash < 0 ? [] : range(slash + 1, 3) };
}

const lum = (pic: Picture, x: number, y: number): number => {
	const xi = Math.min(pic.width - 1, Math.max(0, Math.round(x)));
	const yi = Math.min(pic.height - 1, Math.max(0, Math.round(y)));
	const o = (yi * pic.width + xi) * 4;
	return 0.299 * pic.data[o] + 0.587 * pic.data[o + 1] + 0.114 * pic.data[o + 2];
};

const median = (values: number[]): number => {
	const s = [...values].sort((a, b) => a - b);
	return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/** A stretch of the line, cut out straight, 48 px high and `stretch` times as wide as it would be. */
function cutPart(pic: Picture, box: Box, flip: boolean, from: number, to: number, stretch: number): Picture {
	const sign = flip ? -1 : 1;
	const ux = Math.cos(box.angle) * sign;
	const uy = Math.sin(box.angle) * sign;
	const height = 48;
	const width = Math.max(16, Math.round(((to - from) / box.h) * height * stretch));
	const data = new Uint8Array(width * height * 4);
	for (let j = 0; j < height; j++) {
		const v = ((j + 0.5) / height - 0.5) * box.h;
		for (let i = 0; i < width; i++) {
			const u = from + ((i + 0.5) / width) * (to - from) - box.w / 2;
			const x = Math.min(pic.width - 1, Math.max(0, box.cx + u * ux - v * uy - 0.5));
			const y = Math.min(pic.height - 1, Math.max(0, box.cy + u * uy + v * ux - 0.5));
			const x0 = Math.floor(x);
			const y0 = Math.floor(y);
			const x1 = Math.min(pic.width - 1, x0 + 1);
			const y1 = Math.min(pic.height - 1, y0 + 1);
			const fx = x - x0;
			const fy = y - y0;
			for (let ch = 0; ch < 3; ch++) {
				const p = (yy: number, xx: number) => pic.data[(yy * pic.width + xx) * 4 + ch];
				const top = p(y0, x0) + (p(y0, x1) - p(y0, x0)) * fx;
				const bottom = p(y1, x0) + (p(y1, x1) - p(y1, x0)) * fx;
				data[(j * width + i) * 4 + ch] = top + (bottom - top) * fy;
			}
			data[(j * width + i) * 4 + 3] = 255;
		}
	}
	return { data, width, height };
}

/**
 * Limits, in digit widths and digit inks; between "absent" and "present": unknown. Measured on
 * rendered cards (scripts/sweep/twins.ts) and on the twelve real photos, see README ("twins").
 * A star is small: where the family has one, "absent" needs more margin.
 * NOT measured: a real card with a star. Real print is set wider than the rendering (real cards
 * without a mark: room 0.6 to 1.3; with "a": 1.6 to 1.9), so these limits err towards "unknown".
 */
export const MARK_LIMITS = {
	letter: { roomAbsent: 1.0, inkAbsent: 0.9, roomPresent: 1.1, inkPresent: 0.95 },
	star: { roomAbsent: 0.8, inkAbsent: 0.7, roomPresent: 0.95, inkPresent: 0.45 },
	/** Without slash and total (runes): room after the last digit up to the end of the ink. */
	tailAbsent: 0.8,
	tailPresent: 1.2
};

/**
 * Looks at the place after the number of the code in `line` (read from `pic`).
 * `models`: for the stretched second reading. `family`: the marks of the card's twins and its own
 * ("" for none), which decide how much margin "absent" needs.
 */
export async function markEvidence(pic: Picture, line: Line, models: Models, family: readonly string[] = ['', 'a', '*']): Promise<MarkLook> {
	const none = (why: string, read = '', reread: string | null = null, room: number | null = null, ink: number | null = null): MarkLook => ({ verdict: 'unknown', read, reread, room, ink, why });
	const parts = codeParts(line.text);
	if (!parts || !line.at) return none('no code in the line');
	const read = parts.mark.map((i) => line.text[i]).join('');
	const { box } = line;
	const x = (i: number) => line.at![i] * box.w;
	const first = x(parts.digits[0]);
	const lastDigit = x(parts.digits[parts.digits.length - 1]);
	const rough = parts.digits.length > 1 ? (lastDigit - first) / (parts.digits.length - 1) : box.h * 0.45;
	if (!(rough > 1)) return none('digits not found in the line', read);

	// The second reading: from one digit before the number to the end of the total (or of the line).
	const from = Math.max(0, first - 1.6 * rough);
	const to = Math.min(box.w, (parts.total.length ? x(parts.total[2]) : lastDigit + 1.5 * rough) + 1.6 * rough);
	const stretch = 2;
	const part = cutPart(pic, box, line.flip, from, to, stretch);
	const input = lineInput(part, { cx: part.width / 2, cy: part.height / 2, w: part.width, h: part.height, angle: 0, score: 1 });
	const again = decodeLine(await models.recognition(input.data, [1, 3, 48, input.width]), models.chars);
	// Its text: the number's digits, perhaps a mark, the slash, the total; other characters at the ends are let go.
	const want = parts.digits.map((i) => line.text[i]).join('');
	const total = parts.total.map((i) => line.text[i]).join('');
	// (A soft picture often loses the slash here, and shows 0 as O: both are let pass, the digits are what is asked.)
	const soft = (digits: string) => digits.replace(/0/g, '[0O]');
	const re = parts.total.length ? new RegExp(`${soft(want)}([a-z]?\\*?)([/17]?)${soft(total)}`) : new RegExp(`${soft(want)}([a-z]?\\*?)(?![0-9])`);
	const hit = again.text.match(re);
	if (!hit || hit.index === undefined) return none(`second reading shows "${again.text}"`, read);
	const reread = hit[1];
	// Places of the characters in the line's own pixels.
	const px = (k: number) => from + ((again.at[k] * input.width) / input.textWidth) * (to - from);
	const d = parts.digits.map((_, k) => px(hit.index! + k));
	const afterMark = hit.index + want.length + reread.length;
	const t = parts.total.map((_, k) => px(afterMark + (hit[2] ?? '').length + k));
	const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

	// Ink per column: how far the pixels are from the background, over the middle of the line.
	const sign = line.flip ? -1 : 1;
	const ux = Math.cos(box.angle) * sign;
	const uy = Math.sin(box.angle) * sign;
	const rows = Array.from({ length: 13 }, (_, k) => ((k - 6) / 6) * box.h * 0.36);
	const at = (u: number, v: number) => lum(pic, box.cx + (u - box.w / 2) * ux - v * uy - 0.5, box.cy + (u - box.w / 2) * uy + v * ux - 0.5);
	const step = 0.5;
	const column = (u: number, ground: number) => rows.reduce((s, v) => s + Math.abs(at(u, v) - ground), 0) / rows.length;

	if (parts.total.length) {
		const pitch = (d[2] - d[0] + (t[2] - t[0])) / 4;
		if (!(pitch > 1) || d[1] <= d[0] || d[2] <= d[1] || t[1] <= t[0] || t[2] <= t[1]) return none('digits out of order in the second reading', read, reread);
		// Middle of the total minus middle of the number is three digits plus what stands between.
		const room = (mean(t) - mean(d)) / pitch - 3;
		const samples: number[] = [];
		for (let u = d[0] - pitch / 2; u <= t[2] + pitch / 2; u += step) for (const v of rows) samples.push(at(u, v));
		const ground = median(samples);
		const mass = (a: number, b: number) => {
			let s = 0;
			for (let u = a; u < b; u += step) s += column(u, ground) * step;
			return s;
		};
		const digitInk = (mass(d[0] - pitch / 2, d[2] + pitch / 2) + mass(t[0] - pitch / 2, t[2] + pitch / 2)) / 6;
		if (!(digitInk > 0)) return none('no ink', read, reread, room);
		const ink = mass(d[2] + pitch / 2, t[0] - pitch / 2) / digitInk;
		const absent = family.includes('*') ? MARK_LIMITS.star : MARK_LIMITS.letter;
		const present = read.includes('*') ? MARK_LIMITS.star : MARK_LIMITS.letter;
		let verdict: MarkVerdict = 'unknown';
		if (room <= absent.roomAbsent && ink <= absent.inkAbsent && read === '' && reread === '') verdict = 'absent';
		else if (room >= present.roomPresent && ink >= present.inkPresent && read !== '' && reread === read) verdict = 'present';
		return { verdict, read, reread, room, ink, why: `room ${room.toFixed(2)}, ink ${ink.toFixed(2)}, read "${read}", again "${reread}"` };
	}
	// No total: the line ends after the number (or its mark). Room up to where the ink ends.
	if (d.length < 2) return none('one digit only', read, reread);
	const pitch = (d[d.length - 1] - d[0]) / (d.length - 1);
	if (!(pitch > 1)) return none('digits out of order in the second reading', read, reread);
	const end = d[d.length - 1];
	const samples: number[] = [];
	for (let u = end - 2 * pitch; u <= Math.min(box.w, end + 4 * pitch); u += step) for (const v of rows) samples.push(at(u, v));
	const ground = median(samples);
	let peak = 0;
	for (let u = d[0] - pitch / 2; u <= end + pitch / 2; u += step) peak = Math.max(peak, column(u, ground));
	// The last column that still holds a fair share of a digit's ink, within three digits' room.
	let edge = end;
	for (let u = end; u <= Math.min(box.w + pitch, end + 3 * pitch); u += step) if (column(u, ground) > 0.35 * peak) edge = u;
	const room = (edge - end) / pitch;
	const L = MARK_LIMITS;
	let verdict: MarkVerdict = 'unknown';
	if (room <= L.tailAbsent && read === '' && reread === '') verdict = 'absent';
	else if (room >= L.tailPresent && read !== '' && reread === read) verdict = 'present';
	return { verdict, read, reread, room, ink: null, why: `room after the number ${room.toFixed(2)}, read "${read}", again "${reread}"` };
}
