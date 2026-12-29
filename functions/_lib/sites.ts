/**
 * 라임(LAIM) 현장 노트 1단계 — 현장(site) 공용 도우미 (2026-12-29)
 *
 *  · sites        : 현장 하나 (이름 · 주소 · 평수 · 상태 · 기간) — 만든 사람(owner_user_id)이 관리자
 *  · site_members : 현장마다 사람마다 역할 「이 현장에서 나는?」 — owner(관리자) | worker(작업자) | client(발주자)
 *  · site_splats  : 현장에 붙인 3D 스캔 링크 (job_id 하나가 한 현장에만 붙는다 · room_label 방 이름)
 *
 *  ※ 기존 splat_jobs · splat_results · splat_uploads 는 건드리지 않는다 — 새 테이블만 추가한다.
 *  ※ ensureSitesSchema() 가 첫 요청에 같은 DDL 을 지연 실행한다 (migrations/0023_sites.sql 과 같은 내용 · 멱등).
 *  ※ 돈(견적·지출·예상 이익)은 1단계에는 값 자체가 없다. 돈 탭은 관리자(owner)에게만 보이고,
 *    API 도 role 이 owner 일 때만 can_see_money:true 를 내려준다 (작업자·발주자에게는 돈 정보를 내려주지 않는다).
 */
import { randomHex } from './auth';
import { ApiError, badRequest, forbidden, notFound } from './http';
import { isSplatJobId } from './splat';
import type { D1Database } from './types';

export const SITE_STATUSES = ['active', 'quote', 'closed'] as const;
export type SiteStatus = (typeof SITE_STATUSES)[number];

/** active = 진행 중 · quote = 견적 · closed = 마감 */
export const SITE_STATUS_LABELS: Record<SiteStatus, string> = {
  active: '진행 중',
  quote: '견적',
  closed: '마감',
};

export const SITE_ROLES = ['owner', 'worker', 'client'] as const;
export type SiteRole = (typeof SITE_ROLES)[number];

export const SITE_TITLE_MAX = 60;
export const SITE_ADDRESS_MAX = 120;
export const SITE_ROOM_LABEL_MAX = 30;
/** 평수 상한 — 실수로 큰 숫자가 들어오는 것만 막는 넉넉한 값 */
export const SITE_AREA_MAX = 5000;
export const SITE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const SITE_ID_RE = /^[0-9a-f]{24}$/;

export interface SiteRow {
  id: string;
  owner_user_id: string;
  title: string;
  address: string;
  area_pyeong: number | null;
  status: string;
  start_date: string;
  end_date: string;
  created_at: number;
  updated_at: number;
}

export interface SiteMemberRow {
  site_id: string;
  user_id: string;
  role: string;
  created_at: number;
  updated_at: number;
}

export interface SiteMemberView {
  user_id: string;
  user_name: string;
  role: SiteRole;
  created_at: number;
}

export interface SiteSplatRow {
  job_id: string;
  site_id: string;
  room_label: string;
  added_by: string | null;
  created_at: number;
  updated_at: number;
}

interface SiteSplatDetailRaw {
  job_id: string;
  room_label: string;
  attached_at: number;
  added_by: string | null;
  quality: string | null;
  frames: number | null;
  job_status: string | null;
  finished_at: number | null;
  gaussians: number | null;
  stored_at: number | null;
  splat_bytes: number | null;
}

export interface SiteSplatView {
  job_id: string;
  room_label: string;
  title: string;
  attached_at: number;
  added_by: string | null;
  quality: string | null;
  frames: number;
  /** done | queued | running | failed — 결과가 보관돼 있으면 done */
  status: string;
  gaussians: number | null;
  stored: boolean;
  finished_at: number | null;
}

export interface SiteCounts {
  splats: number;
  /** 도면 · 견적 · 발주는 뒤 단계 — 1단계에는 항상 0 */
  drawings: number;
  quotes: number;
  orders: number;
}

export interface SiteSummaryView {
  id: string;
  title: string;
  address: string;
  area_pyeong: number | null;
  status: SiteStatus;
  start_date: string;
  end_date: string;
  role: SiteRole;
  owner_user_id: string;
  counts: SiteCounts;
  created_at: number;
  updated_at: number;
}

export interface SiteDetailView extends SiteSummaryView {
  /** 관리자만 돈 탭(견적·지출·예상 이익)을 본다 */
  can_see_money: boolean;
  members: SiteMemberView[];
  splats: SiteSplatView[];
}

export function isSiteId(value: string): boolean {
  return SITE_ID_RE.test(value);
}

export function newSiteId(): string {
  return randomHex(12);
}

export function normalizeSiteStatus(value: unknown): SiteStatus {
  const v = String(value ?? '').trim().toLowerCase();
  return (SITE_STATUSES as readonly string[]).includes(v) ? (v as SiteStatus) : 'active';
}

export function normalizeSiteRole(value: unknown): SiteRole | null {
  const v = String(value ?? '').trim().toLowerCase();
  return (SITE_ROLES as readonly string[]).includes(v) ? (v as SiteRole) : null;
}

/** YYYY-MM-DD — 빈 값은 '' (기간 미정). 형식·날짜가 틀리면 400 */
export function validateSiteDate(value: unknown, label: string): string {
  const s = String(value ?? '').trim();
  if (!s) return '';
  if (!SITE_DATE_RE.test(s)) {
    throw badRequest(`${label}은 2026-12-29 처럼 YYYY-MM-DD 형식으로 입력해 주세요.`, { [label]: 'format' });
  }
  const [y, m, d] = s.split('-').map((part) => Number(part));
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw badRequest(`${label}이 올바른 날짜가 아니에요.`, { [label]: 'date' });
  }
  return s;
}

/** 평수 — 빈 값은 null. 0보다 크고 SITE_AREA_MAX 이하 (소수 한 자리까지) */
export function normalizeAreaPyeong(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n) || n <= 0 || n > SITE_AREA_MAX) {
    throw badRequest(`평수는 0보다 크고 ${SITE_AREA_MAX} 이하로 입력해 주세요.`, { 평수: 'range' });
  }
  return Math.round(n * 10) / 10;
}

export function checkSitePeriod(startDate: string, endDate: string): void {
  if (startDate && endDate && startDate > endDate) {
    throw badRequest('시작일이 종료일보다 늦을 수 없어요.', { start_date: 'order' });
  }
}

export async function ensureSitesSchema(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS sites (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        address TEXT NOT NULL DEFAULT '',
        area_pyeong REAL,
        status TEXT NOT NULL DEFAULT 'active',
        start_date TEXT NOT NULL DEFAULT '',
        end_date TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    )
    .run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_sites_owner ON sites(owner_user_id, updated_at DESC)').run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS site_members (
        site_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'worker',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (site_id, user_id)
      )`,
    )
    .run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_site_members_user ON site_members(user_id, site_id)').run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS site_splats (
        job_id TEXT PRIMARY KEY,
        site_id TEXT NOT NULL,
        room_label TEXT NOT NULL DEFAULT '',
        added_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    )
    .run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_site_splats_site ON site_splats(site_id, created_at DESC)').run();
}

export async function getSiteRow(db: D1Database, id: string): Promise<SiteRow | null> {
  return db.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
}

export async function getSiteMembership(
  db: D1Database,
  siteId: string,
  userId: string,
): Promise<SiteMemberRow | null> {
  return db
    .prepare('SELECT * FROM site_members WHERE site_id = ? AND user_id = ?')
    .bind(siteId, userId)
    .first<SiteMemberRow>();
}

/** 이 현장의 사람인지 확인 — 아니면 404 (다른 사람 현장의 존재 여부를 알려 주지 않는다) */
export async function requireSiteMember(
  db: D1Database,
  siteId: string,
  userId: string,
): Promise<{ site: SiteRow; member: SiteMemberRow; role: SiteRole }> {
  if (!isSiteId(siteId)) throw notFound('현장을 찾을 수 없어요.');
  const site = await getSiteRow(db, siteId);
  if (!site) throw notFound('현장을 찾을 수 없어요.');
  const member = await getSiteMembership(db, siteId, userId);
  if (!member) throw notFound('현장을 찾을 수 없어요.');
  const role = normalizeSiteRole(member.role) ?? 'worker';
  return { site, member, role };
}

/** 허용된 역할(owner | worker …)만 통과 — 아니면 403 */
export function requireSiteRole(role: SiteRole, allowed: readonly SiteRole[], message: string): void {
  if (!allowed.includes(role)) throw forbidden(message);
}

export async function countSiteSplats(db: D1Database, siteIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (siteIds.length === 0) return out;
  // D1 바인딩 한도(100) — 현장 목록은 한 번에 50개까지만 세도록 나눠 조회한다
  for (let i = 0; i < siteIds.length; i += 50) {
    const chunk = siteIds.slice(i, i + 50);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await db
      .prepare(`SELECT site_id, COUNT(*) AS n FROM site_splats WHERE site_id IN (${placeholders}) GROUP BY site_id`)
      .bind(...chunk)
      .all<{ site_id: string; n: number }>();
    for (const row of res.results ?? []) out.set(row.site_id, Number(row.n) || 0);
  }
  return out;
}

export function siteSummary(site: SiteRow, role: SiteRole, splatCount: number): SiteSummaryView {
  return {
    id: site.id,
    title: site.title,
    address: site.address ?? '',
    area_pyeong: site.area_pyeong === null || site.area_pyeong === undefined ? null : Number(site.area_pyeong),
    status: normalizeSiteStatus(site.status),
    start_date: site.start_date ?? '',
    end_date: site.end_date ?? '',
    role,
    owner_user_id: site.owner_user_id,
    counts: { splats: splatCount, drawings: 0, quotes: 0, orders: 0 },
    created_at: Number(site.created_at) || 0,
    updated_at: Number(site.updated_at) || 0,
  };
}

export async function listSiteDetails(db: D1Database, site: SiteRow, role: SiteRole): Promise<SiteDetailView> {
  const memberRes = await db
    .prepare(
      `SELECT m.user_id, m.role, m.created_at, COALESCE(u.name, '') AS user_name
       FROM site_members m LEFT JOIN users u ON u.id = m.user_id
       WHERE m.site_id = ?
       ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'worker' THEN 1 ELSE 2 END, m.created_at ASC`,
    )
    .bind(site.id)
    .all<{ user_id: string; role: string; created_at: number; user_name: string }>();
  const splatRes = await db
    .prepare(
      `SELECT sp.job_id, sp.room_label, sp.created_at AS attached_at, sp.added_by,
              j.quality AS quality, j.frames AS frames, j.status AS job_status, j.finished_at AS finished_at,
              r.gaussians AS gaussians, r.stored_at AS stored_at, r.splat_bytes AS splat_bytes
       FROM site_splats sp
       LEFT JOIN splat_jobs j ON j.job_id = sp.job_id
       LEFT JOIN splat_results r ON r.job_id = sp.job_id
       WHERE sp.site_id = ?
       ORDER BY sp.created_at DESC`,
    )
    .bind(site.id)
    .all<SiteSplatDetailRaw>();
  const countMap = await countSiteSplats(db, [site.id]);

  const members: SiteMemberView[] = (memberRes.results ?? []).map((m) => ({
    user_id: m.user_id,
    user_name: m.user_name || '',
    role: normalizeSiteRole(m.role) ?? 'worker',
    created_at: Number(m.created_at) || 0,
  }));

  const splats: SiteSplatView[] = (splatRes.results ?? []).map((s) => {
    const stored = !!(s.stored_at && Number(s.stored_at) > 0);
    const status = stored ? 'done' : String(s.job_status ?? '') || 'queued';
    return {
      job_id: s.job_id,
      room_label: s.room_label ?? '',
      title: s.room_label ? s.room_label : '3D 스캔',
      attached_at: Number(s.attached_at) || 0,
      added_by: s.added_by ?? null,
      quality: s.quality || null,
      frames: Number(s.frames) || 0,
      status,
      gaussians: s.gaussians === null || s.gaussians === undefined ? null : Number(s.gaussians),
      stored,
      finished_at: s.finished_at ? Number(s.finished_at) : stored ? Number(s.stored_at) : null,
    };
  });

  return {
    ...siteSummary(site, role, countMap.get(site.id) ?? 0),
    can_see_money: role === 'owner',
    members,
    splats,
  };
}

/** 3D 스캔이 실제로 존재하는 잡인지 (splat_jobs 또는 보관된 결과 splat_results) */
export async function splatJobExists(db: D1Database, jobId: string): Promise<boolean> {
  if (!isSplatJobId(jobId)) return false;
  const row = await db
    .prepare('SELECT 1 AS x FROM splat_jobs WHERE job_id = ? UNION SELECT 1 AS x FROM splat_results WHERE job_id = ? LIMIT 1')
    .bind(jobId, jobId)
    .first<{ x: number }>();
  return !!row;
}

export function siteNotFound(): ApiError {
  return notFound('현장을 찾을 수 없어요.');
}
