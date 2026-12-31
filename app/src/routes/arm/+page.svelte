<script lang="ts">
	import { onDestroy } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import '../../lib/pages.css';
	import Nav from '../../lib/Nav.svelte';
	import { BENCH_KEY, benchText, glareVerdict, parseBench, PROBE_KEY, type DockTrial, type GlareRow, type GlareTest } from '../../lib/bench';
	import { cardByPrint } from '../../lib/cards';
	import type { PrintedCode } from '../../lib/code';
	import { grab, loadModels, setLight, startCamera, stopCamera, usedEngine, type Camera } from '../../lib/reader/browser';
	import { calibrate } from '../../lib/reader/calibrate';
	import { cutStrip, readDock, stripPlaces } from '../../lib/reader/dock';
	import { checkTopView, topView } from '../../lib/reader/geometry';
	import { heightAdvice, heightGuess, light as measureLight, sharpness } from '../../lib/reader/quality';
	import { dockFor, loadDock } from '../../lib/store';

	let video = $state<HTMLVideoElement | null>(null);
	let camera = $state<Camera | null>(null);
	let busy = $state(false);
	let error = $state<string | null>(null);
	let lamp = $state(true);
	let bench = $state(parseBench(localStorage.getItem(BENCH_KEY)));
	const keep = () => localStorage.setItem(BENCH_KEY, JSON.stringify(bench));

	async function start() {
		error = null;
		busy = true;
		try {
			camera = await startCamera(video!);
			await setLight(camera, lamp);
		} catch (e) {
			error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
		}
		busy = false;
	}
	function stop() {
		finding = false;
		stopCamera(camera, video);
		camera = null;
	}
	onDestroy(stop);
	async function toggleLamp() {
		lamp = !lamp;
		if (camera) await setLight(camera, lamp);
	}

	// --- 1: height --------------------------------------------------------------------------------

	interface Live {
		found: boolean;
		pxPerMm: number;
		edgeMm: number | null;
		glare: number;
		mean: number;
		margin: number;
		move: 'lower' | 'raise' | 'centre' | 'stay' | 'lost';
		text: string;
		heightMm: number;
		ms: number;
	}
	let finding = $state(false);
	let live = $state<Live | null>(null);
	let note = $state('');

	function measure(): Live {
		const t0 = performance.now();
		const pic = grab(video!);
		const found = calibrate(pic);
		if (!found) {
			const l = measureLight(pic);
			return { found: false, pxPerMm: 0, edgeMm: null, glare: l.glare, mean: l.mean, margin: 0, move: 'lost', text: 'Template not found. All four round marks must be in the picture, without glare on them.', heightMm: 0, ms: performance.now() - t0 };
		}
		const advice = heightAdvice(found.dock, found.pxPerMm, pic.width, pic.height);
		const l = measureLight(topView(pic, found.dock));
		return {
			found: true,
			pxPerMm: found.pxPerMm,
			edgeMm: sharpness(pic, found),
			glare: l.glare,
			mean: l.mean,
			margin: advice.margin,
			move: advice.move,
			text: advice.text,
			heightMm: heightGuess(found.pxPerMm, Math.max(pic.width, pic.height)),
			ms: performance.now() - t0
		};
	}
	async function findLoop() {
		finding = true;
		while (finding && camera) {
			live = measure();
			await new Promise((done) => setTimeout(done, 250));
		}
	}
	function keepReading() {
		if (!live?.found || !camera) return;
		bench.arm = [...bench.arm, { time: Date.now(), note, camera: `${camera.width}x${camera.height}`, pxPerMm: live.pxPerMm, edgeMm: live.edgeMm, glare: live.glare, mean: live.mean, margin: live.margin, advice: live.text, heightMm: live.heightMm }];
		keep();
	}
	const sharpWord = (mm: number | null) => (mm === null ? '?' : mm <= 0.15 ? 'sharp' : mm <= 0.25 ? 'soft' : 'blurred');

	// --- 2: light on against off ------------------------------------------------------------------

	const setup = loadDock();
	const known = (code: PrintedCode) => cardByPrint(code.set, code.number, code.total) !== undefined;
	let glareNote = $state('');
	let frames = $state(5);
	let testing = $state('');
	let lastTest = $state<GlareTest | null>(null);

	async function lightRow(on: boolean): Promise<GlareRow> {
		await setLight(camera!, on);
		// The camera needs a moment to set its exposure for the new light.
		await new Promise((done) => setTimeout(done, 1200));
		const models = await loadModels();
		const codes: string[] = [];
		const times: number[] = [];
		let glareCard = 0;
		let glareStrip = 0;
		let glareStripMax = 0;
		let mean = 0;
		let flagged = 0;
		for (let i = 0; i < frames; i++) {
			testing = `light ${on ? 'on' : 'off'}: picture ${i + 1} of ${frames}`;
			const pic = grab(video!);
			const dock = dockFor(setup!, pic.width, pic.height);
			const view = topView(pic, dock, setup!.geometry);
			const whole = measureLight(view);
			glareCard += whole.glare;
			mean += whole.mean;
			// The strip the code is read from, both ways round; the worse one counts.
			const strips = stripPlaces(dock, setup!.dock).slice(0, 2).map((place) => measureLight(cutStrip(pic, dock, place, 10)).glare);
			const strip = Math.max(...strips);
			glareStrip += strip;
			glareStripMax = Math.max(glareStripMax, strip);
			if (setup!.empty && !checkTopView(view, dock, setup!.empty, setup!.geometry).ok) flagged++;
			const t0 = performance.now();
			const found = await readDock(pic, dock, models, { ...setup!.dock, known });
			times.push(performance.now() - t0);
			if (found.code) codes.push(`${found.code.set} ${found.code.number}${found.code.total ? `/${found.code.total}` : ''}`);
			await new Promise((done) => setTimeout(done, 150));
		}
		const most = [...new Set(codes)].sort((a, b) => codes.filter((c) => c === b).length - codes.filter((c) => c === a).length)[0] ?? null;
		times.sort((a, b) => a - b);
		return { light: on ? 'on' : 'off', frames, read: codes.length, code: most, glareCard: glareCard / frames, glareStrip: glareStrip / frames, glareStripMax, mean: mean / frames, ms: times[times.length >> 1], flagged };
	}
	async function lightTest() {
		if (!camera || !setup) return;
		finding = false;
		error = null;
		busy = true;
		try {
			const rows = [await lightRow(false), await lightRow(true)];
			lastTest = { time: Date.now(), note: glareNote, rows };
			bench.glare = [...bench.glare, lastTest];
			keep();
			await setLight(camera, lamp);
		} catch (e) {
			error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
		}
		testing = '';
		busy = false;
	}

	// --- 3: everything as one text ------------------------------------------------------------------

	let copied = $state(false);
	function allText(): string {
		let trials: DockTrial[] = [];
		try {
			trials = JSON.parse(localStorage.getItem('dock-trial-v1') ?? '[]') as DockTrial[];
		} catch {
			/* none */
		}
		return benchText({
			now: Date.now(),
			userAgent: navigator.userAgent,
			screen: `${screen.width}x${screen.height} at ${devicePixelRatio}x`,
			engine: usedEngine,
			probe: localStorage.getItem(PROBE_KEY),
			dock: setup ? { width: setup.width, height: setup.height, pxPerMm: setup.pxPerMm, empty: setup.empty } : null,
			arm: bench.arm,
			glare: bench.glare,
			trials
		});
	}
	let shown = $state('');
	async function copyAll() {
		shown = allText();
		try {
			await navigator.clipboard.writeText(shown);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			/* the text is shown below, to mark and copy by hand */
		}
	}
	function forget() {
		if (!confirm('Forget the height readings and light tests?')) return;
		bench = { arm: [], glare: [] };
		keep();
	}
	const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 2 : 1)} %`;
</script>

<svelte:head><title>Arm set-up · Card Sorter</title></svelte:head>

<main class="page">
	<Nav />
	<h1>Arm set-up</h1>
	<p>
		For the first session with the phone on its arm: find the height, compare the phone light on and
		off, and copy all results as one text. Lay the printed <a href={asset('dock-template.pdf')}>template</a> on the platform for step 1.
	</p>

	<div class="row">
		{#if !camera}
			<button class="main" onclick={start} disabled={busy}>Start the camera</button>
		{:else}
			<button onclick={stop}>Stop the camera</button>
			<button onclick={toggleLamp} disabled={!camera.hasLight || busy}>Phone light: {camera.hasLight ? (lamp ? 'on' : 'off') : 'this camera has none'}</button>
			<span class="note">Camera {camera.width}×{camera.height} px</span>
		{/if}
	</div>
	{#if error}<p class="bad">{error}</p>{/if}

	<!-- svelte-ignore a11y_media_has_caption -->
	<div class="stage" class:hidden={!camera} style:--ratio={camera ? camera.width / camera.height : 0.75}>
		<video bind:this={video} playsinline muted></video>
	</div>

	<h2>1. Height of the phone</h2>
	<div class="row">
		{#if !finding}
			<button class="main" onclick={findLoop} disabled={!camera || busy}>Start measuring</button>
		{:else}
			<button onclick={() => (finding = false)}>Stop measuring</button>
		{/if}
	</div>
	{#if live}
		<div class="advice {live.move}" aria-live="polite">
			<div class="arrow">{live.move === 'lower' ? '↓ LOWER' : live.move === 'raise' ? '↑ RAISE' : live.move === 'centre' ? '↔ CENTRE' : live.move === 'stay' ? '✓ GOOD' : '?'}</div>
			<div>{live.text}</div>
		</div>
		{#if live.found}
			<table>
				<tbody>
					<tr><th>Scale</th><td class="num">{live.pxPerMm.toFixed(1)} px/mm</td><td class="note">10 or more reads every test photo; 8 loses a few</td></tr>
					<tr><th>Height (rough)</th><td class="num">{live.heightMm} mm</td><td class="note">camera above the platform, guessed from the scale</td></tr>
					<tr><th>Sharpness</th><td class="num">{live.edgeMm === null ? '?' : `${live.edgeMm.toFixed(2)} mm`}</td><td class="note">{sharpWord(live.edgeMm)}: width of a mark's edge; 0.15 mm or less is sharp</td></tr>
					<tr><th>Glare</th><td class="num">{pct(live.glare)}</td><td class="note">burnt-out share of the platform; white paper under the light counts too</td></tr>
					<tr><th>Brightness</th><td class="num">{Math.round(live.mean)}</td><td class="note">0 to 255</td></tr>
					<tr><th>Room at the edge</th><td class="num">{pct(live.margin)}</td><td class="note">nearest platform corner to the picture's edge</td></tr>
				</tbody>
			</table>
			<div class="row">
				<label>Note (e.g. arm position) <input type="text" bind:value={note} size="24" /></label>
				<button onclick={keepReading}>Keep this reading</button>
			</div>
		{/if}
	{/if}
	{#if bench.arm.length}
		<table>
			<thead><tr><th>Note</th><th class="num">px/mm</th><th class="num">Height</th><th class="num">Edge</th><th class="num">Glare</th></tr></thead>
			<tbody>
				{#each bench.arm as a (a.time)}
					<tr><td>{a.note || '–'}</td><td class="num">{a.pxPerMm.toFixed(1)}</td><td class="num">{a.heightMm} mm</td><td class="num">{a.edgeMm === null ? '?' : a.edgeMm.toFixed(2)}</td><td class="num">{pct(a.glare)}</td></tr>
				{/each}
			</tbody>
		</table>
	{/if}

	<h2>2. Phone light on against off</h2>
	<p>
		Needs the <a href={resolve('/dock')}>dock reader</a> set up at this height. Lay one card on the platform (a foil, a
		curled foil, a dark card…), write what it is, and press the button. The page takes {frames} pictures with
		the light off and {frames} with it on, and reads each.
	</p>
	<div class="row">
		<label>Card and how it lies <input type="text" bind:value={glareNote} size="28" placeholder="foil, curled up, room light on" /></label>
		<label>Pictures each <input type="number" min="1" max="20" bind:value={frames} /></label>
		<button class="main" onclick={lightTest} disabled={!camera || !setup || busy || !camera.hasLight}>Run the light test</button>
	</div>
	{#if !setup}<p class="warn">The dock reader is not set up yet.</p>{/if}
	{#if camera && !camera.hasLight}<p class="warn">This camera has no light the page can switch.</p>{/if}
	{#if testing}<p>{testing}…</p>{/if}
	{#each [...bench.glare].reverse() as g (g.time)}
		<p><strong>{g.note || '(no note)'}</strong>: {glareVerdict(g)}</p>
		<table>
			<thead><tr><th>Light</th><th class="num">Read</th><th>Code</th><th class="num">Glare card</th><th class="num">Glare strip</th><th class="num">Bright</th><th class="num">ms</th></tr></thead>
			<tbody>
				{#each g.rows as r (r.light)}
					<tr><td>{r.light}</td><td class="num">{r.read}/{r.frames}</td><td>{r.code ?? '–'}</td><td class="num">{pct(r.glareCard)}</td><td class="num">{pct(r.glareStrip)}</td><td class="num">{Math.round(r.mean)}</td><td class="num">{Math.round(r.ms)}</td></tr>
				{/each}
			</tbody>
		</table>
	{/each}

	<h2>3. All results as one text</h2>
	<p>
		Height readings, light tests, the card table of the dock reader and the list of what this phone can do
		(open that page once before).
	</p>
	<div class="row">
		<button class="main" onclick={copyAll}>{copied ? 'Copied' : 'Copy everything'}</button>
		<button onclick={forget} disabled={!bench.arm.length && !bench.glare.length}>Forget readings and tests</button>
	</div>
	{#if shown}<pre class="all">{shown}</pre>{/if}
</main>

<style>
	.advice {
		display: flex;
		align-items: center;
		gap: 1rem;
		padding: 0.8rem 1rem;
		border-radius: 0.6rem;
		margin: 0.6rem 0;
		background: var(--pause);
		color: var(--pause-ink);
		font-size: 1.1rem;
	}
	.advice.stay {
		background: var(--ok-soft);
		color: var(--ink);
		border: 2px solid var(--ok);
	}
	.advice .arrow {
		font-size: 1.8rem;
		font-weight: 800;
		white-space: nowrap;
	}
	.all {
		max-height: 20rem;
		overflow: auto;
		font-size: 0.7rem;
		user-select: all;
	}
</style>
