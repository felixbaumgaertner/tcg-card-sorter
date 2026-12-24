// Tells the page when the offline copy is complete and when a newer version waits.
// The service worker itself (src/service-worker.ts) is registered by SvelteKit.

/**
 * `onUpdate(apply)`: a new version is stored and waits; calling `apply` switches to it and
 * reloads. `onReady`: the first version has just been stored (the app now works offline).
 */
export function watchForUpdate(onUpdate: (apply: () => void) => void, onReady: () => void): void {
	if (!('serviceWorker' in navigator)) return;
	const hadController = navigator.serviceWorker.controller !== null;
	let reloading = false;
	// Set in the tab whose owner pressed "Reload now". Another tab (perhaps in the middle of a
	// sorting run) is not reloaded under its owner's hands: it only gets the offer.
	let asked = false;
	navigator.serviceWorker.addEventListener('controllerchange', () => {
		// Not on the very first install.
		if (!hadController || reloading) return;
		if (asked) {
			reloading = true;
			location.reload();
		} else onUpdate(() => location.reload());
	});
	void navigator.serviceWorker.ready.then((registration) => {
		const offer = (worker: ServiceWorker) =>
			onUpdate(() => {
				asked = true;
				worker.postMessage('skip-waiting');
			});
		const watch = (worker: ServiceWorker | null) => {
			if (!worker) return;
			worker.addEventListener('statechange', () => {
				if (worker.state === 'installed' && navigator.serviceWorker.controller && hadController) offer(worker);
			});
		};
		// `ready` means a version is stored and active. Say so once, the first time.
		if (!hadController && !localStorage.getItem('offline-ready-shown')) {
			localStorage.setItem('offline-ready-shown', '1');
			onReady();
		}
		if (registration.waiting && hadController) offer(registration.waiting);
		watch(registration.installing);
		registration.addEventListener('updatefound', () => watch(registration.installing));
	});
}
