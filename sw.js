// 인터넷이 되면 새 버전을, 안 되면 저장해 둔 화면을 연다. 카드 정보는 다루지 않는다.
const CACHE = 'card-vault-files';
const ENGINE = 'card-vault-engine-1'; // 용량이 큰 인식 파일은 한 번 받으면 다시 받지 않는다.
const FILES = ['./', 'manifest.webmanifest', 'scan-worker.js', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    if (/\/scan-(ort|find|read)[^/]*$/.test(e.request.url)) {
      const big = await caches.open(ENGINE), hit = await big.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.status === 200) e.waitUntil(big.put(e.request, res.clone()).catch(() => {}));
      return res;
    }
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request, { cache: 'no-cache' });
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch (err) {
      return (await cache.match(e.request)) || (e.request.mode === 'navigate' && await cache.match('./')) || Response.error();
    }
  })());
});
