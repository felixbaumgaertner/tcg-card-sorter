import { describe, expect, it } from 'vitest';
import { benchText, glareVerdict, parseBench, type GlareRow, type GlareTest } from './bench';

const row = (over: Partial<GlareRow>): GlareRow => ({ light: 'off', frames: 5, read: 5, code: 'VEN 088a/166', glareCard: 0.01, glareStrip: 0, glareStripMax: 0, mean: 120, ms: 300, flagged: 0, ...over });
const test = (rows: GlareRow[]): GlareTest => ({ time: Date.UTC(2026, 11, 30, 9, 0, 0), note: 'foil, flat', rows });

describe('light verdict', () => {
	it('prefers the light that reads more often', () => {
		expect(glareVerdict(test([row({ read: 2 }), row({ light: 'on' })]))).toMatch(/light ON reads more often \(5\/5 against 2\/5\)/);
		expect(glareVerdict(test([row({}), row({ light: 'on', read: 1 })]))).toMatch(/light OFF reads more often/);
	});
	it('then the one with less glare in the strip', () => {
		expect(glareVerdict(test([row({}), row({ light: 'on', glareStrip: 0.08 })]))).toMatch(/less glare in the code strip with the light OFF/);
		expect(glareVerdict(test([row({}), row({ light: 'on' })]))).toMatch(/no difference/);
		expect(glareVerdict(test([row({})]))).toMatch(/only one/);
	});
});

describe('the text to paste back', () => {
	it('holds every part, also when nothing was done', () => {
		const text = benchText({ now: Date.UTC(2026, 11, 30, 10, 0, 0), userAgent: 'UA', screen: '412x915', engine: null, probe: null, dock: null, arm: [], glare: [], trials: [] });
		for (const part of ['PHONE', 'DOCK SET-UP', 'ARM HEIGHT (0 readings)', 'LIGHT ON AGAINST OFF (0 tests)', 'CARD TABLE (0 cards)', 'WHAT THIS PHONE CAN DO', 'not done', 'not run']) expect(text).toContain(part);
	});
	it('lists readings, light tests and the card table', () => {
		const text = benchText({
			now: Date.UTC(2026, 11, 30, 10, 0, 0),
			userAgent: 'UA',
			screen: '412x915',
			engine: 'wasm',
			probe: 'Camera\n  back: 4080x3072',
			dock: { width: 3840, height: 2160, pxPerMm: 12.34, empty: [50, 150, 170] },
			arm: [{ time: Date.UTC(2026, 11, 30, 9, 0, 0), note: 'arm at mark 3', camera: '3840x2160', pxPerMm: 12.34, edgeMm: 0.123, glare: 0.004, mean: 140, margin: 0.06, advice: 'Good height', heightMm: 231 }],
			glare: [test([row({}), row({ light: 'on', glareStrip: 0.08, glareStripMax: 0.2 })])],
			trials: [
				{ code: 'OGN 040/298', name: 'Seal of Rage', how: 'strip', ms: 320, verdict: 'right', geometry: { ok: true, faults: [] } },
				{ code: null, name: null, how: '-', ms: 900, verdict: 'unread', geometry: { ok: false, faults: ['crooked'] } }
			]
		});
		expect(text).toContain('camera 3840x2160, 12.3 px/mm, empty platform colour 50,150,170');
		expect(text).toContain('12.3 px/mm\tabout 231 mm up\tedge 0.12 mm\tglare 0.40 %');
		expect(text).toContain('note: arm at mark 3');
		expect(text).toContain('light on\tread 5/5\tVEN 088a/166\tglare card 1.00 %\tstrip 8.00 % (worst 20.0 %)');
		expect(text).toContain('right 1\tunread 1\tWRONG 0\tnot judged 0\tmiddle time 900 ms\tlies-wrong flags 1');
		expect(text).toContain('  2\tunread\t-\t-\t900 ms\t-\tcrooked');
		expect(text).toContain('    back: 4080x3072');
	});
	it('reads its own storage and survives rubbish', () => {
		expect(parseBench(null)).toEqual({ arm: [], glare: [] });
		expect(parseBench('{oops')).toEqual({ arm: [], glare: [] });
		expect(parseBench(JSON.stringify({ arm: [1], glare: [] })).arm).toEqual([1]);
	});
});
