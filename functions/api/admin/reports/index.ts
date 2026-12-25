import { ensurePlatformSchema, requireAdmin } from '../../../_lib/admin';
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

interface AdminReportRow {
  id: string;
  reporter_id: string;
  reporter_name: string | null;
  reporter_phone: string | null;
  target_type: string;
  target_id: string;
  reason: string;
  detail: string;
  status: string;
  created_at: number;
  evidence_url?: string | null;
}

/** GET /api/admin/reports — 신고 / 분쟁함 (관리자 전용) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const url = new URL(request.url);
  const status = url.searchParams.get('status') ?? '';

  const where = status && ['접수', '검토중', '처리완료', '기각'].includes(status) ? 'WHERE r.status = ?' : '';
  const stmt = env.DB.prepare(
    `SELECT r.id, r.reporter_id, u.name AS reporter_name, u.phone AS reporter_phone,
            r.target_type, r.target_id, r.reason, r.detail, r.status, r.created_at, r.evidence_url
     FROM reports r LEFT JOIN users u ON u.id = r.reporter_id
     ${where}
     ORDER BY r.created_at DESC LIMIT 200`,
  );
  const { results } = await (where ? stmt.bind(status) : stmt).all<AdminReportRow>();

  const reports = (results ?? []).map((r) => ({
    id: r.id,
    reporterId: r.reporter_id,
    reporterName: r.reporter_name ?? '(탈퇴 회원)',
    targetType: r.target_type,
    targetId: r.target_id,
    reason: r.reason,
    detail: r.detail,
    status: r.status,
    hasEvidence: !!r.evidence_url,
    evidenceUrl: r.evidence_url ?? '',
    createdAt: r.created_at,
  }));

  return json({ ok: true, reports, count: reports.length });
};
