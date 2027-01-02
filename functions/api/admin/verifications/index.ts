import { ensurePlatformSchema, maskPhone, requireAdmin } from '../../../_lib/admin';
import { VERIFY_KIND_OPTIONS, verifyKindLabel } from '../../../_lib/verificationKinds';
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

interface VerificationAdminRow {
  id: string;
  user_id: string;
  kind: string;
  doc_data_url: string;
  note: string;
  status: string;
  admin_note: string;
  created_at: number;
  reviewed_at: number | null;
  user_name: string | null;
  user_phone: string | null;
  user_dong: string | null;
  user_role: string | null;
  user_verified_biz: number | null;
  user_verified_phone: number | null;
}

const STATUSES = ['대기', '승인', '반려'];

/** GET /api/admin/verifications — 사업자/자격 인증 서류 심사 목록 (관리자 전용, 대기 먼저) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const url = new URL(request.url);
  const status = url.searchParams.get('status') ?? '';
  // 종류 필터 (2027-01-02 · 4차) — biz · license · safety (빈 값이면 전체)
  const kindFilter = (url.searchParams.get('kind') ?? '').trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '50') || 50, 1), 200);

  const conds: string[] = [];
  const binds: unknown[] = [];
  if (status && STATUSES.includes(status)) {
    conds.push('v.status = ?');
    binds.push(status);
  }
  if (kindFilter && kindFilter !== 'all') {
    conds.push('v.kind = ?');
    binds.push(kindFilter);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const stmt = env.DB.prepare(
    `SELECT v.id, v.user_id, v.kind, v.doc_data_url, v.note, v.status, v.admin_note, v.created_at, v.reviewed_at,
            u.name AS user_name, u.phone AS user_phone, u.dong AS user_dong, u.role AS user_role,
            u.verified_biz AS user_verified_biz, u.verified_phone AS user_verified_phone
       FROM verification_requests v LEFT JOIN users u ON u.id = v.user_id
       ${where}
      ORDER BY CASE WHEN v.status = '대기' THEN 0 ELSE 1 END, v.created_at DESC
      LIMIT ?`,
  );
  const { results } = await (conds.length ? stmt.bind(...binds, limit) : stmt.bind(limit)).all<VerificationAdminRow>();

  const requests = (results ?? []).map((v) => ({
    id: v.id,
    userId: v.user_id,
    kind: v.kind,
    kindLabel: verifyKindLabel(v.kind),
    docDataUrl: v.doc_data_url,
    note: v.note,
    status: v.status,
    adminNote: v.admin_note,
    createdAt: v.created_at,
    reviewedAt: v.reviewed_at,
    userName: v.user_name ?? '(탈퇴 회원)',
    userPhoneMasked: v.user_phone ? maskPhone(v.user_phone) : '',
    userDong: v.user_dong ?? '',
    userRole: v.user_role ?? '',
    userVerifiedBiz: !!v.user_verified_biz,
    userVerifiedPhone: !!v.user_verified_phone,
  }));

  const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM verification_requests WHERE status = '대기'").first<{ n: number }>();
  return json({ ok: true, requests, pending: Number(pending?.n ?? 0), count: requests.length, kinds: VERIFY_KIND_OPTIONS, kind: kindFilter || '' });
};
