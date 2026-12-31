<script lang="ts">
	import { asset, resolve } from '$app/paths';
	import '../lib/pages.css';
	import { cards, sets } from '../lib/cards';

	const perSet = sets.map((set) => ({
		...set,
		count: cards.filter((c) => c.set === set.id).length
	}));
	// In the order they are needed: once per phone, once per set-up, then every time.
	const steps = [
		{ href: resolve('/probe'), name: 'What this phone can do', text: 'Camera, light, graphics chip, Bluetooth. Once per phone.' },
		{ href: resolve('/arm'), name: 'Arm set-up', text: "Find the phone's height; phone light on against off." },
		{ href: resolve('/dock'), name: 'Dock reader', text: 'Set up with the paper template, read cards, test table.' },
		{ href: resolve('/sort'), name: 'Sort tables', text: 'Which card goes to which drawer.' },
		{ href: resolve('/run'), name: 'Sorting run', text: 'The whole loop with the machine, or with a pretend machine.', main: true }
	];
</script>

<svelte:head>
	<title>Card Sorter</title>
</svelte:head>

<main class="page">
	<h1>Card Sorter</h1>
	<p>The phone side of the sorter. No machine is needed for any of these pages.</p>
	<ol class="tiles">
		{#each steps as s, i (s.href)}
			<li>
				<a href={s.href} class:main={s.main}>
					<span class="no">{i + 1}</span>
					<span class="text"><strong>{s.name}</strong><span>{s.text}</span></span>
					<span class="go" aria-hidden="true">›</span>
				</a>
			</li>
		{/each}
	</ol>
	<p class="note">Also: <a href={resolve('/ocr-test')}>free reader test</a> (phone held by hand over a card).</p>

	<h2>The built-in card list</h2>
	<div class="wide">
		<table>
			<thead>
				<tr><th>Set</th><th>Name</th><th>Released</th><th class="num">Cards</th></tr>
			</thead>
			<tbody>
				{#each perSet as set (set.id)}
					<tr><td>{set.id}</td><td>{set.name}</td><td>{set.published}</td><td class="num">{set.count}</td></tr>
				{/each}
			</tbody>
			<tfoot>
				<tr><td colspan="3">Total</td><td class="num">{cards.length}</td></tr>
			</tfoot>
		</table>
	</div>
	<p class="note">Third-party parts (text reader models, ONNX Runtime): <a href={asset('licences/NOTICE.txt')}>notices and licences</a>.</p>
</main>

<style>
	.tiles {
		list-style: none;
		padding: 0;
		margin: var(--s4) 0;
		display: grid;
		gap: var(--s2);
	}
	.tiles a {
		display: flex;
		align-items: center;
		gap: var(--s3);
		min-height: 4rem;
		padding: var(--s3) var(--s4);
		border-radius: var(--radius-l);
		background: var(--surface);
		color: var(--ink);
		text-decoration: none;
		box-shadow: var(--shadow);
		border: 1.5px solid transparent;
	}
	.tiles a.main {
		background: var(--accent);
		color: var(--accent-ink);
	}
	.no {
		flex: none;
		width: 2rem;
		height: 2rem;
		border-radius: 50%;
		display: grid;
		place-items: center;
		font-weight: 700;
		background: var(--accent-soft);
		color: var(--ink);
	}
	.main .no {
		background: var(--accent-ink);
		color: var(--accent);
	}
	.text {
		flex: 1;
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.text strong {
		font-size: var(--text-l);
	}
	.text span {
		font-size: var(--text-s);
		opacity: 0.85;
	}
	.go {
		font-size: var(--text-xl);
		opacity: 0.6;
	}
</style>
