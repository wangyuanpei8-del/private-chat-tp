// Minimal service worker: lets the page be installed to the home screen, open instantly
// (also offline) from cache, and show push notifications. GitHub API calls are never cached.
const CACHE = 'notes-v44';
const SHELL = ['./', 'chat.css?v=44', 'chat.js?v=44', 'common.js?v=44', 'manifest.webmanifest', 'icon-192.png'];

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


// Push from the notify workflow. It carries only a fixed line of text, never message content.
self.addEventListener('push', event => {
  let text = '降价啦，点击查看宝贝详情>>';
  try { const data = event.data && event.data.json(); if (data && typeof data.t === 'string') text = data.t; } catch {}
  event.waitUntil(Promise.all([self.registration.showNotification(text, { tag: 'notes', icon: 'icon-192.png' }), bumpBadge()]));
});

// Icon badge (if turned on in the app): one more for each push; the app clears it when opened.
async function bumpBadge() {
  try {
    const cache = await caches.open('notes-badge');
    const state = await (await cache.match('badge'))?.json();
    if (!state?.on || !self.navigator.setAppBadge) return;
    state.n = (state.n || 0) + 1;
    await cache.put('badge', new Response(JSON.stringify(state)));
    await self.navigator.setAppBadge(state.n);
  } catch {}
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then(list => {
      // The chat, not the setup page or another window of this site.
      const home = new URL('./', self.registration.scope).pathname;
      const chat = list.find(client => [home, home + 'index.html'].includes(new URL(client.url).pathname));
      return chat ? chat.focus() : self.clients.openWindow('./');
    }));
});
