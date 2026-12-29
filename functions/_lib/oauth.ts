/**
 * 소셜 로그인 — 네이티브 SDK(Apple · 카카오 · 네이버 · 구글)가 앱에서 받아 온 신원 증명을
 * 서버에서 검증하고, 기존과 같은 90일 세션 토큰을 발급하는 도우미.
 *
 *  · Apple   — 로그인 시 받은 identityToken(JWT RS256)을 Apple 공개키(JWKS)로 서명 검증
 *  · Google  — idToken(JWT RS256)을 Google 공개키(JWKS)로 서명 검증 (aud = 우리 iOS/웹 클라이언트 ID)
 *  · 카카오   — SDK 가 넘긴 accessToken 으로 https://kapi.kakao.com/v2/user/me 조회
 *  · 네이버   — SDK 가 넘긴 accessToken 으로 https://openapi.naver.com/v1/nid/me 조회
 *
 * 클라이언트 시크릿이 서버에 필요한 공급자는 구글(aud 검증용 클라이언트 ID 하나)뿐이고,
 * 나머지는 SDK 가 준 토큰을 공급자 API 로 되물어 확인한다.
 *
 * 새 회원(연결된 소셜 계정도, 이메일로 찾은 기존 회원도 없는 경우)은 바로 가입시키지 않고
 * `oauth_tickets` 에 30분짜리 가입 티켓을 남긴다 — 앱이 휴대폰 번호 + 인증번호(OTP)로
 * 번호를 확인하며 POST /api/auth/otp/verify 에 `socialTicket` 을 함께 보내면 그때 회원을 만들고
 * 소셜 계정을 연결한다(라임은 현장 작업·채팅에 휴대폰 번호를 쓴다).
 */

import { randomHex, sha256Hex } from './auth';
import { ApiError } from './http';
import type { D1Database, Env } from './types';

export type OAuthProvider = 'apple' | 'kakao' | 'naver' | 'google';
export const OAUTH_PROVIDERS: readonly OAuthProvider[] = ['apple', 'kakao', 'naver', 'google'];

/** 가입 티켓(휴대폰 번호 확인 대기) 유효 시간 */
export const OAUTH_TICKET_TTL_MS = 30 * 60 * 1000;

export function isOAuthProvider(value: string): value is OAuthProvider {
  return (OAUTH_PROVIDERS as readonly string[]).includes(value);
}

function cfg(env: Env): Record<string, string | undefined> {
  return env as unknown as Record<string, string | undefined>;
}

/** 서버가 그 공급자의 신원 증명을 검증할 준비가 됐는지 (구글은 aud 로 쓸 클라이언트 ID 가 있어야 한다) */
export function oauthServerStatus(env: Env): Record<OAuthProvider, boolean> {
  return {
    apple: true,
    kakao: true,
    naver: true,
    google: googleAudiences(env).length > 0,
  };
}

/** Apple identityToken 의 aud — 네이티브 앱 번들 ID */
export function appleBundleId(env: Env): string {
  return cfg(env).APPLE_BUNDLE_ID || 'kr.co.laim.app';
}

function googleAudiences(env: Env): string[] {
  const c = cfg(env);
  return [c.GOOGLE_IOS_CLIENT_ID, c.GOOGLE_WEB_CLIENT_ID, c.GOOGLE_CLIENT_ID].filter(
    (v): v is string => typeof v === 'string' && v.trim().length > 0,
  );
}

function appleJwksUrl(env: Env): string {
  return cfg(env).APPLE_JWKS_URL || 'https://appleid.apple.com/auth/keys';
}

function googleJwksUrl(env: Env): string {
  return cfg(env).GOOGLE_JWKS_URL || 'https://www.googleapis.com/oauth2/v3/certs';
}

function kakaoApiBase(env: Env): string {
  return (cfg(env).KAKAO_API_BASE || 'https://kapi.kakao.com').replace(/\/+$/, '');
}

function naverApiBase(env: Env): string {
  return (cfg(env).NAVER_API_BASE || 'https://openapi.naver.com').replace(/\/+$/, '');
}

/* ───────────── JWT · JWKS 검증 ───────────── */

const enc = new TextEncoder();

function b64urlDecodeToBytes(input: string): Uint8Array<ArrayBuffer> {
  const norm = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function b64urlDecodeToString(input: string): string {
  return new TextDecoder().decode(b64urlDecodeToBytes(input));
}

export interface JwtClaims {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  exp?: number;
  nbf?: number;
  iat?: number;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
  [key: string]: unknown;
}

interface JwkKey extends JsonWebKey {
  kid?: string;
}

let jwksCache: { url: string; keys: JwkKey[]; at: number } | null = null;
const JWKS_TTL_MS = 30 * 60 * 1000;

async function loadJwks(url: string, force = false): Promise<JwkKey[]> {
  const now = Date.now();
  if (!force && jwksCache && jwksCache.url === url && now - jwksCache.at < JWKS_TTL_MS) return jwksCache.keys;
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch {
    throw new ApiError(502, 'oauth_jwks_failed', '소셜 로그인 확인 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  if (!res.ok) {
    throw new ApiError(502, 'oauth_jwks_failed', '소셜 로그인 공개키를 받지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  const data = (await res.json().catch(() => ({}))) as { keys?: JwkKey[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache = { url, keys, at: now };
  return keys;
}

interface VerifyOpts {
  jwksUrl: string;
  issuers: string[];
  audiences: string[];
}

/** RS256 JWT 의 서명(JWKS) · 만료 · 발급자 · 대상(aud) 을 확인하고 payload 를 돌려준다 */
export async function verifyJwt(token: string, opts: VerifyOpts): Promise<JwtClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new ApiError(401, 'oauth_invalid_token', '소셜 로그인 토큰이 올바르지 않아요.');
  let header: { alg?: string; kid?: string };
  let claims: JwtClaims;
  try {
    header = JSON.parse(b64urlDecodeToString(parts[0])) as { alg?: string; kid?: string };
    claims = JSON.parse(b64urlDecodeToString(parts[1])) as JwtClaims;
  } catch {
    throw new ApiError(401, 'oauth_invalid_token', '소셜 로그인 토큰을 읽지 못했어요.');
  }
  if (!header || header.alg !== 'RS256') {
    throw new ApiError(401, 'oauth_invalid_token', '지원하지 않는 소셜 로그인 토큰 방식이에요.');
  }

  let keys = await loadJwks(opts.jwksUrl);
  let jwk = header.kid ? keys.find((k) => k.kid === header.kid) : keys[0];
  if (!jwk) {
    // 공급자가 키를 바꿨을 수 있어 한 번 새로 받아 본다
    keys = await loadJwks(opts.jwksUrl, true);
    jwk = header.kid ? keys.find((k) => k.kid === header.kid) : keys[0];
  }
  if (!jwk) throw new ApiError(401, 'oauth_invalid_token', '소셜 로그인 서명 키를 찾지 못했어요.');

  let valid = false;
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      b64urlDecodeToBytes(parts[2]),
      enc.encode(`${parts[0]}.${parts[1]}`),
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new ApiError(401, 'oauth_invalid_token', '소셜 로그인 서명을 확인하지 못했어요.');

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp + 60 < nowSec) {
    throw new ApiError(401, 'oauth_token_expired', '소셜 로그인 확인 시간이 지났어요. 다시 시도해 주세요.');
  }
  if (typeof claims.nbf === 'number' && claims.nbf - 60 > nowSec) {
    throw new ApiError(401, 'oauth_invalid_token', '아직 쓸 수 없는 소셜 로그인 토큰이에요.');
  }
  if (!claims.iss || !opts.issuers.includes(claims.iss)) {
    throw new ApiError(401, 'oauth_invalid_token', '소셜 로그인 발급자가 올바르지 않아요.');
  }
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.some((a) => typeof a === 'string' && opts.audiences.includes(a))) {
    throw new ApiError(401, 'oauth_audience_mismatch', '이 앱의 소셜 로그인이 아니에요.');
  }
  return claims;
}

/* ───────────── 공급자별 신원 확인 ───────────── */

export interface OAuthProfile {
  provider: OAuthProvider;
  /** 공급자가 주는 사용자 고유 식별자 */
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

function clipName(v: string | null): string | null {
  if (!v) return null;
  const trimmed = v.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 20);
}

function isTruthyClaim(v: unknown): boolean {
  return v === true || v === 'true' || v === 1 || v === '1';
}

function appleFullName(raw: unknown): string | null {
  if (typeof raw === 'string') return clipName(str(raw));
  if (!raw || typeof raw !== 'object') return null;
  const n = raw as Record<string, unknown>;
  const given = str(n.givenName) ?? '';
  const family = str(n.familyName) ?? '';
  if (!given && !family) return clipName(str(n.name));
  const hangul = /[\uAC00-\uD7A3]/.test(`${given}${family}`);
  const joined = hangul ? `${family}${given}` : [given, family].filter(Boolean).join(' ');
  return clipName(joined);
}

async function verifyAppleIdentity(env: Env, body: Record<string, unknown>): Promise<OAuthProfile> {
  const identityToken = str(body.identityToken);
  if (!identityToken) throw new ApiError(400, 'bad_request', 'Apple 신원 토큰(identityToken)이 없어요.');
  const claims = await verifyJwt(identityToken, {
    jwksUrl: appleJwksUrl(env),
    issuers: ['https://appleid.apple.com'],
    audiences: [appleBundleId(env)],
  });
  const subject = str(claims.sub);
  if (!subject) throw new ApiError(401, 'oauth_invalid_token', 'Apple 계정 식별자를 읽지 못했어요.');
  const email = str(claims.email);
  return {
    provider: 'apple',
    subject,
    email,
    emailVerified: !!email && isTruthyClaim(claims.email_verified),
    // Apple 은 이름을 첫 로그인 때 앱에만(토큰 밖으로) 준다 — 앱이 fullName 을 함께 보내 준다
    name: appleFullName(body.fullName),
    picture: null,
  };
}

async function verifyGoogleToken(env: Env, body: Record<string, unknown>): Promise<OAuthProfile> {
  const audiences = googleAudiences(env);
  if (audiences.length === 0) {
    throw new ApiError(503, 'provider_not_configured', '구글 로그인은 아직 준비 중이에요. 휴대폰 번호로 로그인해 주세요.');
  }
  const idToken = str(body.idToken);
  if (!idToken) throw new ApiError(400, 'bad_request', 'Google ID 토큰(idToken)이 없어요.');
  const claims = await verifyJwt(idToken, {
    jwksUrl: googleJwksUrl(env),
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
    audiences,
  });
  const subject = str(claims.sub);
  if (!subject) throw new ApiError(401, 'oauth_invalid_token', 'Google 계정 식별자를 읽지 못했어요.');
  const email = str(claims.email);
  const name = str(claims.name);
  return {
    provider: 'google',
    subject,
    email,
    emailVerified: !!email && isTruthyClaim(claims.email_verified),
    name: clipName(name),
    picture: str(claims.picture),
  };
}

interface KakaoMe {
  id?: number | string;
  kakao_account?: {
    email?: string;
    is_email_valid?: boolean;
    is_email_verified?: boolean;
    profile?: { nickname?: string; profile_image_url?: string; thumbnail_image_url?: string };
  };
  properties?: { nickname?: string; profile_image?: string; thumbnail_image?: string };
}

async function verifyKakaoToken(env: Env, body: Record<string, unknown>): Promise<OAuthProfile> {
  const accessToken = str(body.accessToken);
  if (!accessToken) throw new ApiError(400, 'bad_request', '카카오 액세스 토큰(accessToken)이 없어요.');

  // (선택) 토큰을 발급한 앱이 우리 카카오 앱인지 확인 — KAKAO_APP_ID 가 설정된 경우에만
  const expectedAppId = str(cfg(env).KAKAO_APP_ID);
  if (expectedAppId) {
    let infoRes: Response;
    try {
      infoRes = await fetch(`${kakaoApiBase(env)}/v1/user/access_token_info`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      });
    } catch {
      throw new ApiError(502, 'oauth_verify_failed', '카카오 로그인 확인에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
    if (!infoRes.ok) throw new ApiError(401, 'oauth_verify_failed', '카카오 로그인 확인에 실패했어요. 다시 시도해 주세요.');
    const info = (await infoRes.json().catch(() => ({}))) as { app_id?: number | string };
    if (info.app_id !== undefined && String(info.app_id) !== expectedAppId) {
      throw new ApiError(401, 'oauth_app_mismatch', '이 앱의 카카오 로그인이 아니에요.');
    }
  }

  let res: Response;
  try {
    res = await fetch(`${kakaoApiBase(env)}/v2/user/me`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
  } catch {
    throw new ApiError(502, 'oauth_verify_failed', '카카오 로그인 확인에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  if (!res.ok) throw new ApiError(401, 'oauth_verify_failed', '카카오 로그인 확인에 실패했어요. 다시 시도해 주세요.');
  const me = (await res.json().catch(() => ({}))) as KakaoMe;
  if (me.id === undefined || me.id === null) {
    throw new ApiError(401, 'oauth_verify_failed', '카카오 계정 정보를 읽지 못했어요.');
  }
  const account = me.kakao_account ?? {};
  const profile = account.profile ?? {};
  const emailUsable =
    typeof account.email === 'string' && account.email.length > 0 && isTruthyClaim(account.is_email_valid) && isTruthyClaim(account.is_email_verified);
  return {
    provider: 'kakao',
    subject: String(me.id),
    email: emailUsable ? (account.email as string) : null,
    emailVerified: emailUsable,
    name: clipName(str(profile.nickname) ?? str(me.properties?.nickname)),
    picture: str(profile.profile_image_url) ?? str(me.properties?.profile_image),
  };
}

interface NaverMe {
  resultcode?: string;
  message?: string;
  response?: {
    id?: string;
    email?: string;
    name?: string;
    nickname?: string;
    profile_image?: string;
  };
}

async function verifyNaverToken(env: Env, body: Record<string, unknown>): Promise<OAuthProfile> {
  const accessToken = str(body.accessToken);
  if (!accessToken) throw new ApiError(400, 'bad_request', '네이버 액세스 토큰(accessToken)이 없어요.');
  let res: Response;
  try {
    res = await fetch(`${naverApiBase(env)}/v1/nid/me`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
  } catch {
    throw new ApiError(502, 'oauth_verify_failed', '네이버 로그인 확인에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  if (!res.ok) throw new ApiError(401, 'oauth_verify_failed', '네이버 로그인 확인에 실패했어요. 다시 시도해 주세요.');
  const data = (await res.json().catch(() => ({}))) as NaverMe;
  const me = data.response;
  if (data.resultcode !== '00' || !me || !str(me.id)) {
    throw new ApiError(401, 'oauth_verify_failed', '네이버 계정 정보를 읽지 못했어요.');
  }
  const email = str(me.email);
  return {
    provider: 'naver',
    subject: String(me.id),
    // 네이버 계정의 이메일은 네이버가 확인한 계정 이메일이다
    email,
    emailVerified: !!email,
    name: clipName(str(me.nickname) ?? str(me.name)),
    picture: str(me.profile_image),
  };
}

/** 앱이 보낸 신원 증명을 공급자에 맞게 검증하고 프로필을 돌려준다 */
export async function verifyProviderCredential(
  env: Env,
  provider: OAuthProvider,
  body: Record<string, unknown>,
): Promise<OAuthProfile> {
  switch (provider) {
    case 'apple':
      return verifyAppleIdentity(env, body);
    case 'google':
      return verifyGoogleToken(env, body);
    case 'kakao':
      return verifyKakaoToken(env, body);
    case 'naver':
      return verifyNaverToken(env, body);
    default:
      throw new ApiError(404, 'unknown_provider', '알 수 없는 소셜 로그인 방식이에요.');
  }
}

/* ───────────── D1 — 소셜 계정 연결 · 가입 티켓 ───────────── */

export interface OAuthIdentityRow {
  provider: string;
  subject: string;
  user_id: string;
  email: string | null;
  email_verified: number;
  name: string | null;
  picture: string | null;
  created_at: number;
  last_login_at: number;
}

export interface OAuthTicketRow {
  ticket_hash: string;
  provider: string;
  subject: string;
  email: string | null;
  email_verified: number;
  name: string | null;
  picture: string | null;
  created_at: number;
  expires_at: number;
}

export async function findIdentity(db: D1Database, provider: string, subject: string): Promise<OAuthIdentityRow | null> {
  return db
    .prepare('SELECT * FROM oauth_identities WHERE provider = ? AND subject = ?')
    .bind(provider, subject)
    .first<OAuthIdentityRow>();
}

/** 검증된 이메일로 기존 회원을 찾는다 — email_verified = 1 인 회원만 연결 대상이다 */
export async function findUserByVerifiedEmail(db: D1Database, email: string): Promise<{ id: string } | null> {
  return db
    .prepare('SELECT id FROM users WHERE lower(email) = lower(?) AND email_verified = 1 LIMIT 1')
    .bind(email)
    .first<{ id: string }>();
}

/** 소셜 계정(provider+subject)을 회원에게 연결한다 — 이미 있으면 마지막 로그인 시각만 갱신 */
export async function linkIdentity(
  db: D1Database,
  profile: Pick<OAuthProfile, 'provider' | 'subject' | 'email' | 'emailVerified' | 'name' | 'picture'>,
  userId: string,
  now = Date.now(),
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO oauth_identities (provider, subject, user_id, email, email_verified, name, picture, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider, subject) DO UPDATE SET
         email = excluded.email,
         email_verified = excluded.email_verified,
         name = excluded.name,
         picture = excluded.picture,
         last_login_at = excluded.last_login_at`,
    )
    .bind(
      profile.provider,
      profile.subject,
      userId,
      profile.email ?? null,
      profile.emailVerified ? 1 : 0,
      profile.name ?? null,
      profile.picture ?? null,
      now,
      now,
    )
    .run();
}

/** 회원에게 이메일이 비어 있을 때만 검증된 이메일을 기록한다 */
export async function adoptEmailIfEmpty(db: D1Database, userId: string, email: string | null, verified: boolean): Promise<void> {
  if (!email || !verified) return;
  await db
    .prepare("UPDATE users SET email = ?, email_verified = 1 WHERE id = ? AND (email IS NULL OR email = '')")
    .bind(email, userId)
    .run();
}

/**
 * 새 회원 가입 대기 — 휴대폰 번호 확인(OTP)을 마치면 이 티켓으로 소셜 계정을 연결하고 회원을 만든다.
 * 티켓 원문은 돌려주기만 하고 D1 에는 SHA-256 해시만 저장한다.
 */
export async function createSignupTicket(db: D1Database, profile: OAuthProfile, now = Date.now()): Promise<string> {
  const ticket = randomHex(24);
  const ticketHash = await sha256Hex(ticket);
  await db.prepare('DELETE FROM oauth_tickets WHERE expires_at <= ?').bind(now).run().catch(() => undefined);
  await db
    .prepare(
      `INSERT INTO oauth_tickets (ticket_hash, provider, subject, email, email_verified, name, picture, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      ticketHash,
      profile.provider,
      profile.subject,
      profile.email ?? null,
      profile.emailVerified ? 1 : 0,
      profile.name ?? null,
      profile.picture ?? null,
      now,
      now + OAUTH_TICKET_TTL_MS,
    )
    .run();
  return ticket;
}

/** 가입 티켓 조회(소비하지 않음) — 없거나 만료됐으면 null */
export async function peekSignupTicket(db: D1Database, ticket: string, now = Date.now()): Promise<OAuthTicketRow | null> {
  if (!/^[a-f0-9]{32,128}$/i.test(ticket)) return null;
  const ticketHash = await sha256Hex(ticket.toLowerCase());
  const row = await db.prepare('SELECT * FROM oauth_tickets WHERE ticket_hash = ?').bind(ticketHash).first<OAuthTicketRow>();
  if (!row || Number(row.expires_at) <= now) return null;
  return row;
}

/** 가입 티켓 1회 소비 — 지우면서 행을 돌려준다 (없으면 null) */
export async function consumeSignupTicket(db: D1Database, ticket: string): Promise<OAuthTicketRow | null> {
  if (!/^[a-f0-9]{32,128}$/i.test(ticket)) return null;
  const ticketHash = await sha256Hex(ticket.toLowerCase());
  const row = await db
    .prepare('DELETE FROM oauth_tickets WHERE ticket_hash = ? RETURNING *')
    .bind(ticketHash)
    .first<OAuthTicketRow>();
  if (!row || Number(row.expires_at) <= Date.now()) return null;
  return row;
}
