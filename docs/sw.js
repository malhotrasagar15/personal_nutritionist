// Offline support. VERSION is written by scripts/stamp_sw.py.
const VERSION = '657debbea16a';
const CORE = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  ...['app', 'barcode', 'grocery', 'label', 'nutrition', 'planner', 'planner.worker', 'search', 'store'].map(f => `js/${f}.js`),
  ...['foods', 'recipes', 'targets', 'wellness', 'sources'].map(f => `data/${f}.json`)];
const APP = `app-${VERSION}`, VENDOR = 'vendor-1';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => ![APP, VENDOR].includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.href.startsWith(self.registration.scope)) return;
  // The text reader is large, so it is stored on first use only.
  const vendor = url.pathname.includes('/vendor/');
  e.respondWith((async () => {
    const cache = await caches.open(vendor ? VENDOR : APP);
    const hit = await cache.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(e.request);
    if (vendor && res.ok) await cache.put(e.request, res.clone());
    return res;
  })());
});
