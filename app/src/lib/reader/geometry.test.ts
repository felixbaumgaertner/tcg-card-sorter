import { describe, expect, it } from 'vitest';
import { checkCard, checkTopView, defaultGeometry, medianColour, outline, topView, type Geometry } from './geometry';
import { addNoise, paintCard, paintDock, sceneDock, type Placed, type Scene } from './testkit';

// A phone picture with the platform at 8 px/mm, the camera a little turned and not quite square on.
const scene: Scene = { width: 720, height: 960, pxPerMm: 8, turn: 3, keystone: 0.04 };
const dock = sceneDock(scene);
const PLATFORM_COLOUR: [number, number, number] = [60, 150, 170];

function look(cards: Placed[], noise = 6): Geometry {
	const frame = paintDock(scene, dock);
	for (const c of cards) paintCard(frame, dock, c);
	addNoise(frame, noise);
	return checkCard(frame, dock, PLATFORM_COLOUR);
}
const dark: Placed = { colour: [35, 35, 50], border: [20, 20, 25] };
const light: Placed = { colour: [215, 205, 190], border: [240, 235, 225] };

describe('outline', () => {
	it('finds the rectangle around a slanted blob', () => {
		const W = 200;
		const H = 200;
		const mask = new Uint8Array(W * H);
		const a = (20 * Math.PI) / 180;
		for (let y = 0; y < H; y++) {
			for (let x = 0; x < W; x++) {
				const dx = x + 0.5 - 100;
				const dy = y + 0.5 - 90;
				const u = dx * Math.cos(a) + dy * Math.sin(a);
				const v = -dx * Math.sin(a) + dy * Math.cos(a);
				if (Math.abs(u) < 30 && Math.abs(v) < 60) mask[y * W + x] = 1;
			}
		}
		mask[5 * W + 5] = 1; // a speck elsewhere is ignored
		const o = outline(mask, W, H)!;
		expect(o.width).toBeGreaterThan(59);
		expect(o.width).toBeLessThan(62);
		expect(o.length).toBeGreaterThan(119);
		expect(o.length).toBeLessThan(122);
		expect(Math.abs((o.angle * 180) / Math.PI)).toBeCloseTo(20, 0);
		expect(o.cx).toBeCloseTo(100, 0);
		expect(o.cy).toBeCloseTo(90, 0);
		expect(o.hullArea / (o.width * o.length)).toBeGreaterThan(0.97);
	});

	it('answers null for an empty picture', () => {
		expect(outline(new Uint8Array(100), 10, 10)).toBeNull();
	});
});

// These tests work through whole pictures: 1 to 3 s each alone, over the usual 5 s limit when other
// work fills both processor cores. They get room; a wrong result still fails at once.
describe('geometry checks on made-up dock pictures', { timeout: 30_000 }, () => {
	it('empty platform: no card', () => {
		const g = look([]);
		expect(g.faults).toEqual(['absent']);
	});

	it('a card that lies right passes, dark or light', () => {
		for (const card of [dark, light]) {
			const g = look([card]);
			expect(g.faults, JSON.stringify(g)).toEqual([]);
			expect(g.width).toBeGreaterThan(62);
			expect(g.width).toBeLessThan(64);
			expect(g.length).toBeGreaterThan(87);
			expect(g.length).toBeLessThan(89);
			expect(Math.abs(g.angle)).toBeLessThan(0.5);
			expect(Math.abs(g.gap)).toBeLessThan(0.5);
			expect(Math.abs(g.side)).toBeLessThan(0.5);
		}
	});

	it('normal play in the dock passes: 1 mm sideways, 1 degree, 1 mm short', () => {
		expect(look([{ ...dark, x: 2.5, y: 3, angle: 1 }]).faults).toEqual([]);
		expect(look([{ ...dark, x: 0.6, y: 3.4, angle: -1 }]).faults).toEqual([]);
	});

	it('measures the angle and flags a crooked card', () => {
		for (const angle of [-6, -3, 3, 5]) {
			const g = look([{ ...dark, y: 2, angle }]);
			expect(g.faults).toContain('crooked');
			expect(Math.abs(g.angle)).toBeGreaterThan(Math.abs(angle) - 0.5);
			expect(Math.abs(g.angle)).toBeLessThan(Math.abs(angle) + 0.5);
		}
	});

	it('flags a card that did not reach the end stop', () => {
		const g = look([{ ...dark, y: 0.5 }]);
		expect(g.faults).toEqual(['short']);
		expect(g.gap).toBeGreaterThan(3);
		expect(g.gap).toBeLessThan(4);
	});

	// (2.6 s alone on this machine; over the 5 s limit when other work fills both cores)
	it('flags a second card peeking out lengthwise, sideways or at an angle', { timeout: 30_000 }, () => {
		// 3 mm behind the first one.
		expect(look([dark, { ...dark, y: 1 }]).faults).toContain('double');
		// The lower one light, the upper one dark, 2.5 mm to the side.
		expect(look([{ ...light, x: 0 }, { ...dark, x: 2.5 }]).faults).toContain('double');
		// Fanned by 4 degrees, same middle.
		expect(look([dark, { ...dark, angle: 4 }]).faults).toContain('double');
	});

	it('cannot see two cards exactly on top of each other', () => {
		expect(look([dark, dark]).faults).toEqual([]);
	});

	it('half a card is not a card', () => {
		const g = look([{ ...dark, y: -50 }]);
		expect(g.faults).toEqual(['absent']);
	});

	it('works against a picture of the empty dock instead of one colour', () => {
		// A platform with a dark slot in it, which one colour could not describe.
		const empty = paintDock(scene, dock);
		paintCard(empty, dock, { x: 28, y: 20, colour: [20, 20, 20] }); // stand-in for an opening: big dark patch
		const emptyView = topView(empty, dock);
		const frame = paintDock(scene, dock);
		paintCard(frame, dock, { x: 28, y: 20, colour: [20, 20, 20] });
		addNoise(frame, 6, 7);
		expect(checkTopView(topView(frame, dock), dock, emptyView).faults).toEqual(['absent']);
		paintCard(frame, dock, light);
		const g = checkTopView(topView(frame, dock), dock, emptyView);
		expect(g.faults).toEqual([]);
	});

	it('thresholds are settings', () => {
		const frame = paintDock(scene, dock);
		paintCard(frame, dock, { ...dark, y: 3, angle: 1.5 });
		expect(checkCard(frame, dock, PLATFORM_COLOUR).faults).toEqual([]);
		expect(checkCard(frame, dock, PLATFORM_COLOUR, { ...defaultGeometry, maxAngle: 1 }).faults).toContain('crooked');
		const straight = paintDock(scene, dock);
		paintCard(straight, dock, { ...dark, y: 3 });
		expect(checkCard(straight, dock, PLATFORM_COLOUR).faults).toEqual([]);
		expect(checkCard(straight, dock, PLATFORM_COLOUR, { ...defaultGeometry, maxGap: 0.5 }).faults).toEqual(['short']);
	});

	it('takes the usual colour of a picture', () => {
		const frame = paintDock({ ...scene, width: 200, height: 200, pxPerMm: 4 }, sceneDock({ ...scene, width: 200, height: 200, pxPerMm: 4 }));
		expect(medianColour(frame)).toEqual(PLATFORM_COLOUR);
	});
});
