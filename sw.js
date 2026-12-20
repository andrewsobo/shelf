// Keeps a copy of the app on the phone so it opens with no connection.
// Change VERSION whenever any app file changes, or installed copies won't update.
const VERSION = 'shelf-10';
const FILES = [
  './', 'app.css', 'app.js', 'db.js', 'epub.js', 'pace.js', 'reader.js', 'stats.js', 'zip.js',
  'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION)
    .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys
      .filter((key) => key.startsWith('shelf-') && key !== VERSION)
      .map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  const key = request.mode === 'navigate' ? './' : request;
  event.respondWith(caches.open(VERSION)
    .then((cache) => cache.match(key))
    .then((saved) => saved ?? fetch(request)));
});
