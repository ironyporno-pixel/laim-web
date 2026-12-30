import { requireUser } from '../../_lib/auth';
import {
  INQUIRY_BODY_MAX,
  INQUIRY_BODY_MIN,
  INQUIRY_CATEGORIES,
  INQUIRY_CONTACT_MAX,
  INQUIRY_TITLE_MAX,
  INQUIRY_TITLE_MIN,
  cleanInquiryText,
  ensureInquiriesSchema,
  newInquiryId,
  toInquiryDto,
} from '../../_lib/inquiries';
import { badRequest, json, readJson } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

/**
 * POST /api/inquiries — 1:1 문의 등록 (로그인한 사용자 본인)
 *  body: { category: 계정/로그인|공고/지원|오류/버그|제안/기타, title, body, contactNote? }
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const raw = await readJson(request);

  const category = cleanInquiryText(raw.category);
  if (!(INQUIRY_CATEGORIES as readonly string[]).includes(category)) {
    throw badRequest(`문의 유형은 ${INQUIRY_CATEGORIES.join(' · ')} 중 하나여야 해요.`, { category: 'required' });
  }

  const title = cleanInquiryText(raw.title);
  if (!title) throw badRequest('제목을 입력해 주세요.', { title: 'required' });
  if (title.length < INQUIRY_TITLE_MIN) throw badRequest(`제목은 ${INQUIRY_TITLE_MIN}자 이상 입력해 주세요.`, { title: 'too_short' });
  if (title.length > INQUIRY_TITLE_MAX) throw badRequest(`제목은 ${INQUIRY_TITLE_MAX}자 이하로 입력해 주세요.`, { title: 'too_long' });

  const text = cleanInquiryText(raw.body);
  if (!text) throw badRequest('문의 내용을 입력해 주세요.', { body: 'required' });
  if (text.length < INQUIRY_BODY_MIN) throw badRequest(`문의 내용은 ${INQUIRY_BODY_MIN}자 이상 입력해 주세요.`, { body: 'too_short' });
  if (text.length > INQUIRY_BODY_MAX) throw badRequest(`문의 내용은 ${INQUIRY_BODY_MAX}자 이하로 입력해 주세요.`, { body: 'too_long' });

  const contactNote = cleanInquiryText(raw.contactNote);
  if (contactNote.length > INQUIRY_CONTACT_MAX) {
    throw badRequest(`연락처 메모는 ${INQUIRY_CONTACT_MAX}자 이하로 입력해 주세요.`, { contactNote: 'too_long' });
  }

  await ensureInquiriesSchema(env.DB);
  const now = Date.now();
  const id = newInquiryId();

  await env.DB.prepare(
    `INSERT INTO inquiries (id, user_id, category, title, body, contact_note, status, admin_reply, replied_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', '', NULL, ?, ?)`,
  )
    .bind(id, user.id, category, title, text, contactNote, now, now)
    .run();

  return json(
    {
      ok: true,
      inquiry: toInquiryDto({
        id,
        user_id: user.id,
        category,
        title,
        body: text,
        contact_note: contactNote,
        status: 'open',
        admin_reply: '',
        replied_at: null,
        created_at: now,
        updated_at: now,
      }),
    },
    201,
  );
};
