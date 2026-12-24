/**
 * GET /q/:id  — 고객 공유 견적서의 OG 미리보기(카카오톡·문자·아이메시지 풍선) 페이지
 *  - 크롤러·브라우저를 구분하지 않고 모두 같은 HTML 을 돌려준다.
 *  - <head> 에 og:title·og:description·og:image·og:url 등 미리보기용 메타를 박고,
 *    브라우저는 meta refresh + location.replace 로 /quote/?id=<id> 로 곧바로 넘어간다.
 *  - 미리보기에는 '현장명 견적서' · '견적서 확인하기' · 수공간 로고 배너(고정)만 노출한다.
 *    금액·평형·기간·부가세·시공 사진은 미리보기에 싣지 않는다.
 *  - 없는 id 이면 404 안내 HTML.
 */

import type { PagesContext } from '../_lib/types';

interface ShareRow {
  payload: string;
  updated_at: number;
}

const ID_RE = /^[a-z0-9]{12}$/;
const SITE_ORIGIN = 'https://laim.co.kr';
/* 미리보기 이미지는 모든 견적서에 같은 수공간 로고 배너(1200×630) — 보양·시공 사진이 뜨지 않게 고정 */
const OG_IMAGE = SITE_ORIGIN + '/img/sugonggan-og.jpg';
const OG_DESC = '견적서 확인 부탁드립니다 😊';

function esc(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/* 제목: '현장명 견적서' — 현장명이 없으면 '견적서' (금액·평형·'예시' 같은 군더더기는 넣지 않는다) */
function titleFor(quote: Record<string, unknown>): string {
  const site = typeof quote.site === 'string' ? quote.site.trim() : '';
  if (!site) return '견적서';
  const short = site.length > 60 ? site.slice(0, 60).trim() + '…' : site;
  return short + ' 견적서';
}

function pageHtml(opts: {
  status: number;
  title: string;
  desc: string;
  ogUrl: string;
  redirectUrl: string | null;
  noindex?: boolean;
}): Response {
  const redirectMeta = opts.redirectUrl
    ? `<meta http-equiv="refresh" content="0; url=${esc(opts.redirectUrl)}">\n<script>window.location.replace(${JSON.stringify(opts.redirectUrl)});</script>\n`
    : '';
  const body = opts.redirectUrl
    ? `<p style="font-family:sans-serif;padding:24px;line-height:1.7">견적서로 이동하고 있어요.<br><a href="${esc(opts.redirectUrl)}">잠시 후 자동으로 열리지 않으면 여기를 눌러 주세요.</a></p>`
    : `<p style="font-family:sans-serif;padding:24px;line-height:1.7">${esc(opts.desc)}<br><a href="${SITE_ORIGIN}/quote/">수공간 견적 스튜디오로 가기</a></p>`;
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${opts.noindex ? '<meta name="robots" content="noindex,nofollow,noarchive">\n' : ''}<title>${esc(opts.title)}</title>
<meta name="description" content="${esc(opts.desc)}">
<meta property="og:title" content="${esc(opts.title)}">
<meta property="og:description" content="${esc(opts.desc)}">
<meta property="og:url" content="${esc(opts.ogUrl)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="수공간">
<meta property="og:locale" content="ko_KR">
<meta property="og:image" content="${esc(OG_IMAGE)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="수공간 秀工間">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(opts.title)}">
<meta name="twitter:description" content="${esc(opts.desc)}">
<meta name="twitter:image" content="${esc(OG_IMAGE)}">
<link rel="canonical" href="${esc(opts.ogUrl)}">
${redirectMeta}</head>
<body style="margin:0;background:#F4F1EA;color:#1C1A17">
${body}
</body>
</html>`;
  return new Response(html, {
    status: opts.status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': opts.noindex ? 'noindex, nofollow, noarchive' : 'noarchive',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

export const onRequestGet = async ({ params, env }: PagesContext): Promise<Response> => {
  const rawId = String((params && params.id) || '').trim().toLowerCase();
  const ogUrl = SITE_ORIGIN + '/q/' + rawId;
  const notFoundPage = () =>
    pageHtml({
      status: 404,
      title: '견적서를 찾을 수 없어요 · 수공간',
      desc: '견적서를 찾을 수 없어요. 링크가 만료되었거나 주소가 바뀌었을 수 있어요.',
      ogUrl,
      redirectUrl: null,
      noindex: true,
    });

  if (!ID_RE.test(rawId)) return notFoundPage();

  const row = await env.DB.prepare('SELECT payload, updated_at FROM quote_share WHERE id = ?')
    .bind(rawId)
    .first<ShareRow>();
  if (!row) return notFoundPage();

  let payload: { quote?: Record<string, unknown> };
  try {
    payload = JSON.parse(row.payload) as { quote?: Record<string, unknown> };
  } catch (e) {
    return notFoundPage();
  }
  const quote = payload && payload.quote;
  if (!quote || typeof quote !== 'object' || Array.isArray(quote)) return notFoundPage();

  const redirectUrl = SITE_ORIGIN + '/quote/?id=' + rawId;
  return pageHtml({
    status: 200,
    title: titleFor(quote),
    desc: OG_DESC,
    ogUrl,
    redirectUrl,
  });
};
