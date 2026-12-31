/* 라임(LAIM) 자체 방문 분석 수집기 — 익명 방문 통계 (laim.co.kr · /app/ · /quote/ · /tools/)
 *
 *  · 원본 IP · 회원 정보는 보내지 않는다. 브라우저가 만든 익명 ID(방문자 · 세션)만 POST /api/visit 으로 보낸다.
 *  · 페이지뷰: 화면이 열릴 때 한 번 (SPA 는 주소가 바뀔 때마다)
 *  · 체류: 화면을 떠날 때(가시성 hidden · pagehide) + 보고 있는 동안 60초마다 누적 시간(ms)을 sendBeacon 으로 보낸다.
 *  · Do Not Track 이 켜져 있으면 아무것도 보내지 않는다. 운영 콘솔(/ops-k9m2/)은 세지 않는다.
 *  · 주소가 바뀌지 않는 화면 전환(랜딩의 탭 이동 등)은 window.LaimVisit.page(path, title) 로 알려 준다.
 */
(function () {
  'use strict';
  if (window.__laimVisit) return;
  window.__laimVisit = true;

  try {
    if (!window.fetch || !window.history || !document.addEventListener) return;
    var nav = window.navigator || {};
    if (nav.doNotTrack === '1' || window.doNotTrack === '1' || nav.msDoNotTrack === '1') return;
    var loc = window.location;
    if (loc.protocol !== 'https:' && loc.protocol !== 'http:') return;
    if (loc.pathname.indexOf('/ops-k9m2') === 0) return;

    var ENDPOINT = '/api/visit';
    var SESSION_COOKIE = 'laim_sid';
    var SESSION_MIN = 30; // 30분 비활동이면 새 세션
    var DWELL_CAP = 1800000; // 30분 상한 (서버도 같은 상한)
    var TICK_MS = 60000; // 보고 있는 동안 60초마다 체류 시간을 미리 보내 둔다

    function randHex(bytes) {
      var s = '';
      try {
        var a = new Uint8Array(bytes);
        window.crypto.getRandomValues(a);
        for (var i = 0; i < bytes; i++) s += ('0' + a[i].toString(16)).slice(-2);
      } catch (e) {
        for (var j = 0; j < bytes; j++) s += Math.floor(Math.random() * 16).toString(16);
      }
      return s;
    }
    function lsGet(k) {
      try {
        return window.localStorage.getItem(k) || '';
      } catch (e) {
        return '';
      }
    }
    function lsSet(k, v) {
      try {
        window.localStorage.setItem(k, v);
      } catch (e) {}
    }
    function cookieGet(name) {
      try {
        var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
        return m ? decodeURIComponent(m[1]) : '';
      } catch (e) {
        return '';
      }
    }
    function cookieSet(name, value, maxAgeSec) {
      try {
        document.cookie =
          name +
          '=' +
          encodeURIComponent(value) +
          '; Path=/; Max-Age=' +
          maxAgeSec +
          '; SameSite=Lax' +
          (loc.protocol === 'https:' ? '; Secure' : '');
      } catch (e) {}
    }

    var ID_RE = /^[a-f0-9]{16,40}$/;

    // 익명 방문자 ID — 브라우저에만 두고 1년 유지 (고유 방문자 수 세는 데만 쓴다)
    var vid = lsGet('laim_vid');
    if (!ID_RE.test(vid)) {
      vid = randHex(12);
      lsSet('laim_vid', vid);
    }
    // 익명 세션 ID — 30분 비활동이면 새로 생긴다 (탭 사이에 공유되는 쿠키)
    var sid = cookieGet(SESSION_COOKIE);
    if (!ID_RE.test(sid)) {
      sid = randHex(12);
      cookieSet(SESSION_COOKIE, sid, SESSION_MIN * 60);
    }

    function referrerHost() {
      try {
        var r = document.referrer || '';
        if (!r) return '';
        return new URL(r).hostname.toLowerCase().replace(/^www\./, '');
      } catch (e) {
        return '';
      }
    }
    function utmFromUrl() {
      var out = { source: '', medium: '', campaign: '' };
      try {
        var q = new URLSearchParams(loc.search || '');
        out.source = (q.get('utm_source') || '').slice(0, 80);
        out.medium = (q.get('utm_medium') || '').slice(0, 80);
        out.campaign = (q.get('utm_campaign') || '').slice(0, 80);
      } catch (e) {}
      return out;
    }

    // 첫 진입 때의 referrer · UTM — 이 세션의 첫 페이지뷰에만 서버가 기록한다
    var landingRef = referrerHost();
    var landingUtm = utmFromUrl();

    function normPath(raw) {
      var p = String(raw || '/');
      p = p.split('#')[0].split('?')[0];
      if (p.charAt(0) !== '/') p = '/' + p;
      p = p.replace(/[^A-Za-z0-9/_\-.~:]/g, '');
      p = p.replace(/\/{2,}/g, '/');
      if (p.length > 1) p = p.replace(/\/+$/, '');
      p = p
        .replace(/^(\/app\/job)\/[^/]+/, '$1/:id')
        .replace(/^(\/app\/applicants)\/[^/]+/, '$1/:jobId')
        .replace(/^(\/app\/room)\/[^/]+/, '$1/:roomId')
        .replace(/^(\/app\/terms)\/[^/]+/, '$1/:slug')
        .replace(/^(\/q)\/[^/]+/, '$1/:id')
        .replace(/^(\/s)\/[^/]+/, '$1/:token');
      return p.slice(0, 160) || '/';
    }

    function platformOf(path) {
      if (path === '/app' || path.indexOf('/app/') === 0) return 'app';
      if (path === '/quote' || path.indexOf('/quote/') === 0 || path.indexOf('/quote-intro') === 0) return 'quote';
      if (path === '/tools' || path.indexOf('/tools/') === 0) return 'tools';
      return 'web';
    }

    /* ---------- 보내기 ---------- */

    function postPv(payload, mine) {
      try {
        window
          .fetch(ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            credentials: 'omit',
            cache: 'no-store',
            keepalive: true,
          })
          .then(function (r) {
            return r.ok ? r.json() : null;
          })
          .then(function (j) {
            if (j && j.id) mine.id = j.id;
          })
          .catch(function () {});
      } catch (e) {}
    }

    function beacon(payload) {
      var text = JSON.stringify(payload);
      try {
        if (navigator.sendBeacon) {
          // Blob 에 type 을 주면 Content-Type: application/json 으로 간다 (같은 주소라 CORS 없음)
          var blob = new Blob([text], { type: 'application/json' });
          if (navigator.sendBeacon(ENDPOINT, blob)) return;
        }
      } catch (e) {}
      try {
        window
          .fetch(ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: text,
            credentials: 'omit',
            cache: 'no-store',
            keepalive: true,
          })
          .catch(function () {});
      } catch (e) {}
    }

    /* ---------- 체류 시간 ---------- */

    var cur = null; // 지금 화면: { id, acc(누적 ms), mark(마지막 계산 시각), vis(보이는 중), sentAcc }
    var lastPath = null;

    function tick() {
      if (!cur) return;
      var now = Date.now();
      if (cur.vis) cur.acc += Math.max(0, now - cur.mark);
      cur.mark = now;
    }
    function flushDwell() {
      if (!cur) return;
      tick();
      var d = Math.min(cur.acc, DWELL_CAP);
      if (d < 1000 || !cur.id) return; // 1초 미만은 기록하지 않는다
      if (d <= cur.sentAcc) return; // 이미 보낸 값보다 크지 않으면 보내지 않는다
      cur.sentAcc = d;
      beacon({ t: 'dwell', id: cur.id, sid: sid, d: Math.round(d) });
    }

    function startPv(path, title) {
      if (cur) flushDwell(); // 이전 화면 체류 마무리
      var mine = { id: 0, acc: 0, mark: Date.now(), vis: !document.hidden, sentAcc: 0 };
      cur = mine;
      postPv(
        {
          t: 'pv',
          sid: sid,
          vid: vid,
          path: path,
          title: title || '',
          platform: platformOf(path),
          ref: landingRef,
          utm: landingUtm,
        },
        mine,
      );
      cookieSet(SESSION_COOKIE, sid, SESSION_MIN * 60); // 활동한 만큼 세션 연장
    }

    function trackNow(path, title) {
      path = normPath(path);
      if (!path || path === lastPath) return;
      lastPath = path;
      startPv(path, title);
    }

    document.addEventListener('visibilitychange', function () {
      if (!cur) return;
      tick();
      cur.vis = !document.hidden;
      if (document.hidden) flushDwell();
    });
    window.addEventListener('pagehide', function () {
      flushDwell();
    });
    // 일부 브라우저(데스크톱 크롬)는 페이지를 떠날 때 pagehide 대신 beforeunload 만 보낸다
    window.addEventListener('beforeunload', function () {
      flushDwell();
    });
    window.addEventListener('pageshow', function (e) {
      if (e && e.persisted && cur) {
        cur.vis = !document.hidden;
        cur.mark = Date.now();
      }
    });
    window.setInterval(function () {
      if (cur && cur.vis && cur.id) flushDwell();
    }, TICK_MS);

    /* ---------- SPA 주소 변화 (Expo Router 등 history API 사용) ---------- */

    var routeTimer = null;
    function scheduleRoute() {
      if (routeTimer) clearTimeout(routeTimer);
      routeTimer = setTimeout(function () {
        routeTimer = null;
        trackNow(loc.pathname, '');
      }, 120);
    }

    try {
      var h = window.history;
      var push = h.pushState;
      var replace = h.replaceState;
      var onChange = function () {
        if (lastPath === null) return; // 첫 페이지뷰 전이면 아래 첫 타이머가 최종 주소로 보낸다
        scheduleRoute();
      };
      h.pushState = function () {
        var r = push.apply(this, arguments);
        onChange();
        return r;
      };
      h.replaceState = function () {
        var r = replace.apply(this, arguments);
        onChange();
        return r;
      };
      window.addEventListener('popstate', onChange);
    } catch (e) {}

    // 첫 페이지뷰 — Expo Router 가 첫 주소를 곧바로 바꾸는 경우가 있어 150ms 기다렸다 보낸다
    window.setTimeout(function () {
      if (lastPath === null) trackNow(loc.pathname, '');
    }, 150);

    window.LaimVisit = {
      page: function (path, title) {
        trackNow(path || loc.pathname, title || '');
      },
      visitorId: function () {
        return vid;
      },
      // 지금 화면의 체류 상태 (검증용 — 개인정보 없음)
      state: function () {
        return cur ? { id: cur.id, acc: cur.acc, vis: cur.vis, sent: cur.sentAcc, path: lastPath } : null;
      },
    };
  } catch (e) {
    /* 수집 실패는 화면 동작에 영향을 주지 않는다 */
  }
})();
