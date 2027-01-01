// Keeps a copy of the app's own files so it opens without signal. Card data is not handled here.
// Change the number with every update: phones notice it and fetch everything fresh.
const NAME = 'card-binder-v11', FILES = ['./', 'index.html', 'style.css', 'prices.css', 'cabin.woff2', 'cabin-italic.woff2', 'fallback.js', 'core.js', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'logo-w-promos.png', 'logo-best-of-game.png', 'logo-prerelease.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('card-binder-') && x !== NAME).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // always ask the server whether a file has changed, rather than trusting the browser's own copy
  e.respondWith(fetch(u.href, { cache: 'no-cache', credentials: 'same-origin' }).then(r => { if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(NAME).then(x => x.put(e.request, c))); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
