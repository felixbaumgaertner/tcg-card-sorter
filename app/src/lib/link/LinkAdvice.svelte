<script lang="ts">
	// For the connect screen: says in plain words how this phone reaches the machine, when that
	// needs saying (an iPhone without a helper app above all). Shows nothing otherwise.
	//
	// Use:  <LinkAdvice />                       the advice for this browser
	//       <LinkAdvice kind="ws" address={a} /> also checks the typed Wi-Fi address
	import { advice, machineAddress, readEnv, type Env, type LinkKind } from './choose';

	let { kind = null, address = '', env = readEnv() }: { kind?: LinkKind | null; address?: string; env?: Env } = $props();

	const lines = $derived(advice(env));
	const checked = $derived(kind === 'ws' && address.trim() ? machineAddress(address, env) : null);
</script>

{#if lines.length > 0}
	<div class="advice" role="note">
		{#each lines as line (line)}
			<p>{line}</p>
		{/each}
	</div>
{/if}
{#if checked && !checked.ok}
	<p class="advice bad" role="alert">{checked.error}</p>
{:else if checked && checked.note}
	<p class="advice">{checked.note}</p>
{/if}

<style>
	.advice {
		margin: 0.5rem 0;
		padding: 0.5rem 0.75rem;
		border-left: 4px solid #1f6feb;
		background: #eef4ff;
		color: #1d1d24;
		font-size: 1rem;
	}
	.advice p {
		margin: 0.35rem 0;
	}
	.bad {
		border-left-color: #b3261e;
		background: #fdecea;
	}
</style>
