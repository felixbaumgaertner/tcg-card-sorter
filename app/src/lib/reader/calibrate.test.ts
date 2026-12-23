import { describe, expect, it } from 'vitest';
import { calibrate, pickMarks, roundBlobs } from './calibrate';
import { apply, invert } from './plane';
import { addNoise, paintCard, paintDock, paintTemplate, sceneDock, type Scene } from './testkit';

/** Biggest error over the platform's corners and middle, in mm. */
function worst(found: number[], truth: number[]): number {
	const back = invert(found);
	let w = 0;
	for (const [x, y] of [[0, 0], [66, 0], [66, 92], [0, 92], [33, 46]]) {
		const p = apply(truth, x, y);
		const q = apply(back, p.x, p.y);
		w = Math.max(w, Math.hypot(q.x - x, q.y - y));
	}
	return w;
}

describe('dock set-up from the paper template', () => {
	it('finds the template however the phone is turned', { timeout: 60_000 }, () => {
		for (const turn of [0, 4, 90, 183, 268]) {
			const landscape = turn > 45 && turn < 135 || turn > 225;
			const scene: Scene = { width: landscape ? 1280 : 960, height: landscape ? 960 : 1280, pxPerMm: 9, turn, keystone: 0.05 };
			const dock = sceneDock(scene);
			const frame = paintDock(scene, dock);
			paintTemplate(frame, dock);
			addNoise(frame, 8, turn + 1);
			const cal = calibrate(frame);
			expect(cal, `turn ${turn}`).not.toBeNull();
			expect(worst(cal!.dock.toPicture, dock.toPicture), `turn ${turn}`).toBeLessThan(0.3);
			expect(cal!.pxPerMm).toBeGreaterThan(8.5);
			expect(cal!.pxPerMm).toBeLessThan(9.5);
		}
	});

	it('works on a big, dim picture with other dark things in view', { timeout: 60_000 }, () => {
		const scene: Scene = { width: 1620, height: 2160, pxPerMm: 20, turn: -3, keystone: 0.03, table: [30, 30, 35], platform: [40, 100, 110] };
		const dock = sceneDock(scene);
		const frame = paintDock(scene, dock);
		paintTemplate(frame, dock, 0.6);
		// A dark thing on the table next to the platform.
		paintCard(frame, dock, { x: -64, y: 30, colour: [10, 10, 10] });
		const cal = calibrate(frame);
		expect(cal).not.toBeNull();
		expect(worst(cal!.dock.toPicture, dock.toPicture)).toBeLessThan(0.3);
	});

	it('says no when a mark is hidden or there is no template', { timeout: 60_000 }, () => {
		const scene: Scene = { width: 960, height: 1280, pxPerMm: 9 };
		const dock = sceneDock(scene);
		const empty = paintDock(scene, dock);
		expect(calibrate(empty)).toBeNull();
		const frame = paintDock(scene, dock);
		paintTemplate(frame, dock);
		// A finger over the big mark.
		paintCard(frame, dock, { x: -45, y: 40, colour: [200, 150, 130] });
		expect(roundBlobs(frame).length).toBe(3);
		expect(calibrate(frame)).toBeNull();
	});

	it('does not take four equal blobs for the template', () => {
		const m = (x: number, y: number, area = 100) => ({ x, y, area });
		expect(pickMarks([m(0, 0), m(52, 0), m(52, 78), m(0, 78)])).toBeNull();
		const ok = pickMarks([m(0, 78, 256), m(0, 0), m(52, 0), m(52, 78), m(300, 300, 90)]);
		expect(ok?.map((p) => [p.x, p.y])).toEqual([[0, 78], [0, 0], [52, 0], [52, 78]]);
	});
});
