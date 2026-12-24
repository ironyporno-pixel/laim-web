/**
 * 견적 스튜디오 관리자 계정(대표 owner · 운영자 operator) · 세션 · 권한 도우미
 *
 * - 계정과 세션은 D1(quote_admin · quote_admin_session) 에 둔다 → 운영자가 자기 폰·다른 기기에서 로그인 가능.
 * - 비밀번호 해시는 auth.ts 의 hashPin(PBKDF2-SHA256 10만 회 · 사용자별 salt)을 재사용한다.
 * - 세션 토큰은 randomHex(32) 64자리 hex 원문을 클라이언트에 한 번 내려주고,
 *   D1 quote_admin_session.token 에는 SHA-256 해시만 저장한다.
 */

import { hashPin, randomHex, safeEqual, sha256Hex } from './auth';
import { ApiError, forbidden, unauthorized } from './http';
import type { D1Database } from './types';

export type QuoteAdminRole = 'owner' | 'operator';

export const QUOTE_ADMIN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30일
export const QUOTE_ADMIN_ID_RE = /^[A-Za-z0-9]{3,20}$/;
export const QUOTE_ADMIN_PW_MIN = 4;
export const QUOTE_ADMIN_PW_MAX = 100;
export const LOGIN_MAX_FAILS_PER_HOUR = 10;
const LOGIN_ATTEMPT_WINDOW_MS = 60 * 60 * 1000;
const TEMP_PW_LEN = 8;
/** 헷갈리는 0·1·i·l·o 를 뺀 31글자 — 8자리면 약 39비트 무작위 */
const TEMP_PW_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export interface QuoteAdminRow {
  user_id: string;
  pw_salt: string;
  pw_hash: string;
  role: QuoteAdminRole;
  active: number;
  created_at: number;
  updated_at: number;
}

export interface QuoteAdminAuth {
  admin: QuoteAdminRow;
  tokenHash: string;
}

export interface QuoteAdminUserDTO {
  id: string;
  role: QuoteAdminRole;
  active: boolean;
  createdAt: number;
}

/** 아이디는 대소문자를 구분하지 않는다 — 소문자로 정규화해 저장·조회한다 */
export function normalizeAdminId(raw: unknown): string {
  return String(raw == null ? '' : raw).trim().toLowerCase();
}

export function isValidAdminId(id: string): boolean {
  return QUOTE_ADMIN_ID_RE.test(id);
}

export function isValidAdminPw(pw: string): boolean {
  return pw.length >= QUOTE_ADMIN_PW_MIN && pw.length <= QUOTE_ADMIN_PW_MAX;
}

/** 추측 불가능한 임시 비밀번호 (한 번 발급 후 화면에 한 번만 보여 준다) */
export function genTempPassword(len = TEMP_PW_LEN): string {
  let out = '';
  while (out.length < len) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length && out.length < len; i += 1) {
      /* 31 * 8 = 248 — 248 이상은 버려서 나머지 연산 편향을 없앤다 */
      if (bytes[i] >= 248) continue;
      out += TEMP_PW_ALPHABET[bytes[i] % TEMP_PW_ALPHABET.length];
    }
  }
  return out;
}

export async function hashAdminPassword(pw: string): Promise<{ salt: string; hash: string }> {
  const salt = randomHex(16);
  const hash = await hashPin(pw, salt);
  return { salt, hash };
}

export async function verifyAdminPassword(pw: string, row: Pick<QuoteAdminRow, 'pw_salt' | 'pw_hash'>): Promise<boolean> {
  const actual = await hashPin(pw, row.pw_salt);
  return safeEqual(actual, row.pw_hash);
}

/* ───────────── 요청 IP · 로그인 실패 제한 ───────────── */

export function clientIp(request: Request): string {
  const cf = request.headers.get('CF-Connecting-IP');
  if (cf) return cf.trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return 'unknown';
}

export async function clientIpHash(request: Request): Promise<string> {
  return sha256Hex('quote-admin:' + clientIp(request));
}

export async function loginRateLimited(db: D1Database, ipHash: string, now = Date.now()): Promise<boolean> {
  try {
    const row = await db
      .prepare('SELECT COUNT(*) AS c FROM quote_admin_login_attempt WHERE ip_hash = ? AND at > ?')
      .bind(ipHash, now - LOGIN_ATTEMPT_WINDOW_MS)
      .first<{ c: number }>();
    return Number(row?.c ?? 0) >= LOGIN_MAX_FAILS_PER_HOUR;
  } catch (e) {
    /* 마이그레이션 전에는 막지 않는다 */
    return false;
  }
}

export async function recordLoginFailure(db: D1Database, ipHash: string, now = Date.now()): Promise<void> {
  try {
    await db
      .prepare('DELETE FROM quote_admin_login_attempt WHERE at <= ?')
      .bind(now - LOGIN_ATTEMPT_WINDOW_MS)
      .run();
    await db
      .prepare('INSERT INTO quote_admin_login_attempt (ip_hash, at) VALUES (?, ?)')
      .bind(ipHash, now)
      .run();
  } catch (e) {
    /* 기록 실패로 로그인 흐름을 막지 않는다 */
  }
}

/* ───────────── 세션 ───────────── */

export async function createQuoteAdminSession(db: D1Database, userId: string, now = Date.now()): Promise<string> {
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  await db.prepare('DELETE FROM quote_admin_session WHERE expires_at <= ?').bind(now).run();
  await db
    .prepare('INSERT INTO quote_admin_session (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, userId, now, now + QUOTE_ADMIN_SESSION_TTL_MS)
    .run();
  return token;
}

function bearerAdminToken(request: Request): string | null {
  const header = request.headers.get('authorization') ?? request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+([a-fA-F0-9]{64})$/.exec(header.trim());
  return match ? match[1].toLowerCase() : null;
}

export function adminTokenFromRequest(request: Request): string | null {
  return bearerAdminToken(request);
}

export async function getQuoteAdminByToken(db: D1Database, tokenHash: string, now = Date.now()): Promise<QuoteAdminRow | null> {
  const row = await db
    .prepare(
      `SELECT a.* FROM quote_admin_session s JOIN quote_admin a ON a.user_id = s.user_id
       WHERE s.token = ? AND s.expires_at > ?`,
    )
    .bind(tokenHash, now)
    .first<QuoteAdminRow>();
  return row ?? null;
}

/** Bearer 토큰 필수. 세션 없음/만료/사용 중지 계정은 401, owner 전용에서 operator 는 403 */
export async function requireQuoteAdmin(
  request: Request,
  db: D1Database,
  opts: { owner?: boolean } = {},
): Promise<QuoteAdminAuth> {
  const token = bearerAdminToken(request);
  if (!token) throw unauthorized('로그인이 필요해요. 다시 로그인해 주세요.');
  const tokenHash = await sha256Hex(token);
  const row = await getQuoteAdminByToken(db, tokenHash);
  if (!row) throw new ApiError(401, 'session_expired', '로그인이 만료됐어요. 다시 로그인해 주세요.');
  if (Number(row.active) !== 1) {
    throw new ApiError(401, 'session_expired', '사용이 중지된 계정이에요. 다시 로그인해 주세요.');
  }
  if (opts.owner && row.role !== 'owner') {
    throw forbidden('대표 계정만 할 수 있어요.');
  }
  return { admin: row, tokenHash };
}

export async function deleteQuoteAdminSession(db: D1Database, tokenHash: string): Promise<void> {
  await db.prepare('DELETE FROM quote_admin_session WHERE token = ?').bind(tokenHash).run();
}

export async function deleteSessionsForUser(db: D1Database, userId: string, keepTokenHash?: string): Promise<void> {
  if (keepTokenHash) {
    await db.prepare('DELETE FROM quote_admin_session WHERE user_id = ? AND token <> ?').bind(userId, keepTokenHash).run();
  } else {
    await db.prepare('DELETE FROM quote_admin_session WHERE user_id = ?').bind(userId).run();
  }
}

export function toQuoteAdminUserDTO(row: Pick<QuoteAdminRow, 'user_id' | 'role' | 'active' | 'created_at'>): QuoteAdminUserDTO {
  return { id: row.user_id, role: row.role, active: Number(row.active) === 1, createdAt: row.created_at };
}
