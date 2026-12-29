/**
 * 라임(LAIM) 현장 노트 1~4단계 — 현장(site) 공용 도우미 (2026-12-29)
 *
 *  · sites          : 현장 하나 (이름 · 주소 · 평수 · 상태 · 기간 · 견적 금액 quote_amount)
 *  · site_members   : 현장마다 사람마다 역할 「이 현장에서 나는?」 — owner(관리자) | worker(작업자) | client(발주자)
 *  · site_splats    : 현장에 붙인 3D 스캔 링크 (job_id 하나가 한 현장에만 붙는다 · room_label 방 이름)
 *  · site_schedules : 일정 (공정 21종 · work_date/end_date · 담당자 · 메모 · 상태 todo|doing|done)
 *  · site_materials : 자재 발주 (단가·수량·금액·도착일·공정·상태 ordered|received · 거래처)
 *  · site_ledger    : 돈 원장 (income_quote | labor_pay | material_cost | client_payment | other_expense)
 *  · site_invites   : 초대 코드 (역할 worker|client · 만료 시각 · 사용 횟수 · 폐기)
 *
 *  ※ 기존 splat_jobs · splat_results · splat_uploads 는 건드리지 않는다 — 새 테이블만 추가한다.
 *  ※ ensureSitesSchema() 가 첫 요청에 같은 DDL 을 지연 실행한다 (migrations/0023_sites.sql · 0026_*.sql 과 같은 내용 · 멱등).
 *  ※ 돈 정보(견적 금액 · 지출 · 예상 이익 · 자재 단가)는 역할에 따라 API 응답에서 아예 빼서 내려준다.
 *    (money.ts 의 materialsForRole · ledger 은 owner 전용, siteSummary 는 owner 일 때만 quote_amount 를 넣는다)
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

/** 일정 상태 — 할 일 · 진행 중 · 완료 */
export const SCHEDULE_STATUSES = ['todo', 'doing', 'done'] as const;
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number];
export const SCHEDULE_STATUS_LABELS: Record<ScheduleStatus, string> = {
  todo: '할 일',
  doing: '진행 중',
  done: '완료',
};

/** 자재 발주 상태 — 발주중 · 입고완료 */
export const MATERIAL_STATUSES = ['ordered', 'received'] as const;
export type MaterialStatus = (typeof MATERIAL_STATUSES)[number];
export const MATERIAL_STATUS_LABELS: Record<MaterialStatus, string> = {
  ordered: '발주중',
  received: '입고완료',
};

/** 돈 원장 종류 — 견적(입금 확인) · 인건비/일당 · 자재비 · 발주자 입금 · 기타 지출 */
export const LEDGER_KINDS = ['income_quote', 'labor_pay', 'material_cost', 'client_payment', 'other_expense'] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];
export const LEDGER_KIND_LABELS: Record<LedgerKind, string> = {
  income_quote: '견적 · 입금 확인',
  labor_pay: '인건비 · 일당',
  material_cost: '자재비',
  client_payment: '발주자 입금',
  other_expense: '기타 지출',
};

/** 현장 초대 코드로 들어올 때 줄 수 있는 역할 (관리자 승격 초대는 없다) */
export const INVITE_ROLES = ['worker', 'client'] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

/**
 * 일정 공정 21종 — 라임 시공 공정 21종(설계 · 디자인 · 기타 제외)을 공사 순서대로.
 * 「공정 21종 기본 일정 채우기」(preset: 'auto21') 도 이 순서 · 기본 일수를 그대로 쓴다.
 *  · process_code 는 이 21종 중 하나이거나 null(직접 입력 제목만) — 앱 domain/schedules.ts 와 같은 목록.
 */
export const SCHEDULE_PROCESS_TEMPLATE: readonly { name: string; days: number }[] = [
  { name: '보양', days: 1 },
  { name: '철거', days: 2 },
  { name: '폐기물', days: 1 },
  { name: '설비', days: 2 },
  { name: '전기', days: 2 },
  { name: '미장', days: 1 },
  { name: '방수', days: 1 },
  { name: '창호', days: 1 },
  { name: '유리', days: 1 },
  { name: '목공', days: 3 },
  { name: '타일', days: 2 },
  { name: '가구', days: 2 },
  { name: '도배', days: 2 },
  { name: '필름', days: 1 },
  { name: '마루', days: 2 },
  { name: '장판', days: 1 },
  { name: '페인트', days: 1 },
  { name: '금속', days: 1 },
  { name: '에어컨', days: 1 },
  { name: '양중', days: 1 },
  { name: '청소', days: 1 },
];
export const SCHEDULE_PROCESSES: readonly string[] = SCHEDULE_PROCESS_TEMPLATE.map((p) => p.name);

/** 일정 · 자재 · 원장 · 초대 코드 길이 제한 */
export const SCHEDULE_TITLE_MAX = 60;
export const SCHEDULE_ASSIGNEE_MAX = 30;
export const SCHEDULE_MEMO_MAX = 500;
export const MATERIAL_NAME_MAX = 80;
export const MATERIAL_VENDOR_MAX = 60;
export const MATERIAL_MEMO_MAX = 300;
export const LEDGER_TITLE_MAX = 60;
export const LEDGER_MEMO_MAX = 300;
export const LEDGER_MAX_AMOUNT = 9_999_999_999;
export const INVITE_CODE_RE = /^[A-Z0-9]{6,8}$/;
export const INVITE_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const INVITE_DEFAULT_DAYS = 7;
export const INVITE_MAX_DAYS = 90;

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
  /** 견적 금액 (정수 원 · null 허용) — ALTER 로 나중에 붙은 컬럼이라 undefined 일 수 있다 */
  quote_amount?: number | null;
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
  /** 이 현장의 일정 개수 (개요 타일 · 목록 뱃지용) */
  schedule_count: number;
  /** 견적 금액 — 관리자(owner)에게만 내려준다 (작업자·발주자 응답에는 키 자체가 없다) */
  quote_amount?: number | null;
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

const KST_OFFSET_MS = 9 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

/** 오늘의 KST 날짜 'YYYY-MM-DD' */
export function kstTodayYmd(now: number = Date.now()): string {
  const d = new Date(now + KST_OFFSET_MS);
  const p = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** 이번 달 KST 'YYYY-MM' */
export function kstMonthKey(now: number = Date.now()): string {
  return kstTodayYmd(now).slice(0, 7);
}

/** 'YYYY-MM-DD' 에 days 를 더한 'YYYY-MM-DD' (음수도 가능) */
export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map((p) => Number(p));
  const t = Date.UTC(y, m - 1, d) + days * DAY_MS;
  const dt = new Date(t);
  const p = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`;
}

/** 'YYYY-MM' 인지 — 아니면 400 */
export function validateMonthKey(value: unknown, label = '월'): string {
  const s = String(value ?? '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) {
    throw badRequest(`${label}은 2026-12 처럼 YYYY-MM 형식으로 입력해 주세요.`, { [label]: 'format' });
  }
  return s;
}

/** 'YYYY-MM' 의 마지막 날 'YYYY-MM-DD' */
export function monthLastYmd(month: string): string {
  const [y, m] = month.split('-').map((p) => Number(p));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${last < 10 ? `0${last}` : `${last}`}`;
}

/** 일정 · 자재 · 원장의 공정 코드 — 21종 중 하나, 빈 값이면 null, 모르는 값이면 400 */
export function normalizeProcessCode(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (!SCHEDULE_PROCESSES.includes(s)) {
    throw badRequest(`공정은 ${SCHEDULE_PROCESSES.join(' · ')} 중 하나이거나 비워 주세요.`, { 공정: 'enum' });
  }
  return s;
}

/** 견적 금액 — 빈 값/null 은 null, 0 이상 정수 원 */
export function normalizeQuoteAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > LEDGER_MAX_AMOUNT) {
    throw badRequest('금액은 0 이상의 정수 원으로 입력해 주세요.', { 금액: 'range' });
  }
  return n;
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

async function ensureSitesQuoteColumn(db: D1Database): Promise<void> {
  try {
    const res = await db.prepare('PRAGMA table_info(sites)').all<{ name: string }>();
    const has = (res.results ?? []).some((c) => c.name === 'quote_amount');
    if (!has) {
      try {
        await db.prepare('ALTER TABLE sites ADD COLUMN quote_amount INTEGER').run();
      } catch {
        // 다른 요청이 먼저 추가했을 수 있다
      }
    }
  } catch {
    // sites 테이블이 아직 없으면 아래 CREATE TABLE 이 만든다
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
        quote_amount INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    )
    .run();
  await ensureSitesQuoteColumn(db);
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

  // ── 2단계: 일정 ──
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS site_schedules (
        id TEXT PRIMARY KEY,
        site_id TEXT NOT NULL,
        title TEXT NOT NULL,
        process_code TEXT,
        work_date TEXT NOT NULL,
        end_date TEXT NOT NULL DEFAULT '',
        assignee_name TEXT NOT NULL DEFAULT '',
        memo TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'todo',
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    )
    .run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_site_schedules_site ON site_schedules(site_id, work_date, created_at)').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_site_schedules_date ON site_schedules(work_date)').run();

  // ── 3단계: 자재 발주 · 돈 원장 ──
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS site_materials (
        id TEXT PRIMARY KEY,
        site_id TEXT NOT NULL,
        name TEXT NOT NULL,
        unit_price INTEGER NOT NULL DEFAULT 0,
        qty REAL NOT NULL DEFAULT 1,
        amount INTEGER NOT NULL DEFAULT 0,
        arrival_date TEXT NOT NULL DEFAULT '',
        process_code TEXT,
        status TEXT NOT NULL DEFAULT 'ordered',
        vendor TEXT NOT NULL DEFAULT '',
        memo TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    )
    .run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_site_materials_site ON site_materials(site_id, created_at)').run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS site_ledger (
        id TEXT PRIMARY KEY,
        site_id TEXT NOT NULL,
        user_id TEXT,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        amount INTEGER NOT NULL DEFAULT 0,
        work_date TEXT NOT NULL DEFAULT '',
        schedule_id TEXT,
        paid INTEGER NOT NULL DEFAULT 0,
        memo TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    )
    .run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_site_ledger_site ON site_ledger(site_id, work_date, created_at)').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_site_ledger_user ON site_ledger(user_id, work_date)').run();

  // ── 4단계: 초대 코드 ──
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS site_invites (
        code TEXT PRIMARY KEY,
        site_id TEXT NOT NULL,
        role TEXT NOT NULL,
        created_by TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0,
        max_uses INTEGER,
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      )`,
    )
    .run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_site_invites_site ON site_invites(site_id, created_at DESC)').run();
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

export async function countSiteSchedules(db: D1Database, siteIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (siteIds.length === 0) return out;
  for (let i = 0; i < siteIds.length; i += 50) {
    const chunk = siteIds.slice(i, i + 50);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await db
      .prepare(`SELECT site_id, COUNT(*) AS n FROM site_schedules WHERE site_id IN (${placeholders}) GROUP BY site_id`)
      .bind(...chunk)
      .all<{ site_id: string; n: number }>();
    for (const row of res.results ?? []) out.set(row.site_id, Number(row.n) || 0);
  }
  return out;
}

export function siteSummary(
  site: SiteRow,
  role: SiteRole,
  splatCount: number,
  scheduleCount: number = 0,
): SiteSummaryView {
  const summary: SiteSummaryView = {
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
    schedule_count: scheduleCount,
    created_at: Number(site.created_at) || 0,
    updated_at: Number(site.updated_at) || 0,
  };
  // 견적 금액은 관리자에게만 — 작업자·발주자 응답에는 키 자체를 넣지 않는다
  if (role === 'owner') {
    summary.quote_amount = site.quote_amount === null || site.quote_amount === undefined ? null : Number(site.quote_amount);
  }
  return summary;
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
  const scheduleCountMap = await countSiteSchedules(db, [site.id]);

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
    ...siteSummary(site, role, countMap.get(site.id) ?? 0, scheduleCountMap.get(site.id) ?? 0),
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
