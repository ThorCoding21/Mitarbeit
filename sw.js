// Service Worker: hält die App offline verfügbar.
// Es werden ausschließlich Programmdateien zwischengespeichert – niemals Schülerdaten
// (diese liegen verschlüsselt in IndexedDB).
// Bei einer neuen Version die Versionsnummer erhöhen.
const CACHE = 'muendliche-noten-v1.2.0';
const ASSETS = [
  './',
  './index.html',
  './app.js',
  './pdf.js',
  './style.css',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

// Cache zuerst (schnell und offline), sonst Netzwerk.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req))
  );
});
