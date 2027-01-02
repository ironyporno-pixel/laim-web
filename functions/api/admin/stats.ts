import { getThemeSkin, requireAdmin, maskPhone } from '../../_lib/admin';
import { json } from '../../_lib/http';
import { kstDayStart } from '../../_lib/toolUsage';
import type { PagesContext } from '../../_lib/types';

/** GET /api/admin/stats — 운영 현황판 지표 (관리자 전용) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  const db = env.DB;

  const count = async (sql: string): Promise<number> => {
    const row = await db.prepare(sql).first<{ n: number }>();
    return Number(row?.n ?? 0);
  };

  const safeCount = async (sql: string, ...bind: unknown[]): Promise<number> => {
    try {
      const row = await db.prepare(sql).bind(...bind).first<{ n: number }>();
      return Number(row?.n ?? 0);
    } catch {
      return 0;
    }
  };
  const now = Date.now();

  const [users, jobs, jobsOpen, seekers, applications, rooms, reportsPending, reportsTotal, themeSkin] = await Promise.all([
    count("SELECT COUNT(*) AS n FROM users WHERE COALESCE(withdraw_status, '') = ''"),
    count("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'job'"),
    count("SELECT COUNT(*) AS n FROM jobs WHERE status = '모집중' AND kind = 'job'"),
    count('SELECT COUNT(*) AS n FROM seeker_posts'),
    count('SELECT COUNT(*) AS n FROM applications'),
    count('SELECT COUNT(*) AS n FROM rooms'),
    count("SELECT COUNT(*) AS n FROM reports WHERE status IN ('접수', '검토중')"),
    count('SELECT COUNT(*) AS n FROM reports'),
    getThemeSkin(db),
  ]);

  // 운영 현황판 추가 카드 — 정지·차단 회원 · 3D GPU · 도구 사용(오늘) · 오늘 방문(자체 방문 분석) · 탈퇴 유예
  const [bannedUsers, blocks, splatActive, usageToday, usageTotal, inquiriesPending, inquiriesTotal, visitsTodayVisitors, visitsTodaySessions, visitsTodayPageviews, withdrawPending, shopOrdersPending, shopOrdersTotal] = await Promise.all([
    safeCount("SELECT COUNT(*) AS n FROM users WHERE banned_at IS NOT NULL AND (banned_until IS NULL OR banned_until > ?) AND id NOT LIKE 'seed-%' AND COALESCE(withdraw_status, '') = ''", now),
    safeCount("SELECT COUNT(*) AS n FROM user_blocks WHERE blocker_id NOT LIKE 'seed-%' AND blocked_id NOT LIKE 'seed-%'"),
    safeCount("SELECT COUNT(*) AS n FROM splat_jobs WHERE status IN ('queued', 'running')"),
    safeCount('SELECT COUNT(*) AS n FROM tool_usage WHERE created_at >= ?', kstDayStart(now)),
    safeCount('SELECT COUNT(*) AS n FROM tool_usage'),
    // 1:1 문의함 — 아직 답변하지 않은 문의(open) · 전체 문의 (테이블은 첫 문의 때 지연 생성)
    safeCount("SELECT COUNT(*) AS n FROM inquiries WHERE status = 'open'"),
    safeCount('SELECT COUNT(*) AS n FROM inquiries'),
    // 자체 방문 분석 — 오늘(KST) 고유 방문자 · 세션 · 페이지뷰 (테이블은 0036 마이그레이션 · 지연 생성)
    safeCount('SELECT COUNT(DISTINCT visitor_id) AS n FROM visit_visits WHERE created_at >= ?', kstDayStart(now)),
    safeCount('SELECT COUNT(DISTINCT session_id) AS n FROM visit_visits WHERE created_at >= ?', kstDayStart(now)),
    safeCount('SELECT COUNT(*) AS n FROM visit_visits WHERE created_at >= ?', kstDayStart(now)),
    // 탈퇴 유예 중(30일 안에 복구할 수 있는) 회원 수
    safeCount("SELECT COUNT(*) AS n FROM member_withdrawals WHERE status = 'pending'"),
    // 자재 편집샵 주문 — 아직 처리할 일이 남은 상태(접수 · 확인 · 입금 대기) 와 전체 (테이블은 0039·0040 마이그레이션 · 지연 생성)
    safeCount("SELECT COUNT(*) AS n FROM shop_orders WHERE status IN ('requested', 'confirmed', 'awaiting_payment')"),
    safeCount('SELECT COUNT(*) AS n FROM shop_orders'),
  ]);
  let splatState = 'unknown';
  let splatConfigured = false;
  try {
    const row = await db.prepare('SELECT state FROM splat_server WHERE id = 1').first<{ state: string }>();
    if (row?.state) splatState = row.state;
    splatConfigured = !!(env.SPLAT_API_URL && env.SPLAT_API_TOKEN);
  } catch {
    /* splat_server 가 아직 없으면 unknown */
  }

  return json({
    ok: true,
    stats: {
      users,
      jobs,
      jobsOpen,
      seekers,
      applications,
      rooms,
      reportsPending,
      reportsTotal,
      themeSkin,
      bannedUsers,
      blocks,
      splatState,
      splatConfigured,
      splatActive,
      usageToday,
      usageTotal,
      inquiriesPending,
      inquiriesTotal,
      visitsTodayVisitors,
      visitsTodaySessions,
      visitsTodayPageviews,
      withdrawPending,
      shopOrdersPending,
      shopOrdersTotal,
      adminPhone: maskPhone(admin.phone),
      serverTime: now,
    },
  });
};
