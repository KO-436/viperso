// Offline support: the app keeps working without a connection.
// The app always loads fresh files when online; VERSION only renames the offline cache.
const VERSION = 'viperso-v6';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'config.js', 'ics.js', 'events.js', 'sync.js', 'manifest.webmanifest',
  'sounds/rattle.wav', 'icons/ring.png', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-512-maskable.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== 'viperso-prefs').map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first (so updates show up right away), cache as fallback when offline.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    try {
      const res = await fetch(e.request, { cache: 'no-cache' });
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) || cache.match('index.html');
    }
  }));
});

// A ring from someone at home (sent through Supabase, works even when ViperSo is closed).
const RATTLE_VIBRATION = Array.from({ length: 36 }, (_, i) => (i % 2 ? 22 : 38));
self.addEventListener('push', (e) => {
  let msg = {};
  try { msg = e.data ? e.data.json() : {}; } catch {}
  if (msg.type !== 'ring') return;
  const from = msg.from || 'Someone';
  e.waitUntil((async () => {
    // "Silenced" switch next to the Ring button: still show who rang, but without sound or vibration.
    const muted = await caches.open('viperso-prefs').then((c) => c.match('ring-muted')).then((r) => r ? r.text() : '0').then((t) => t === '1').catch(() => false);
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // An open app plays the rattle itself (unless silenced). Two channels: iPhone sometimes drops one.
    const note = { type: 'ring', from, at: msg.at || Date.now() };
    wins.forEach((w) => w.postMessage(note));
    try { const bc = new BroadcastChannel('viperso'); bc.postMessage(note); bc.close(); } catch {}
    await self.registration.showNotification(muted ? `${from} rang you` : `Ssss… ${from} is ringing you!`, {
      body: muted ? 'Rings are off on this phone' : 'Tap to open ViperSo',
      icon: 'icons/ring.png',
      badge: 'icons/icon-192.png',
      tag: 'ring', renotify: !muted, requireInteraction: !muted, silent: muted,
      ...(muted ? {} : { vibrate: RATTLE_VIBRATION }),
      data: { from },
    });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const from = e.notification.data?.from || 'Someone';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.length) { await wins[0].focus(); wins[0].postMessage({ type: 'ring', from }); return; }
    await self.clients.openWindow('./?ring=' + encodeURIComponent(from) + '#home');
  })());
});
