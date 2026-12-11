// Service worker: даёт установить сайт на телефон и быстрее открывает его повторно.
// Кэшируем только общую статику (стили, скрипты, логотипы, шрифты). Страницы кабинета
// и любые ответы с личными данными в кэш НЕ попадают: они всегда идут из сети, а без сети
// показывается страница «Нет связи».
const VERSION = 'v1';
const STATIC = 'static-' + VERSION;
const FONTS = 'fonts-' + VERSION;
const OFFLINE = '/offline.html';
const PRECACHE = [OFFLINE, '/brand/cat.svg', '/icons/icon-192.png'];
const STATIC_PATH = /^\/(?:style\.css|shop\.js|pwa\.js|kennel\.(?:css|js)|offline\.html|brand\/|icons\/)/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(STATIC).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== STATIC && k !== FONTS).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Статика версионируется через ?v=N: берём из кэша, новую версию докачиваем и убираем старые.
async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') {
    const url = new URL(req.url);
    if (url.origin === self.location.origin) {
      for (const old of await cache.keys()) {
        const o = new URL(old.url);
        if (o.pathname === url.pathname && o.search !== url.search) cache.delete(old);
      }
    }
    cache.put(req, res.clone());
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
    return;
  }
  if (url.origin === self.location.origin && STATIC_PATH.test(url.pathname)) {
    e.respondWith(cacheFirst(req, STATIC).catch(() => caches.match(req)));
    return;
  }
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(cacheFirst(req, FONTS).catch(() => caches.match(req)));
  }
  // всё остальное (фото, корзина, формы) — как обычно, без service worker
});
