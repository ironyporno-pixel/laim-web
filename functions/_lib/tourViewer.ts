/**
 * 지점 360° 로드뷰 투어 공개 페이지 HTML (2026-12-30 · 2026-12-31 빌드 35 보강) — /s/:token
 *
 *  · Pannellum 2.5.6 (MIT · vendor/pannellum/) — 360° equirect 뷰어 · 위아래·좌우 회전 · 장면(지점) 전환
 *  · 장면 = 지점, 핫스팟 = 걸어갈 이웃 지점(화살표) · 아래 칩으로도 지점을 바로 바꾼다
 *  · 방위 규약: 앱 파노라마는 **가로 왼쪽 끝(x=0)이 0°**(월드 정면), 오른쪽으로 +. 모든 지점이 같은 월드 방위를 쓴다.
 *    Pannellum 은 **가로 가운데(u=0.5)가 yaw 0°** 이므로  `pannellumYaw = bearing − 180°`
 *    (핫스팟 위치·도착 방향 targetYaw 둘 다). 도착하면 걸어가던 방향을 그대로 본다.
 *  · 층 칩(1층·계단실·2층 …) · 이웃 장면 미리 받기(preload) · 「지도 · 자동 연결」 시트(위치로 자동 잡은 선)
 *  · 로그인 불필요(토큰 보유자만) · noindex · 사용자 정보 없음
 */

import type { TourShareManifest } from './tourShare';

function esc(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/** 앱 방위(왼쪽 끝 0°, 오른쪽 +) → Pannellum yaw(가운데 0°, 범위 −180~180) */
export function toPannellumYaw(bearingDeg: number): number {
  // psi = 방위 − 180° (방위 0° → −180° · 90° → −90° · 180° → 0° · 270° → 90°)
  const d = (((Math.round(bearingDeg) - 180) % 360) + 360) % 360;
  return d >= 180 ? d - 360 : d;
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
      // 가운데가 아니라 왼쪽 끝(0°)이 정면 — 열면 월드 정면을 본다
      yaw: -180,
      hotSpots: s.links.map((l) => ({
        pitch: -6,
        yaw: toPannellumYaw(l.yaw),
        type: 'scene',
        sceneId: `s${l.to}`,
        // 도착하면 걸어가던 방향(두 지점이 공유하는 같은 월드 방위)을 그대로 본다
        targetYaw: toPannellumYaw(l.yaw),
        targetPitch: -6,
        cssClass: l.kind === 'stairs_up' || l.kind === 'stairs_down' ? 'rv-hs rv-hs-stairs' : 'rv-hs',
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
  const floors: string[] = [];
  for (const s of spots) if (s.floor && !floors.includes(s.floor)) floors.push(s.floor);

  const chips = spots
    .map(
      (s, i) =>
        `<button type="button" class="chip${i === 0 ? ' on' : ''}" data-i="${i}">${
          s.floor && floors.length > 1 ? `<span class="cf">${esc(s.floor)}</span>` : ''
        }${esc(s.name)}</button>`,
    )
    .join('');
  const floorChips = floors
    .map((f, k) => `<button type="button" class="fchip${k === 0 ? ' on' : ''}" data-f="${esc(f)}">${esc(f)}</button>`)
    .join('');

  const hasMap = spots.length > 1 && spots.every((s) => typeof s.x === 'number' && typeof s.z === 'number');
  let mapSvg = '';
  if (hasMap) {
    const W = 300;
    const H = 210;
    const pad = 30;
    const xs = spots.map((s) => s.x as number);
    const zs = spots.map((s) => s.z as number);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minZ = Math.min(...zs);
    const maxZ = Math.max(...zs);
    const spanX = Math.max(0.5, maxX - minX);
    const spanZ = Math.max(0.5, maxZ - minZ);
    const sc = Math.min((W - pad * 2) / spanX, (H - pad * 2) / spanZ);
    const ox = (W - spanX * sc) / 2;
    const oz = (H - spanZ * sc) / 2;
    const px = (x: number) => Math.round((ox + (x - minX) * sc) * 10) / 10;
    const pz = (z: number) => Math.round((oz + (z - minZ) * sc) * 10) / 10;
    const parts: string[] = [];
    const drawn = new Set<string>();
    spots.forEach((s, i) => {
      for (const l of s.links) {
        const key = i < l.to ? `${i}-${l.to}` : `${l.to}-${i}`;
        if (drawn.has(key)) continue;
        drawn.add(key);
        const t = spots[l.to];
        const stair = l.kind === 'stairs_up' || l.kind === 'stairs_down';
        parts.push(
          `<line x1="${px(s.x as number)}" y1="${pz(s.z as number)}" x2="${px(t.x as number)}" y2="${pz(t.z as number)}" class="${
            stair ? 'ml ml-stairs' : 'ml'
          }"/>`,
        );
      }
    });
    spots.forEach((s, i) => {
      parts.push(
        `<g class="mn" data-i="${i}"><circle cx="${px(s.x as number)}" cy="${pz(s.z as number)}" r="12" class="${
          i === 0 ? 'mnc on' : 'mnc'
        }"/><text x="${px(s.x as number)}" y="${pz(s.z as number) + 4}" text-anchor="middle" class="mnt">${i + 1}</text></g>`,
      );
    });
    mapSvg = `<svg viewBox="0 0 ${W} ${H}" class="map-svg" id="mapsvg">${parts.join('')}</svg>`;
  }

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="theme-color" content="#050608">
<title>${esc(title)} · 라임 360° 로드뷰</title>
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="라임으로 지점마다 360°로 찍은 공간을 돌려 보고 화살표로 걸어 다녀요.">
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
.sub{position:fixed;right:14px;top:calc(env(safe-area-inset-top) + 46px);z-index:21;display:flex;gap:8px;align-items:center}
.sublabel{font-size:12px;font-weight:700;color:rgba(255,255,255,.86);text-shadow:0 1px 4px rgba(0,0,0,.9)}
.mapbtn{min-height:34px;padding:0 12px;border-radius:999px;font-size:12.5px;font-weight:800;color:#fff;
 background:rgba(14,15,16,.78);border:1px solid rgba(255,255,255,.26);cursor:pointer}
.floorbar{display:flex;gap:8px;overflow-x:auto;padding:0 14px 8px;scrollbar-width:none}
.floorbar::-webkit-scrollbar{display:none}
.fchip{flex:0 0 auto;min-height:34px;padding:0 14px;border-radius:999px;font-size:13.5px;font-weight:800;
 color:#fff;background:rgba(14,15,16,.78);border:1px solid rgba(255,255,255,.26);cursor:pointer}
.fchip.on{background:#C8FF3E;border-color:#C8FF3E;color:#0E0F10}
.bottom{position:fixed;left:0;right:0;bottom:0;z-index:20;padding:10px 0 calc(env(safe-area-inset-bottom) + 10px);
 background:linear-gradient(rgba(5,6,8,0),rgba(5,6,8,.8) 46%)}
.chips{display:flex;gap:8px;overflow-x:auto;padding:0 14px;scrollbar-width:none}
.chips::-webkit-scrollbar{display:none}
.chip{flex:0 0 auto;min-height:42px;padding:0 16px;border-radius:999px;font-size:15px;font-weight:800;
 color:#fff;background:rgba(14,15,16,.78);border:1px solid rgba(255,255,255,.26);cursor:pointer;
 display:inline-flex;align-items:center;gap:6px}
.chip .cf{font-size:11px;font-weight:800;color:#B8BEC5}
.chip.on{background:#C8FF3E;border-color:#C8FF3E;color:#0E0F10}
.chip.on .cf{color:#0E0F10}
.hint{margin:8px 14px 0;font-size:12.5px;font-weight:600;color:rgba(255,255,255,.78);text-align:center;text-shadow:0 1px 4px rgba(0,0,0,.9)}
/* 핫스팟 — 라임 알약 + 위 화살표 (Pannellum 이 위치·보임을 계산한다) */
.rv-hs{width:58px;height:58px;border-radius:29px;background:rgba(200,255,62,.94);border:2px solid rgba(255,255,255,.92);
 box-shadow:0 0 18px rgba(200,255,62,.75);display:flex;align-items:center;justify-content:center;cursor:pointer;
 animation:rvpulse 1.8s ease-in-out infinite}
.rv-hs::before{content:'';width:0;height:0;border-left:11px solid transparent;border-right:11px solid transparent;
 border-bottom:18px solid #0E0F10;transform:translateY(-2px)}
.rv-hs-stairs{background:rgba(14,15,16,.86);border:2px dashed rgba(200,255,62,.95);box-shadow:0 0 14px rgba(200,255,62,.45)}
.rv-hs-stairs::before{border-bottom-color:#C8FF3E}
.rv-hs:active{transform:scale(.94)}
@keyframes rvpulse{0%,100%{box-shadow:0 0 10px rgba(200,255,62,.55)}50%{box-shadow:0 0 24px rgba(200,255,62,.95)}}
/* 지도 시트 */
.sheet{position:fixed;left:0;right:0;bottom:0;z-index:30;background:#0B0D0F;border-top-left-radius:22px;border-top-right-radius:22px;
 border-top:1px solid rgba(200,255,62,.35);padding:14px 16px calc(env(safe-area-inset-bottom) + 16px);
 transform:translateY(105%);transition:transform .25s ease;max-height:78vh;overflow:auto}
.sheet.open{transform:translateY(0)}
.sheet-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px}
.sheet-title{font-size:17px;font-weight:900}
.sheet-close{min-height:36px;padding:0 14px;border-radius:999px;font-size:13.5px;font-weight:800;color:#fff;
 background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.24);cursor:pointer}
.sheet-lead{margin:0 0 10px;font-size:13px;line-height:19px;color:#C9CED4;font-weight:600}
.sheet-lead b{color:#C8FF3E}
.map-svg{display:block;width:100%;max-width:340px;margin:0 auto;background:rgba(255,255,255,.05);border-radius:16px;
 border:1px solid rgba(255,255,255,.12)}
.ml{stroke:rgba(255,255,255,.62);stroke-width:2}
.ml-stairs{stroke:#C8FF3E;stroke-width:2;stroke-dasharray:5 5}
.mnc{fill:rgba(14,15,16,.95);stroke:rgba(255,255,255,.75);stroke-width:2;cursor:pointer}
.mnc.on{fill:#C8FF3E;stroke:#fff}
.mnt{fill:#fff;font-size:11px;font-weight:900;pointer-events:none}
.mn .on+.mnt,.mn circle.on+text{fill:#0E0F10}
.legend{display:flex;gap:14px;justify-content:center;margin-top:8px;font-size:12px;font-weight:700;color:#B8BEC5}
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
  <span class="tag">360° 로드뷰</span>
  <span class="name">${esc(title)}</span>
</header>
<div class="sub">
  <span class="sublabel" id="sublabel"></span>
  ${hasMap ? '<button type="button" class="mapbtn" id="mapbtn">지도 · 자동 연결</button>' : ''}
</div>
<footer class="bottom">
  ${floors.length > 1 ? `<div class="floorbar" id="floorbar">${floorChips}</div>` : ''}
  <div class="chips" id="chips">${chips}</div>
  <p class="hint">끌어서 위아래·좌우로 돌려 보고, 화살표를 누르면 걸어가던 방향 그대로 그 지점에 도착해요</p>
</footer>
${hasMap ? `<div class="sheet" id="sheet">
  <div class="sheet-head"><div class="sheet-title">지점 지도 · 자동 연결</div><button type="button" class="sheet-close" id="sheetclose">닫기</button></div>
  <p class="sheet-lead">촬영 때 폰이 기록한 <b>위치·높이</b>(ARKit 자세)로 2.4m 안 이웃 지점을 자동으로 잇고, 높이가 0.6m 이상 다르면 <b>계단 ↑/↓</b>로 판단해요. 화살표는 손으로 그리지 않아요.</p>
  ${mapSvg}
  <div class="legend"><span>— 걷기 화살표</span><span style="color:#C8FF3E">- - 계단 (높이 차 ≥ 0.6m)</span></div>
</div>` : ''}
<script>
(function(){
  var CONFIG = ${configJson};
  var SPOTS = ${JSON.stringify(spots.map((s) => ({ n: s.name, f: s.floor || '', links: s.links.map((l) => l.to) }))).replace(/</g, '\\u003c')};
  var viewer = pannellum.viewer('viewer', CONFIG);
  var chips = Array.prototype.slice.call(document.querySelectorAll('#chips .chip'));
  var fchips = Array.prototype.slice.call(document.querySelectorAll('#floorbar .fchip'));
  var sublabel = document.getElementById('sublabel');
  var preloaded = {};
  function signed(d){ d = ((Math.round(d) % 360) + 360) % 360; return d > 180 ? d - 360 : d; }
  function mark(i){
    chips.forEach(function(c, k){ c.className = 'chip' + (k === i ? ' on' : ''); });
    if (fchips.length && SPOTS[i]) fchips.forEach(function(c){ c.className = 'fchip' + (c.getAttribute('data-f') === SPOTS[i].f ? ' on' : ''); });
    if (sublabel) sublabel.textContent = '지점 ' + (i + 1) + ' / ' + SPOTS.length + (SPOTS[i] && SPOTS[i].links.length ? ' · 화살표 ' + SPOTS[i].links.length + '개' : '');
    // 이웃 장면 미리 받기 — 다음에 누를 화살표가 바로 뜨게
    if (SPOTS[i]) SPOTS[i].links.forEach(function(t){
      if (preloaded[t]) return; preloaded[t] = 1;
      var img = new Image(); img.src = '/s/${token}/p/' + t;
    });
  }
  chips.forEach(function(c){
    c.addEventListener('click', function(){
      var i = Number(c.getAttribute('data-i'));
      viewer.loadScene('s' + i, -4, -180, 100);
    });
  });
  fchips.forEach(function(c){
    c.addEventListener('click', function(){
      var f = c.getAttribute('data-f');
      for (var i = 0; i < SPOTS.length; i++){ if (SPOTS[i].f === f){ viewer.loadScene('s' + i, -4, -180, 100); return; } }
    });
  });
  viewer.on('scenechange', function(id){
    var i = Number(String(id).replace('s', ''));
    mark(i);
    var nodes = document.querySelectorAll('#mapsvg .mn');
    Array.prototype.forEach.call(nodes, function(g, k){ var c = g.querySelector('circle'); if (c) c.setAttribute('class', 'mnc' + (k === i ? ' on' : '')); });
  });
  mark(0);
  var mapbtn = document.getElementById('mapbtn'), sheet = document.getElementById('sheet'), sheetclose = document.getElementById('sheetclose');
  if (mapbtn && sheet) {
    mapbtn.addEventListener('click', function(){ sheet.classList.add('open'); });
    sheetclose.addEventListener('click', function(){ sheet.classList.remove('open'); });
    document.querySelectorAll('#mapsvg .mn').forEach(function(g){
      g.addEventListener('click', function(){ viewer.loadScene('s' + g.getAttribute('data-i'), -4, -180, 100); sheet.classList.remove('open'); });
    });
  }
})();
</script>
</body>
</html>`;
}
