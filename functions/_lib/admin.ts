/** 관리자 권한 판별 + 설정(app_settings) 도우미 */

import { requireUser, sha256Hex } from './auth';
import { forbidden } from './http';
import { clientIp } from './quote-admin';
import { ensurePlatformSchema } from './schema';
import type { D1Database, Env, UserRow } from './types';

const DEFAULT_ADMIN_PHONES = '01094978540';

export type ThemeSkin = 'black-lime' | 'white-lime' | 'laser';
export const THEME_SKINS: readonly ThemeSkin[] = ['black-lime', 'white-lime', 'laser'];

/** 관리자 번호 목록 — 환경변수 ADMIN_PHONES(쉼표 구분)가 있으면 그것, 없으면 대표 번호 1개 */
export function adminPhones(env: Env): string[] {
  const raw = env.ADMIN_PHONES && env.ADMIN_PHONES.trim() ? env.ADMIN_PHONES : DEFAULT_ADMIN_PHONES;
  return raw
    .split(',')
    .map((p) => p.replace(/[^0-9]/g, ''))
    .filter(Boolean);
}

/** users.is_admin = 1 이거나 휴대폰 번호가 대표 관리자 번호(ADMIN_PHONES)에 포함되면 관리자 */
export function isAdminUser(user: Pick<UserRow, 'phone' | 'is_admin'>, env: Env): boolean {
  if (Number(user.is_admin) === 1) return true;
  return adminPhones(env).includes(user.phone);
}

/** 로그인 세션 + 관리자 권한 필수 — 미로그인 401, 비관리자 403 */
export async function requireAdmin(request: Request, env: Env): Promise<UserRow> {
  const { user } = await requireUser(request, env.DB);
  if (!isAdminUser(user, env)) throw forbidden('관리자 전용 기능이에요.');
  return user;
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/[^0-9]/g, '');
  if (digits.length === 11) return `${digits.slice(0, 3)}-****-${digits.slice(-4)}`;
  if (digits.length >= 10) return `${digits.slice(0, 3)}-***-${digits.slice(-3)}`;
  return digits;
}

/* ───────────── app_settings · 스킨 ───────────── */

export async function getThemeSkin(db: D1Database): Promise<ThemeSkin> {
  try {
    const row = await db.prepare("SELECT value FROM app_settings WHERE key = 'theme_skin'").first<{ value: string }>();
    if (row?.value === 'white-lime') return 'white-lime';
    if (row?.value === 'laser') return 'laser';
    return 'black-lime';
  } catch {
    // app_settings 테이블이 아직 없어도(마이그레이션 전) 기본 스킨으로 동작
    return 'black-lime';
  }
}

export async function setThemeSkin(db: D1Database, skin: ThemeSkin, now = Date.now()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ('theme_skin', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(skin, now)
    .run();
}

/* ───────────── 관리자 확장 스키마 (회원 정지 · 작업 로그) ───────────── */

// 지연 스키마 보강(ensurePlatformSchema)은 _lib/schema.ts 에 있다 — 기존 이름도 함께 내보낸다
export { ensurePlatformSchema, ensurePlatformSchema as ensureAdminSchema } from './schema';

/* ───────────── 관리자 로그인 실패 횟수 제한 (IP 해시별 10분에 5회) ───────────── */

export const ADMIN_LOGIN_MAX_FAILS = 5;
export const ADMIN_LOGIN_WINDOW_MS = 10 * 60 * 1000;

/** 요청 IP 를 관리자 로그인 전용 해시로 바꾼다 (원래 IP 는 저장하지 않음) */
export async function adminLoginIpHash(request: Request): Promise<string> {
  return (await sha256Hex('admin-login:' + clientIp(request))).slice(0, 40);
}

export async function isAdminLoginLimited(db: D1Database, ipHash: string, now = Date.now()): Promise<boolean> {
  try {
    await ensurePlatformSchema(db);
    const row = await db
      .prepare('SELECT COUNT(*) AS c FROM admin_login_attempts WHERE ip_hash = ? AND at > ?')
      .bind(ipHash, now - ADMIN_LOGIN_WINDOW_MS)
      .first<{ c: number }>();
    return Number(row?.c ?? 0) >= ADMIN_LOGIN_MAX_FAILS;
  } catch {
    return false;
  }
}

export async function recordAdminLoginFailure(db: D1Database, ipHash: string, now = Date.now()): Promise<void> {
  try {
    await ensurePlatformSchema(db);
    await db.batch([
      db.prepare('DELETE FROM admin_login_attempts WHERE at <= ?').bind(now - ADMIN_LOGIN_WINDOW_MS),
      db.prepare('INSERT INTO admin_login_attempts (ip_hash, at) VALUES (?, ?)').bind(ipHash, now),
    ]);
  } catch {
    // 기록 실패는 무시
  }
}

export async function clearAdminLoginFailures(db: D1Database, ipHash: string): Promise<void> {
  try {
    await db.prepare('DELETE FROM admin_login_attempts WHERE ip_hash = ?').bind(ipHash).run();
  } catch {
    // 무시
  }
}

export interface AdminLogInput {
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: string;
}

/** 관리자 작업 로그 기록 — 실패해도 본 작업을 막지 않는다 */
export async function logAdminAction(
  db: D1Database,
  admin: Pick<UserRow, 'id' | 'name'>,
  input: AdminLogInput,
): Promise<void> {
  try {
    await ensurePlatformSchema(db);
    await db
      .prepare(
        `INSERT INTO admin_logs (admin_id, admin_name, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        admin.id,
        admin.name ?? '',
        input.action,
        input.targetType ?? '',
        input.targetId ?? '',
        (input.detail ?? '').slice(0, 2000),
        Date.now(),
      )
      .run();
  } catch {
    // 로그 기록 실패는 무시
  }
}
