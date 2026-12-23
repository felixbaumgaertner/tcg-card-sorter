<script lang="ts">
	import '../../lib/pages.css';
	import Nav from '../../lib/Nav.svelte';
	import { PROBE_KEY } from '../../lib/bench';
	import { probeBrowser, probeCameras, type ProbeLine } from '../../lib/probe';

	let lines = $state<ProbeLine[]>([]);
	let busy = $state(false);
	let copied = $state(false);
	const out = (group: string, name: string, value: string, ok: boolean | null = null) => {
		lines = [...lines, { group, name, value, ok }];
	};
	const groups = $derived([...new Set(lines.map((l) => l.group))]);
	const text = $derived(groups.map((g) => `${g}\n${lines.filter((l) => l.group === g).map((l) => `  ${l.name}: ${l.value}`).join('\n')}`).join('\n\n'));

	async function run(withCameras: boolean) {
		busy = true;
		lines = [];
		try {
			await probeBrowser(out);
			if (withCameras) await probeCameras(out);
		} catch (e) {
			out('Error', 'The check stopped', e instanceof Error ? `${e.name}: ${e.message}` : String(e), false);
		}
		busy = false;
		// Kept for the "copy everything" text of the arm page.
		if (withCameras) localStorage.setItem(PROBE_KEY, text);
	}
	async function copy() {
		await navigator.clipboard.writeText(text);
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}
	void run(false);
</script>

<svelte:head><title>What this phone can do · Card Sorter</title></svelte:head>

<main class="page">
	<Nav />
	<h1>What this phone can do</h1>
	<p>
		Shows what this browser offers for the sorter. Tap the button, allow the camera, then take a
		screenshot or copy the text. Nothing is sent anywhere.
	</p>
	<div class="row">
		<button class="main" onclick={() => run(true)} disabled={busy}>{busy ? 'Checking…' : 'Check the cameras too'}</button>
		<button onclick={copy} disabled={!lines.length}>{copied ? 'Copied' : 'Copy as text'}</button>
	</div>
	{#each groups as group (group)}
		<h2>{group}</h2>
		<table>
			<tbody>
				{#each lines.filter((l) => l.group === group) as line (line.name)}
					<tr>
						<td>{line.name}</td>
						<td class:good={line.ok === true} class:bad={line.ok === false}>{line.value}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/each}
</main>
