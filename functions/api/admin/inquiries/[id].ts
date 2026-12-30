import { logAdminAction, requireAdmin } from '../../../_lib/admin';
import {
  ensureInquiriesSchema,
  isInquiryStatus,
  toAdminInquiryDto,
  type InquiryAdminRow,
  type InquiryRow,
  type InquiryStatus,
} from '../../../_lib/inquiries';
import { badRequest, json, notFound, readJson } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

async function loadAdminInquiry(db: PagesContext['env']['DB'], id: string): Promise<InquiryAdminRow | null> {
  return db
    .prepare(
      `SELECT i.id, i.user_id, i.category, i.title, i.body, i.contact_note, i.status, i.admin_reply,
              i.replied_at, i.created_at, i.updated_at, u.name AS user_name, u.phone AS user_phone
         FROM inquiries i LEFT JOIN users u ON u.id = i.user_id
        WHERE i.id = ?`,
    )
    .bind(id)
    .first<InquiryAdminRow>();
}

/**
 * PATCH /api/admin/inquiries/:id — 문의 상태 변경 (관리자 전용)
 *  body: { status: 'open' | 'answered' | 'closed' }
 *   · closed : 문의를 종료 처리 (답변 내용은 그대로 보관)
 *   · open   : 다시 답변 대기로 되돌린다 (이미 단 답변은 지우지 않는다)
 *   · answered : 답변이 이미 있어야 바꿀 수 있다
 */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureInquiriesSchema(env.DB);

  const row = await env.DB.prepare('SELECT * FROM inquiries WHERE id = ?').bind(params.id).first<InquiryRow>();
  if (!row) throw notFound('문의를 찾을 수 없어요.');

  const body = await readJson(request);
  const next = body.status;
  if (!isInquiryStatus(next)) {
    throw badRequest("상태는 'open' · 'answered' · 'closed' 중 하나여야 해요.", { status: 'invalid' });
  }
  if (next === 'answered' && !row.admin_reply) {
    throw badRequest('답변 내용을 먼저 저장해 주세요.', { status: 'reply_required' });
  }
  const nextStatus: InquiryStatus = next;

  if (nextStatus !== row.status) {
    const now = Date.now();
    await env.DB.prepare('UPDATE inquiries SET status = ?, updated_at = ? WHERE id = ?')
      .bind(nextStatus, now, row.id)
      .run();
    await logAdminAction(env.DB, admin, {
      action: 'inquiry.status',
      targetType: 'inquiry',
      targetId: row.id,
      detail: `${row.status} → ${nextStatus}`,
    });
  }

  const updated = await loadAdminInquiry(env.DB, row.id);
  return json({ ok: true, id: row.id, status: nextStatus, inquiry: updated ? toAdminInquiryDto(updated) : null });
};
