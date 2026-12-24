/**
 * POST /api/quote-admin/login
 *  - body: { id, pw }
 *  - 성공: { ok:true, token, id, role }  (token 은 이 응답에서만 원문이 내려가고 D1 에는 SHA-256 해시만 저장)
 *  - 틀린 자격 401 invalid_credentials / 사용 중지 403 account_disabled / 같은 IP 1시간 10회 초과 429 too_many_attempts
 *
 *  - 대표(owner) 부트스트랩: quote_admin 에 owner 가 하나도 없을 때만, 첫 로그인에 쓴 아이디·비밀번호로 owner 계정을 만든다.
 *    동시에 두 요청이 와도 조건부 INSERT 로 한 명만 생긴다. owner 가 생긴 뒤에는 이 길로 새 owner 가 생기지 않는다.
 */

import { ApiError, badRequest, json, readJson } from '../../_lib/http';
import {
  clientIpHash,
  createQuoteAdminSession,
  hashAdminPassword,
  isValidAdminId,
  isValidAdminPw,
  loginRateLimited,
  normalizeAdminId,
  QUOTE_ADMIN_PW_MIN,
  recordLoginFailure,
  verifyAdminPassword,
} from '../../_lib/quote-admin';
import type { PagesContext } from '../../_lib/types';
import type { QuoteAdminRow } from '../../_lib/quote-admin';

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const body = await readJson(request);
  const db = env.DB;

  const id = normalizeAdminId(body.id);
  const pw = typeof body.pw === 'string' ? body.pw : '';
  if (!id || !pw) throw badRequest('아이디와 비밀번호를 모두 입력해 주세요.');
  if (id.length > 64 || pw.length > 200) throw badRequest('아이디나 비밀번호가 너무 길어요. 다시 확인해 주세요.');

  const now = Date.now();
  const ipHash = await clientIpHash(request);
  if (await loginRateLimited(db, ipHash, now)) {
    throw new ApiError(429, 'too_many_attempts', '로그인 시도가 너무 많아요. 1시간 뒤에 다시 시도해 주세요.');
  }

  const invalid = async (): Promise<never> => {
    await recordLoginFailure(db, ipHash, now);
    throw new ApiError(401, 'invalid_credentials', '아이디나 비밀번호가 맞지 않아요. 한 번 더 확인해 주세요.');
  };

  const row = await db.prepare('SELECT * FROM quote_admin WHERE user_id = ?').bind(id).first<QuoteAdminRow>();

  if (row) {
    const match = await verifyAdminPassword(pw, row);
    if (!match) return invalid();
    if (Number(row.active) !== 1) {
      throw new ApiError(403, 'account_disabled', '사용이 중지된 계정이에요. 대표 운영자에게 문의해 주세요.');
    }
    const token = await createQuoteAdminSession(db, row.user_id, now);
    return json({ ok: true, token, id: row.user_id, role: row.role });
  }

  /* ── owner 부트스트랩: 대표 계정이 하나도 없을 때만 ── */
  const owner = await db
    .prepare("SELECT user_id FROM quote_admin WHERE role = 'owner' LIMIT 1")
    .first<{ user_id: string }>();
  if (!owner) {
    if (!isValidAdminId(id)) {
      throw badRequest('처음 시작하는 대표 계정이에요. 아이디는 영문·숫자 3~20자로 정해 주세요.', { id: 'format' });
    }
    if (!isValidAdminPw(pw)) {
      throw badRequest(`처음 시작하는 대표 비밀번호는 ${QUOTE_ADMIN_PW_MIN}자 이상으로 정해 주세요.`, { pw: 'format' });
    }
    const { salt, hash } = await hashAdminPassword(pw);
    const res = await db
      .prepare(
        `INSERT INTO quote_admin (user_id, pw_salt, pw_hash, role, active, created_at, updated_at)
         SELECT ?, ?, ?, 'owner', 1, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM quote_admin WHERE role = 'owner')`,
      )
      .bind(id, salt, hash, now, now)
      .run();
    if (Number(res.meta && res.meta.changes ? res.meta.changes : 0) === 1) {
      const token = await createQuoteAdminSession(db, id, now);
      return json({ ok: true, token, id, role: 'owner', bootstrapped: true });
    }
  }

  return invalid();
};
