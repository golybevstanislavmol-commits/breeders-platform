// Service worker клуба: приложение ставится на рабочий стол и открывается даже при плохой связи.
// Страницы всегда берём из сети (там личные данные), без сети — показываем заглушку.
// Оформление, иконки и фото кешируем, чтобы всё грузилось быстрее.
const VER = 'v1';
const STATIC = `static-${VER}`;
const PRECACHE = ['/offline.html', '/style.css', '/app.js', '/brand/logo.svg', '/brand/cat.svg', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(STATIC).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== STATIC).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/offline.html')));
    return;
  }
  const isStatic = url.origin === location.origin && /^\/(brand|icons|p)\/|\.(css|js|svg|png|webp|woff2?)$/.test(url.pathname);
  const isFont = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (!isStatic && !isFont) return;
  // сначала кеш, в фоне обновляем
  e.respondWith(caches.open(STATIC).then(async (c) => {
    const hit = await c.match(req);
    const net = fetch(req).then(r => { if (r.ok || r.type === 'opaque') c.put(req, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
