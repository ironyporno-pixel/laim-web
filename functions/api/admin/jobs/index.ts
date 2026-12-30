import { requireAdmin } from '../../../_lib/admin';
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

interface AdminJobRow {
  id: string;
  owner_id: string;
  owner_name: string;
  urgent: number;
  process: string;
  role: string;
  title: string;
  site: string;
  dong: string;
  pay_type: string;
  pay_amount: number;
  status: string;
  applicants_count: number;
  created_at: number;
}

/** GET /api/admin/jobs — 공고 관리 목록 (관리자 전용) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') ?? '').trim();
  const status = url.searchParams.get('status') ?? '';
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '200') || 200, 1), 500);

  const where: string[] = [];
  const bind: unknown[] = [];
  if (q) {
    where.push('(j.title LIKE ? OR j.site LIKE ? OR j.dong LIKE ? OR u.name LIKE ?)');
    const like = `%${q}%`;
    bind.push(like, like, like, like);
  }
  if (status && ['모집중', '마감', '완료'].includes(status)) {
    where.push('j.status = ?');
    bind.push(status);
  }
  bind.push(limit);

  // 구직 제안용 숨김 공고(kind = 'proposal')는 운영 콘솔 공고 목록에서 뺀다
  where.push("j.kind = 'job'");
  const { results } = await env.DB.prepare(
    `SELECT j.id, j.owner_id, u.name AS owner_name, j.urgent, j.process, j.role, j.title, j.site, j.dong,
            j.pay_type, j.pay_amount, j.status,
            (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id AND a.status != '다음에') AS applicants_count,
            j.created_at
     FROM jobs j JOIN users u ON u.id = j.owner_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY j.created_at DESC LIMIT ?`,
  )
    .bind(...bind)
    .all<AdminJobRow>();

  const jobs = (results ?? []).map((j) => ({
    id: j.id,
    ownerId: j.owner_id,
    ownerName: j.owner_name,
    urgent: !!j.urgent,
    process: j.process,
    role: j.role,
    title: j.title,
    site: j.site,
    dong: j.dong,
    payType: j.pay_type,
    payAmount: j.pay_amount,
    status: j.status,
    applicants: Number(j.applicants_count ?? 0),
    createdAt: j.created_at,
  }));

  const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'job'").first<{ n: number }>();
  return json({ ok: true, jobs, total: Number(total?.n ?? jobs.length) });
};
