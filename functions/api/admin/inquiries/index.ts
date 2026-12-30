import { requireAdmin } from '../../../_lib/admin';
import {
  countInquiries,
  ensureInquiriesSchema,
  isInquiryStatus,
  toAdminInquiryDto,
  type InquiryAdminRow,
  type InquiryStatus,
} from '../../../_lib/inquiries';
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

/**
 * GET /api/admin/inquiries?status=open|answered|closed — 1:1 문의함 (관리자 전용)
 *  · status 가 없으면 전체
 *  · 응답: { ok, inquiries: [...], count, counts: { open, answered, closed, total } }
 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensureInquiriesSchema(env.DB);

  const url = new URL(request.url);
  const rawStatus = url.searchParams.get('status') ?? '';
  const status: InquiryStatus | '' = isInquiryStatus(rawStatus) ? rawStatus : '';

  const where = status ? 'WHERE i.status = ?' : '';
  const stmt = env.DB.prepare(
    `SELECT i.id, i.user_id, i.category, i.title, i.body, i.contact_note, i.status, i.admin_reply,
            i.replied_at, i.created_at, i.updated_at, u.name AS user_name, u.phone AS user_phone
       FROM inquiries i LEFT JOIN users u ON u.id = i.user_id
       ${where}
      ORDER BY CASE WHEN i.status = 'open' THEN 0 ELSE 1 END, i.created_at DESC, i.id DESC
      LIMIT 200`,
  );
  const { results } = await (status ? stmt.bind(status) : stmt).all<InquiryAdminRow>();

  const inquiries = (results ?? []).map(toAdminInquiryDto);
  const counts = await countInquiries(env.DB);

  return json({ ok: true, inquiries, count: inquiries.length, counts, status });
};
