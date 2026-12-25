import { createSession, getUserById, hashPin, isUserBanned, bannedApiError, randomHex, safeEqual, sha256Hex } from '../../../_lib/auth';
import { ApiError, json, normPhone, readJson, vStr } from '../../../_lib/http';
import {
  adminLoginIpHash,
  clearAdminLoginFailures,
  isAdminLoginLimited,
  isAdminUser,
  recordAdminLoginFailure,
} from '../../../_lib/admin';
import { ACCOUNT_TYPES, ROLES } from '../../../_lib/domain';
import { toProfile } from '../../../_lib/repo';
import type { PagesContext, UserRow } from '../../../_lib/types';

/**
 * POST /api/auth/otp/verify — 인증번호 확인.
 * 가입된 번호면 그대로 로그인, 새 번호면 이름(활동명)을 물은 뒤(name 없이 부르면 { needsName: true }) 가입시킨다.
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const body = await readJson(request);
  const phone = normPhone(vStr(body.phone, '휴대폰 번호', { min: 10, max: 16 }));
  const code = vStr(body.code, '인증번호', { min: 6, max: 6 });
  if (!/^\d{6}$/.test(code)) throw new ApiError(400, 'bad_request', '인증번호 6자리를 입력해 주세요.');

  const now = Date.now();
  const otp = await env.DB.prepare('SELECT * FROM phone_otps WHERE phone = ?')
    .bind(phone)
    .first<{ phone: string; code_hash: string; expires_at: number; attempts: number }>();
  if (!otp || otp.expires_at < now) {
    throw new ApiError(400, 'otp_expired', '인증번호가 만료됐어요. 다시 받아 주세요.');
  }
  if (otp.attempts >= 5) {
    throw new ApiError(429, 'otp_locked', '인증번호를 여러 번 틀렸어요. 다시 받아 주세요.');
  }

  // 관리자 번호로그인은 IP 해시당 10분에 5번까지만 틀릴 수 있다
  const candidate = await env.DB.prepare('SELECT * FROM users WHERE phone = ?').bind(phone).first<UserRow>();
  const isAdminPhone = !!candidate && isAdminUser(candidate, env);
  const ipHash = isAdminPhone ? await adminLoginIpHash(request) : '';
  if (isAdminPhone && (await isAdminLoginLimited(env.DB, ipHash))) {
    throw new ApiError(429, 'too_many_attempts', '로그인 실패가 너무 많아요. 10분 뒤 다시 시도해 주세요.');
  }

  const actual = await sha256Hex(`${phone}:${code}`);
  if (!safeEqual(actual, otp.code_hash)) {
    await env.DB.prepare('UPDATE phone_otps SET attempts = attempts + 1 WHERE phone = ?').bind(phone).run();
    if (isAdminPhone) await recordAdminLoginFailure(env.DB, ipHash);
    throw new ApiError(401, 'otp_mismatch', '인증번호가 맞지 않아요.');
  }

  let user = candidate;
  if (user) {
    if (isUserBanned(user)) throw bannedApiError(user);
    if (isAdminPhone) await clearAdminLoginFailures(env.DB, ipHash);
    await env.DB.prepare('DELETE FROM phone_otps WHERE phone = ?').bind(phone).run();
    const token = await createSession(env.DB, user.id, now);
    return json({ ok: true, token, profile: toProfile(user, isAdminUser(user, env)), isNew: false });
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return json({ ok: true, needsName: true });
  if (name.length > 20) throw new ApiError(400, 'bad_request', '이름은 20자까지 입력할 수 있어요.');

  // 회원 유형 — 작업자면 세부 역할(반장/팀·기공·준기공·조공·인부)을, 아니면 유형 이름을 역할로 둔다
  const accountType = typeof body.accountType === 'string' && (ACCOUNT_TYPES as readonly string[]).includes(body.accountType)
    ? body.accountType
    : '작업자';
  const role =
    accountType === '작업자'
      ? (typeof body.role === 'string' && (ROLES as readonly string[]).includes(body.role) ? body.role : '기공')
      : accountType;

  const id = `u_${crypto.randomUUID()}`;
  const salt = randomHex(16);
  // 비밀번호 없는 계정 — 아무도 모르는 임의 문자열을 PIN 자리에 넣어 PIN 로그인이 불가능하게 둔다.
  const hash = await hashPin(randomHex(24), salt);
  await env.DB.prepare(
    `INSERT INTO users (id, phone, pin_hash, pin_salt, name, initial, dong, processes, role, account_type, career_years, temp, created_at)
     VALUES (?, ?, ?, ?, ?, ?, '잠실동', '["목공"]', ?, ?, 0, 36.5, ?)`,
  )
    .bind(id, phone, hash, salt, name, name.charAt(0), role, accountType, now)
    .run();
  await env.DB.prepare('DELETE FROM phone_otps WHERE phone = ?').bind(phone).run();

  const token = await createSession(env.DB, id, now);
  user = (await getUserById(env.DB, id)) as UserRow;
  return json({ ok: true, token, profile: toProfile(user, isAdminUser(user, env)), isNew: true }, 201);
};
