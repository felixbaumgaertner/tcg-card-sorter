<script lang="ts">
	import { onDestroy } from 'svelte';
	import { asset } from '$app/paths';
	import '../../lib/pages.css';
	import Nav from '../../lib/Nav.svelte';
	import { cardByPrint } from '../../lib/cards';
	import type { PrintedCode } from '../../lib/code';
	import { grab, loadModels, setLight, setZoom, startCamera, stopCamera, type Camera } from '../../lib/reader/browser';
	import { calibrate, dockFromMarks } from '../../lib/reader/calibrate';
	import { cutStrip, defaultDock, readDock, stripCorners, stripPlaces } from '../../lib/reader/dock';
	import { checkTopView, defaultGeometry, inPicture, medianColour, topView, type Geometry } from '../../lib/reader/geometry';
	import type { Point } from '../../lib/reader/plane';
	import type { Picture } from '../../lib/reader/reader';
	import { MARKS } from '../../lib/reader/template';
	import { dockFor, loadDock, saveDock, type DockSetup } from '../../lib/store';

	let video = $state<HTMLVideoElement | null>(null);
	let camera = $state<Camera | null>(null);
	let size = $state('3840x2160');
	let light = $state(true);
	let zoom = $state(1);
	let busy = $state(false);
	let status = $state('Start the camera.');
	let error = $state<string | null>(null);

	let setup = $state<DockSetup | null>(loadDock());
	/** Top view of the empty dock, taken in this visit; better than one colour. */
	let emptyView: Picture | null = null;
	let hasEmptyView = $state(false);
	/** Marks tapped by hand, in picture pixels. */
	let taps = $state<Point[]>([]);
	let tapping = $state(false);

	const frame = $derived(camera ? { width: camera.width, height: camera.height } : { width: 0, height: 0 });
	const dock = $derived(setup && camera ? dockFor(setup, camera.width, camera.height) : null);
	const poly = (points: Point[]) => points.map((p) => `${p.x},${p.y}`).join(' ');
	const platformLine = $derived(
		dock
			? poly([inPicture(dock, { x: 0, y: 0 }), inPicture(dock, { x: 66, y: 0 }), inPicture(dock, { x: 66, y: 92 }), inPicture(dock, { x: 0, y: 92 })])
			: ''
	);
	const stopLine = $derived(dock ? poly([inPicture(dock, { x: 0, y: 92 }), inPicture(dock, { x: 66, y: 92 })]) : '');
	const cardLine = $derived.by(() => {
		if (!dock || !setup) return '';
		const { x, y } = setup.dock.cardAt;
		return poly([inPicture(dock, { x, y }), inPicture(dock, { x: x + 63, y }), inPicture(dock, { x: x + 63, y: y + 88 }), inPicture(dock, { x, y: y + 88 })]);
	});
	const stripLines = $derived(dock && setup ? stripPlaces(dock, setup.dock).map((p) => ({ turn: p.turn, points: poly(stripCorners(dock, p)) })) : []);

	const known = (code: PrintedCode) => cardByPrint(code.set, code.number, code.total) !== undefined;

	function keep() {
		if (setup) saveDock($state.snapshot(setup) as DockSetup);
	}

	async function start() {
		error = null;
		busy = true;
		try {
			const [w, h] = size.split('x').map(Number);
			camera = await startCamera(video!, w, h);
			await setLight(camera, light).catch(() => {});
			// The zoom of the set-up, so that the strips drawn fit the picture.
			if (setup?.zoom && camera.zoom) {
				zoom = setup.zoom;
				await setZoom(camera, zoom).catch(() => {});
			}
			status = `Camera ${camera.width}×${camera.height} px.`;
			// Load the text reader in the background so the first read does not wait for it.
			void loadModels().catch(() => {});
		} catch (e) {
			error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
		}
		busy = false;
	}
	function stop() {
		stopCamera(camera, video);
		camera = null;
	}
	onDestroy(stop);

	// --- step 1: template --------------------------------------------------------------------------

	function newSetup(marks: Point[], pxPerMm: number, toPicture: number[]) {
		setup = {
			toPicture,
			width: camera!.width,
			height: camera!.height,
			pxPerMm,
			empty: null,
			dock: setup?.dock ?? { ...defaultDock },
			geometry: setup?.geometry ?? { ...defaultGeometry },
			// The strips only fit at this zoom; the sorting page sets it again.
			zoom: camera!.zoom ? zoom : null
		};
		emptyView = null;
		hasEmptyView = false;
		taps = marks;
		keep();
	}

	function findTemplate() {
		const found = calibrate(grab(video!));
		if (!found) {
			status = 'Template not found. All four round marks must be in the picture, without glare. Or tap them by hand.';
			return;
		}
		newSetup(found.marks, found.pxPerMm, found.dock.toPicture);
		status = `Template found: ${found.pxPerMm.toFixed(1)} pixels per millimetre. Now take the template away.`;
	}

	function tap(event: MouseEvent) {
		if (!tapping || !camera) return;
		const box = (event.currentTarget as SVGElement).getBoundingClientRect();
		taps = [...taps, { x: ((event.clientX - box.left) / box.width) * camera.width, y: ((event.clientY - box.top) / box.height) * camera.height }];
		if (taps.length < 4) return;
		tapping = false;
		const made = dockFromMarks(taps);
		if (!made) {
			status = 'These four points do not work. Try again.';
			return;
		}
		const along = Math.hypot(taps[0].x - taps[1].x, taps[0].y - taps[1].y) / (MARKS[0].y - MARKS[1].y);
		newSetup(taps, along, made.toPicture);
		status = `Set by hand: about ${along.toFixed(1)} pixels per millimetre. Now take the template away.`;
	}

	// --- step 2: empty platform --------------------------------------------------------------------

	function takeEmpty() {
		if (!setup || !dock) return;
		const pic = grab(video!);
		emptyView = topView(pic, dock, setup.geometry);
		hasEmptyView = true;
		// The colour is kept for later visits; it only describes the platform itself.
		setup.empty = medianColour(topView(pic, dock, { ...setup.geometry, margin: 0 }));
		keep();
		status = `Empty platform taken (colour ${setup.empty.join(', ')}).`;
	}

	// --- step 3: read ------------------------------------------------------------------------------

	interface Trial {
		code: string | null;
		name: string | null;
		how: string;
		ms: number;
		readMs: number;
		geometry: Geometry | null;
		verdict: 'right' | 'wrong' | 'unread' | null;
	}
	const TRIAL_KEY = 'dock-trial-v1';
	let trials = $state<Trial[]>(JSON.parse(localStorage.getItem(TRIAL_KEY) ?? '[]'));
	let last = $state<Trial | null>(null);
	let stripCanvases = $state<HTMLCanvasElement[]>([]);
	let copied = $state(false);

	function check(pic: Picture): Geometry | null {
		if (!setup || !dock) return null;
		const view = topView(pic, dock, setup.geometry);
		if (emptyView && emptyView.width === view.width && emptyView.height === view.height) return checkTopView(view, dock, emptyView, setup.geometry);
		return setup.empty ? checkTopView(view, dock, setup.empty, setup.geometry) : null;
	}

	async function read() {
		if (!setup || !dock) return;
		busy = true;
		error = null;
		try {
			status = 'Reading…';
			const models = await loadModels();
			const t0 = performance.now();
			const pic = grab(video!);
			const geometry = check(pic);
			const found = await readDock(pic, dock, models, { ...$state.snapshot(setup.dock), known, markCheck: undefined });
			const ms = Math.round(performance.now() - t0);
			const code = found.code;
			last = {
				code: code ? `${code.set} ${code.number}${code.total ? `/${code.total}` : ''}` : null,
				name: code ? (cardByPrint(code.set, code.number, code.total)?.name ?? null) : null,
				how: found.how === 'strip' ? `strip, card turned ${found.turn}°` : found.how === 'search' ? 'free search' : `${found.strips} strips, nothing`,
				ms,
				readMs: found.ms,
				geometry,
				verdict: null
			};
			// Show what the reader was given.
			stripPlaces(dock, setup.dock).forEach((place, i) => {
				const canvas = stripCanvases[i];
				if (!canvas) return;
				const strip = cutStrip(pic, dock, place, 8);
				canvas.width = strip.width;
				canvas.height = strip.height;
				canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(strip.data), strip.width, strip.height), 0, 0);
			});
			status = 'Done.';
		} catch (e) {
			error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
		}
		busy = false;
	}

	function judge(verdict: Trial['verdict']) {
		if (!last) return;
		trials = [...trials, { ...last, verdict }];
		localStorage.setItem(TRIAL_KEY, JSON.stringify(trials));
		last = null;
	}
	function clearTrials() {
		if (!confirm('Delete the test table?')) return;
		trials = [];
		localStorage.removeItem(TRIAL_KEY);
	}
	const tally = $derived({
		right: trials.filter((t) => t.verdict === 'right').length,
		unread: trials.filter((t) => t.verdict === 'unread').length,
		wrong: trials.filter((t) => t.verdict === 'wrong').length,
		ms: trials.length ? Math.round(trials.reduce((n, t) => n + t.ms, 0) / trials.length) : 0,
		faults: trials.filter((t) => t.geometry && !t.geometry.ok).length
	});
	const trialText = $derived(
		[
			`cards ${trials.length}\tright ${tally.right}\tunread ${tally.unread}\tWRONG ${tally.wrong}\tms per card ${tally.ms}\tlies-wrong flags ${tally.faults}`,
			`camera ${frame.width}x${frame.height}\tpx/mm ${setup?.pxPerMm.toFixed(1) ?? '?'}`,
			...trials.map((t, i) => `${i + 1}\t${t.verdict}\t${t.code ?? '-'}\t${t.name ?? '-'}\t${t.ms} ms\t${t.how}\t${t.geometry ? (t.geometry.ok ? 'lies right' : t.geometry.faults.join('+')) : 'not checked'}`)
		].join('\n')
	);
	async function copy() {
		await navigator.clipboard.writeText(trialText);
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}
</script>

<svelte:head><title>Dock reader · Card Sorter</title></svelte:head>

<main class="page">
	<Nav />
	<h1>Dock reader</h1>
	<p>
		For the phone on its arm above the platform. The card always lies in the same place, so only
		two small strips are read instead of the whole picture. Set it up once with the paper
		template (<a href={asset('dock-template.pdf')}>PDF</a>, <a href={asset('dock-template.png')}>PNG</a>;
		print at 100 % and cut it out).
	</p>

	<div class="row">
		<label>
			Camera size
			<select bind:value={size} disabled={camera !== null}>
				<option value="3840x2160">4K (3840×2160)</option>
				<option value="2560x1440">2560×1440</option>
				<option value="1920x1440">1920×1440</option>
				<option value="1920x1080">1920×1080</option>
			</select>
		</label>
		{#if camera}
			<button onclick={stop}>Stop camera</button>
			{#if camera.hasLight}
				<label><input type="checkbox" bind:checked={light} onchange={() => camera && setLight(camera, light)} /> Light</label>
			{/if}
			{#if camera.zoom}
				<label>
					Zoom {zoom.toFixed(1)}
					<input type="range" min={camera.zoom.min} max={camera.zoom.max} step={camera.zoom.step} bind:value={zoom} onchange={() => camera && setZoom(camera, zoom)} />
				</label>
			{/if}
		{:else}
			<button class="main" onclick={start} disabled={busy}>Start camera</button>
		{/if}
	</div>
	{#if camera?.zoom && setup && (setup.zoom ?? zoom) !== zoom}
		<p class="warn">The set-up was made at zoom {(setup.zoom ?? 1).toFixed(1)}; at another zoom the strips lie elsewhere. Find the template again, or set the zoom back.</p>
	{/if}
	{#if camera && setup && (setup.width / setup.height).toFixed(2) !== (camera.width / camera.height).toFixed(2)}
		<p class="warn">The set-up was made with another picture shape ({setup.width}×{setup.height}). Set it up again.</p>
	{/if}

	<!-- svelte-ignore a11y_media_has_caption -->
	<div class="stage" class:hidden={!camera} style:--ratio={frame.height ? frame.width / frame.height : 0.75}>
		<video bind:this={video} playsinline muted></video>
		{#if camera}
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
			<svg viewBox="0 0 {frame.width} {frame.height}" onclick={tap} style:cursor={tapping ? 'crosshair' : 'default'}>
				{#if dock}
					<polygon points={platformLine} class="platform" />
					<polyline points={stopLine} class="stop" />
					<polygon points={cardLine} class="card" />
					{#each stripLines as s (s.turn)}<polygon points={s.points} class="strip" class:side={s.turn === 90 || s.turn === 270} />{/each}
				{/if}
				{#each taps as p, i (i)}<circle cx={p.x} cy={p.y} r={frame.width / 90} class="mark" class:big={i === 0} />{/each}
				{#if last?.geometry?.corners.length && dock}
					<polygon points={poly(last.geometry.corners.map((c) => inPicture(dock, c)))} class="seen" class:fault={!last.geometry.ok} />
				{/if}
			</svg>
		{/if}
	</div>
	<p role="status">{status}</p>
	{#if error}<p class="bad">{error}</p>{/if}

	{#if camera}
		<h2>1. Set up with the template</h2>
		<p class="note">
			Lay the template on the platform, big mark at the end stop. All four marks must be in the picture.
			The white frame then shows the platform, the thick edge the end stop.
		</p>
		<div class="row">
			<button class="main" onclick={findTemplate}>Find the template</button>
			<button
				onclick={() => {
					taps = [];
					tapping = true;
					status = 'Tap the four marks in the picture: the big one first, then clockwise.';
				}}>Tap the marks by hand</button
			>
			{#if setup}<span class="note">{setup.pxPerMm.toFixed(1)} px/mm at {setup.width}×{setup.height}</span>{/if}
		</div>
	{/if}

	{#if camera && setup}
		<h2>2. Empty platform</h2>
		<p class="note">Take the template away, leave the platform empty, light as it will be when sorting.</p>
		<div class="row">
			<button class="main" onclick={takeEmpty}>Take the empty platform</button>
			<span class="note">
				{hasEmptyView ? 'Picture taken for this visit.' : setup.empty ? `Colour from last time: ${setup.empty.join(', ')}.` : 'Not taken: the card is read, but not checked for lying right.'}
			</span>
		</div>

		<h2>3. Put a card in and read</h2>
		<p class="note">
			Yellow: where a card should lie. Green: the two strips that are read (blue: battlefields).
			If the code line is not inside a green strip, move the card frame below.
		</p>
		<div class="row">
			<button class="main" onclick={read} disabled={busy}>Read</button>
			{#if last}
				{#if last.code}
					<button onclick={() => judge('right')}>Right</button>
					<button onclick={() => judge('wrong')}>WRONG</button>
				{:else}
					<button onclick={() => judge('unread')}>Count as unread</button>
				{/if}
			{/if}
		</div>
		{#if last}
			<p>
				{#if last.code}
					<strong class="good">{last.code}</strong> {last.name ?? ''}
				{:else}
					<strong class="warn">No code read</strong>
				{/if}
				<span class="note">· {last.ms} ms in all, reading {last.readMs} ms · {last.how}</span>
			</p>
			{#if last.geometry}
				<p class:bad={!last.geometry.ok}>
					{last.geometry.ok ? 'Lies right.' : `Lies wrong: ${last.geometry.faults.join(', ')}.`}
					<span class="note">
						angle {last.geometry.angle.toFixed(1)}°, to the end stop {last.geometry.gap.toFixed(1)} mm, off centre {last.geometry.side.toFixed(1)} mm,
						outline {last.geometry.width.toFixed(1)} × {last.geometry.length.toFixed(1)} mm, filled {(last.geometry.fill * 100).toFixed(0)} %
					</span>
				</p>
			{/if}
		{/if}
		<div class="strips">
			{#each stripLines as s, i (s.turn)}<canvas bind:this={stripCanvases[i]} title="strip for a card turned {s.turn}°"></canvas>{/each}
		</div>

		<h2>Test table</h2>
		<p class="note">Put in a card, tap Read, then say whether the code shown is the card's. 50 cards give a fair number.</p>
		<table>
			<thead><tr><th class="num">Cards</th><th class="num">Right</th><th class="num">Unread</th><th class="num">WRONG</th><th class="num">ms per card</th></tr></thead>
			<tbody>
				<tr>
					<td class="num">{trials.length}</td>
					<td class="num good">{tally.right}</td>
					<td class="num">{tally.unread}</td>
					<td class="num" class:bad={tally.wrong > 0}>{tally.wrong}</td>
					<td class="num">{tally.ms}</td>
				</tr>
			</tbody>
		</table>
		<div class="row">
			<button onclick={copy} disabled={!trials.length}>{copied ? 'Copied' : 'Copy the table'}</button>
			<button onclick={() => (trials = trials.slice(0, -1))} disabled={!trials.length}>Remove last</button>
			<button onclick={clearTrials} disabled={!trials.length}>Clear</button>
		</div>

		<h2>Settings</h2>
		<div class="grid">
			<label>Card frame, from the left (mm) <input type="number" step="0.5" bind:value={setup.dock.cardAt.x} onchange={keep} /></label>
			<label>Card frame, from the far end (mm) <input type="number" step="0.5" bind:value={setup.dock.cardAt.y} onchange={keep} /></label>
			<label>Strip: from the card's left (mm) <input type="number" step="0.5" bind:value={setup.dock.strip.x} onchange={keep} /></label>
			<label>Strip: from the card's top (mm) <input type="number" step="0.5" bind:value={setup.dock.strip.y} onchange={keep} /></label>
			<label>Strip: length (mm) <input type="number" step="1" bind:value={setup.dock.strip.w} onchange={keep} /></label>
			<label>Strip: height (mm) <input type="number" step="0.5" bind:value={setup.dock.strip.h} onchange={keep} /></label>
			<label><input type="checkbox" bind:checked={setup.dock.sideways} onchange={keep} /> Also read battlefields (two more strips)</label>
			<label><input type="checkbox" bind:checked={setup.dock.fallback} onchange={keep} /> Nothing in the strips: search the whole picture</label>
			<label>Card if the colour differs by more than <input type="number" step="5" bind:value={setup.geometry.colourDistance} onchange={keep} /></label>
			<label>Crooked above (degrees) <input type="number" step="0.5" bind:value={setup.geometry.maxAngle} onchange={keep} /></label>
			<label>Short: further from the end stop than (mm) <input type="number" step="0.5" bind:value={setup.geometry.maxGap} onchange={keep} /></label>
			<label>Off centre by more than (mm) <input type="number" step="0.5" bind:value={setup.geometry.maxSide} onchange={keep} /></label>
			<label>Double: outline bigger than a card by (mm) <input type="number" step="0.5" bind:value={setup.geometry.maxExtra} onchange={keep} /></label>
			<label>Double: outline fills less than <input type="number" step="0.01" bind:value={setup.geometry.minFill} onchange={keep} /></label>
		</div>
	{/if}
</main>

<style>
	.platform {
		fill: none;
		stroke: #fff;
		stroke-width: 3;
		vector-effect: non-scaling-stroke;
	}
	.stop {
		fill: none;
		stroke: #fff;
		stroke-width: 8;
		vector-effect: non-scaling-stroke;
	}
	.card {
		fill: none;
		stroke: #ffd33d;
		stroke-width: 2;
		stroke-dasharray: 8 6;
		vector-effect: non-scaling-stroke;
	}
	.strip {
		fill: rgb(63 185 80 / 0.15);
		stroke: #3fb950;
		stroke-width: 2;
		vector-effect: non-scaling-stroke;
	}
	.strip.side {
		fill: rgb(88 166 255 / 0.12);
		stroke: #58a6ff;
	}
	.mark {
		fill: none;
		stroke: #ff7b72;
		stroke-width: 3;
		vector-effect: non-scaling-stroke;
	}
	.mark.big {
		stroke-width: 6;
	}
	.seen {
		fill: none;
		stroke: #3fb950;
		stroke-width: 4;
		vector-effect: non-scaling-stroke;
	}
	.seen.fault {
		stroke: #ff7b72;
	}
	.strips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.strips canvas {
		width: 100%;
		max-width: 21rem;
		border-radius: 0.2rem;
		background: #223;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr));
		gap: 0.5rem 1rem;
	}
	.grid label {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
	}
</style>
