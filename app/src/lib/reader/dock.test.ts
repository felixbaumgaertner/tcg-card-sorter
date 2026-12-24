import { describe, expect, it } from 'vitest';
import { cardByPrint, cards, lookalikeCards } from '../cards';
import { readCard } from './card';
import { cutStrip, defaultDock, readDock, readNameZone, stripCorners, stripPlaces, type Turn } from './dock';
import { nameWitness } from './name';
import { CARD, PLATFORM } from './geometry';
import type { Matrix } from './plane';
import type { Picture } from './reader';
import { havePhotos, layoutFromCode, loadModels, loadPhoto, paintCard, paintDock, photoCodes, sceneDock, type Scene } from './testkit';

describe('dock strips', () => {
	const dock = sceneDock({ width: 800, height: 1100, pxPerMm: 10 });

	it('lie at the card\'s bottom left, whichever way round the card is', () => {
		const [up, down, side, side2] = stripPlaces(dock);
		// Card: x 1.5..64.5, y 4..92. Strip on the card: x 0.5..30.5, y 81.5..88.5.
		expect(up).toMatchObject({ turn: 0, cx: 17, cy: 89, w: 30, h: 7 });
		// Half a turn around the card's middle (33, 48).
		expect(down).toMatchObject({ turn: 180, cx: 49, cy: 7 });
		// Battlefield: its bottom edge is one of the card's long edges.
		expect(side).toMatchObject({ turn: 90, cx: 4.5, cy: 19.5 });
		expect(side2).toMatchObject({ turn: 270, cx: 61.5, cy: 76.5 });
		expect(stripPlaces(dock, { ...defaultDock, sideways: false })).toHaveLength(2);
	});

	it('follow the card when its place is corrected', () => {
		const moved = stripPlaces(dock, { ...defaultDock, cardAt: { x: 2.5, y: 3 } });
		expect(moved[0]).toMatchObject({ cx: 18, cy: 88 });
	});

	it('are drawn where they are cut', () => {
		const c = stripCorners(dock, stripPlaces(dock)[0]);
		// 10 px/mm, platform centred in 800 × 1100: platform's corner at (70, 90).
		expect(c[0].x).toBeCloseTo(70 + 20, 3);
		expect(c[0].y).toBeCloseTo(90 + 855, 3);
		expect(c[2].x).toBeCloseTo(70 + 320, 3);
		expect(c[2].y).toBeCloseTo(90 + 925, 3);
	});

	it('cut a strip the right way up for a card that lies upside down', () => {
		// A card whose "print" is a light bar where the code would be, with a dark dot at its start.
		const scene: Scene = { width: 800, height: 1100, pxPerMm: 10 };
		const frame = paintDock(scene, dock);
		paintCard(frame, dock, { colour: [30, 30, 30] });
		// Paint directly: bar at the 180-degree strip, dot at the print's left end (= right end on the platform).
		const [, down] = stripPlaces(dock);
		for (let y = 0; y < frame.height; y++) {
			for (let x = 0; x < frame.width; x++) {
				const mx = (x - 70) / 10;
				const my = (y - 90) / 10;
				const o = (y * frame.width + x) * 4;
				if (Math.abs(mx - down.cx) < 14 && Math.abs(my - down.cy) < 1) frame.data.fill(230, o, o + 3);
				if (Math.hypot(mx - (down.cx + 12), my - down.cy) < 0.8) frame.data.set([200, 0, 0], o);
			}
		}
		const strip = cutStrip(frame, dock, down, 10);
		expect([strip.width, strip.height]).toEqual([300, 70]);
		const at = (x: number, y: number) => [...strip.data.slice((y * 300 + x) * 4, (y * 300 + x) * 4 + 3)];
		// In the strip the dot is on the left: 12 mm left of the middle.
		expect(at(30, 35)).toEqual([200, 0, 0]);
		expect(at(270, 35)).toEqual([230, 230, 230]);
		expect(at(150, 5)).toEqual([30, 30, 30]);
	});
});

// --- the real photos, put into a made-up dock ---------------------------------------------------
//
// Each test photo is warped into a dock picture: the card where the dock would hold it, at a
// chosen number of pixels per millimetre, either way round, with a little play. The card's place
// in the photo is taken from the photo's own code line, so this tests "can the code be read from
// a fixed strip at this resolution", not the calibration.
const sideways = new Set(['IMG_20261126_130135_373.jpg']);
// The whole table: PXMM=6,8,10,14,20 PLAYS=3 REPORT=1 npx vitest run src/lib/reader/dock
const resolutions = (process.env.PXMM ?? '10').split(',').map(Number);
const allPlays = [
	{ dx: 0, dy: 0, angle: 0 },
	{ dx: 1, dy: -1, angle: 1 },
	{ dx: -1, dy: -0.5, angle: -1.5 }
];
const plays = allPlays.slice(0, Number(process.env.PLAYS ?? 1));
const known = (code: { set: string; number: string; total: string | null }) => cardByPrint(code.set, code.number, code.total) !== undefined;

interface Pose {
	file: string;
	photo: Picture;
	layoutToPhoto: Matrix;
}
let placing: Promise<{ models: Awaited<ReturnType<typeof loadModels>>; poses: Pose[] }> | null = null;
/** The photos with the card's place in each, found once for all tests here. */
function placed() {
	placing ??= (async () => {
		const models = await loadModels();
		const poses: Pose[] = [];
		for (const file of Object.keys(photoCodes)) {
			const photo = await loadPhoto(file);
			const free = await readCard(photo, models);
			const line = free.lines.find((l) => parseOk(l.text, photoCodes[file]));
			if (!free.codeBox || !line) throw new Error(`${file}: the free search did not find the code, cannot place the card`);
			// The free search may have turned the picture; its box is back in the photo, its flip is not affected.
			poses.push({ file, photo, layoutToPhoto: layoutFromCode(free.codeBox, line.flip, sideways.has(file)) });
		}
		return { models, poses };
	})();
	return placing;
}

describe.skipIf(!havePhotos)('dock reading on the test photos', () => {
	it('reads the code from the strips', { timeout: 1_800_000 }, async () => {
		const { models, poses } = await placed();

		const table: string[] = ['px/mm  frame        right unread WRONG  strip ms  search ms'];
		const wrongs: string[] = [];
		const rightAt: Record<number, number> = {};
		let total = 0;
		for (const pxPerMm of resolutions) {
			const scene: Scene = { width: Math.round(pxPerMm * 80), height: Math.round(pxPerMm * 110), pxPerMm, turn: 2, keystone: 0.03 };
			const dock = sceneDock(scene);
			let right = 0;
			let unread = 0;
			let wrong = 0;
			let ms = 0;
			let n = 0;
			let searchMs = 0;
			let searchN = 0;
			for (const pose of poses) {
				const turns: Turn[] = sideways.has(pose.file) ? [90, 270] : [0, 180];
				for (const turn of turns) {
					for (const play of plays) {
						const frame = paintDock(scene, dock);
						paintCard(frame, dock, {
							x: (PLATFORM.width - CARD.width) / 2 + play.dx,
							y: PLATFORM.length - CARD.length + play.dy,
							angle: play.angle,
							turn,
							photo: pose.photo,
							layoutToPhoto: pose.layoutToPhoto
						});
						// Certainty limits off here: this table is about what the strips can show at all.
						const read = await readDock(frame, dock, models, { ...defaultDock, fallback: false, minConfidence: 0, minChar: 0, known });
						n++;
						ms += read.ms;
						const want = photoCodes[pose.file];
						// Compared as cards: the list knows some cards without the "/005" part of their code.
						const [wantSet, wantNumber, wantTotal = null] = want.split('-');
						const wantCard = cardByPrint(wantSet, wantNumber, wantTotal);
						const gotCard = read.code ? cardByPrint(read.code.set, read.code.number, read.code.total) : undefined;
						if (wantCard && gotCard === wantCard) {
							right++;
							expect(read.turn).toBe(turn);
						} else if (read.code) {
							wrong++;
							wrongs.push(`${pxPerMm} px/mm ${pose.file} turn ${turn}: read ${read.code.id}, is ${want}`);
						} else unread++;
						// For comparison: the free search on the same picture (once per card).
						if (turn === turns[0] && play === plays[0]) {
							const t0 = performance.now();
							await readCard(frame, models);
							searchMs += performance.now() - t0;
							searchN++;
						}
					}
				}
			}
			rightAt[pxPerMm] = right / n;
			total = n;
			table.push(
				`${String(pxPerMm).padStart(5)}  ${`${scene.width}x${scene.height}`.padEnd(11)}  ${String(right).padStart(5)} ${String(unread).padStart(6)} ${String(wrong).padStart(5)}  ${String(Math.round(ms / n)).padStart(8)}  ${String(Math.round(searchMs / searchN)).padStart(9)}`
			);
		}
		if (process.env.REPORT) console.log(`\n${total} reads per line (12 photos, both ways round, ${plays.length} positions)\n${table.join('\n')}\n${wrongs.join('\n')}`);
		// A wrong code is the one thing that must not happen.
		expect(wrongs).toEqual([]);
		for (const p of [10, 14, 20]) if (rightAt[p] !== undefined) expect(rightAt[p]).toBeGreaterThan(0.9);
	});
});

// How sure is the reader of a right code, what does a second, different cut of the strip give, and
// what does the name on the card say? This is the measurement behind the limits in defaultDock
// and behind the "name" and "strict" settings of a run.
//   PXMM=8,10,14,20 PLAYS=3 REPORT=1 npx vitest run src/lib/reader/dock
describe.skipIf(!havePhotos)('certainty, second cut and name witness on the test photos', () => {
	it('right codes are read with certainty; the name never speaks against the right card', { timeout: 1_800_000 }, async () => {
		const { models, poses } = await placed();
		const table: string[] = ['px/mm  reads  right WRONG  refused by limits  low conf  low char | 2nd cut: same  none  OTHER | name: confirmed unseen AGAINST  ms | strict: refused'];
		const notes: string[] = [];
		let against = 0;
		let disagree = 0;
		let wrongTaken = 0;
		const refusedAt: Record<number, number> = {};
		for (const pxPerMm of resolutions) {
			const scene: Scene = { width: Math.round(pxPerMm * 80), height: Math.round(pxPerMm * 110), pxPerMm, turn: 2, keystone: 0.03 };
			const dock = sceneDock(scene);
			// The dock's own setting follows the picture: strips are not cut finer than the camera sees.
			const settings = { ...defaultDock, fallback: false, known, pxPerMm: Math.min(20, pxPerMm * 2) };
			const c = { n: 0, right: 0, wrong: 0, refused: 0, same: 0, none: 0, other: 0, confirmed: 0, unseen: 0, against: 0, nameMs: 0, strict: 0 };
			let lowConf = 1;
			let lowChar = 1;
			for (const pose of poses) {
				const want = photoCodes[pose.file];
				const [wantSet, wantNumber, wantTotal = null] = want.split('-');
				const wantCard = cardByPrint(wantSet, wantNumber, wantTotal)!;
				const turns: Turn[] = sideways.has(pose.file) ? [90, 270] : [0, 180];
				for (const turn of turns) {
					for (const play of plays) {
						const frame = paintDock(scene, dock);
						paintCard(frame, dock, { x: (PLATFORM.width - CARD.width) / 2 + play.dx, y: PLATFORM.length - CARD.length + play.dy, angle: play.angle, turn, photo: pose.photo, layoutToPhoto: pose.layoutToPhoto });
						c.n++;
						const open = await readDock(frame, dock, models, { ...settings, minConfidence: 0, minChar: 0 });
						const card = open.code ? cardByPrint(open.code.set, open.code.number, open.code.total) : undefined;
						const taken = open.code !== null && open.confidence >= settings.minConfidence && open.weakest >= settings.minChar;
						if (card === wantCard) {
							c.right++;
							lowConf = Math.min(lowConf, open.confidence);
							lowChar = Math.min(lowChar, open.weakest);
							if (!taken) {
								c.refused++;
								notes.push(`${pxPerMm} px/mm ${pose.file} turn ${turn}: right code refused (${open.confidence.toFixed(2)}, ${open.weakest.toFixed(2)})`);
							}
						} else if (open.code) {
							c.wrong++;
							if (taken) wrongTaken++;
							notes.push(`${pxPerMm} px/mm ${pose.file} turn ${turn}: read ${open.code.id} for ${want} (${open.confidence.toFixed(2)}, ${open.weakest.toFixed(2)})${taken ? ' AND TAKEN' : ', refused by the limits'}`);
						}
						if (!open.code || card !== wantCard) continue;
						// The second cut of the same picture.
						const second = await readDock(frame, dock, models, { ...settings, minConfidence: 0, minChar: 0, variant: 1 });
						const card2 = second.code ? cardByPrint(second.code.set, second.code.number, second.code.total) : undefined;
						if (card2 === wantCard) c.same++;
						else if (!second.code) c.none++;
						else {
							c.other++;
							disagree++;
							notes.push(`${pxPerMm} px/mm ${pose.file} turn ${turn}: second cut reads ${second.code.id}`);
						}
						// The name on the card.
						const zone = await readNameZone(frame, dock, models, settings, open.turn!);
						c.nameMs += zone.ms;
						const witness = nameWitness(zone.lines.map((l) => l.text), wantCard, cards);
						c[witness.verdict === 'contradicted' ? 'against' : witness.verdict]++;
						if (witness.verdict === 'contradicted') {
							against++;
							notes.push(`${pxPerMm} px/mm ${pose.file} turn ${turn}: "${witness.line}" speaks for ${witness.other?.name}, card is ${wantCard.name}`);
						}
						// "Strict": a card with a look-alike needs every character at 0.9 or a confirmed name.
						if (lookalikeCards(wantCard).length && open.weakest < 0.9 && witness.verdict !== 'confirmed') c.strict++;
						// And the name must speak against a look-alike, or at least not for it.
						for (const twin of lookalikeCards(wantCard)) {
							if (twin.name === wantCard.name) continue;
							const forTwin = nameWitness(zone.lines.map((l) => l.text), twin, cards).verdict;
							if (forTwin === 'confirmed') notes.push(`${pxPerMm} px/mm ${pose.file}: the name lines would also confirm the look-alike ${twin.id} "${twin.name}"`);
						}
					}
				}
			}
			refusedAt[pxPerMm] = c.refused / c.n;
			const col = (v: number | string, w: number) => String(v).padStart(w);
			table.push(`${col(pxPerMm, 5)}  ${col(c.n, 5)}  ${col(c.right, 5)} ${col(c.wrong, 5)}  ${col(c.refused, 17)}  ${col(lowConf.toFixed(2), 8)}  ${col(lowChar.toFixed(2), 8)} | ${col(c.same, 13)}  ${col(c.none, 4)}  ${col(c.other, 5)} | ${col(c.confirmed, 15)} ${col(c.unseen, 6)} ${col(c.against, 7)}  ${col(Math.round(c.nameMs / Math.max(1, c.right)), 2)} | ${col(c.strict, 15)}`);
		}
		if (process.env.REPORT) console.log(`\n${table.join('\n')}\n${[...new Set(notes)].join('\n')}`);
		// The things that must not happen: a wrong code taken, another code from the second cut,
		// a name that speaks against the right card.
		expect(wrongTaken).toBe(0);
		expect(disagree).toBe(0);
		expect(against).toBe(0);
		for (const p of [10, 14, 20]) if (refusedAt[p] !== undefined) expect(refusedAt[p]).toBeLessThan(0.1);
	});
});

function parseOk(text: string, id: string): boolean {
	const [set, number] = id.toUpperCase().split('-');
	return text.toUpperCase().includes(set) && text.toUpperCase().includes(number);
}
