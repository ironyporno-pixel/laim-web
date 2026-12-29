/**
 * 현장 노트 4단계 — 초대 코드 · 멤버 목록 도우미 (2026-12-29)
 *
 *  · site_invites: code(6~8자리 대문자/숫자) · site_id · role(worker|client) · created_by
 *                  · expires_at · used_count · max_uses(선택 · null 이면 제한 없음) · revoked(0|1)
 *  · 코드 만들기/목록/폐기는 관리자(owner)만 — 라우트에서 확인한다
 *  · POST /api/sites/join { code } — 로그인한 계정이 코드로 site_members 에 worker|client 로 합류
 *      - 발주자도 익명 링크가 아니라 자기 계정으로 로그인해 들어온다
 *      - 이미 그 현장의 멤버면 지금 역할을 그대로 돌려준다 (used_count 를 올리지 않는다)
 */
import { ApiError, badRequest, notFound } from './http';
import {
  INVITE_CODE_ALPHABET,
  INVITE_CODE_RE,
  INVITE_DEFAULT_DAYS,
  INVITE_MAX_DAYS,
  INVITE_ROLES,
  normalizeSiteRole,
  type InviteRole,
  type SiteMemberView,
  type SiteRole,
} from './sites';
import type { D1Database } from './types';

export interface SiteInviteRow {
  code: string;
  site_id: string;
  role: string;
  created_by: string;
  expires_at: number;
  used_count: number;
  max_uses: number | null;
  revoked: number;
  created_at: number;
}

export interface SiteInviteView {
  code: string;
  site_id: string;
  role: InviteRole;
  created_by: string;
  expires_at: number;
  expired: boolean;
  used_count: number;
  max_uses: number | null;
  /** 남은 사용 횟수 — null 이면 제한 없음 */
  remaining_uses: number | null;
  created_at: number;
}

export interface InviteJoinResult {
  joined: boolean;
  already_member: boolean;
  role: SiteRole;
  site_id: string;
}

const DAY_MS = 24 * 3600 * 1000;

export function normalizeInviteCodeInput(value: unknown): string {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[\s\-_]/g, '');
}

/** 초대 코드 하나 — 헷갈리는 O·0·I·1·L 을 뺀 32글자에서 8자리 */
export function generateInviteCode(bytes?: Uint8Array): string {
  const buf = bytes && bytes.length ? bytes : crypto.getRandomValues(new Uint8Array(8));
  let out = '';
  for (let i = 0; i < buf.length; i += 1) {
    out += INVITE_CODE_ALPHABET[buf[i] % INVITE_CODE_ALPHABET.length];
  }
  return out.slice(0, 8);
}

export function inviteView(row: SiteInviteRow, now: number = Date.now()): SiteInviteView {
  const maxUses = row.max_uses === null || row.max_uses === undefined ? null : Number(row.max_uses);
  const used = Number(row.used_count) || 0;
  return {
    code: row.code,
    site_id: row.site_id,
    role: (row.role === 'client' ? 'client' : 'worker') as InviteRole,
    created_by: row.created_by,
    expires_at: Number(row.expires_at) || 0,
    expired: Number(row.expires_at) <= now,
    used_count: used,
    max_uses: maxUses,
    remaining_uses: maxUses === null ? null : Math.max(0, maxUses - used),
    created_at: Number(row.created_at) || 0,
  };
}

export function isInviteActive(row: SiteInviteRow, now: number): boolean {
  if (Number(row.revoked) === 1) return false;
  if (Number(row.expires_at) <= now) return false;
  const maxUses = row.max_uses === null || row.max_uses === undefined ? null : Number(row.max_uses);
  if (maxUses !== null && (Number(row.used_count) || 0) >= maxUses) return false;
  return true;
}

export async function listActiveInvites(db: D1Database, siteId: string, now: number): Promise<SiteInviteView[]> {
  const res = await db
    .prepare('SELECT * FROM site_invites WHERE site_id = ? AND revoked = 0 ORDER BY created_at DESC')
    .bind(siteId)
    .all<SiteInviteRow>();
  return (res.results ?? []).filter((r) => isInviteActive(r, now)).map((r) => inviteView(r, now));
}

export function normalizeInviteRole(value: unknown): InviteRole {
  const v = String(value ?? '').trim().toLowerCase();
  if (!(INVITE_ROLES as readonly string[]).includes(v)) {
    throw badRequest('초대 역할은 worker(작업자) 또는 client(발주자) 중 하나여야 해요.', { 역할: 'enum' });
  }
  return v as InviteRole;
}

export function normalizeExpiresInDays(value: unknown): number {
  if (value === undefined || value === null || value === '') return INVITE_DEFAULT_DAYS;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > INVITE_MAX_DAYS) {
    throw badRequest(`초대 기간은 1~${INVITE_MAX_DAYS}일 사이 정수로 입력해 주세요.`, { 기간: 'range' });
  }
  return n;
}

export function normalizeMaxUses(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 100) {
    throw badRequest('최대 사용 인원은 1~100 사이 정수이거나 비워 주세요.', { 인원: 'range' });
  }
  return n;
}

export async function createSiteInvite(
  db: D1Database,
  siteId: string,
  role: InviteRole,
  createdBy: string,
  expiresInDays: number,
  maxUses: number | null,
  now: number = Date.now(),
): Promise<SiteInviteView> {
  let code = '';
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const candidate = generateInviteCode();
    const exists = await db.prepare('SELECT 1 AS x FROM site_invites WHERE code = ?').bind(candidate).first<{ x: number }>();
    if (!exists) {
      code = candidate;
      break;
    }
  }
  if (!code) throw new ApiError(500, 'internal_error', '초대 코드를 만들지 못했어요. 다시 시도해 주세요.');

  const expiresAt = now + expiresInDays * DAY_MS;
  const row: SiteInviteRow = {
    code,
    site_id: siteId,
    role,
    created_by: createdBy,
    expires_at: expiresAt,
    used_count: 0,
    max_uses: maxUses,
    revoked: 0,
    created_at: now,
  };
  await db
    .prepare(
      `INSERT INTO site_invites (code, site_id, role, created_by, expires_at, used_count, max_uses, revoked, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?)`,
    )
    .bind(code, siteId, role, createdBy, expiresAt, maxUses, now)
    .run();
  return inviteView(row, now);
}

export async function revokeSiteInvite(db: D1Database, siteId: string, codeRaw: string): Promise<string> {
  const code = normalizeInviteCodeInput(codeRaw);
  if (!INVITE_CODE_RE.test(code)) throw badRequest('초대 코드 형식이 올바르지 않아요.');
  const res = await db
    .prepare('UPDATE site_invites SET revoked = 1 WHERE code = ? AND site_id = ? AND revoked = 0')
    .bind(code, siteId)
    .run();
  if (!res.meta.changes) throw notFound('초대 코드를 찾을 수 없어요.');
  return code;
}

/** 코드로 합류 — 이미 멤버면 현재 역할 그대로 */
export async function joinSiteByInvite(
  db: D1Database,
  userId: string,
  codeRaw: unknown,
  now: number = Date.now(),
): Promise<InviteJoinResult> {
  const code = normalizeInviteCodeInput(codeRaw);
  if (!INVITE_CODE_RE.test(code)) {
    throw badRequest('초대 코드는 6~8자리 영문 대문자와 숫자예요.', { 코드: 'format' });
  }
  const invite = await db.prepare('SELECT * FROM site_invites WHERE code = ?').bind(code).first<SiteInviteRow>();
  if (!invite) throw notFound('초대 코드를 찾을 수 없어요.');
  if (!isInviteActive(invite, now)) {
    throw new ApiError(410, 'invite_invalid', '만료되었거나 사용할 수 없는 초대 코드예요.');
  }
  const existing = await db
    .prepare('SELECT role FROM site_members WHERE site_id = ? AND user_id = ?')
    .bind(invite.site_id, userId)
    .first<{ role: string }>();
  if (existing) {
    return {
      joined: false,
      already_member: true,
      role: normalizeSiteRole(existing.role) ?? 'worker',
      site_id: invite.site_id,
    };
  }
  const role = normalizeInviteRole(invite.role);
  await db.batch([
    db
      .prepare('INSERT INTO site_members (site_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(invite.site_id, userId, role, now, now),
    db.prepare('UPDATE site_invites SET used_count = used_count + 1 WHERE code = ?').bind(code),
  ]);
  return { joined: true, already_member: false, role, site_id: invite.site_id };
}

export async function listSiteMembers(db: D1Database, siteId: string): Promise<SiteMemberView[]> {
  const res = await db
    .prepare(
      `SELECT m.user_id, m.role, m.created_at, COALESCE(u.name, '') AS user_name
       FROM site_members m LEFT JOIN users u ON u.id = m.user_id
       WHERE m.site_id = ?
       ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'worker' THEN 1 ELSE 2 END, m.created_at ASC`,
    )
    .bind(siteId)
    .all<{ user_id: string; role: string; created_at: number; user_name: string }>();
  return (res.results ?? []).map((m) => ({
    user_id: m.user_id,
    user_name: m.user_name || '',
    role: normalizeSiteRole(m.role) ?? 'worker',
    created_at: Number(m.created_at) || 0,
  }));
}
