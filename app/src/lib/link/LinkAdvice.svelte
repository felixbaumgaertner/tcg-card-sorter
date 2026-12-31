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
		border-left: 4px solid var(--accent, #1d5bcc);
		border-radius: var(--radius-s, 0.5rem);
		background: var(--accent-soft, #dfe9fb);
		color: var(--ink, #1b2433);
		font-size: 1rem;
	}
	.advice p {
		margin: 0.35rem 0;
	}
	.bad {
		border-left-color: var(--danger, #a3271d);
		background: var(--danger-soft, #fde6e2);
	}
</style>
