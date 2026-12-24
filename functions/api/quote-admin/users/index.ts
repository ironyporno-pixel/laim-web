/**
 * /api/quote-admin/users — 대표(owner) 전용 운영자 관리
 *  - GET : 계정 목록 { ok:true, users:[{ id, role, active, createdAt }] } (대표 먼저, 운영자는 발급 순)
 *  - POST: { id, pw? } 운영자 계정 발급 → 201 { ok:true, id, role:'operator', tempPassword? }
 *          · pw 가 없으면 서버가 추측 불가능한 임시 비밀번호를 만들어 이 응답에서 한 번만 돌려준다.
 *          · id 중복(대소문자 무시) 409 id_exists · id 형식(영문·숫자 3~20자) 400
 *  - 운영자(operator) 가 부르면 403.
 */

import { badRequest, conflict, json, readJson } from '../../../_lib/http';
import {
  genTempPassword,
  hashAdminPassword,
  isValidAdminId,
  isValidAdminPw,
  normalizeAdminId,
  QUOTE_ADMIN_PW_MAX,
  QUOTE_ADMIN_PW_MIN,
  requireQuoteAdmin,
  toQuoteAdminUserDTO,
} from '../../../_lib/quote-admin';
import type { QuoteAdminRow } from '../../../_lib/quote-admin';
import type { PagesContext } from '../../../_lib/types';

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireQuoteAdmin(request, env.DB, { owner: true });
  const res = await env.DB
    .prepare(
      `SELECT user_id, role, active, created_at FROM quote_admin
       ORDER BY CASE role WHEN 'owner' THEN 0 ELSE 1 END, created_at ASC`,
    )
    .all<Pick<QuoteAdminRow, 'user_id' | 'role' | 'active' | 'created_at'>>();
  const users = (res.results || []).map(toQuoteAdminUserDTO);
  return json({ ok: true, users });
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { admin } = await requireQuoteAdmin(request, env.DB, { owner: true });
  const body = await readJson(request);
  const db = env.DB;

  const id = normalizeAdminId(body.id);
  if (!isValidAdminId(id)) {
    throw badRequest('운영자 아이디는 영문·숫자 3~20자로 정해 주세요.', { id: 'format' });
  }
  if (id === admin.user_id) {
    throw conflict('대표 아이디와 같은 이름은 운영자 아이디로 쓸 수 없어요.', 'id_exists');
  }
  const existing = await db.prepare('SELECT user_id FROM quote_admin WHERE user_id = ?').bind(id).first<{ user_id: string }>();
  if (existing) {
    throw conflict('이미 있는 아이디예요. 다른 아이디를 써 주세요.', 'id_exists');
  }

  let pw = typeof body.pw === 'string' ? body.pw : '';
  let tempPassword = '';
  if (pw) {
    if (!isValidAdminPw(pw)) {
      throw badRequest(`운영자 비밀번호는 ${QUOTE_ADMIN_PW_MIN}자 이상 ${QUOTE_ADMIN_PW_MAX}자 이하로 정해 주세요.`, { pw: 'format' });
    }
  } else {
    tempPassword = genTempPassword();
    pw = tempPassword;
  }

  const { salt, hash } = await hashAdminPassword(pw);
  const now = Date.now();
  try {
    await db
      .prepare(
        `INSERT INTO quote_admin (user_id, pw_salt, pw_hash, role, active, created_at, updated_at)
         VALUES (?, ?, ?, 'operator', 1, ?, ?)`,
      )
      .bind(id, salt, hash, now, now)
      .run();
  } catch (e) {
    throw conflict('이미 있는 아이디예요. 다른 아이디를 써 주세요.', 'id_exists');
  }

  const out: Record<string, unknown> = { ok: true, id, role: 'operator' };
  if (tempPassword) out.tempPassword = tempPassword;
  return json(out, 201);
};
