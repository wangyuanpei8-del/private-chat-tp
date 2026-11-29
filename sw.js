// Minimal service worker: lets the page be installed to the home screen and
// open instantly (also offline) from cache. GitHub API calls are never cached.
const CACHE = 'notes-v38';
const SHELL = ['./', 'chat.css?v=38', 'chat.js?v=38', 'common.js?v=38', 'manifest.webmanifest', 'icon-192.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      // Only this app's old versions: other pages on the same github.io site keep their caches.
      .then(keys => Promise.all(keys.filter(key => key.startsWith('notes-v') && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// Stale-while-revalidate: answer from cache at once (instant open, also offline) and
// refresh the cache in the background. Asset URLs are versioned (?v=N), so a new page
// always comes with matching scripts on the next open.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;
  const key = event.request.mode === 'navigate' ? new Request(url.origin + url.pathname) : event.request;
  event.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(key);
    const fresh = fetch(event.request).then(response => {
      if (response.ok) cache.put(key, response.clone());
      return response;
    });
    if (cached) {
      event.waitUntil(fresh.catch(() => {}));
      return cached;
    }
    return fresh;
  }));
});

