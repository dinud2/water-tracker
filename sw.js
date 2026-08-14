/**
 * Service worker.
 *
 * Cache-first for the app shell so the bottle is on screen instantly and works
 * with no signal; Supabase is never cached, because a stale water total is
 * worse than no total.
 *
 * All paths are relative — GitHub Pages serves this from a repository
 * subdirectory, so anything rooted at "/" would resolve to the domain root.
 */

// Bump on every deploy — the old cache is deleted on activate, which is what
// forces an already-installed PWA to pick up changed JS promptly.
const VERSION = 'hydro-v2';

const SHELL = [
  './',
  './index.html',
  './css/app.css',
  './js/main.js',
  './js/ui.js',
  './js/api.js',
  './js/water.js',
  './js/chart.js',
  './js/config.js',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      // addAll is atomic — one 404 would reject the whole install and leave the
      // app uncached, so each entry is added individually and allowed to fail.
      .then((cache) => Promise.all(
        SHELL.map((url) => cache.add(url).catch(() => {})),
      ))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Anything that isn't our own origin (i.e. Supabase) goes straight to the
  // network and is never stored.
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      // Serve the cached copy immediately, then quietly refresh it for next
      // time — stale-while-revalidate.
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || network;
    }),
  );
});
