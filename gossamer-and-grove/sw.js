// Gossamer & Grove service worker: network first for everything, the cache only when offline.
// A network-first worker never leaves the game stuck on an old version.
const CACHE = 'gossamer-v29';
// The two 512 icons are left out: only installing to the home screen reads them, and that is done online.
const CORE = [
  './', 'index.html', 'manifest.webmanifest', 'css/style.css', 'css/cards.css',
  'js/main.js', 'js/taps.js', 'js/fx.js', 'js/engine.js', 'js/deal.js', 'js/ui.js', 'js/faces.js', 'js/art.js', 'js/stats.js', 'js/store.js',
  'data/deals.json', 'art/manifest.json', 'icons/favicon-32.png', 'icons/icon-192.png',
  'art/cards/deck.webp', 'art/cards/courts-simple.webp', 'fonts/tinos-bold-index.woff2',
  'art/back-blossom.webp', 'art/back-oak.webp', 'art/back-harvest.webp', 'art/back-frost.webp', 'art/back-web.webp', 'art/back-tree.webp',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(CORE.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('gossamer-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // 'no-cache' makes the browser check with the server, so an update shows on the next load
  e.respondWith(fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
});
