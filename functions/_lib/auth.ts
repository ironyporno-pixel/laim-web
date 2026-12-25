/** 휴대폰 번호 + PIN 인증, 세션 토큰 관리 */

import { ApiError, unauthorized } from './http';
import type { D1Database, UserRow } from './types';

const encoder = new TextEncoder();
const PBKDF2_ITERATIONS = 100_000;
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90일

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

export function randomHex(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return toHex(new Uint8Array(digest));
}

export async function hashPin(pin: string, saltHex: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: fromHex(saltHex), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256,
  );
  return toHex(new Uint8Array(bits));
}

export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyPin(pin: string, saltHex: string, expectedHash: string): Promise<boolean> {
  const actual = await hashPin(pin, saltHex);
  return safeEqual(actual, expectedHash);
}

export async function createSession(db: D1Database, userId: string, now = Date.now()): Promise<string> {
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, userId, now, now + SESSION_TTL_MS)
    .run();
  return token;
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization') ?? request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+([a-fA-F0-9]{64})$/.exec(header.trim());
  return match ? match[1].toLowerCase() : null;
}

/* ───────────── 회원 정지 ───────────── */

/** 지금 정지 중인가 — banned_at 이 있고, 영구(NULL)이거나 banned_until 이 지금보다 뒤면 정지 */
export function isUserBanned(
  user: Pick<UserRow, 'banned_at' | 'banned_until'>,
  now = Date.now(),
): boolean {
  const at = user.banned_at;
  if (at === null || at === undefined || Number(at) <= 0) return false;
  const until = user.banned_until;
  if (until === null || until === undefined) return true;
  return Number(until) > now;
}

function fmtKstMonthDay(ms: number): string {
  const d = new Date(ms + 9 * 3600 * 1000);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일`;
}

export function bannedApiError(user: Pick<UserRow, 'banned_until'>, now = Date.now()): ApiError {
  const until = user.banned_until;
  const message =
    until !== null && until !== undefined && Number(until) > now
      ? `이용이 제한된 계정이에요. ${fmtKstMonthDay(Number(until))}까지 로그인할 수 없어요.`
      : '이용이 제한된 계정이에요. 운영진에게 문의해 주세요.';
  return new ApiError(403, 'banned', message);
}

export async function optionalUser(request: Request, db: D1Database): Promise<UserRow | null> {
  const token = bearerToken(request);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(tokenHash, Date.now())
    .first<UserRow>();
  if (!row) return null;
  return isUserBanned(row) ? null : row;
}

export async function requireUser(
  request: Request,
  db: D1Database,
): Promise<{ user: UserRow; tokenHash: string }> {
  const token = bearerToken(request);
  if (!token) throw unauthorized();
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(tokenHash, Date.now())
    .first<UserRow>();
  if (!row) throw new ApiError(401, 'session_expired', '세션이 만료됐어요. 다시 로그인해 주세요.');
  if (isUserBanned(row)) throw bannedApiError(row);
  return { user: row, tokenHash };
}

export async function getUserById(db: D1Database, id: string): Promise<UserRow | null> {
  return db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
}

export async function expireOldSessions(db: D1Database, now = Date.now()): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run();
}
