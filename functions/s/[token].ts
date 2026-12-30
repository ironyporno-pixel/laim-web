/**
 * GET /s/:token — 원격 공유된 3D 스캔(USDZ) 보기 페이지 (2026-12-30 · 빌드 25)
 *
 *  · 로그인 불필요 — 추측 불가능한 토큰(128비트)을 가진 사람만 열 수 있다. 검색·목록에는 절대 노출하지 않는다
 *    (robots noindex/nofollow + Referrer-Policy no-referrer + X-Robots-Tag).
 *  · 사용자 정보·위치·전화번호는 넣지 않는다. label 은 사용자가 스캔에 이름을 붙인 경우 그 이름만.
 *  · iOS Safari: Apple AR Quick Look 링크(<a rel="ar" href="/s/:token/model.usdz"><img …></a>)로
 *    탭하면 실제 공간에 1:1 크기로 띄워 걸어 다니며 볼 수 있다.
 *  · 아이폰이 아니면 내려받기 안내만 보여 준다(USDZ 3D 미리보기는 iOS Quick Look 만 지원).
 */

import type { PagesContext } from '../_lib/types';
import {
  SCAN_SHARE_ORIGIN,
  bumpScanShareViews,
  ensureScanShareSchema,
  getScanShare,
  isScanShareToken,
} from '../_lib/scanShare';
import {
  bumpTourShareViews,
  ensureTourShareSchema,
  getTourShare,
  type TourShareManifest,
} from '../_lib/tourShare';
import { renderTourViewerHtml } from '../_lib/tourViewer';

function esc(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)}MB`;
  if (n >= 1024) return `${Math.round(n / 1024)}KB`;
  return `${n}B`;
}

function formatDateKst(ms: number): string {
  try {
    const d = new Date(ms + 9 * 3600 * 1000);
    return `${d.getUTCFullYear()}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${String(d.getUTCDate()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function pageHeaders(extra: Record<string, string> = {}): Headers {
  const headers = new Headers();
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
  );
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return headers;
}

/** 자동 로드뷰(투어) 페이지용 헤더 — Pannellum(self) + 인라인 스크립트·스타일 허용 */
function tourPageHeaders(): Headers {
  const headers = new Headers();
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
  );
  return headers;
}

function noticeHtml(opts: { title: string; message: string; status: number }): Response {
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="theme-color" content="#0E0F10">
<title>${esc(opts.title)} · 라임 3D 스캔</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{background:#0E0F10;color:#FFFFFF;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;
 display:flex;align-items:center;justify-content:center;min-height:100vh;padding:28px 20px;line-height:1.6}
.card{width:100%;max-width:420px;background:#17191B;border:1px solid #2A2E33;border-radius:24px;padding:28px 24px;text-align:center}
.logo{font-weight:900;letter-spacing:.12em;color:#C8FF3E;font-size:18px}
h1{font-size:20px;margin:14px 0 6px}
p{margin:0;color:#B8BEC5;font-size:14.5px}
a.home{display:inline-block;margin-top:20px;color:#C8FF3E;font-size:14px;font-weight:700;text-decoration:none;
 border:1px solid #3A4A1C;background:rgba(200,255,62,.12);border-radius:999px;padding:10px 18px}
</style>
</head>
<body>
<main class="card">
  <div class="logo">LAIM</div>
  <h1>${esc(opts.title)}</h1>
  <p>${esc(opts.message)}</p>
  <a class="home" href="${SCAN_SHARE_ORIGIN}/">라임 홈으로</a>
</main>
</body>
</html>`;
  return new Response(html, { status: opts.status, headers: pageHeaders() });
}

export const onRequestGet = async ({ env, params }: PagesContext): Promise<Response> => {
  const token = String(params.token ?? '').toLowerCase();
  if (!isScanShareToken(token)) {
    return noticeHtml({
      status: 404,
      title: '링크를 찾을 수 없어요',
      message: '주소가 바르지 않거나 공유가 끊긴 링크예요. 링크를 다시 받아 주세요.',
    });
  }

  // 자동 로드뷰(투어) 토큰이면 360° 뷰어 페이지로 (Pannellum · 위아래·좌우 회전 · 화살표 핫스팟)
  await ensureTourShareSchema(env.DB);
  const tourRow = await getTourShare(env.DB, token);
  if (tourRow && tourRow.state === 'ready' && tourRow.spot_count > 0) {
    let manifest: TourShareManifest | null = null;
    try {
      manifest = JSON.parse(tourRow.manifest) as TourShareManifest;
    } catch {
      manifest = null;
    }
    if (manifest && Array.isArray(manifest.spots) && manifest.spots.length > 0) {
      await bumpTourShareViews(env.DB, token);
      const title = (tourRow.label || manifest.title || '라임 자동 로드뷰').trim();
      return new Response(renderTourViewerHtml({ token, title, manifest }), { status: 200, headers: tourPageHeaders() });
    }
  }

  await ensureScanShareSchema(env.DB);
  const row = await getScanShare(env.DB, token);
  if (!row || row.state !== 'ready' || row.total_bytes <= 0) {
    return noticeHtml({
      status: 404,
      title: '링크를 찾을 수 없어요',
      message: '아직 준비 중이거나 공유가 끊긴 링크예요. 링크를 다시 받아 주세요.',
    });
  }

  await bumpScanShareViews(env.DB, token);

  const label = (row.label || '').trim();
  const title = label || '라임 3D 스캔';
  const fileUrl = `/s/${token}/model.usdz`;
  const poster = `${SCAN_SHARE_ORIGIN}/img/scan-ar-poster.svg`;
  const ogImage = `${SCAN_SHARE_ORIGIN}/img/icon-512.png`;
  const sizeText = formatBytes(row.total_bytes);
  const dateText = formatDateKst(row.created_at);
  const metaLine = [dateText, sizeText ? `3D 모델 ${sizeText}` : ''].filter(Boolean).join(' · ');

  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="theme-color" content="#0E0F10">
<title>${esc(title)} · 라임 3D 스캔</title>
<meta name="description" content="라임으로 스캔한 공간을 3D·AR로 볼 수 있어요.">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="라임으로 스캔한 공간을 3D·AR로 볼 수 있어요.">
<meta property="og:type" content="website">
<meta property="og:site_name" content="라임 LAIM">
<meta property="og:locale" content="ko_KR">
<meta property="og:image" content="${esc(ogImage)}">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;min-height:100%}
body{background:#0E0F10;color:#FFFFFF;
 font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;
 min-height:100vh;display:flex;flex-direction:column;align-items:center;
 padding:calc(env(safe-area-inset-top) + 20px) 20px calc(env(safe-area-inset-bottom) + 24px);line-height:1.55}
.wrap{width:100%;max-width:460px;display:flex;flex-direction:column;gap:18px}
.brand{display:flex;align-items:center;gap:10px}
.logo{font-weight:900;letter-spacing:.14em;color:#C8FF3E;font-size:19px}
.tag{font-size:11.5px;font-weight:800;color:#C8FF3E;border:1px solid #3A4A1C;background:rgba(200,255,62,.12);
 border-radius:999px;padding:4px 10px}
.hero{background:#17191B;border:1px solid #2A2E33;border-radius:28px;padding:22px 20px 20px;display:flex;flex-direction:column;gap:14px}
.eyebrow{margin:0;font-size:12px;font-weight:800;letter-spacing:.08em;color:#8A949C}
h1{margin:0;font-size:24px;line-height:1.3;font-weight:800;word-break:keep-all;overflow-wrap:anywhere}
.meta{margin:0;font-size:13px;color:#8A949C}
.ar{display:block;border-radius:20px;overflow:hidden;border:1px solid #3A4A1C;background:#0B0D0E;
 box-shadow:0 10px 30px rgba(200,255,62,.10);text-decoration:none}
.ar img{display:block;width:100%;height:auto}
.ar:active{transform:scale(.985)}
.caption{margin:0;font-size:13px;color:#B8BEC5;text-align:center}
.ghost{display:flex;align-items:center;justify-content:center;min-height:48px;border-radius:999px;
 border:1px solid #2A2E33;background:#1C1F22;color:#D9DDE1;font-size:14px;font-weight:700;text-decoration:none}
.ghost:active{background:#24282C}
.hint{margin:0;font-size:12.5px;color:#8A949C;line-height:1.65}
.desktop-note{display:none}
.foot{margin-top:auto;padding-top:10px;text-align:center;font-size:12px;color:#6B747C}
.foot a{color:#C8FF3E;text-decoration:none;font-weight:700}
</style>
</head>
<body>
<main class="wrap">
  <header class="brand">
    <span class="logo">LAIM</span>
    <span class="tag">3D 스캔</span>
  </header>

  <section class="hero">
    <p class="eyebrow">공유된 3D 스캔</p>
    <h1>${esc(title)}</h1>
    ${metaLine ? `<p class="meta">${esc(metaLine)}</p>` : ''}

    <a class="ar" id="arLink" rel="ar" href="${esc(fileUrl)}">
      <img id="arPoster" src="${esc(poster)}" alt="AR로 보기">
    </a>
    <p class="caption" id="arCaption">「AR로 보기」를 누르면 실제 공간에 1:1 크기로 띄워 걸어 다니며 볼 수 있어요.</p>

    <a class="ghost" href="${esc(fileUrl)}" download="laim-3d-scan.usdz" id="dlLink">3D 파일(USDZ) 내려받기</a>
    <p class="hint" id="hint">아이폰 사파리에서 열면 AR Quick Look 으로 바로 열려요. 파일 앱에 저장한 뒤 길게 눌러도 AR로 볼 수 있어요.</p>
    <p class="hint desktop-note" id="desktopNote">지금 기기에서는 AR 보기를 지원하지 않아요. 아이폰(사파리)에서 이 링크를 열면 실제 공간에 띄워 볼 수 있어요.</p>
  </section>

  <footer class="foot">
    <a href="${SCAN_SHARE_ORIGIN}/">라임 LAIM</a> · 건축 인테리어 필수 앱<br>
    공유가 끊긴 링크는 바로 열리지 않아요.
  </footer>
</main>
<script>
(function(){
  function isIOS(){
    var ua = navigator.userAgent || '';
    var iOS = /iPhone|iPad|iPod/.test(ua);
    var macTouch = (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return iOS || macTouch;
  }
  function refresh(){
    var ios = isIOS();
    var ar = document.getElementById('arLink');
    var caption = document.getElementById('arCaption');
    var hint = document.getElementById('hint');
    var note = document.getElementById('desktopNote');
    if (!ar) return;
    if (ios){
      ar.style.display = 'block';
      if (caption) caption.style.display = 'block';
      if (hint) hint.style.display = 'block';
      if (note) note.style.display = 'none';
    } else {
      ar.style.display = 'none';
      if (caption) caption.style.display = 'none';
      if (hint) hint.style.display = 'none';
      if (note) note.style.display = 'block';
    }
  }
  refresh();
})();
</script>
</body>
</html>`;

  return new Response(html, { status: 200, headers: pageHeaders() });
};
