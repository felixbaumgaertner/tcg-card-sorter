// Reading a card that lies in the machine's dock.
//
// In the dock the card always lies in the same place, one of two ways round. The code line can
// then only be in two places (four with battlefields, which are printed sideways). Instead of
// searching the whole picture for text, only those small strips are cut out, straightened and
// read. That is much less work than the free search in card.ts, which stays as the fallback.
import { parsePrintedCode, type PrintedCode } from '../code';
import { readCard } from './card';
import { CARD, PLATFORM, type Dock } from './geometry';
import { apply, straighten, type Point } from './plane';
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
	/** No code in the strips: search the whole picture the old way. */
	fallback: boolean;
	/**
	 * Says whether a code belongs to a card that exists. With it, a line that looks like a code
	 * but names no card ("RAD SP3" read from "RAD SP3/005") is not taken for one.
	 */
	known?: (code: PrintedCode) => boolean;
}

export const defaultDock: DockSettings = {
	strip: { x: 0.5, y: 81.5, w: 30, h: 7 },
	// Centred, against the end stop.
	cardAt: { x: (PLATFORM.width - CARD.width) / 2, y: PLATFORM.length - CARD.length },
	sideways: true,
	pxPerMm: 20,
	fallback: true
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
	detMs: number;
	recMs: number;
	/** All of it, cutting included. */
	ms: number;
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
	const lines: Line[] = [];
	for (const place of stripPlaces(dock, settings)) {
		const strip = cutStrip(pic, dock, place, settings.pxPerMm);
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
			const code = codeIn(line.text, settings);
			if (code) return { code, turn: place.turn, how: 'strip', strips, lines, detMs, recMs, ms: Math.round(performance.now() - t0) };
		}
	}
	if (settings.fallback) {
		const free = await readCard(pic, models);
		detMs += free.detMs;
		recMs += free.recMs;
		if (free.code && (!settings.known || settings.known(free.code))) return { code: free.code, turn: null, how: 'search', strips, lines: free.lines, detMs, recMs, ms: Math.round(performance.now() - t0) };
	}
	return { code: null, turn: null, how: null, strips, lines, detMs, recMs, ms: Math.round(performance.now() - t0) };
}
