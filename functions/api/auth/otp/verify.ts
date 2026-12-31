import { createSession, getUserById, hashPin, isUserBanned, bannedApiError, randomHex, safeEqual, sha256Hex } from '../../../_lib/auth';
import { ApiError, json, normPhone, readJson, vStr } from '../../../_lib/http';
import { adoptEmailIfEmpty, consumeSignupTicket, linkIdentity, peekSignupTicket } from '../../../_lib/oauth';
import {
  createWithdrawTicket,
  findPendingWithdrawalByPhone,
  purgePendingByPhone,
  purgeWithdrawal,
} from '../../../_lib/withdraw';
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
 *
 * socialTicket(소셜 로그인 뒤 휴대폰 번호 확인 대기 티켓)이 함께 오면, 인증을 마친 뒤 그 회원에게
 * 소셜 계정을 연결한다 — 기존 번호면 그 계정에 연결해 로그인, 새 번호면 소셜 프로필(이름·이메일·사진)을
 * 채워 새 회원으로 가입시킨다. 티켓은 성공했을 때만 1회 소비된다.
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

  // 소셜 로그인 뒤 휴대폰 번호 확인 대기 티켓 — 있으면 형식·만료만 먼저 보고, 소비는 가입/연결이 끝난 뒤에 한다
  const socialTicket = typeof body.socialTicket === 'string' ? body.socialTicket.trim() : '';
  let social = null;
  if (socialTicket) {
    social = await peekSignupTicket(env.DB, socialTicket, now);
    if (!social) {
      throw new ApiError(400, 'social_expired', '소셜 가입 확인이 만료됐어요. 소셜 로그인을 다시 시도해 주세요.');
    }
  }

  let user = candidate;
  if (user) {
    if (isUserBanned(user)) throw bannedApiError(user);
    if (isAdminPhone) await clearAdminLoginFailures(env.DB, ipHash);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM phone_otps WHERE phone = ?').bind(phone),
      env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(now, user.id),
    ]);
    user = { ...user, last_login_at: now };
    if (social) {
      // 이미 있는 번호로 소셜 로그인 → 그 회원 계정에 소셜 계정을 연결한다
      const consumed = await consumeSignupTicket(env.DB, socialTicket);
      if (consumed) {
        await linkIdentity(
          env.DB,
          {
            provider: consumed.provider as Parameters<typeof linkIdentity>[1]['provider'],
            subject: consumed.subject,
            email: consumed.email,
            emailVerified: !!consumed.email_verified,
            name: consumed.name,
            picture: consumed.picture,
          },
          user.id,
          now,
        );
        await adoptEmailIfEmpty(env.DB, user.id, consumed.email, !!consumed.email_verified);
      }
    }
    const token = await createSession(env.DB, user.id, now);
    return json({ ok: true, token, profile: toProfile(user, isAdminUser(user, env)), isNew: false });
  }

  // 탈퇴 유예 중인 번호 — 인증은 됐으니 '복구 / 새 계정으로 가입'을 고를 수 있는 10분짜리 티켓을 돌려준다 (세션 없음)
  //  · 소셜 가입 티켓이 함께 온 경우(소셜로 처음 시작)는 복구 안내 없이 새 가입으로 이어진다.
  if (!social) {
    const pendingWd = await findPendingWithdrawalByPhone(env.DB, phone);
    if (pendingWd) {
      if (pendingWd.purge_at <= now) {
        // 유예가 이미 끝났으면 지금 파기하고 평소처럼 새 가입으로
        await purgeWithdrawal(env.DB, pendingWd, { now }).catch(() => undefined);
      } else {
        const { ticket, expiresAt } = await createWithdrawTicket(env.DB, pendingWd.id, phone, now);
        await env.DB.prepare('DELETE FROM phone_otps WHERE phone = ?').bind(phone).run();
        return json({
          ok: true,
          withdrawPending: true,
          ticket,
          ticketExpiresAt: expiresAt,
          requestedAt: pendingWd.requested_at,
          purgeAt: pendingWd.purge_at,
          nameMasked: pendingWd.name_masked,
        });
      }
    }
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
  // 같은 번호로 남아 있는 유예 중 탈퇴 건이 있으면 — 새 계정을 만들었으니 바로 파기한다(번호 재사용)
  await purgePendingByPhone(env.DB, phone, '같은 번호로 새 계정 가입', now);
  // 비밀번호 없는 계정 — 아무도 모르는 임의 문자열을 PIN 자리에 넣어 PIN 로그인이 불가능하게 둔다.
  const hash = await hashPin(randomHex(24), salt);
  await env.DB.prepare(
    `INSERT INTO users (id, phone, pin_hash, pin_salt, name, initial, dong, processes, role, account_type, career_years, temp, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, '잠실동', '["목공"]', ?, ?, 0, 36.5, ?, ?)`,
  )
    .bind(id, phone, hash, salt, name, name.charAt(0), role, accountType, now, now)
    .run();
  await env.DB.prepare('DELETE FROM phone_otps WHERE phone = ?').bind(phone).run();

  if (social) {
    // 새 번호로 소셜 가입 → 소셜 계정을 연결하고, 검증된 이메일·프로필 사진을 채워 둔다
    const consumed = await consumeSignupTicket(env.DB, socialTicket);
    if (consumed) {
      await linkIdentity(
        env.DB,
        {
          provider: consumed.provider as Parameters<typeof linkIdentity>[1]['provider'],
          subject: consumed.subject,
          email: consumed.email,
          emailVerified: !!consumed.email_verified,
          name: consumed.name,
          picture: consumed.picture,
        },
        id,
        now,
      );
      if (consumed.email && consumed.email_verified) {
        await env.DB.prepare('UPDATE users SET email = ?, email_verified = 1 WHERE id = ?')
          .bind(consumed.email, id)
          .run();
      }
      if (consumed.picture) {
        await env.DB.prepare('UPDATE users SET photo_uri = COALESCE(photo_uri, ?) WHERE id = ?')
          .bind(consumed.picture, id)
          .run();
      }
    }
  }

  const token = await createSession(env.DB, id, now);
  user = (await getUserById(env.DB, id)) as UserRow;
  return json({ ok: true, token, profile: toProfile(user, isAdminUser(user, env)), isNew: true }, 201);
};
