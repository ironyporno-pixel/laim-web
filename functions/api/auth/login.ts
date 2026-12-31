import { createSession, hashPin, isUserBanned, bannedApiError, verifyPin } from '../../_lib/auth';
import { ApiError, json, normPhone, readJson, vStr } from '../../_lib/http';
import {
  adminLoginIpHash,
  clearAdminLoginFailures,
  isAdminLoginLimited,
  isAdminUser,
  recordAdminLoginFailure,
} from '../../_lib/admin';
import { toProfile } from '../../_lib/repo';
import type { PagesContext, UserRow } from '../../_lib/types';

const DUMMY_SALT = '00000000000000000000000000000000';

/** POST /api/auth/login — 휴대폰 번호 + PIN */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const body = await readJson(request);
  const phone = normPhone(vStr(body.phone, '휴대폰 번호', { min: 10, max: 16 }));
  const pin = vStr(body.pin, '비밀번호', { min: 4, max: 6, trim: false });

  const user = await env.DB.prepare('SELECT * FROM users WHERE phone = ?').bind(phone).first<UserRow>();
  if (!user) {
    // 가입 여부를 응답 시간으로 알 수 없도록 같은 연산을 한 번 해 둔다
    await hashPin(pin, DUMMY_SALT).catch(() => '');
    throw new ApiError(401, 'login_failed', '휴대폰 번호 또는 비밀번호가 맞지 않아요.');
  }
  const adminUser = isAdminUser(user, env);
  const ipHash = adminUser ? await adminLoginIpHash(request) : '';
  if (adminUser && (await isAdminLoginLimited(env.DB, ipHash))) {
    throw new ApiError(429, 'too_many_attempts', '로그인 실패가 너무 많아요. 10분 뒤 다시 시도해 주세요.');
  }

  const ok = await verifyPin(pin, user.pin_salt, user.pin_hash);
  if (!ok) {
    if (adminUser) await recordAdminLoginFailure(env.DB, ipHash);
    throw new ApiError(401, 'login_failed', '휴대폰 번호 또는 비밀번호가 맞지 않아요.');
  }
  if (isUserBanned(user)) throw bannedApiError(user);
  if (adminUser) await clearAdminLoginFailures(env.DB, ipHash);

  const now = Date.now();
  await env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(now, user.id).run();
  const token = await createSession(env.DB, user.id, now);
  return json({ ok: true, token, profile: toProfile(user, isAdminUser(user, env)) });
};
