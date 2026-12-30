import { requireUser } from '../../_lib/auth';
import { ensureInquiriesSchema, toInquiryDto, type InquiryRow } from '../../_lib/inquiries';
import { json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

/**
 * GET /api/inquiries/mine — 내가 남긴 1:1 문의 목록 + 관리자 답변 (최신 순 · 최대 50건)
 *  응답: { ok, inquiries: [...], count, openCount }
 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensureInquiriesSchema(env.DB);

  const { results } = await env.DB.prepare(
    `SELECT id, user_id, category, title, body, contact_note, status, admin_reply, replied_at, created_at, updated_at
       FROM inquiries
      WHERE user_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 50`,
  )
    .bind(user.id)
    .all<InquiryRow>();

  const inquiries = (results ?? []).map(toInquiryDto);

  return json({
    ok: true,
    inquiries,
    count: inquiries.length,
    // 내 문의 중 아직 답변을 기다리는 건수 (앱의 '내 문의 내역' 배지용)
    openCount: inquiries.filter((i) => i.status === 'open').length,
  });
};
