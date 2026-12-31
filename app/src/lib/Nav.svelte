<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	// One row to slide with the thumb; the page you are on is marked.
	const links = [
		['/', 'Start'],
		['/run', 'Sorting run'],
		['/sort', 'Sort tables'],
		['/dock', 'Dock reader'],
		['/arm', 'Arm set-up'],
		['/probe', 'What this phone can do'],
		['/ocr-test', 'Free reader test']
	] as const;
	const here = $derived(page.url.pathname.replace(/\.html$/, '').replace(/\/$/, ''));
</script>

<nav aria-label="Pages">
	{#each links as [to, name] (to)}
		{@const href = resolve(to)}
		<a {href} aria-current={here === href.replace(/\/$/, '') ? 'page' : undefined}>{name}</a>
	{/each}
</nav>
