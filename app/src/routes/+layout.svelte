<script lang="ts">
	import favicon from '#lib/assets/favicon.svg';
	import { running } from '../lib/running.svelte';
	import { watchForUpdate } from '../lib/update';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	// A new version waits in the background until the owner says so: never a reload in mid-run.
	let reload = $state<(() => void) | null>(null);
	let offlineReady = $state(false);
	if (typeof navigator !== 'undefined') {
		watchForUpdate(
			(apply) => (reload = apply),
			() => (offlineReady = true)
		);
	}
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

{#if reload && !running.on}
	<div class="update" role="status">
		A new version is stored. <button onclick={reload}>Reload now</button>
	</div>
{:else if offlineReady}
	<div class="update ok" role="status">Stored on this device: works without internet from now on.</div>
{/if}

{@render children()}

<style>
	.update {
		font-family: system-ui, sans-serif;
		padding: 0.5rem 1rem;
		background: #fff3cd;
		color: #3d2f00;
		text-align: center;
	}
	.update.ok {
		background: #d7f5dd;
		color: #0b3d1b;
	}
	.update button {
		font: inherit;
		margin-left: 0.5rem;
		padding: 0.2rem 0.7rem;
	}
</style>
