<script lang="ts">
	import { resolve } from '$app/paths';
</script>

<nav>
	<a href={resolve('/')}>Start</a>
	<a href={resolve('/sort')}>Sort tables</a>
	<a href={resolve('/arm')}>Arm set-up</a>
	<a href={resolve('/dock')}>Dock reader</a>
	<a href={resolve('/run')}>Sorting run</a>
	<a href={resolve('/probe')}>What this phone can do</a>
	<a href={resolve('/ocr-test')}>Free reader test</a>
</nav>
