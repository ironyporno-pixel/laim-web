/* 라임 LAIM 서비스 워커
   - 최소 구성: 설치 프롬프트 요건(매니페스트 + 서비스 워커 + HTTPS) 충족
   - 네트워크 우선 전략: 항상 최신 배포를 먼저 받아오고, 오프라인일 때만 캐시로 폴백 */
var CACHE = 'laim-v3';

self.addEventListener('install', function (event) {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  // /app/ (Expo 앱 웹 빌드) · /ops-k9m2/(비공개 운영 콘솔) · /api/ 는 가로채지 않고 브라우저 기본(네트워크) 동작으로 통과
  if (url.pathname === '/app' || url.pathname.indexOf('/app/') === 0) return;
  if (url.pathname.indexOf('/ops-k9m2') === 0) return;
  if (url.pathname.indexOf('/api/') === 0) return;

  event.respondWith(
    fetch(req).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function (cache) { cache.put(req, copy); }).catch(function () {});
      }
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return caches.match('/index.html');
        return new Response('', { status: 504, statusText: 'Offline' });
      });
    })
  );
});
