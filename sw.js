const CACHE_NAME = 'royal-sevens-v7-jokerfall';
const STATIC_ASSETS = [
  './',
  './index.html',
  './styles.css?v=7',
  './audio.js?v=7',
  './engine.js?v=7',
  './net.js?v=7',
  './app.js?v=7',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  const accept = event.request.headers.get('accept') || '';

  // Never intercept ntfy.sh SSE streams, POST requests, or cross-origin requests
  if (
    url.hostname.includes('ntfy.sh') ||
    accept.includes('text/event-stream') ||
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  // Network-first with cache: 'no-cache' so GitHub Pages updates reflect immediately on iPhone
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
