<script lang="ts">
	// The passes of a full order as one row of steps: done, the one the page stands at, to come.
	let { passes, pass, state }: { passes: number; pass: number; state: 'ready' | 'running' | 'paused' | 'done' } = $props();
	const word = $derived(state === 'running' ? 'running' : state === 'paused' ? 'paused' : state === 'done' ? (pass >= passes ? 'done: the order is complete' : 'done: gather the piles') : 'next');
</script>

<div class="stepper" role="group" aria-label="Pass {pass} of {passes}, {word}">
	<ol>
		{#each Array.from({ length: passes }, (_, i) => i + 1) as p (p)}
			<li class:done={p < pass || (p === pass && state === 'done')} class:here={p === pass && state !== 'done'} aria-current={p === pass ? 'step' : undefined}>
				<span class="dot">{p < pass || (p === pass && state === 'done') ? '✓' : p}</span>
			</li>
		{/each}
	</ol>
	<p>Pass {pass} of {passes} · {word}</p>
</div>

<style>
	.stepper {
		margin: 0 0 var(--s3);
	}
	ol {
		list-style: none;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0;
		padding: 0;
		margin: 0;
	}
	li {
		display: flex;
		align-items: center;
	}
	li + li::before {
		content: '';
		width: 1.6rem;
		height: 3px;
		background: var(--line);
	}
	li.done + li::before {
		background: var(--accent);
	}
	.dot {
		width: 2.2rem;
		height: 2.2rem;
		border-radius: 50%;
		display: grid;
		place-items: center;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		border: 2px solid var(--line);
		background: var(--surface);
		color: var(--ink-2);
	}
	.done .dot {
		background: var(--accent);
		border-color: var(--accent);
		color: var(--accent-ink);
	}
	.here .dot {
		border: 3px solid var(--accent);
		color: var(--ink);
		width: 2.6rem;
		height: 2.6rem;
		font-size: var(--text-l);
	}
	p {
		margin: var(--s1) 0 0;
		text-align: center;
		font-size: var(--text-s);
		font-weight: 600;
		color: inherit;
	}
</style>
