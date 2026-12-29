import { bannedApiError, createSession, getUserById, isUserBanned } from '../../../_lib/auth';
import { isAdminUser } from '../../../_lib/admin';
import { ApiError, json, readJson } from '../../../_lib/http';
import { toProfile } from '../../../_lib/repo';
import { ensurePlatformSchema } from '../../../_lib/schema';
import {
  createSignupTicket,
  findIdentity,
  findUserByVerifiedEmail,
  isOAuthProvider,
  linkIdentity,
  verifyProviderCredential,
} from '../../../_lib/oauth';
import type { PagesContext } from '../../../_lib/types';

/**
 * POST /api/auth/oauth/:provider — 네이티브 소셜 로그인(Apple · 카카오 · 네이버 · 구글).
 *
 * 앱의 네이티브 SDK 가 받아 온 신원 증명을 본문에 담아 보낸다.
 *   · apple  { identityToken, fullName? }        — identityToken(JWT) 서명·aud·만료 검증
 *   · google { idToken }                          — idToken(JWT) 서명·aud·만료 검증
 *   · kakao  { accessToken }                      — /v2/user/me 조회
 *   · naver  { accessToken }                      — /v1/nid/me 조회
 *
 * 이미 연결된 소셜 계정이거나 검증된 이메일이 같은 기존 회원이면 그대로 로그인(세션 토큰 발급).
 * 처음 보는 소셜 계정이면 { needsPhone: true, ticket, name, email, ... } 를 돌려주고,
 * 앱이 휴대폰 번호 + 인증번호(OTP)를 확인한 뒤 POST /api/auth/otp/verify 에 socialTicket 을 함께 보내면
 * 그때 회원을 만들고 소셜 계정을 연결한다(라임은 현장 작업·채팅에 휴대폰 번호를 쓴다).
 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const provider = String(params.provider ?? '').toLowerCase();
  if (!isOAuthProvider(provider)) {
    throw new ApiError(404, 'unknown_provider', '알 수 없는 소셜 로그인 방식이에요.');
  }
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);
  const now = Date.now();

  // 공급자에 맞게 신원 증명을 검증한다 — 서명·만료·대상(aud)이 틀리면 401
  const profile = await verifyProviderCredential(env, provider, body);

  // 1) 이미 연결된 소셜 계정 → 그 회원으로 로그인
  const ident = await findIdentity(env.DB, provider, profile.subject);
  if (ident) {
    const user = await getUserById(env.DB, ident.user_id);
    if (user) {
      if (isUserBanned(user)) throw bannedApiError(user);
      await linkIdentity(env.DB, profile, user.id, now);
      const token = await createSession(env.DB, user.id, now);
      return json({ ok: true, needsPhone: false, token, profile: toProfile(user, isAdminUser(user, env)), isNew: false });
    }
    // 회원이 사라진 고아 연결은 정리하고 새 가입 흐름으로 넘긴다
    await env.DB.prepare('DELETE FROM oauth_identities WHERE provider = ? AND subject = ?')
      .bind(provider, profile.subject)
      .run();
  }

  // 2) 공급자가 검증한 이메일이 같은 기존 회원 → 연결 후 로그인
  if (profile.email && profile.emailVerified) {
    const existing = await findUserByVerifiedEmail(env.DB, profile.email);
    if (existing) {
      const user = await getUserById(env.DB, existing.id);
      if (user) {
        if (isUserBanned(user)) throw bannedApiError(user);
        await linkIdentity(env.DB, profile, user.id, now);
        const token = await createSession(env.DB, user.id, now);
        return json({ ok: true, needsPhone: false, token, profile: toProfile(user, isAdminUser(user, env)), isNew: false });
      }
    }
  }

  // 3) 처음 보는 소셜 계정 → 휴대폰 번호 확인 티켓(30분) 발급
  const ticket = await createSignupTicket(env.DB, profile, now);
  return json({
    ok: true,
    needsPhone: true,
    ticket,
    provider,
    email: profile.email,
    name: profile.name,
    picture: profile.picture,
  });
};
