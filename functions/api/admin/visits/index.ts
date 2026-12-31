/**
 * GET /api/admin/visits?days=1|7|30|90 — 자체 방문 분석 (관리자 전용 · requireAdmin)
 *
 *  응답:
 *    summary   : { visitors, sessions, pageviews, totalDwellMs, avgSessionSec, avgPageSec, pagesPerSession }
 *    today     : { visitors, sessions, pageviews, totalDwellMs, avgSessionSec }   — 오늘(KST)
 *    daily     : [{ date:'YYYY-MM-DD', visitors, sessions, pageviews, dwellMs }]  — 최근 N일(KST · 빈 날 0)
 *    hourly    : [{ hour:0..23, pageviews, sessions }]                            — 기간 전체 시간대별(KST)
 *    pages     : [{ path, label, views, dwellMs, avgSec }] 최대 20 — 많이 본 순
 *    entryPages: [{ path, label, sessions }] 최대 10 — 세션이 처음 들어온 화면
 *    refKinds  : [{ kind, label, sessions }]  — 직접 · 검색 · SNS · 외부 링크 · 사이트 내 이동
 *    referrers : [{ host, sessions }] 최대 15 — 외부 referrer 호스트
 *    utm       : [{ source, medium, campaign, sessions }] 최대 15 — UTM 캠페인
 *    platforms : [{ platform, label, pageviews, sessions }]
 *    recent    : 최근 페이지뷰 20건 (개인정보 없음 · 익명 ID 는 내려주지 않는다)
 */
import { requireAdmin } from '../../../_lib/admin';
import { json } from '../../../_lib/http';
import { DAY_MS, kstDayKey, kstDayStart } from '../../../_lib/toolUsage';
import {
  ensureVisitSchema,
  PLATFORM_LABELS,
  REF_KIND_LABELS,
  visitPathLabel,
} from '../../../_lib/visits';
import type { PagesContext } from '../../../_lib/types';

const ALLOWED_DAYS = [1, 7, 30, 90];

interface SummaryRow {
  pv: number;
  sessions: number;
  visitors: number;
  dwell: number;
  dwell_pages: number;
}
interface DailyRow {
  day: string;
  visitors: number;
  sessions: number;
  pageviews: number;
  dwell: number;
}
interface HourRow {
  hour: number;
  pageviews: number;
  sessions: number;
}
interface PageRow {
  path: string;
  views: number;
  dwell: number;
  dwell_pages: number;
}
interface PathCountRow {
  path: string;
  sessions: number;
}
interface KindRow {
  kind: string;
  sessions: number;
}
interface HostRow {
  host: string;
  sessions: number;
}
interface UtmRow {
  source: string;
  medium: string;
  campaign: string;
  sessions: number;
}
interface PlatformRow {
  platform: string;
  pageviews: number;
  sessions: number;
}
interface RecentRow {
  created_at: number;
  path: string;
  title: string;
  platform: string;
  is_entry: number;
  ref_kind: string;
  ref_host: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  duration_ms: number;
}

/** ms → 초 (소수 첫째 자리) */
function toSec(ms: number): number {
  return Math.round(ms / 100) / 10;
}

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensureVisitSchema(env.DB);
  const db = env.DB;

  const url = new URL(request.url);
  const rawDays = Number(url.searchParams.get('days') ?? 7);
  const days = ALLOWED_DAYS.includes(rawDays) ? rawDays : 7;
  const now = Date.now();
  const todayStart = kstDayStart(now);
  const rangeStart = todayStart - (days - 1) * DAY_MS;

  try {
    const [sumRes, todayRes, dailyRes, hourlyRes, pagesRes, entriesRes, kindsRes, refsRes, utmRes, platformRes, recentRes] =
      await Promise.all([
        db
          .prepare(
            `SELECT COUNT(*) AS pv,
                    COUNT(DISTINCT session_id) AS sessions,
                    COUNT(DISTINCT visitor_id) AS visitors,
                    COALESCE(SUM(duration_ms), 0) AS dwell,
                    COALESCE(SUM(CASE WHEN duration_ms > 0 THEN 1 ELSE 0 END), 0) AS dwell_pages
               FROM visit_visits WHERE created_at >= ?`,
          )
          .bind(rangeStart)
          .first<SummaryRow>(),
        db
          .prepare(
            `SELECT COUNT(*) AS pv,
                    COUNT(DISTINCT session_id) AS sessions,
                    COUNT(DISTINCT visitor_id) AS visitors,
                    COALESCE(SUM(duration_ms), 0) AS dwell,
                    COALESCE(SUM(CASE WHEN duration_ms > 0 THEN 1 ELSE 0 END), 0) AS dwell_pages
               FROM visit_visits WHERE created_at >= ?`,
          )
          .bind(todayStart)
          .first<SummaryRow>(),
        db
          .prepare(
            `SELECT strftime('%Y-%m-%d', (created_at + 32400000) / 1000, 'unixepoch') AS day,
                    COUNT(DISTINCT visitor_id) AS visitors,
                    COUNT(DISTINCT session_id) AS sessions,
                    COUNT(*) AS pageviews,
                    COALESCE(SUM(duration_ms), 0) AS dwell
               FROM visit_visits WHERE created_at >= ? GROUP BY day ORDER BY day ASC`,
          )
          .bind(rangeStart)
          .all<DailyRow>(),
        db
          .prepare(
            `SELECT CAST(((created_at + 32400000) / 3600000) % 24 AS INTEGER) AS hour,
                    COUNT(*) AS pageviews,
                    COUNT(DISTINCT session_id) AS sessions
               FROM visit_visits WHERE created_at >= ? GROUP BY hour`,
          )
          .bind(rangeStart)
          .all<HourRow>(),
        db
          .prepare(
            `SELECT path, COUNT(*) AS views, COALESCE(SUM(duration_ms), 0) AS dwell,
                    COALESCE(SUM(CASE WHEN duration_ms > 0 THEN 1 ELSE 0 END), 0) AS dwell_pages
               FROM visit_visits WHERE created_at >= ? GROUP BY path ORDER BY views DESC, path ASC LIMIT 20`,
          )
          .bind(rangeStart)
          .all<PageRow>(),
        db
          .prepare(
            `SELECT path, COUNT(*) AS sessions FROM visit_visits
              WHERE is_entry = 1 AND created_at >= ? GROUP BY path ORDER BY sessions DESC, path ASC LIMIT 10`,
          )
          .bind(rangeStart)
          .all<PathCountRow>(),
        db
          .prepare(
            `SELECT ref_kind AS kind, COUNT(*) AS sessions FROM visit_visits
              WHERE is_entry = 1 AND created_at >= ? GROUP BY ref_kind ORDER BY sessions DESC`,
          )
          .bind(rangeStart)
          .all<KindRow>(),
        db
          .prepare(
            `SELECT ref_host AS host, COUNT(*) AS sessions FROM visit_visits
              WHERE is_entry = 1 AND ref_kind NOT IN ('direct', 'internal') AND ref_host <> '' AND created_at >= ?
              GROUP BY ref_host ORDER BY sessions DESC, ref_host ASC LIMIT 15`,
          )
          .bind(rangeStart)
          .all<HostRow>(),
        db
          .prepare(
            `SELECT utm_source AS source, utm_medium AS medium, utm_campaign AS campaign, COUNT(*) AS sessions
               FROM visit_visits
              WHERE is_entry = 1 AND (utm_source <> '' OR utm_medium <> '' OR utm_campaign <> '') AND created_at >= ?
              GROUP BY utm_source, utm_medium, utm_campaign ORDER BY sessions DESC LIMIT 15`,
          )
          .bind(rangeStart)
          .all<UtmRow>(),
        db
          .prepare(
            `SELECT platform, COUNT(*) AS pageviews, COUNT(DISTINCT session_id) AS sessions
               FROM visit_visits WHERE created_at >= ? GROUP BY platform ORDER BY pageviews DESC`,
          )
          .bind(rangeStart)
          .all<PlatformRow>(),
        db
          .prepare(
            `SELECT created_at, path, title, platform, is_entry, ref_kind, ref_host,
                    utm_source, utm_medium, utm_campaign, duration_ms
               FROM visit_visits WHERE created_at >= ? ORDER BY created_at DESC, id DESC LIMIT 20`,
          )
          .bind(rangeStart)
          .all<RecentRow>(),
      ]);

    const mapSummary = (r: SummaryRow | null) => {
      const pv = Number(r?.pv ?? 0);
      const sessions = Number(r?.sessions ?? 0);
      const visitors = Number(r?.visitors ?? 0);
      const dwell = Number(r?.dwell ?? 0);
      const dwellPages = Number(r?.dwell_pages ?? 0);
      return {
        visitors,
        sessions,
        pageviews: pv,
        totalDwellMs: dwell,
        avgSessionSec: sessions > 0 ? toSec(dwell / sessions) : 0,
        avgPageSec: dwellPages > 0 ? toSec(dwell / dwellPages) : 0,
        pagesPerSession: sessions > 0 ? Math.round((pv / sessions) * 10) / 10 : 0,
      };
    };

    const summaryAll = mapSummary(sumRes);
    const todayAll = mapSummary(todayRes);

    const dailyMap = new Map<string, DailyRow>();
    for (const d of dailyRes.results ?? []) dailyMap.set(String(d.day), d);
    const daily: { date: string; visitors: number; sessions: number; pageviews: number; dwellMs: number }[] = [];
    for (let i = 0; i < days; i += 1) {
      const date = kstDayKey(rangeStart + i * DAY_MS);
      const row = dailyMap.get(date);
      daily.push({
        date,
        visitors: Number(row?.visitors ?? 0),
        sessions: Number(row?.sessions ?? 0),
        pageviews: Number(row?.pageviews ?? 0),
        dwellMs: Number(row?.dwell ?? 0),
      });
    }

    const hourMap = new Map<number, HourRow>();
    for (const h of hourlyRes.results ?? []) hourMap.set(Number(h.hour), h);
    const hourly: { hour: number; pageviews: number; sessions: number }[] = [];
    for (let h = 0; h < 24; h += 1) {
      const row = hourMap.get(h);
      hourly.push({ hour: h, pageviews: Number(row?.pageviews ?? 0), sessions: Number(row?.sessions ?? 0) });
    }

    const pages = (pagesRes.results ?? []).map((r) => {
      const dwell = Number(r.dwell ?? 0);
      const dwellPages = Number(r.dwell_pages ?? 0);
      return {
        path: r.path,
        label: visitPathLabel(r.path),
        views: Number(r.views ?? 0),
        dwellMs: dwell,
        avgSec: dwellPages > 0 ? toSec(dwell / dwellPages) : 0,
      };
    });

    const entryPages = (entriesRes.results ?? []).map((r) => ({
      path: r.path,
      label: visitPathLabel(r.path),
      sessions: Number(r.sessions ?? 0),
    }));

    const refTotal = (kindsRes.results ?? []).reduce((s, r) => s + Number(r.sessions ?? 0), 0);
    const refKinds = (kindsRes.results ?? []).map((r) => ({
      kind: r.kind,
      label: REF_KIND_LABELS[r.kind] ?? r.kind,
      sessions: Number(r.sessions ?? 0),
      share: refTotal > 0 ? Math.round((Number(r.sessions ?? 0) / refTotal) * 100) : 0,
    }));

    const referrers = (refsRes.results ?? []).map((r) => ({ host: r.host, sessions: Number(r.sessions ?? 0) }));

    const utm = (utmRes.results ?? []).map((r) => ({
      source: r.source || '',
      medium: r.medium || '',
      campaign: r.campaign || '',
      sessions: Number(r.sessions ?? 0),
    }));

    const platforms = (platformRes.results ?? []).map((r) => ({
      platform: r.platform,
      label: PLATFORM_LABELS[r.platform] ?? r.platform,
      pageviews: Number(r.pageviews ?? 0),
      sessions: Number(r.sessions ?? 0),
    }));

    const recent = (recentRes.results ?? []).map((r) => ({
      at: Number(r.created_at),
      path: r.path,
      label: visitPathLabel(r.path),
      title: r.title || '',
      platform: r.platform,
      isEntry: Number(r.is_entry) === 1,
      refKind: r.ref_kind,
      refHost: r.ref_host || '',
      utmSource: r.utm_source || '',
      utmMedium: r.utm_medium || '',
      utmCampaign: r.utm_campaign || '',
      durationMs: Number(r.duration_ms ?? 0),
    }));

    return json({
      ok: true,
      generatedAt: now,
      days,
      rangeStart,
      todayStart,
      summary: summaryAll,
      today: todayAll,
      daily,
      hourly,
      pages,
      entryPages,
      refKinds,
      referrers,
      utm,
      platforms,
      recent,
    });
  } catch (err) {
    console.warn('[admin/visits] query failed:', err instanceof Error ? err.message : err);
    return json(
      {
        ok: false,
        code: 'visits_unavailable',
        error: '방문 기록을 읽지 못했어요. 마이그레이션(0036_visit_analytics.sql)이 적용됐는지 확인해 주세요.',
      },
      500,
    );
  }
};
