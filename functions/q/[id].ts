/**
 * GET /q/:id  — 고객 공유 견적서의 OG 미리보기(카카오톡·문자·아이메시지 풍선) 페이지
 *  - 크롤러·브라우저를 구분하지 않고 모두 같은 HTML 을 돌려준다.
 *  - <head> 에 og:title·og:description·og:image·og:url 등 미리보기용 메타를 박고,
 *    브라우저는 meta refresh + location.replace 로 /quote/?id=<id> 로 곧바로 넘어간다.
 *  - 없는 id 이면 404 안내 HTML.
 */

import type { PagesContext } from '../_lib/types';

interface ShareRow {
  payload: string;
  updated_at: number;
}

const ID_RE = /^[a-z0-9]{12}$/;
const SITE_ORIGIN = 'https://laim.co.kr';
const DEFAULT_OG_IMAGE = '/quote/images/living.jpg';
const STATIC_IMG_RE = /^images\/[A-Za-z0-9._-]+\.(jpe?g|png|webp)$/i;
const GRADE_NAMES: Record<string, string> = { value: '실속안', recommended: '추천안', premium: '고급안' };
/* 소개 페이지에서 연결하는 고정 예시 견적 — 미리보기 제목에 '예시'를 붙인다 */
const SAMPLE_IDS = ['samplejamsil'];

function esc(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function num(v: unknown): number {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

function fmt(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function diffDays(a: string, b: string): number {
  try {
    const pa = a.split('-').map(Number);
    const pb = b.split('-').map(Number);
    if (pa.length !== 3 || pb.length !== 3) return 0;
    const ta = Date.UTC(pa[0], pa[1] - 1, pa[2]);
    const tb = Date.UTC(pb[0], pb[1] - 1, pb[2]);
    return Math.round((tb - ta) / 86400000);
  } catch (e) {
    return 0;
  }
}

function quoteTotal(quote: Record<string, unknown>): number {
  const procs = Array.isArray(quote.processes) ? (quote.processes as Record<string, unknown>[]) : [];
  let sum = 0;
  for (const p of procs) {
    if (!p || typeof p !== 'object' || p.included === false) continue;
    const steps = Array.isArray(p.steps) ? (p.steps as Record<string, unknown>[]) : [];
    if (steps.length) {
      for (const st of steps) sum += num(st && st.amount);
    } else {
      sum += num(p.amount);
    }
  }
  return sum;
}

function gradeTotal(quote: Record<string, unknown>): number {
  const base = quoteTotal(quote);
  const budgets = quote.budgets && typeof quote.budgets === 'object' ? (quote.budgets as Record<string, unknown>) : {};
  /* 예산 맞춤형이면 추천안, 한 가지로만 보여 주는 견적이면 그 등급 기준 */
  let level = 'recommended';
  if (quote.budgetMode === 'single' && typeof quote.singleGrade === 'string' && GRADE_NAMES[quote.singleGrade]) {
    level = quote.singleGrade;
  }
  const rb = budgets[level] as Record<string, unknown> | undefined;
  const rate = rb && num(rb.rate) > 0 ? num(rb.rate) : 100;
  if (rate === 100) return base;
  return Math.round((base * rate) / 100 / 10) * 10;
}

function calcWeeks(q: Record<string, unknown>): number {
  const mode = q.periodMode === 'fixed' || q.periodMode === 'tbd'
    ? String(q.periodMode)
    : ((q.start && q.end) ? 'fixed' : 'tbd');
  if (mode !== 'tbd' && typeof q.start === 'string' && typeof q.end === 'string' && q.start && q.end) {
    const d = diffDays(q.start, q.end);
    if (d > 0) return Math.max(1, Math.round(d / 7));
  }
  const wk = Math.round(num(q.weeks));
  return (isFinite(wk) && wk >= 1) ? Math.min(99, wk) : 4;
}

function pickOgImage(quote: Record<string, unknown>): string {
  const candidates: string[] = [];
  const ri = quote.roomImages && typeof quote.roomImages === 'object' ? (quote.roomImages as Record<string, unknown>) : {};
  for (const k of Object.keys(ri)) {
    const v = ri[k];
    if (typeof v === 'string' && STATIC_IMG_RE.test(v)) candidates.push(v);
  }
  const procs = Array.isArray(quote.processes) ? (quote.processes as Record<string, unknown>[]) : [];
  for (const p of procs) {
    if (!p || typeof p !== 'object' || p.included === false) continue;
    const steps = Array.isArray(p.steps) ? (p.steps as Record<string, unknown>[]) : [];
    for (const st of steps) {
      if (!st || typeof st !== 'object') continue;
      for (const key of ['image', 'defImg']) {
        const v = st[key];
        if (typeof v === 'string' && STATIC_IMG_RE.test(v)) candidates.push(v);
      }
    }
  }
  const pick = candidates.length ? candidates[0] : DEFAULT_OG_IMAGE.replace(/^\/quote\//, '');
  return SITE_ORIGIN + '/quote/' + pick.replace(/^\/+/, '');
}

function pageHtml(opts: {
  status: number;
  title: string;
  desc: string;
  ogUrl: string;
  ogImage: string | null;
  redirectUrl: string | null;
  noindex?: boolean;
}): Response {
  const redirectMeta = opts.redirectUrl
    ? `<meta http-equiv="refresh" content="0; url=${esc(opts.redirectUrl)}">\n<script>window.location.replace(${JSON.stringify(opts.redirectUrl)});</script>\n`
    : '';
  const body = opts.redirectUrl
    ? `<p style="font-family:sans-serif;padding:24px;line-height:1.7">견적서로 이동하고 있어요.<br><a href="${esc(opts.redirectUrl)}">잠시 후 자동으로 열리지 않으면 여기를 눌러 주세요.</a></p>`
    : `<p style="font-family:sans-serif;padding:24px;line-height:1.7">${esc(opts.desc)}<br><a href="${SITE_ORIGIN}/quote/">수공간 견적 스튜디오로 가기</a></p>`;
  const imageMeta = opts.ogImage
    ? `<meta property="og:image" content="${esc(opts.ogImage)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:image" content="${esc(opts.ogImage)}">
`
    : '';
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
${imageMeta}<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(opts.title)}">
<meta name="twitter:description" content="${esc(opts.desc)}">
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
      ogImage: null,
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

  /* 제목: 현장명 중심 */
  const site = typeof quote.site === 'string' ? quote.site.trim() : '';
  const unit = typeof quote.unit === 'string' ? quote.unit.trim() : '';
  const place = site || unit;
  const isSample = SAMPLE_IDS.indexOf(rawId) >= 0;
  const title = (isSample ? '수공간 견적서 예시' : '수공간 견적서') + (place ? ' · ' + place : '');

  /* 요약: 총액 · 등급 · 기간 · 부가세 (없는 값은 지어내지 않는다) */
  const page = quote.page && typeof quote.page === 'object' ? (quote.page as Record<string, unknown>) : {};
  const baseAmt = gradeTotal(quote);
  const vatIncl = page.vat === 'incl';
  const shownTotal = vatIncl ? Math.round(baseAmt * 1.1) : baseAmt;
  let gradeName = '추천안';
  if (quote.budgetMode === 'single' && typeof quote.singleGrade === 'string' && GRADE_NAMES[quote.singleGrade]) {
    gradeName = GRADE_NAMES[quote.singleGrade];
  }
  const weeks = calcWeeks(quote);
  const periodMode = quote.periodMode === 'fixed' || quote.periodMode === 'tbd'
    ? String(quote.periodMode)
    : ((quote.start && quote.end) ? 'fixed' : 'tbd');
  const descParts: string[] = [];
  descParts.push('총 ' + fmt(shownTotal) + '만원');
  descParts.push(gradeName);
  descParts.push(periodMode === 'tbd' ? '약 ' + weeks + '주 (상의 후 결정)' : '약 ' + weeks + '주');
  descParts.push(vatIncl ? '부가세 포함' : '부가세 별도');
  const desc = (isSample ? '예시 견적 · ' : '') + descParts.join(' · ');

  const redirectUrl = SITE_ORIGIN + '/quote/?id=' + rawId;
  return pageHtml({
    status: 200,
    title,
    desc,
    ogUrl,
    ogImage: pickOgImage(quote),
    redirectUrl,
  });
};
