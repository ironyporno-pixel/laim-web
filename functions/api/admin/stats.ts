import { getThemeSkin, requireAdmin, maskPhone } from '../../_lib/admin';
import { json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

/** GET /api/admin/stats — 운영 현황판 지표 (관리자 전용) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  const db = env.DB;

  const count = async (sql: string): Promise<number> => {
    const row = await db.prepare(sql).first<{ n: number }>();
    return Number(row?.n ?? 0);
  };

  const [users, jobs, jobsOpen, seekers, applications, rooms, reportsPending, reportsTotal, themeSkin] = await Promise.all([
    count('SELECT COUNT(*) AS n FROM users'),
    count('SELECT COUNT(*) AS n FROM jobs'),
    count("SELECT COUNT(*) AS n FROM jobs WHERE status = '모집중'"),
    count('SELECT COUNT(*) AS n FROM seeker_posts'),
    count('SELECT COUNT(*) AS n FROM applications'),
    count('SELECT COUNT(*) AS n FROM rooms'),
    count("SELECT COUNT(*) AS n FROM reports WHERE status IN ('접수', '검토중')"),
    count('SELECT COUNT(*) AS n FROM reports'),
    getThemeSkin(db),
  ]);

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
      adminPhone: maskPhone(admin.phone),
      serverTime: Date.now(),
    },
  });
};
