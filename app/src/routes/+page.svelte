<script lang="ts">
	import { asset, resolve } from '$app/paths';
	import { cards, sets } from '../lib/cards';

	const perSet = sets.map((set) => ({
		...set,
		count: cards.filter((c) => c.set === set.id).length
	}));
</script>

<svelte:head>
	<title>Card Sorter</title>
</svelte:head>

<main>
	<h1>Card Sorter</h1>
	<p>The phone side of the sorter. No machine is needed for any of these pages.</p>
	<ul>
		<li><a href={resolve('/probe')}>What this phone can do</a>: camera, light, graphics chip, Bluetooth</li>
		<li><a href={resolve('/sort')}>Sort tables</a>: which card goes to which drawer</li>
		<li><a href={resolve('/arm')}>Arm set-up</a>: find the phone's height, phone light on against off, all results as one text</li>
		<li><a href={resolve('/dock')}>Dock reader</a>: set up with the paper template, read cards, test table</li>
		<li><a href={resolve('/run')}>Sorting run</a>: the whole loop with the machine over Bluetooth, or a pretend machine</li>
		<li><a href={resolve('/ocr-test')}>Free reader test</a>: phone held by hand over a card</li>
	</ul>
	<p>The built-in card list is loaded:</p>
	<table>
		<thead>
			<tr><th>Set</th><th>Name</th><th>Released</th><th>Cards</th></tr>
		</thead>
		<tbody>
			{#each perSet as set (set.id)}
				<tr><td>{set.id}</td><td>{set.name}</td><td>{set.published}</td><td>{set.count}</td></tr>
			{/each}
		</tbody>
		<tfoot>
			<tr><td colspan="3">Total</td><td>{cards.length}</td></tr>
		</tfoot>
	</table>
	<p class="note">Third-party parts (text reader models, ONNX Runtime): <a href={asset('licences/NOTICE.txt')}>notices and licences</a>.</p>
</main>

<style>
	main {
		max-width: 40rem;
		margin: 0 auto;
		padding: 1.5rem 1rem;
		font-family: system-ui, sans-serif;
		line-height: 1.5;
	}
	table {
		width: 100%;
		border-collapse: collapse;
	}
	th,
	td {
		text-align: left;
		padding: 0.4rem 0.5rem;
		border-bottom: 1px solid color-mix(in srgb, currentColor 20%, transparent);
	}
	td:last-child,
	th:last-child {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	tfoot td {
		font-weight: 600;
	}
</style>
