// Results of the tests done with the phone on the arm, and one text of all of them to paste back.
// Pure (the pages read and write the browser's storage).

export interface ArmReading {
	time: number;
	note: string;
	camera: string;
	pxPerMm: number;
	/** Edge width in mm; null if not measured. */
	edgeMm: number | null;
	glare: number;
	mean: number;
	margin: number;
	advice: string;
	heightMm: number;
}

export interface GlareRow {
	light: 'off' | 'on';
	frames: number;
	/** Frames in which the code was read. */
	read: number;
	/** What was read, most often. */
	code: string | null;
	/** Share of burnt-out pixels: on the whole card, and in the code strip. Means over the frames. */
	glareCard: number;
	glareStrip: number;
	/** The worst frame's strip. */
	glareStripMax: number;
	mean: number;
	/** Middle time of one read, ms. */
	ms: number;
	/** Frames in which the card was flagged as lying wrong. */
	flagged: number;
}

export interface GlareTest {
	time: number;
	note: string;
	rows: GlareRow[];
}

export interface DockTrial {
	code: string | null;
	name: string | null;
	how: string;
	ms: number;
	verdict: 'right' | 'wrong' | 'unread' | null;
	geometry: { ok: boolean; faults: string[] } | null;
}

export interface BenchInput {
	now: number;
	userAgent: string;
	screen: string;
	engine: string | null;
	probe: string | null;
	dock: { width: number; height: number; pxPerMm: number; empty: number[] | null } | null;
	arm: ArmReading[];
	glare: GlareTest[];
	trials: DockTrial[];
}

const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 2 : 1)} %`;
const clock = (t: number) => new Date(t).toISOString().slice(0, 19).replace('T', ' ');

/** Which light reads better, in a sentence. */
export function glareVerdict(test: GlareTest): string {
	const off = test.rows.find((r) => r.light === 'off');
	const on = test.rows.find((r) => r.light === 'on');
	if (!off || !on) return 'only one light setting was recorded';
	if (on.read !== off.read) return `light ${on.read > off.read ? 'ON' : 'OFF'} reads more often (${on.read}/${on.frames} against ${off.read}/${off.frames})`;
	if (Math.abs(on.glareStrip - off.glareStrip) > 0.005) return `both read ${on.read}/${on.frames}; less glare in the code strip with the light ${on.glareStrip < off.glareStrip ? 'ON' : 'OFF'}`;
	return `no difference (${on.read}/${on.frames} read both ways)`;
}

export function benchText(input: BenchInput): string {
	const out: string[] = [];
	out.push('CARD SORTER: PHONE TEST RESULTS', `taken ${clock(input.now)} UTC`, '');
	out.push('PHONE', `  browser: ${input.userAgent}`, `  screen: ${input.screen}`, `  reading engine: ${input.engine ?? 'not loaded in this visit'}`, '');

	out.push('DOCK SET-UP');
	out.push(input.dock ? `  camera ${input.dock.width}x${input.dock.height}, ${input.dock.pxPerMm.toFixed(1)} px/mm, empty platform ${input.dock.empty ? `colour ${input.dock.empty.join(',')}` : 'not taken'}` : '  not done');
	out.push('');

	out.push(`ARM HEIGHT (${input.arm.length} readings)`);
	for (const a of input.arm) {
		out.push(
			`  ${clock(a.time)}\t${a.camera}\t${a.pxPerMm.toFixed(1)} px/mm\tabout ${a.heightMm} mm up\tedge ${a.edgeMm === null ? '?' : a.edgeMm.toFixed(2)} mm\tglare ${pct(a.glare)}\tbrightness ${Math.round(a.mean)}\tmargin ${pct(a.margin)}\t${a.advice}${a.note ? `\tnote: ${a.note}` : ''}`
		);
	}
	out.push('');

	out.push(`LIGHT ON AGAINST OFF (${input.glare.length} tests)`);
	for (const g of input.glare) {
		out.push(`  ${clock(g.time)}\t${g.note || '(no note)'}\t=> ${glareVerdict(g)}`);
		for (const r of g.rows) {
			out.push(
				`    light ${r.light}\tread ${r.read}/${r.frames}\t${r.code ?? '-'}\tglare card ${pct(r.glareCard)}\tstrip ${pct(r.glareStrip)} (worst ${pct(r.glareStripMax)})\tbrightness ${Math.round(r.mean)}\t${Math.round(r.ms)} ms\tlies-wrong flags ${r.flagged}`
			);
		}
	}
	out.push('');

	const t = input.trials;
	const count = (v: string) => t.filter((x) => x.verdict === v).length;
	const times = t.map((x) => x.ms).sort((a, b) => a - b);
	out.push(`CARD TABLE (${t.length} cards)`);
	if (t.length) {
		out.push(`  right ${count('right')}\tunread ${count('unread')}\tWRONG ${count('wrong')}\tnot judged ${t.filter((x) => x.verdict === null).length}\tmiddle time ${times[times.length >> 1]} ms\tlies-wrong flags ${t.filter((x) => x.geometry && !x.geometry.ok).length}`);
		t.forEach((x, i) => out.push(`  ${i + 1}\t${x.verdict ?? '?'}\t${x.code ?? '-'}\t${x.name ?? '-'}\t${x.ms} ms\t${x.how}\t${x.geometry ? (x.geometry.ok ? 'lies right' : x.geometry.faults.join('+')) : 'not checked'}`));
	}
	out.push('');

	out.push('WHAT THIS PHONE CAN DO');
	out.push(input.probe ? input.probe.split('\n').map((l) => `  ${l}`).join('\n') : '  not run (open "What this phone can do" once)');
	return out.join('\n') + '\n';
}

export const BENCH_KEY = 'bench-v1';
export const PROBE_KEY = 'probe-text-v1';

export interface BenchStore {
	arm: ArmReading[];
	glare: GlareTest[];
}

export function parseBench(text: string | null): BenchStore {
	try {
		const saved = JSON.parse(text ?? 'null') as BenchStore | null;
		if (saved && Array.isArray(saved.arm) && Array.isArray(saved.glare)) return saved;
	} catch {
		/* empty */
	}
	return { arm: [], glare: [] };
}
