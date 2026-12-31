/**
 * 자체 방문 분석 — 익명 방문 이벤트(페이지뷰 1행) · 유입 경로 분류 · 경로 정규화 · 지연 스키마
 *
 *  · 원본 IP · 회원 정보는 저장하지 않는다. 남용 방지용 ip_hash(솔트 섞은 SHA-256)와
 *    브라우저가 만든 익명 ID(visitor_id · session_id)만 쓴다.
 *  · 수집은 POST /api/visit (functions/api/visit.ts), 조회는 GET /api/admin/visits (관리자 전용).
 *  · migrations/0036_visit_analytics.sql 과 같은 DDL 을 첫 요청에 지연 생성한다 (멱등).
 */

import type { D1Database } from './types';

/** 같은 IP 해시로 1분에 120 페이지뷰까지 (초과 시 429 visit_rate_limited) */
export const VISIT_RATE_LIMIT = 120;
export const VISIT_RATE_WINDOW_MS = 60 * 1000;
/** 페이지 하나의 체류 시간 상한 — 탭을 켜 두고 잊은 경우를 막는다 (30분) */
export const VISIT_DWELL_CAP_MS = 30 * 60 * 1000;
/** 보관 기간 — 이보다 오래된 행은 가끔(1%) 정리한다 (180일) */
export const VISIT_KEEP_MS = 180 * 24 * 60 * 60 * 1000;

/** 클라이언트가 만드는 익명 ID — 16~40자리 소문자 hex */
export const VISIT_ID_RE = /^[a-f0-9]{16,40}$/;

export const VISIT_PLATFORMS = ['web', 'app', 'quote', 'tools'] as const;
export type VisitPlatform = (typeof VISIT_PLATFORMS)[number];

export const REF_KINDS = ['direct', 'search', 'sns', 'link', 'internal'] as const;
export const REF_KIND_LABELS: Record<string, string> = {
  direct: '직접 방문',
  search: '검색',
  sns: 'SNS',
  link: '외부 링크',
  internal: '사이트 내 이동',
};

export const PLATFORM_LABELS: Record<string, string> = {
  web: '웹 (laim.co.kr)',
  app: '앱 웹 (/app/)',
  quote: '견적 스튜디오',
  tools: '현장 도구',
};

/** ID 문자열을 익명 ID 형식으로 정리한다 — 아니면 빈 문자열 */
export function cleanVisitId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const s = raw.trim().toLowerCase();
  return VISIT_ID_RE.test(s) ? s : '';
}

/** 짧은 글자(제목 · UTM 값) 정리 — 제어문자 제거 · 공백 접기 · 길이 제한 */
export function cleanVisitText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.slice(0, max);
}

/** 화면 경로 정규화 — 쿼리·해시 제거 · 안전 문자만 · 동적 구간(:id 등)으로 접기 */
export function normalizeVisitPath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let p = raw.trim();
  if (!p) return '';
  p = p.split('#')[0].split('?')[0];
  if (!p.startsWith('/')) p = '/' + p;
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

/** 경로로 플랫폼을 고른다 (클라이언트가 보낸 값이 있으면 그대로 쓰되 허용 목록만) */
export function visitPlatformOf(raw: unknown, path: string): VisitPlatform {
  if (typeof raw === 'string' && (VISIT_PLATFORMS as readonly string[]).includes(raw)) return raw as VisitPlatform;
  if (path === '/app' || path.startsWith('/app/')) return 'app';
  if (path === '/quote' || path.startsWith('/quote/') || path.startsWith('/quote-intro')) return 'quote';
  if (path === '/tools' || path.startsWith('/tools/')) return 'tools';
  return 'web';
}

/** referrer 로 온 호스트 이름만 꺼낸다 (전체 주소 · 경로는 저장하지 않는다) */
export function cleanVisitHost(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let s = raw.trim().toLowerCase();
  if (!s) return '';
  if (s.length > 300) s = s.slice(0, 300);
  try {
    if (s.includes('://')) s = new URL(s).hostname;
    else if (s.includes('/')) s = new URL('https://' + s).hostname;
  } catch {
    return '';
  }
  s = s.replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '');
  if (!/^[a-z0-9.-]+$/.test(s) || s.length > 100 || s.includes('..') || s.startsWith('.')) return '';
  return s;
}

const SEARCH_PATTERNS = [
  'google.',
  'naver.com',
  'daum.net',
  'daum.',
  'bing.com',
  'yahoo.',
  'duckduckgo.com',
  'zum.com',
  'nate.com',
  'hanmir.com',
  'msn.com',
  'ecosia.org',
  'yandex.',
  'qwant.com',
  'search.',
];
/** 네이버·다음이라도 블로그·카페·포스트는 검색이 아니라 링크로 본다 */
const SEARCH_EXCLUDE = [
  'blog.naver.com',
  'cafe.naver.com',
  'in.naver.com',
  'tv.naver.com',
  'post.naver.com',
  'section.blog.naver.com',
  'blog.daum.net',
  'cafe.daum.net',
  'tip.daum.net',
  'modoo.at',
];
const SNS_PATTERNS = [
  'instagram.com',
  'facebook.com',
  'fb.com',
  'twitter.com',
  'x.com',
  't.co',
  'youtube.com',
  'youtu.be',
  'threads.net',
  'threads.com',
  'tiktok.com',
  'band.us',
  'bandapp.com',
  'kakao.com',
  'kakaocorp.com',
  'linkedin.com',
  'pinterest.',
  't.me',
  'telegram.',
  'linktr.ee',
];

function hostMatches(host: string, pattern: string): boolean {
  if (pattern.endsWith('.')) return host.startsWith(pattern) || host.includes('.' + pattern);
  return host === pattern || host.endsWith('.' + pattern);
}

/** referrer 호스트를 유입 유형으로 나눈다 — direct · search · sns · link · internal */
export function classifyRefHost(host: string): string {
  if (!host) return 'direct';
  if (
    host === 'laim.co.kr' ||
    host === 'laim-web.pages.dev' ||
    host.endsWith('.laim-web.pages.dev') ||
    host === 'localhost' ||
    host === '127.0.0.1'
  ) {
    return 'internal';
  }
  const excluded = SEARCH_EXCLUDE.some((p) => hostMatches(host, p));
  if (!excluded) {
    for (const p of SEARCH_PATTERNS) if (hostMatches(host, p)) return 'search';
  }
  for (const p of SNS_PATTERNS) if (hostMatches(host, p)) return 'sns';
  return 'link';
}

/** 봇 · 미리보기 크롤러 · 헤드리스 브라우저는 방문으로 세지 않는다 */
const BOT_UA_RE =
  /bot|crawler|spider|crawl|slurp|bingpreview|facebookexternalhit|embedly|quora link preview|pinterest\/|headlesschrome|phantomjs|lighthouse|pagespeed|gptbot|claudebot|ia_archiver|curl\/|wget\//i;

export function isBotUserAgent(ua: string | null | undefined): boolean {
  return !!ua && BOT_UA_RE.test(ua);
}

/** 화면 경로의 한국어 이름 — 목록에 경로 대신(또는 경로와 함께) 보여 준다 */
const PAGE_LABELS: Record<string, string> = {
  '/': '홈 (웹)',
  '/view/home': '홈 (웹)',
  '/view/community': '커뮤니티 (웹)',
  '/view/register': '등록 (웹)',
  '/view/chat': '채팅 (웹)',
  '/view/me': '마이 (웹)',
  '/quote': '견적 스튜디오',
  '/quote-intro': '견적 스튜디오 소개',
  '/tools': '현장 도구',
  '/privacy': '개인정보처리방침',
  '/terms': '이용약관',
  '/account-deletion': '계정 삭제 안내',
  '/schedule': '일정',
  '/splat/viewer': '3D 뷰어',
  '/app': '앱 · 시작',
  '/app/home': '앱 · 홈',
  '/app/jobs': '앱 · 구인구직',
  '/app/job/:id': '앱 · 공고 상세',
  '/app/applicants/:jobId': '앱 · 지원자',
  '/app/community': '앱 · 커뮤니티',
  '/app/chats': '앱 · 채팅',
  '/app/room/:roomId': '앱 · 채팅방',
  '/app/my': '앱 · 마이',
  '/app/work': '앱 · 작업',
  '/app/reviews': '앱 · 후기',
  '/app/register': '앱 · 등록',
  '/app/seeker': '앱 · 구직',
  '/app/verify': '앱 · 인증',
  '/app/profile': '앱 · 프로필',
  '/app/regulars': '앱 · 단골',
  '/app/ledger': '앱 · 장부',
  '/app/safety': '앱 · 안전',
  '/app/notifications': '앱 · 알림',
  '/app/terms/:slug': '앱 · 약관',
  '/s/:token': '3D 공유 링크',
  '/q/:id': '견적서 공유',
};

export function visitPathLabel(path: string): string {
  return PAGE_LABELS[path] ?? path;
}

let ensured = false;

/** visit_visits 테이블 지연 생성 (migrations/0036_visit_analytics.sql 과 같은 내용 — 멱등) */
export async function ensureVisitSchema(db: D1Database): Promise<void> {
  if (ensured || !db) return;
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS visit_visits (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL,
          visitor_id TEXT NOT NULL,
          path TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          platform TEXT NOT NULL DEFAULT 'web',
          is_entry INTEGER NOT NULL DEFAULT 0,
          ref_kind TEXT NOT NULL DEFAULT 'direct',
          ref_host TEXT NOT NULL DEFAULT '',
          utm_source TEXT NOT NULL DEFAULT '',
          utm_medium TEXT NOT NULL DEFAULT '',
          utm_campaign TEXT NOT NULL DEFAULT '',
          duration_ms INTEGER NOT NULL DEFAULT 0,
          ip_hash TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        )`,
      )
      .run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_visit_created ON visit_visits(created_at DESC)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_visit_session ON visit_visits(session_id)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_visit_visitor ON visit_visits(visitor_id)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_visit_path ON visit_visits(path, created_at DESC)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_visit_ip ON visit_visits(ip_hash, created_at)').run();
    ensured = true;
  } catch {
    // 다음 요청에서 다시 시도
  }
}
