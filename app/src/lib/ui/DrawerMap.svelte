<script lang="ts">
	// The ten drawers as they stand in the machine, seen from the front ring (the side where the phone
	// sits, opposite the feeder), looking TOWARDS the feeder: 1 to 5 in the left column, 6 to 10 in the right one, the pipe
	// between them. This agrees with the firmware (README: slots 1 to 5 are the right-hand side seen FROM the
	// feeder, looking the way the card travels; from the phone's side that is the left) and with model/hub1
	// (back frame = docking face towards the feeder, front frame opposite). 1 and 6 are the lowest drawers (the platform tilts steepest for them), 5 and 10
	// the highest. The buttons stay in the order 1..10 for the keyboard and for screen readers; only
	// their place on the screen follows the machine.
	import type { DrawerState } from '../run/inventory';

	let {
		tiles,
		reject = 0,
		open = $bindable<number | null>(null),
		now = 0,
		money
	}: { tiles: DrawerState[]; reject?: number; open?: number | null; now?: number; money: (v: number) => string } = $props();
</script>

<div class="map" role="group" aria-label="Drawers, as seen from the phone's side of the machine, looking towards the feeder">
	<span class="side l">left</span>
	<span class="side r">right</span>
	{#each tiles as t (t.drawer)}
		<button
			class="tile level{t.level}"
			class:open={open === t.drawer}
			class:reject={t.drawer === reject}
			class:now={now === t.drawer}
			style:grid-column={t.drawer <= 5 ? 1 : 3}
			style:grid-row={(t.drawer <= 5 ? 6 - t.drawer : 11 - t.drawer) + 1}
			aria-pressed={open === t.drawer}
			onclick={() => (open = open === t.drawer ? null : t.drawer)}
		>
			<span class="n">{t.drawer}</span>
			<span class="body">
				<span class="top">
					<span class="count">{t.count}{t.capacity ? ` / ${t.capacity}` : ''}</span>
					<span class="tag">{t.drawer === reject ? 'reject' : money(t.value)}{t.level === 2 ? ' · FULL' : t.level === 1 ? ' · nearly full' : ''}</span>
				</span>
				<span class="bar"><span style:width="{t.capacity ? Math.min(100, (t.count / t.capacity) * 100) : 0}%"></span></span>
			</span>
		</button>
	{/each}
	<span class="pipe" aria-hidden="true"><span>pipe</span></span>
</div>

<style>
	.map {
		display: grid;
		grid-template-columns: 1fr 1.6rem 1fr;
		grid-template-rows: auto repeat(5, minmax(var(--touch), auto));
		gap: var(--s2);
	}
	.side {
		grid-row: 1;
		font-size: var(--text-s);
		color: var(--ink-2);
		text-align: center;
	}
	.side.l {
		grid-column: 1;
	}
	.side.r {
		grid-column: 3;
	}
	.pipe {
		grid-column: 2;
		grid-row: 2 / span 5;
		border-radius: var(--radius-s);
		background: repeating-linear-gradient(180deg, var(--surface-2) 0 0.5rem, transparent 0.5rem 1rem);
		border: 1px solid var(--line);
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.pipe span {
		writing-mode: vertical-rl;
		font-size: 0.7rem;
		letter-spacing: 0.1em;
		color: var(--ink-2);
		text-transform: uppercase;
	}
	.tile {
		display: flex;
		align-items: center;
		gap: var(--s3);
		padding: var(--s2) var(--s3);
		min-width: 0;
		min-height: var(--touch);
		text-align: left;
		border: 1.5px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--surface);
		color: var(--ink);
		font: inherit;
		cursor: pointer;
	}
	.n {
		font-size: var(--text-xl);
		font-weight: 800;
		line-height: 1;
		min-width: 1.4em;
		text-align: center;
		font-variant-numeric: tabular-nums;
	}
	.body {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: var(--s1);
	}
	.top {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: var(--s2);
		flex-wrap: wrap;
	}
	.count {
		font-variant-numeric: tabular-nums;
		font-weight: 600;
	}
	.tag {
		font-size: 0.75rem;
		color: var(--ink-2);
		white-space: nowrap;
	}
	.bar {
		height: 0.4rem;
		background: var(--surface-2);
		border-radius: 1rem;
		overflow: hidden;
	}
	.bar span {
		display: block;
		height: 100%;
		background: var(--accent);
	}
	/* Nearly full: amber with a dashed edge. Full: vermilion with a thick edge. Shape and word, not colour alone. */
	.level1 {
		border: 2px dashed var(--pause-line);
		background: var(--pause-soft);
	}
	.level1 .bar span {
		background: var(--pause-line);
	}
	.level1 .tag {
		color: var(--warn-ink);
		font-weight: 600;
	}
	.level2 {
		border: 3px solid var(--danger);
		background: var(--danger-soft);
	}
	.level2 .bar span {
		background: var(--danger);
	}
	.level2 .tag {
		color: var(--danger-on-soft);
		font-weight: 700;
	}
	.reject {
		border-style: dotted;
		border-width: 2px;
	}
	.reject .n {
		color: var(--ink-2);
	}
	/* The drawer the card in work goes to. */
	.now {
		box-shadow: inset 0 0 0 3px var(--accent);
	}
	.open {
		outline: 3px solid var(--focus);
		outline-offset: 2px;
	}
</style>
