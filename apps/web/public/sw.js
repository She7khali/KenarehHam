/* Kenareham service worker.
 *
 * Two jobs, both deliberately small:
 *  1. Make the app installable and quick to open: it keeps the app's own files (code, fonts, icons) so they load
 *     instantly, and shows the cached app shell when the network is down.
 *  2. Show push notifications. They carry no message text (the server sends "New message" and the like), and are
 *     not shown while the app is already open and in front of the person.
 *
 * It NEVER stores anything from /api, the realtime connection or the voice connection: messages, names and files
 * are not kept by the browser's cache. Only the public, identical-for-everybody files of the web app are.
 */
const ASSETS = 'kn-assets-v1';
const SHELL = 'kn-shell-v1';
const MAX_ASSETS = 150;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name !== ASSETS && name !== SHELL) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

/** Keep the newest entries only; hashed file names change on every release, so old ones are dead weight. */
async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_ASSETS; i++) await cache.delete(keys[i]);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/') || url.pathname.startsWith('/rtc') || url.pathname === '/sw.js') return;

  // Files with a hash in their name never change: serve from the cache, fetch once.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ASSETS);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) {
          await cache.put(req, res.clone());
          await trim(cache);
        }
        return res;
      })(),
    );
    return;
  }

  // Page loads: always the network first (so a new release is picked up), the last good app shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok && res.headers.get('content-type')?.includes('text/html')) {
            const cache = await caches.open(SHELL);
            await cache.put('/__shell', res.clone());
          }
          return res;
        } catch {
          const shell = await (await caches.open(SHELL)).match('/__shell');
          return shell || new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain' } });
        }
      })(),
    );
  }
});

// ---- push ------------------------------------------------------------------------------------------------------------

/** Only same-site paths: a notification must never send someone to another website. */
function safePath(p) {
  return typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') ? p : '/';
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  event.waitUntil(
    (async () => {
      // The app is open and in front: the person sees the message there, so no notification (a test is always shown).
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (data.kind !== 'test' && wins.some((w) => w.visibilityState === 'visible' && w.focused)) return;
      await self.registration.showNotification(typeof data.title === 'string' ? data.title : 'Kenareham', {
        body: typeof data.body === 'string' ? data.body : '',
        tag: typeof data.tag === 'string' ? data.tag : 'kenareham',
        renotify: true,
        icon: '/icon-192.png',
        badge: '/badge-96.png',
        data: { url: safePath(data.url) },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = safePath(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        open.postMessage({ type: 'navigate', path });
      } else {
        await self.clients.openWindow(path);
      }
    })(),
  );
});
