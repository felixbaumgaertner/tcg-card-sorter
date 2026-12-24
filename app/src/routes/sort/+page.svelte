<script lang="ts">
	import '../../lib/pages.css';
	import Nav from '../../lib/Nav.svelte';
	import { cards, sets } from '../../lib/cards';
	import sample from '../../lib/data/prices.sample.json';
	import { loadOrder, loadRun, loadSort, saveOrder, saveRun, saveSort } from '../../lib/store';
	import { estimate, gathering, goalOrder, passesFor, planPasses, sampleCollection } from '../../lib/sort/passes';
	import {
		countDrawers,
		defaultSettings,
		DRAWERS,
		MODES,
		passByNumber,
		passBySet,
		problems,
		sortDrawers,
		type Mode,
		type Prices
	} from '../../lib/sort/planner';

	const prices = sample as Prices;
	const start = loadSort();
	let mode = $state<Mode>(start.mode);
	let settings = $state(start.settings);
	const drawerNumbers = Array.from({ length: DRAWERS }, (_, i) => i + 1);

	// Every change is kept at once.
	$effect(() => saveSort(mode, $state.snapshot(settings)));

	const counts = $derived(countDrawers(cards, mode, settings, prices));
	const wrong = $derived(problems(settings, mode));

	const domainNames: Record<string, string> = { multi: 'Two domains', none: 'No domain (battlefields, tokens)' };

	// Set and number: building a pass.
	let passSets = $state(sets.map((s) => s.id).join(' '));
	let splitSet = $state(sets[0].id);
	let splitFrom = $state(1);
	let splitTo = $state(300);
	const highest = (set: string) => Math.max(0, ...cards.filter((c) => c.set === set).map((c) => c.num));

	function bySet() {
		settings.setnum.rows = passBySet(passSets.toUpperCase().split(/[\s,]+/).filter(Boolean), settings);
	}
	function byNumber() {
		settings.setnum.rows = passByNumber(splitSet, splitFrom, splitTo, settings);
	}
	function reset() {
		if (confirm('Put all tables back to the defaults?')) settings = defaultSettings();
	}

	// --- full order in several passes ---
	let order = $state(loadOrder(sets.map((x) => x.id)));
	$effect(() => saveOrder($state.snapshot(order)));
	let orderSets = $state(order.sets.join(' '));
	// A full-order run is under way (pass 1 was started): the reject drawer and "piles are turned over"
	// must stay as they were until the last pass, or the order comes out wrong.
	const locked = $derived(order.fixed ?? null);
	function endOrderRun() {
		if (!confirm('End the full-order run? The next one starts again with pass 1 and ALL cards.')) return;
		order.fixed = null;
		saveRun({ ...loadRun(), orderPass: 0 });
	}
	$effect(() => {
		const wanted = orderSets.toUpperCase().split(/[\s,]+/).filter((id, i, all) => sets.some((x) => x.id === id) && all.indexOf(id) === i);
		if (wanted.length && wanted.join() !== order.sets.join()) order.sets = wanted;
	});
	let secondsPerCard = $state(2);
	const orderKinds = $derived(goalOrder(cards, order.sets).map((c) => c.id));
	const orderDrawers = $derived(sortDrawers(settings));
	const orderPlan = $derived(orderDrawers.length >= 2 ? planPasses(orderKinds, orderDrawers, order.reversing) : null);
	const orderTable = $derived(
		orderPlan
			? [500, 1000, 3000].map((n) => {
					const stack = sampleCollection(cards.filter((c) => order.sets.includes(c.set)), n, n);
					const own = new Set(stack);
					const knownPlan = planPasses(orderKinds.filter((k) => own.has(k)), orderDrawers, order.reversing);
					return { n, all: estimate(orderPlan, stack, settings.capacity, 500, secondsPerCard), known: estimate(knownPlan, stack, settings.capacity, 500, secondsPerCard) };
				})
			: []
	);
</script>

<svelte:head><title>Sort tables · Card Sorter</title></svelte:head>

{#snippet pick(get: () => number, set: (v: number) => void, zero: string)}
	<select value={get()} onchange={(e) => set(Number(e.currentTarget.value))}>
		<option value={0}>{zero}</option>
		{#each drawerNumbers as d (d)}
			<option value={d}>{d}{d === settings.rejectDrawer ? ' (reject)' : ''}</option>
		{/each}
	</select>
{/snippet}

<main class="page">
	<Nav />
	<h1>Sort tables</h1>
	{#if locked}
		<div class="warn">
			<p>
				A full-order run is under way (pass 1 was started {new Date(locked.at).toLocaleString()} with reject drawer {locked.reject || 'none'}, piles {locked.reversing ? 'turned over' : 'not turned over'}).
				The reject drawer and "piles are turned over" are LOCKED until its last pass is done: changing either between passes puts the cards into the wrong order.
			</p>
			<button onclick={endOrderRun}>End the full-order run (the next one starts with pass 1)</button>
		</div>
	{/if}
	<p>
		Which card goes to which of the ten drawers. Pick how to sort, change the table, and see below
		how the cards would spread. A card that is not read for certain always goes to the reject
		drawer. Everything is kept on this device.
	</p>

	<div class="row">
		<label>
			Sort by
			<select bind:value={mode}>
				{#each MODES as m (m.id)}<option value={m.id}>{m.name}</option>{/each}
			</select>
		</label>
		<label>
			Reject drawer
			{#if locked}
				<strong>{settings.rejectDrawer || 'none'}</strong> (locked)
			{:else}
				{@render pick(() => settings.rejectDrawer, (v) => (settings.rejectDrawer = v), 'none: stop the machine')}
			{/if}
		</label>
		<button onclick={reset} disabled={!!locked}>Defaults</button>
	</div>

	{#each wrong as line (line)}<p class="warn">{line}</p>{/each}

	<h2>Table</h2>
	{#if mode === 'domain'}
		<table>
			<thead><tr><th>Domain</th><th>Drawer</th></tr></thead>
			<tbody>
				{#each settings.domain as row (row.key)}
					<tr>
						<td>{domainNames[row.key] ?? row.key}</td>
						<td>{@render pick(() => row.drawer, (v) => (row.drawer = v), 'reject')}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{:else if mode === 'rarity'}
		<table>
			<thead><tr><th>Rarity</th><th>Drawer</th></tr></thead>
			<tbody>
				{#each settings.rarity as row (row.key)}
					<tr>
						<td>{row.key}</td>
						<td>{@render pick(() => row.drawer, (v) => (row.drawer = v), 'reject')}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{:else if mode === 'value'}
		<p class="note warn">
			Prices: {prices.source} ({prices.date}). Real prices are not built in yet.
		</p>
		<table>
			<thead><tr><th>Worth less than (EUR)</th><th>Drawer</th><th></th></tr></thead>
			<tbody>
				{#each settings.value.rows as row, i (i)}
					<tr>
						<td>
							{#if Number.isFinite(row.below)}
								<input type="number" min="0" step="0.1" bind:value={row.below} />
							{:else}
								everything above
							{/if}
						</td>
						<td>{@render pick(() => row.drawer, (v) => (row.drawer = v), 'reject')}</td>
						<td>
							{#if Number.isFinite(row.below)}
								<button onclick={() => settings.value.rows.splice(i, 1)} aria-label="Remove this line">−</button>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
		<div class="row">
			<button
				onclick={() => {
					const rows = settings.value.rows;
					const last = rows.findLast((r) => Number.isFinite(r.below))?.below ?? 0.5;
					rows.splice(Math.max(0, rows.length - 1), 0, { below: last * 2, drawer: 0 });
				}}>Add a line</button
			>
			<label>
				No price
				{@render pick(() => settings.value.noPrice, (v) => (settings.value.noPrice = v), 'reject')}
			</label>
			<label>
				Foil or plain decides
				{@render pick(() => settings.value.foilUnsure, (v) => (settings.value.foilUnsure = v), 'reject')}
			</label>
		</div>
		<p class="note">
			The camera cannot tell a foil card from a plain one. Where the two prices fall on different
			sides of a line, the card is not guessed but sent to the drawer chosen under "Foil or plain decides".
		</p>
	{:else}
		<p class="note">
			Sorting by set and number takes several passes: first one drawer per set, then each set's
			pile is split into number ranges, and each range again, until the piles are in order.
			Cards outside the ranges of a pass go to the reject drawer.
		</p>
		<div class="row">
			<input type="text" bind:value={passSets} size="28" aria-label="Sets, in drawer order" />
			<button onclick={bySet}>Pass by set</button>
		</div>
		<div class="row">
			<select bind:value={splitSet} onchange={() => ((splitFrom = 1), (splitTo = highest(splitSet)))}>
				{#each sets as s (s.id)}<option value={s.id}>{s.id}</option>{/each}
			</select>
			<input type="number" min="0" bind:value={splitFrom} />
			to
			<input type="number" min="0" bind:value={splitTo} />
			<button onclick={byNumber}>Split into ranges</button>
		</div>
		<table>
			<thead><tr><th>Set</th><th>From</th><th>To</th><th>Drawer</th><th></th></tr></thead>
			<tbody>
				{#each settings.setnum.rows as row, i (i)}
					<tr>
						<td><input type="text" size="4" bind:value={row.set} /></td>
						<td><input type="number" min="0" bind:value={row.from} /></td>
						<td><input type="number" min="0" bind:value={row.to} /></td>
						<td>{@render pick(() => row.drawer, (v) => (row.drawer = v), 'reject')}</td>
						<td><button onclick={() => settings.setnum.rows.splice(i, 1)} aria-label="Remove this range">−</button></td>
					</tr>
				{/each}
			</tbody>
		</table>
		<div class="row">
			<button onclick={() => settings.setnum.rows.push({ set: splitSet, from: 1, to: 999, drawer: 0 })}>Add a range</button>
			<label>
				<input type="checkbox" bind:checked={settings.setnum.variantsFollow} />
				Alternate art and other variants follow their number
			</label>
		</div>
	{/if}

	<h2>How the cards would spread</h2>
	<p class="note">
		Counted over the built-in list: one of each of the {cards.length} printings, not your own cards.
		"Holds" is each drawer's size; change it to match the machine.
	</p>
	<table>
		<thead><tr><th>Drawer</th><th class="num">Cards</th><th class="num">Holds</th><th>What</th></tr></thead>
		<tbody>
			{#each counts.slice(1) as c (c.drawer)}
				<tr>
					<td>{c.drawer}{c.reject ? ' reject' : ''}</td>
					<td class="num" class:warn={c.count > c.capacity}>{c.count}</td>
					<td class="num"><input type="number" min="0" step="10" bind:value={settings.capacity[c.drawer - 1]} /></td>
					<td class="note">{c.parts.map((p) => `${p.reason} ${p.count}`).join(' · ')}</td>
				</tr>
			{/each}
			{#if counts[0].count}
				<tr><td>Machine stops</td><td class="num warn">{counts[0].count}</td><td></td><td class="note">no reject drawer set</td></tr>
			{/if}
		</tbody>
	</table>

	<h2>Full order by set and number</h2>
	<p>
		Ten drawers cannot hold a whole set in order, so the stack goes through the machine several times.
		Every card kind has a place number; pass 1 sorts by its last "digit" (one digit = one sort drawer),
		pass 2 by the one before, and so on. After each pass the piles are put together in drawer order,
		without shuffling, and fed again. After the last pass the stack is in order.
		Choose "Set and number: full order" and the pass on the <em>Sorting run</em> page.
	</p>
	<div class="row">
		<label>Sets, in the wanted order <input type="text" size="40" bind:value={orderSets} /></label>
		<label><input type="checkbox" bind:checked={order.reversing} disabled={!!locked} /> Piles are turned over between passes{locked ? ' (locked)' : ''}</label>
		<label>Seconds per card (guess) <input type="number" min="0.5" step="0.5" bind:value={secondsPerCard} /></label>
	</div>
	{#if orderPlan}
		<p>
			{orderKinds.length} card kinds in these sets, {orderDrawers.length} sort drawers:
			<strong>{orderPlan.passes} passes</strong>
			({orderDrawers.length} drawers order up to {orderDrawers.length ** 2} kinds in 2 passes, {orderDrawers.length ** 3} in 3, {orderDrawers.length ** 4} in 4).
			If the page knows the collection from the session log, only its own kinds are numbered; up to
			{orderDrawers.length ** 3} kinds then need {passesFor(orderDrawers.length ** 3, orderDrawers.length)} passes.
		</p>
		<!-- Many columns: the table scrolls in its own box, the page stays as wide as the phone. -->
		<div style="overflow-x: auto; max-width: 100%"><table>
			<thead>
				<tr><th class="num">Cards</th><th class="num">Kinds</th><th class="num">Passes</th><th class="num">Card moves</th><th class="num">Drawer full</th><th class="num">Feeder refills</th><th class="num">Time</th><th class="num">Passes if known</th></tr>
			</thead>
			<tbody>
				{#each orderTable as r (r.n)}
					<tr>
						<td class="num">{r.n.toLocaleString('en')}</td><td class="num">{r.all.kinds}</td><td class="num">{r.all.passes}</td><td class="num">{r.all.moves.toLocaleString('en')}</td>
						<td class="num">{r.all.fullStops}×</td><td class="num">{r.all.loads}</td><td class="num">{Math.floor(r.all.minutes / 60)} h {r.all.minutes % 60} min</td><td class="num">{r.known.passes}</td>
					</tr>
				{/each}
			</tbody>
		</table></div>
		<p class="note">
			Made-up collections drawn from the card list (commons more often). "Drawer full": how often a drawer
			reaches its capacity in mid-pass and has to be emptied; its part-piles are kept and put together
			again before gathering, the earlier part at the bottom, the later one on top{order.reversing ? ' (then the whole pile is turned over, never each part on its own)' : ''}.
			Feeder holds 500. Time counts the machine only.
		</p>
		<p class="note">After each pass (here: pass 1):</p>
		<ol class="note">
			{#each gathering(orderPlan, 1, settings.rejectDrawer).steps as step (step)}<li>{step}</li>{/each}
		</ol>
	{:else}
		<p class="warn">At least two sort drawers are needed.</p>
	{/if}
</main>
