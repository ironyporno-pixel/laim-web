/** 관리자 권한 판별 + 설정(app_settings) 도우미 */

import { requireUser } from './auth';
import { forbidden } from './http';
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
