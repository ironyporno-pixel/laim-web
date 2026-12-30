/**
 * 자동 로드뷰 투어 공개 페이지 HTML (2026-12-30) — /s/:token
 *
 *  · Pannellum 2.5.6 (MIT · vendor/pannellum/) — 360° equirect 뷰어 · 위아래·좌우 회전 · 장면(지점) 전환
 *  · 장면 = 지점, 핫스팟 = 걸어갈 이웃 지점(화살표) · 아래 칩으로도 지점을 바로 바꾼다
 *  · 로그인 불필요(토큰 보유자만) · noindex · 사용자 정보 없음
 */

import type { TourShareManifest } from './tourShare';

function esc(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

export function renderTourViewerHtml(opts: { token: string; title: string; manifest: TourShareManifest }): string {
  const { token, title, manifest } = opts;
  const spots = manifest.spots;
  const scenes: Record<string, unknown> = {};
  spots.forEach((s, i) => {
    scenes[`s${i}`] = {
      type: 'equirectangular',
      panorama: `/s/${token}/p/${i}`,
      hfov: 100,
      pitch: 0,
      yaw: 0,
      hotSpots: s.links.map((l) => ({
        pitch: -4,
        yaw: l.yaw,
        type: 'scene',
        sceneId: `s${l.to}`,
        cssClass: 'rv-hs',
      })),
    };
  });
  const config = {
    default: {
      firstScene: 's0',
      sceneFadeDuration: 450,
      autoLoad: true,
      showControls: false,
      compass: false,
      strings: { loadingLabel: '불러오는 중…', loading: '불러오는 중…' },
    },
    scenes,
  };
  const configJson = JSON.stringify(config).replace(/</g, '\\u003c');
  const chips = spots
    .map((s, i) => `<button type="button" class="chip${i === 0 ? ' on' : ''}" data-i="${i}">${esc(s.name)}</button>`)
    .join('');

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="theme-color" content="#050608">
<title>${esc(title)} · 라임 자동 로드뷰</title>
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="라임으로 걷며 찍은 공간을 360°로 돌려 보고 화살표로 걸어 다녀요.">
<meta property="og:type" content="website">
<meta property="og:site_name" content="라임 LAIM">
<meta property="og:locale" content="ko_KR">
<link rel="stylesheet" href="/vendor/pannellum/pannellum.css">
<script src="/vendor/pannellum/pannellum.js"></script>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;height:100%;background:#050608;color:#fff;overflow:hidden;
 font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR",sans-serif}
#viewer{position:fixed;inset:0;background:#050608}
.top{position:fixed;left:0;right:0;top:0;z-index:20;display:flex;align-items:center;gap:8px;
 padding:calc(env(safe-area-inset-top) + 10px) 14px 10px;pointer-events:none;
 background:linear-gradient(rgba(5,6,8,.72),rgba(5,6,8,0))}
.logo{font-weight:900;letter-spacing:.14em;color:#C8FF3E;font-size:15px}
.tag{font-size:11px;font-weight:800;color:#C8FF3E;border:1px solid rgba(200,255,62,.45);background:rgba(200,255,62,.12);
 border-radius:999px;padding:3px 9px}
.name{flex:1;min-width:0;font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 1px 6px rgba(0,0,0,.8)}
.bottom{position:fixed;left:0;right:0;bottom:0;z-index:20;padding:10px 0 calc(env(safe-area-inset-bottom) + 10px);
 background:linear-gradient(rgba(5,6,8,0),rgba(5,6,8,.8) 46%)}
.chips{display:flex;gap:8px;overflow-x:auto;padding:0 14px;scrollbar-width:none}
.chips::-webkit-scrollbar{display:none}
.chip{flex:0 0 auto;min-height:42px;padding:0 16px;border-radius:999px;font-size:15px;font-weight:800;
 color:#fff;background:rgba(14,15,16,.78);border:1px solid rgba(255,255,255,.26);cursor:pointer}
.chip.on{background:#C8FF3E;border-color:#C8FF3E;color:#0E0F10}
.hint{margin:8px 14px 0;font-size:12.5px;font-weight:600;color:rgba(255,255,255,.78);text-align:center;text-shadow:0 1px 4px rgba(0,0,0,.9)}
/* 핫스팟 — 라임 알약 + 위 화살표 (Pannellum 이 위치·보임을 계산한다) */
.rv-hs{width:58px;height:58px;border-radius:29px;background:rgba(200,255,62,.94);border:2px solid rgba(255,255,255,.92);
 box-shadow:0 0 18px rgba(200,255,62,.75);display:flex;align-items:center;justify-content:center;cursor:pointer;
 animation:rvpulse 1.8s ease-in-out infinite}
.rv-hs::before{content:'';width:0;height:0;border-left:11px solid transparent;border-right:11px solid transparent;
 border-bottom:18px solid #0E0F10;transform:translateY(-2px)}
.rv-hs:active{transform:scale(.94)}
@keyframes rvpulse{0%,100%{box-shadow:0 0 10px rgba(200,255,62,.55)}50%{box-shadow:0 0 24px rgba(200,255,62,.95)}}
/* Pannellum 기본 UI 숨김 */
.pnlm-controls-container,.pnlm-panorama-info,.pnlm-about-msg{display:none !important}
.pnlm-load-box{background:rgba(14,15,16,.85);border:1px solid rgba(200,255,62,.35);border-radius:14px}
.pnlm-lmsg{font-size:13px !important}
</style>
</head>
<body>
<div id="viewer"></div>
<header class="top">
  <span class="logo">LAIM</span>
  <span class="tag">자동 로드뷰</span>
  <span class="name">${esc(title)}</span>
</header>
<footer class="bottom">
  <div class="chips" id="chips">${chips}</div>
  <p class="hint">끌어서 위아래·좌우로 돌려 보고, 화살표를 누르면 그 지점으로 걸어가요</p>
</footer>
<script>
(function(){
  var CONFIG = ${configJson};
  var viewer = pannellum.viewer('viewer', CONFIG);
  var chips = Array.prototype.slice.call(document.querySelectorAll('#chips .chip'));
  function mark(i){
    chips.forEach(function(c, k){ c.className = 'chip' + (k === i ? ' on' : ''); });
  }
  chips.forEach(function(c){
    c.addEventListener('click', function(){
      var i = Number(c.getAttribute('data-i'));
      viewer.loadScene('s' + i);
    });
  });
  viewer.on('scenechange', function(id){
    var i = Number(String(id).replace('s', ''));
    mark(i);
  });
})();
</script>
</body>
</html>`;
}
