// Reading a card that lies in the machine's dock.
//
// In the dock the card always lies in the same place, one of two ways round. The code line can
// then only be in two places (four with battlefields, which are printed sideways). Instead of
// searching the whole picture for text, only those small strips are cut out, straightened and
// read. That is much less work than the free search in card.ts, which stays as the fallback.
import { codeSpan, parsePrintedCode, type PrintedCode } from '../code';
import { readCard } from './card';
import { CARD, PLATFORM, type Dock } from './geometry';
import { apply, straighten, type Point } from './plane';
import { markEvidence, type MarkLook } from './mark';
import { readPicture, type Line, type Models, type Picture } from './reader';

/** How the card's print is turned against the platform, in degrees. 90 and 270: battlefields. */
export type Turn = 0 | 180 | 90 | 270;

export interface DockSettings {
	/**
	 * Where the code line is on an upright card, in mm from the card's top left corner. Measured
	 * on the test photos: the line's middle is 85.1 mm down, it starts about 3.3 mm from the left
	 * and is up to 15 mm long.
	 */
	strip: { x: number; y: number; w: number; h: number };
	/** Where the card's top left corner lies on the platform, in mm. */
	cardAt: Point;
	/** Also look where a battlefield's code is (two more strips). */
	sideways: boolean;
	/** Resolution the strips are straightened to. 20 makes the line about 44 px high, which the reader likes. */
	pxPerMm: number;
	/** No code in the strips: search the whole picture the old way. Never inside a run (it could take another card's code). */
	fallback: boolean;
	/** A code line read with less average certainty than this is not taken (0 = any). */
	minConfidence: number;
	/** ... nor one in which a letter or digit of the code is less certain than this. */
	minChar: number;
	/**
	 * 1: the strips are cut a little larger and at 0.8 of the resolution. The reader then sees
	 * other pixels than with 0, so the same misread twice is less likely; a run alternates.
	 */
	variant?: 0 | 1;
	/**
	 * Says whether a code belongs to a card that exists. With it, a line that looks like a code
	 * but names no card ("RAD SP3" read from "RAD SP3/005") is not taken for one.
	 */
	known?: (code: PrintedCode) => boolean;
	/**
	 * Says for which codes the place after the number is to be looked at (cards with a twin that
	 * differs only by an "a", "b" or "*" there): the marks of that family, "" for none; null: no look.
	 * Costs one more small reading for those.
	 */
	markCheck?: (code: PrintedCode) => readonly string[] | null;
}

export const defaultDock: DockSettings = {
	strip: { x: 0.5, y: 81.5, w: 30, h: 7 },
	// Centred, against the end stop.
	cardAt: { x: (PLATFORM.width - CARD.width) / 2, y: PLATFORM.length - CARD.length },
	sideways: true,
	pxPerMm: 20,
	fallback: true,
	// Measured on the sample photos (dock.test.ts, 288 reads at 8 to 20 px/mm): right codes never fell
	// below 0.88 (line) and 0.40 (one character). No wrong code occurred there, so the limits are set
	// a step below the right ones and are still to be checked against real misreads on the phone.
	minConfidence: 0.8,
	minChar: 0.3
};

export interface StripPlace {
	turn: Turn;
	/** Middle of the strip on the platform, mm. */
	cx: number;
	cy: number;
	w: number;
	h: number;
}

/** The places on the platform where the code line can be, most likely first. */
export function stripPlaces(dock: Dock, settings: DockSettings = defaultDock): StripPlace[] {
	const { strip, cardAt } = settings;
	const W = dock.card.width;
	const L = dock.card.length;
	// Middle of the strip in the print's own layout: upright card W × L, battlefield L × W.
	const mx = strip.x + strip.w / 2;
	const upright = strip.y + strip.h / 2;
	const sideways = W - (L - upright); // same distance from the bottom edge
	const at = (turn: Turn, x: number, y: number): StripPlace => ({ turn, cx: cardAt.x + x, cy: cardAt.y + y, w: strip.w, h: strip.h });
	const places = [at(0, mx, upright), at(180, W - mx, L - upright)];
	if (settings.sideways) places.push(at(90, W - sideways, mx), at(270, sideways, L - mx));
	return places;
}

/** A strip's four corners in the camera picture, for drawing over the live view. */
export function stripCorners(dock: Dock, place: StripPlace): Point[] {
	const t = (place.turn * Math.PI) / 180;
	const cos = Math.cos(t);
	const sin = Math.sin(t);
	return [
		[-1, -1],
		[1, -1],
		[1, 1],
		[-1, 1]
	].map(([su, sv]) => {
		const u = (su * place.w) / 2;
		const v = (sv * place.h) / 2;
		return apply(dock.toPicture, place.cx + u * cos - v * sin, place.cy + u * sin + v * cos);
	});
}

/** One strip, cut out and turned so that its text would be upright. */
export function cutStrip(pic: Picture, dock: Dock, place: StripPlace, pxPerMm: number): Picture {
	return straighten(pic, dock.toPicture, place.cx - place.w / 2, place.cy - place.h / 2, place.w, place.h, pxPerMm, (place.turn * Math.PI) / 180);
}

export interface DockRead {
	code: PrintedCode | null;
	/** How the card lies; null if nothing was read. */
	turn: Turn | null;
	/** "strip": read in the dock's strips. "search": found by the free search. */
	how: 'strip' | 'search' | null;
	/** How many strips were looked at. */
	strips: number;
	lines: Line[];
	/** Certainty of the code line, 0 to 1, and of its least certain letter or digit. */
	confidence: number;
	weakest: number;
	/** A code was seen but not taken: why. */
	why: string | null;
	/** What the place after the number shows, if `markCheck` asked for it. */
	mark?: MarkLook;
	detMs: number;
	recMs: number;
	/** All of it, cutting included. */
	ms: number;
}

/** How sure the reader was of the characters the code was read from (separators do not count). */
export function codeCertainty(line: Line): { code: PrintedCode; confidence: number; weakest: number } | null {
	const span = codeSpan(line.text);
	if (!span) return null;
	let weakest = 1;
	for (let i = span.start; i < span.end; i++) {
		if (/[A-Za-z0-9]/.test(line.text[i]) && line.scores[i] !== undefined) weakest = Math.min(weakest, line.scores[i]);
	}
	return { code: span.code, confidence: line.confidence, weakest };
}

function codeIn(text: string, settings: DockSettings): PrintedCode | null {
	const code = parsePrintedCode(text);
	return code && (!settings.known || settings.known(code)) ? code : null;
}

export async function readDock(pic: Picture, dock: Dock, models: Models, settings: DockSettings = defaultDock): Promise<DockRead> {
	const t0 = performance.now();
	let detMs = 0;
	let recMs = 0;
	let strips = 0;
	let why: string | null = null;
	const lines: Line[] = [];
	const other = settings.variant === 1;
	const pxPerMm = other ? settings.pxPerMm * 0.8 : settings.pxPerMm;
	const done = (code: PrintedCode | null, turn: Turn | null, how: DockRead['how'], confidence = 0, weakest = 0): DockRead => ({ code, turn, how, strips, lines, confidence, weakest, why: code ? null : why, detMs, recMs, ms: Math.round(performance.now() - t0) });
	for (const at of stripPlaces(dock, settings)) {
		const place = other ? { ...at, w: at.w + 1.6, h: at.h + 1.2 } : at;
		const strip = cutStrip(pic, dock, place, pxPerMm);
		strips++;
		const found = await readPicture(strip, models, {
			detSide: Math.max(strip.width, strip.height),
			accept: (text) => codeIn(text, settings) !== null,
			retryTurned: false,
			upright: true
		});
		detMs += found.detMs;
		recMs += found.recMs;
		lines.push(...found.lines);
		for (const line of found.lines) {
			const sure = codeIn(line.text, settings) ? codeCertainty(line) : null;
			if (!sure) continue;
			// A code the reader was not sure of is no code: better unread than a wrong drawer.
			if (sure.confidence < settings.minConfidence || sure.weakest < settings.minChar) {
				why = `read ${sure.code.id}, but too unsure (${sure.confidence.toFixed(2)}, weakest character ${sure.weakest.toFixed(2)})`;
				return done(null, place.turn, null, sure.confidence, sure.weakest);
			}
			const read = done(sure.code, place.turn, 'strip', sure.confidence, sure.weakest);
			const family = settings.markCheck?.(sure.code);
			if (family) {
				const t1 = performance.now();
				read.mark = await markEvidence(strip, line, models, family);
				read.recMs += Math.round(performance.now() - t1);
				read.ms = Math.round(performance.now() - t0);
			}
			return read;
		}
	}
	if (settings.fallback) {
		const free = await readCard(pic, models);
		detMs += free.detMs;
		recMs += free.recMs;
		if (free.code && (!settings.known || settings.known(free.code))) return { ...done(free.code, null, 'search', 1, 1), lines: free.lines };
	}
	return done(null, null, null);
}

/** Where the card's name is printed, as shares of the print's height (measured on the sample cards: 49 to 73 %). */
const NAME_ZONE = { from: 0.44, to: 0.78 };

/**
 * Reads the middle band of the card, where its name is printed, the right way up for `turn`.
 * One call costs about as much as three strips; it is meant once per card, after the code.
 */
export async function readNameZone(pic: Picture, dock: Dock, models: Models, settings: DockSettings, turn: Turn): Promise<{ lines: Line[]; ms: number }> {
	const t0 = performance.now();
	const W = dock.card.width;
	const L = dock.card.length;
	const side = turn === 90 || turn === 270;
	// The print's own size, and the band's middle measured from the print's middle (down is +).
	const height = side ? W : L;
	const w = side ? L : W;
	const h = height * (NAME_ZONE.to - NAME_ZONE.from);
	const down = height * ((NAME_ZONE.from + NAME_ZONE.to) / 2 - 0.5);
	const t = (turn * Math.PI) / 180;
	const place: StripPlace = { turn, cx: settings.cardAt.x + W / 2 - down * Math.sin(t), cy: settings.cardAt.y + L / 2 + down * Math.cos(t), w, h };
	const band = cutStrip(pic, dock, place, Math.min(settings.pxPerMm, 10));
	const found = await readPicture(band, models, { detSide: Math.max(band.width, band.height), retryTurned: false, upright: true });
	return { lines: found.lines.filter((l) => l.confidence >= 0.75), ms: Math.round(performance.now() - t0) };
}
