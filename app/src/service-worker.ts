/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
// Makes the app work without internet after the first visit: every page, the program files, the
// text reader's two models and its WebAssembly file (about 45 MB together) are stored on the
// phone. The board cannot serve the page, so at the machine the phone may have no network at all.
//
// A new version is fetched in the background; the page then shows "New version: reload"
// (see routes/+layout.svelte). Until the reload the old version keeps running, whole.
import { version } from '$app/env';
import { assets, immutable, prerendered } from '$app/manifest';

const sw = self as unknown as ServiceWorkerGlobalScope;
const CACHE = `card-sorter-${version}`;
// The lists are relative to where the app is served from, which is this worker's scope.
const scope = sw.registration.scope;
const full = (path: string) => new URL(path.replace(/^\//, ''), scope).href;
const ASSETS = [
	...new Set(
		[...immutable, ...assets, ...prerendered]
			// Files whose name starts with a dot are for the web host, not for the app.
			.filter((entry) => !entry.path.split('/').pop()!.startsWith('.'))
			.map((entry) => full(entry.path))
	)
];

sw.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE);
			// One by one: a 30 MB file must not take the small ones down with it on a weak line.
			for (const url of ASSETS) await cache.add(new Request(url, { cache: 'reload' }));
		})()
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const key of await caches.keys()) if (key !== CACHE && key.startsWith('card-sorter-')) await caches.delete(key);
			await sw.clients.claim();
		})()
	);
});

// The page asks for the waiting version to take over (after the owner tapped "reload").
sw.addEventListener('message', (event) => {
	if (event.data === 'skip-waiting') void sw.skipWaiting();
});

sw.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	if (url.origin !== location.origin) return;
	event.respondWith(
		(async () => {
			const cache = await caches.open(CACHE);
			// Stored files never change within a version, so the store is asked first.
			const plain = url.origin + url.pathname;
			const hit = (await cache.match(plain)) ?? (await cache.match(plain.replace(/\.html$/, ''))) ?? (await cache.match(plain.replace(/\/$/, '')));
			if (hit) return hit;
			try {
				return await fetch(request);
			} catch (e) {
				// Offline and not stored: a page request gets the start page, which is stored.
				if (request.mode === 'navigate') {
					const start = await cache.match(scope);
					if (start) return start;
				}
				throw e;
			}
		})()
	);
});
