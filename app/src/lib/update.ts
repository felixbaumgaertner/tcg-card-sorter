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
	navigator.serviceWorker.addEventListener('controllerchange', () => {
		// Only reload when a newer version took over, not on the very first install.
		if (hadController && !reloading) {
			reloading = true;
			location.reload();
		}
	});
	void navigator.serviceWorker.ready.then((registration) => {
		const offer = (worker: ServiceWorker) => onUpdate(() => worker.postMessage('skip-waiting'));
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
