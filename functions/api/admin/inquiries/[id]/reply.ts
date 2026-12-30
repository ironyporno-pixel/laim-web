import { logAdminAction, requireAdmin } from '../../../../_lib/admin';
import {
  INQUIRY_REPLY_MAX,
  INQUIRY_REPLY_MIN,
  cleanInquiryText,
  ensureInquiriesSchema,
  toAdminInquiryDto,
  type InquiryAdminRow,
  type InquiryRow,
} from '../../../../_lib/inquiries';
import { badRequest, json, notFound, readJson } from '../../../../_lib/http';
import { sendPushToUser } from '../../../../_lib/push';
import { noticeStmt } from '../../../../_lib/repo';
import type { PagesContext } from '../../../../_lib/types';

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
 * POST /api/admin/inquiries/:id/reply — 관리자 답변 저장 (관리자 전용)
 *  body: { reply }  ('reply' 대신 'adminReply' 또는 'body' 도 받아 준다)
 *  · 답변을 저장하면 상태가 answered 로 바뀌고 replied_at 이 기록된다.
 *  · 문의 작성자에게 앱 알림(notices) + 푸시를 보낸다 — 알림 실패가 답변 저장을 막지 않는다.
 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureInquiriesSchema(env.DB);
  const db = env.DB;

  const row = await db.prepare('SELECT * FROM inquiries WHERE id = ?').bind(params.id).first<InquiryRow>();
  if (!row) throw notFound('문의를 찾을 수 없어요.');

  const body = await readJson(request);
  const reply = cleanInquiryText(body.reply ?? body.adminReply ?? body.body);
  if (!reply) throw badRequest('답변 내용을 입력해 주세요.', { reply: 'required' });
  if (reply.length < INQUIRY_REPLY_MIN) {
    throw badRequest(`답변은 ${INQUIRY_REPLY_MIN}자 이상 입력해 주세요.`, { reply: 'too_short' });
  }
  if (reply.length > INQUIRY_REPLY_MAX) {
    throw badRequest(`답변은 ${INQUIRY_REPLY_MAX}자 이하로 입력해 주세요.`, { reply: 'too_long' });
  }

  const now = Date.now();
  await db
    .prepare("UPDATE inquiries SET admin_reply = ?, status = 'answered', replied_at = ?, updated_at = ? WHERE id = ?")
    .bind(reply, now, now, row.id)
    .run();

  // 작성자에게 알림 — 앱 알림함 + 푸시 (실패해도 답변 저장은 유지)
  const shortTitle = row.title.length > 40 ? `${row.title.slice(0, 40)}…` : row.title;
  const noticeTitle = '1:1 문의에 답변이 도착했어요';
  const noticeBody = `‘${shortTitle}’ 문의에 답변이 등록됐어요. 앱 마이 → 1:1 문의하기에서 확인해 주세요.`;
  try {
    await noticeStmt(db, row.user_id, 'system', noticeTitle, noticeBody, now, '/inquiry').run();
  } catch {
    // 회원이 탈퇴했거나 알림 기록 실패 — 답변 저장은 유지
  }
  await sendPushToUser(env, row.user_id, {
    title: noticeTitle,
    body: noticeBody,
    data: { type: 'inquiry', inquiryId: row.id },
  });

  await logAdminAction(db, admin, {
    action: 'inquiry.reply',
    targetType: 'inquiry',
    targetId: row.id,
    detail: reply.slice(0, 200),
  });

  const updated = await loadAdminInquiry(db, row.id);
  return json({
    ok: true,
    id: row.id,
    status: 'answered',
    inquiry: updated
      ? toAdminInquiryDto(updated)
      : toAdminInquiryDto({ ...row, admin_reply: reply, status: 'answered', replied_at: now, updated_at: now }),
  });
};
