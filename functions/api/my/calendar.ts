/**
 * /api/my/calendar — 내 달력 (현장 노트 2단계 · 2026-12-29)
 *
 *  GET /api/my/calendar?month=YYYY-MM (로그인 필요)
 *      → { ok, month, total, days: { 'YYYY-MM-DD': [ { ...일정, site_id, site_name, role } ] }, schedules: [ ... ] }
 *      · 내가 속한 모든 현장(site_members)의 일정을 날짜별로 묶어 돌려준다 — 마이 탭 「내 달력」
 *      · month 를 빼면 이번 달(KST)
 *      · 각 일정에 site_id · site_name(현장 이름) · role(이 현장에서 나는 역할) 이 붙는다
 *      · 현장 사람이면 역할과 상관없이 보인다(관리자 · 작업자 · 발주자)
 */
import { requireUser } from '../../_lib/auth';
import { json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';
import { ensureSitesSchema, kstMonthKey, monthLastYmd, validateMonthKey } from '../../_lib/sites';
import { scheduleView, type MyCalendarScheduleView, type SiteScheduleRow } from '../../_lib/site-schedules';

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);

  const url = new URL(request.url);
  const raw = url.searchParams.get('month');
  const month = raw && raw.trim() !== '' ? validateMonthKey(raw, '월') : kstMonthKey();
  const from = `${month}-01`;
  const to = monthLastYmd(month);

  const res = await db
    .prepare(
      `SELECT sc.*, s.title AS site_name, m.role AS my_role
       FROM site_schedules sc
       JOIN site_members m ON m.site_id = sc.site_id AND m.user_id = ?
       JOIN sites s ON s.id = sc.site_id
       WHERE (sc.work_date >= ? AND sc.work_date <= ?)
          OR (sc.end_date <> '' AND sc.end_date >= ? AND sc.end_date <= ?)
       ORDER BY sc.work_date ASC, sc.created_at ASC`,
    )
    .bind(user.id, from, to, from, to)
    .all<SiteScheduleRow & { site_name: string; my_role: string }>();

  const schedules: MyCalendarScheduleView[] = (res.results ?? []).map((row) => ({
    ...scheduleView(row),
    site_name: row.site_name || '',
    role: row.my_role === 'owner' || row.my_role === 'client' ? row.my_role : 'worker',
  }));

  const days: Record<string, MyCalendarScheduleView[]> = {};
  for (const s of schedules) {
    if (!days[s.work_date]) days[s.work_date] = [];
    days[s.work_date].push(s);
  }

  return json({ ok: true, month, total: schedules.length, days, schedules });
};
