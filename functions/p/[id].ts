/**
 * GET /p/:id — 라임 공유 링크로 받는 사람이 여는 공개 페이지 (2026-12-30)
 *
 *  · 공고(job_…) · 커뮤니티 글(cp_…) · 구직글(seek_…) 을 앱 없이 브라우저로 열어도
 *    라임 다크(#050608) · 라임 포인트(#C8FF3E) 디자인으로 보여 준다.
 *  · 카카오톡·문자·아이메시지 미리보기용 Open Graph(og:title · og:description · og:image · og:url,
 *    twitter:card)를 박는다. og:image 는 /api/share-image/:id (공고 사진 또는 기본 C안 이미지).
 *  · 앱으로 보내는 버튼은 https://laim.co.kr/app/... 로 연결한다 (유니버설 링크 없이도 앱 웹에서 열림).
 */

import type { PagesContext } from '../_lib/types';
import { dateLabelFromToday, formatNumber, formatPay, parseJsonArray, startInDaysFromDate } from '../_lib/domain';
import { ensurePlatformSchema } from '../_lib/schema';

const SITE_ORIGIN = 'https://laim.co.kr';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'] as const;

function esc(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function dateLabel(ymd: string | null | undefined, now: number): string {
  if (!ymd) return '';
  try {
    const days = startInDaysFromDate(ymd, now);
    if (days >= 0 && days <= 60) return dateLabelFromToday(days, now);
    const d = new Date(ymd + 'T00:00:00+09:00');
    const k = new Date(d.getTime() + 9 * 3600 * 1000);
    return `${k.getUTCMonth() + 1}/${k.getUTCDate()}(${WEEKDAYS[k.getUTCDay()]})`;
  } catch {
    return ymd;
  }
}

function agoLabel(ts: number, now: number): string {
  const m = Math.max(0, Math.floor((now - ts) / 60000));
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 전`;
  return `${Math.floor(h / 24)}일 전`;
}

interface JobShareRow {
  id: string;
  owner_id: string;
  urgent: number;
  process: string;
  role: string;
  title: string;
  site: string;
  dong: string;
  start_date: string;
  period_days: number;
  time_range: string;
  pay_type: string;
  pay_amount: number;
  memo: string;
  status: string;
  created_at: number;
  owner_name: string;
  owner_temp: number;
  owner_biz: number;
}

interface CommunityShareRow {
  id: string;
  cat: string;
  anon: number | null;
  process: string | null;
  market_category: string | null;
  price: number | null;
  title: string;
  body: string;
  images_json: string;
  closed_at: number | null;
  created_at: number;
  author_name: string | null;
}

interface SeekerShareRow {
  id: string;
  process: string;
  role: string;
  title: string;
  body: string;
  pay_type: string;
  pay_amount: number;
  available: string;
  created_at: number;
  u_name: string;
  u_dong: string;
  u_career_years: number;
}

function shell(opts: {
  title: string;
  desc: string;
  ogUrl: string;
  imageUrl: string;
  bodyHtml: string;
  ctaLabel?: string;
  ctaHref?: string;
  ctaNote?: string;
}): Response {
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#050608">
<title>${esc(opts.title)}</title>
<meta name="description" content="${esc(opts.desc)}">
<meta property="og:title" content="${esc(opts.title)}">
<meta property="og:description" content="${esc(opts.desc)}">
<meta property="og:url" content="${esc(opts.ogUrl)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="라임 LAIM">
<meta property="og:locale" content="ko_KR">
<meta property="og:image" content="${esc(opts.imageUrl)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="라임 LAIM">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(opts.title)}">
<meta name="twitter:description" content="${esc(opts.desc)}">
<meta name="twitter:image" content="${esc(opts.imageUrl)}">
<link rel="canonical" href="${esc(opts.ogUrl)}">
<style>
  :root{--lime:#C8FF3E;--bg:#050608;--card:#0E1114;--line:rgba(200,255,62,.22);--ink:#F3F5EC;--ink2:#B9BFB0;--ink3:#7E8577}
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:var(--bg);color:var(--ink);
    font-family:"Wanted Sans","Pretendard","Apple SD Gothic Neo",-apple-system,BlinkMacSystemFont,system-ui,sans-serif;
    -webkit-font-smoothing:antialiased;word-break:keep-all}
  a{color:inherit}
  .bg{position:fixed;inset:0;z-index:0;pointer-events:none;
    background:radial-gradient(900px 480px at 85% -8%,rgba(200,255,62,.16),transparent 60%),
               radial-gradient(700px 420px at -10% 108%,rgba(200,255,62,.10),transparent 60%),
               linear-gradient(180deg,#050608 0%,#07090B 100%)}
  .grid{position:fixed;inset:0;z-index:0;pointer-events:none;opacity:.35;
    background-image:linear-gradient(rgba(255,255,255,.035) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.035) 1px,transparent 1px);
    background-size:56px 56px}
  .wrap{position:relative;z-index:1;max-width:680px;margin:0 auto;padding:18px 18px 130px}
  .top{display:flex;align-items:center;justify-content:space-between;padding:4px 2px 18px}
  .brand{display:flex;align-items:center;gap:9px;text-decoration:none}
  .mark{width:30px;height:30px;border-radius:9px;border:1.5px solid var(--lime);display:flex;align-items:center;justify-content:center;color:var(--lime);font-weight:800;font-size:18px;line-height:1}
  .brand b{color:var(--lime);font-size:21px;font-weight:800;letter-spacing:-.02em}
  .brand em{font-style:normal;color:#fff;font-size:12px;font-weight:700;letter-spacing:.16em;margin-left:3px}
  .top .tag{font-size:12.5px;color:var(--ink3);letter-spacing:.02em}
  .card{background:linear-gradient(180deg,rgba(17,20,23,.96),rgba(10,12,14,.96));border:1px solid var(--line);border-radius:24px;
    overflow:hidden;box-shadow:0 24px 70px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.04)}
  .photo{display:block;width:100%;aspect-ratio:16/10;object-fit:cover;background:#14171A}
  .body{padding:20px 20px 22px}
  .chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}
  .chip{padding:7px 12px;border-radius:999px;font-size:13.5px;font-weight:700;line-height:1;white-space:nowrap}
  .chip.lime{background:var(--lime);color:#0B0E08}
  .chip.ghost{border:1px solid rgba(255,255,255,.22);color:#E9EBDD;background:rgba(255,255,255,.03)}
  .chip.urgent{background:#FF5A3C;color:#fff}
  .chip.closed{background:#2A2E33;color:#C9CEC2}
  h1{font-size:30px;line-height:1.24;font-weight:800;letter-spacing:-.03em;margin:0 0 14px}
  .pay{font-size:29px;font-weight:800;color:var(--lime);letter-spacing:-.02em;margin:0 0 18px;line-height:1.1}
  .info{display:grid;gap:11px;padding:16px;border-radius:18px;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.07);margin-bottom:18px}
  .row{display:flex;gap:10px;align-items:flex-start;font-size:15.5px;line-height:1.5;color:#E6E9DC}
  .row i{font-style:normal;width:20px;color:var(--lime);flex:none;text-align:center}
  .row span.k{color:var(--ink3);min-width:52px;font-size:13.5px;padding-top:1px}
  .sec{margin-top:6px}
  .sec h2{font-size:13px;letter-spacing:.06em;color:var(--ink3);font-weight:700;margin:0 0 8px}
  .memo{font-size:17px;line-height:1.72;color:#E9ECDF;white-space:pre-wrap;margin:0}
  .owner{display:flex;align-items:center;gap:12px;margin-top:18px;padding-top:16px;border-top:1px solid rgba(255,255,255,.08)}
  .avatar{width:44px;height:44px;border-radius:50%;background:rgba(200,255,62,.14);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;color:var(--lime);font-weight:800;font-size:18px;flex:none}
  .owner b{display:block;font-size:16px;font-weight:700}
  .owner small{display:block;color:var(--ink3);font-size:13px;margin-top:2px}
  .photos{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-top:16px}
  .photos img{width:100%;aspect-ratio:1/1;object-fit:cover;border-radius:14px;background:#14171A;display:block}
  .foot{margin-top:18px;color:var(--ink3);font-size:12.5px;text-align:center;line-height:1.6}
  .ctaBar{position:fixed;left:0;right:0;bottom:0;z-index:5;padding:14px 18px calc(14px + env(safe-area-inset-bottom));
    background:linear-gradient(180deg,rgba(5,6,8,0) 0%,rgba(5,6,8,.92) 34%,#050608 100%)}
  .cta{display:flex;align-items:center;justify-content:center;gap:8px;max-width:680px;margin:0 auto;height:56px;border-radius:18px;
    background:var(--lime);color:#0B0E08;font-weight:800;font-size:17px;text-decoration:none;box-shadow:0 10px 30px rgba(200,255,62,.25)}
  .cta.note{background:#1A1D21;color:#C9CEC2;box-shadow:none}
  .ctaNote{max-width:680px;margin:8px auto 0;text-align:center;color:var(--ink3);font-size:12px}
  .empty{padding:44px 20px;text-align:center;color:var(--ink2)}
  .empty b{display:block;font-size:20px;color:var(--ink);margin-bottom:8px}
</style>
</head>
<body>
<div class="bg"></div><div class="grid"></div>
<div class="wrap">
  <div class="top">
    <a class="brand" href="${SITE_ORIGIN}/"><span class="mark">✦</span><b>라임</b><em>LAIM</em></a>
    <span class="tag">건축 인테리어 현장 일자리</span>
  </div>
  ${opts.bodyHtml}
  <div class="foot">라임 LAIM · 현장에 필요한 모든 것<br><a href="${SITE_ORIGIN}/" style="color:var(--ink3)">laim.co.kr</a></div>
</div>
${
  opts.ctaLabel && opts.ctaHref
    ? `<div class="ctaBar"><a class="cta" href="${esc(opts.ctaHref)}">${esc(opts.ctaLabel)}</a>${
        opts.ctaNote ? `<div class="ctaNote">${esc(opts.ctaNote)}</div>` : ''
      }</div>`
    : ''
}
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
      'X-Robots-Tag': 'noarchive',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function notFoundPage(): Response {
  return shell({
    title: '삭제됐거나 없는 글이에요 · 라임 LAIM',
    desc: '라임에서 찾을 수 없는 글이에요.',
    ogUrl: SITE_ORIGIN + '/',
    imageUrl: SITE_ORIGIN + '/img/og/laim-share-default.png',
    bodyHtml: `<div class="card"><div class="empty"><b>삭제됐거나 없는 글이에요</b>라임 앱에서 다른 공고를 찾아보세요.</div></div>`,
    ctaLabel: '라임 홈으로 가기',
    ctaHref: SITE_ORIGIN + '/app/home',
  });
}

export const onRequestGet = async ({ env, params }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const id = String(params.id ?? '');
  const now = Date.now();
  const ogUrl = `${SITE_ORIGIN}/p/${id}`;
  const imageUrl = `${SITE_ORIGIN}/api/share-image/${encodeURIComponent(id)}`;

  /* ── 구인 공고 ── */
  if (id.startsWith('job_') || id.startsWith('seed-job-')) {
    const job = await env.DB.prepare(
      `SELECT j.*, u.name AS owner_name, u.temp AS owner_temp, u.verified_biz AS owner_biz
         FROM jobs j JOIN users u ON u.id = j.owner_id
        WHERE j.id = ? AND j.deleted_at IS NULL`,
    )
      .bind(id)
      .first<JobShareRow>();
    if (!job) return notFoundPage();
    const photoRes = await env.DB.prepare(
      'SELECT data_url FROM job_photos WHERE job_id = ? ORDER BY position ASC LIMIT 10',
    )
      .bind(id)
      .all<{ data_url: string }>();
    const photos = (photoRes.results ?? []).map((p) => p.data_url);
    const pay = formatPay(job.pay_type, job.pay_amount);
    const closed = job.status !== '모집중';
    const schedule = `${dateLabel(job.start_date, now)}부터 · ${job.period_days}일간 · ${job.time_range}`;
    const desc = `${pay} · ${job.dong}${job.site ? ' ' + job.site : ''} · ${schedule}`;
    const roles = job.role
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean)
      .join(' · ');
    const statusChip = job.status === '완료' ? '채용 완료' : job.status === '마감' ? '조기 마감' : '';
    const photoHtml = photos.length
      ? `<img class="photo" src="${esc(photos[0])}" alt="${esc(job.title)} 현장 사진">`
      : '';
    const morePhotos = photos.length > 1
      ? `<div class="photos">${photos.slice(1).map((u) => `<img src="${esc(u)}" alt="현장 사진">`).join('')}</div>`
      : '';

    const bodyHtml = `
  <div class="card">
    ${photoHtml}
    <div class="body">
      <div class="chips">
        ${job.urgent && !closed ? '<span class="chip urgent">급구</span>' : ''}
        <span class="chip lime">${esc(job.process)}</span>
        <span class="chip ghost">${esc(job.dong)}</span>
        ${closed ? `<span class="chip closed">${esc(statusChip)}</span>` : ''}
      </div>
      <h1>${esc(job.title)}</h1>
      <p class="pay">${esc(pay)}</p>
      <div class="info">
        <div class="row"><i>👷</i><span class="k">모집 역할</span><span>${esc(roles)}</span></div>
        <div class="row"><i>📅</i><span class="k">일정</span><span>${esc(schedule)}</span></div>
        <div class="row"><i>📍</i><span class="k">위치</span><span>${esc(job.dong)}${job.site ? ' · ' + esc(job.site) : ''}</span></div>
        <div class="row"><i>🕒</i><span class="k">등록</span><span>${esc(agoLabel(job.created_at, now))}</span></div>
      </div>
      <div class="sec">
        <h2>작업 내용</h2>
        <p class="memo">${esc(job.memo)}</p>
      </div>
      ${morePhotos}
      <div class="owner">
        <div class="avatar">${esc((job.owner_name || '?').charAt(0))}</div>
        <div><b>${esc(job.owner_name)}${job.owner_biz ? ' · 사업자 인증' : ''}</b><small>신뢰도 ${esc(Number(job.owner_temp).toFixed(1))}°</small></div>
      </div>
    </div>
  </div>`;

    return shell({
      title: `${job.title} · ${job.process} ${job.dong} | 라임 LAIM`,
      desc,
      ogUrl,
      imageUrl,
      bodyHtml,
      ctaLabel: closed ? '마감된 공고예요' : '라임에서 지원하기 · 채팅으로 문의',
      ctaHref: closed ? SITE_ORIGIN + '/app/jobs' : `${SITE_ORIGIN}/app/job/${encodeURIComponent(id)}`,
      ctaNote: closed ? '다른 공고를 앱에서 찾아보세요' : '앱이 없어도 브라우저에서 바로 열려요',
    });
  }

  /* ── 커뮤니티 글 (장터·나눔 포함) ── */
  if (id.startsWith('cp_') || id.startsWith('seed-post-')) {
    const post = await env.DB.prepare(
      `SELECT p.id, p.cat, p.anon, p.process, p.market_category, p.price, p.title, p.body, p.images_json, p.closed_at, p.created_at,
              u.name AS author_name
         FROM community_posts p LEFT JOIN users u ON u.id = p.author_id
        WHERE p.id = ? AND p.deleted_at IS NULL AND p.hidden_at IS NULL`,
    )
      .bind(id)
      .first<CommunityShareRow>();
    if (!post) return notFoundPage();
    const images = parseJsonArray(post.images_json);
    const anon = Number(post.anon ?? 0) === 1;
    const author = anon ? (post.process ? `익명의 ${post.process} 작업자` : '익명의 현장 작업자') : post.author_name ?? '라임 회원';
    const kindLabel: Record<string, string> = {
      review: '현장톡',
      pay: '단가·일당',
      warn: '주의·미수금',
      sos: '현장 SOS',
      tip: '시공 노하우',
      market: '장터·나눔',
      promo: '팀·업체 홍보',
    };
    const priceLabel = post.cat === 'market' && post.price != null ? (post.price === 0 ? '무료 나눔' : `${formatNumber(post.price)}원`) : '';
    const desc = [priceLabel, post.market_category, kindLabel[post.cat] ?? '커뮤니티'].filter(Boolean).join(' · ');
    const photoHtml = images.length ? `<img class="photo" src="${esc(images[0])}" alt="${esc(post.title)}">` : '';
    const morePhotos = images.length > 1
      ? `<div class="photos">${images.slice(1, 9).map((u) => `<img src="${esc(u)}" alt="사진">`).join('')}</div>`
      : '';
    const bodyHtml = `
  <div class="card">
    ${photoHtml}
    <div class="body">
      <div class="chips">
        <span class="chip lime">${esc(kindLabel[post.cat] ?? '커뮤니티')}</span>
        ${post.market_category ? `<span class="chip ghost">${esc(post.market_category)}</span>` : ''}
        ${post.closed_at ? '<span class="chip closed">거래완료</span>' : ''}
      </div>
      <h1>${esc(post.title)}</h1>
      ${priceLabel ? `<p class="pay">${esc(priceLabel)}</p>` : ''}
      <div class="sec"><p class="memo">${esc(post.body)}</p></div>
      ${morePhotos}
      <div class="owner">
        <div class="avatar">${esc(author.charAt(0))}</div>
        <div><b>${esc(author)}</b><small>${esc(agoLabel(post.created_at, now))} · ${esc(desc)}</small></div>
      </div>
    </div>
  </div>`;
    return shell({
      title: `${post.title} | 라임 LAIM`,
      desc: desc || '라임 현장 커뮤니티',
      ogUrl,
      imageUrl,
      bodyHtml,
      ctaLabel: '라임에서 보기 · 채팅으로 문의',
      ctaHref: `${SITE_ORIGIN}/app/post/${encodeURIComponent(id)}`,
      ctaNote: '앱이 없어도 브라우저에서 바로 열려요',
    });
  }

  /* ── 구직글 ── */
  if (id.startsWith('seek_') || id.startsWith('seed-seeker-')) {
    const s = await env.DB.prepare(
      `SELECT s.*, u.name AS u_name, u.dong AS u_dong, u.career_years AS u_career_years
         FROM seeker_posts s JOIN users u ON u.id = s.user_id
        WHERE s.id = ? AND s.hidden_at IS NULL`,
    )
      .bind(id)
      .first<SeekerShareRow>();
    if (!s) return notFoundPage();
    const pay = formatPay(s.pay_type, s.pay_amount);
    const desc = `${s.process} ${s.role} · 경력 ${s.u_career_years}년 · ${s.u_dong} · ${pay}`;
    const bodyHtml = `
  <div class="card">
    <div class="body">
      <div class="chips">
        <span class="chip lime">${esc(s.process)}</span>
        <span class="chip ghost">${esc(s.role)}</span>
        <span class="chip ghost">${esc(s.u_dong)}</span>
      </div>
      <h1>${esc(s.title)}</h1>
      <p class="pay">${esc(pay)}</p>
      <div class="info">
        <div class="row"><i>👷</i><span class="k">작업자</span><span>${esc(s.u_name)} · 경력 ${esc(s.u_career_years)}년</span></div>
        <div class="row"><i>📅</i><span class="k">가능</span><span>${esc(s.available)}</span></div>
      </div>
      <div class="sec"><p class="memo">${esc(s.body)}</p></div>
      <div class="owner">
        <div class="avatar">${esc((s.u_name || '?').charAt(0))}</div>
        <div><b>${esc(s.u_name)}</b><small>${esc(s.process)} · ${esc(s.role)} · 경력 ${esc(s.u_career_years)}년 · ${esc(agoLabel(s.created_at, now))}</small></div>
      </div>
    </div>
  </div>`;
    return shell({
      title: `${s.title} · ${s.process} 구직 | 라임 LAIM`,
      desc,
      ogUrl,
      imageUrl,
      bodyHtml,
      ctaLabel: '라임에서 이 작업자에게 연락하기',
      ctaHref: `${SITE_ORIGIN}/app/seeker-detail/${encodeURIComponent(id)}`,
      ctaNote: '앱이 없어도 브라우저에서 바로 열려요',
    });
  }

  return notFoundPage();
};
