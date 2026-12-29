/**
 * 현장 노트 3단계 — 자재 발주(site_materials) · 돈 원장(site_ledger) · 내 지갑 도우미 (2026-12-29)
 *
 *  · 자재 발주: 이름 · 단가 · 수량 · 금액(단가×수량) · 도착일 · 공정 · 상태(ordered 발주중 | received 입고완료) · 거래처 · 메모
 *      - 관리자(owner): 전체(단가·금액·거래처 포함) 조회/추가/편집/삭제
 *      - 작업자(worker): name · arrival_date · process_code · status 만 조회/추가/편집 (단가·금액·거래처·메모는 응답에서 아예 뺀다)
 *      - 발주자(client): 접근 불가 (라우트에서 403)
 *  · 돈 원장: income_quote | labor_pay | material_cost | client_payment | other_expense — 관리자 전용
 *      - 요약: 견적 금액 − 자재합 − 인건비/기타지출 = 예상 이익
 *  · 내 지갑(GET /api/my/wallet): 역할(행위)에 따라 보이는 내역이 다르다
 *      - 관리자 현장: 받을 돈(견적 금액) · 받은 돈(발주자 입금) · 나갈 돈(자재+인건비+기타)
 *      - 작업자 현장: 내게 배정된(user_id = 나) 일당·정산 내역만 (입금 완료/대기 토글 가능)
 *      - 발주자 현장: 발주자 입금(client_payment) 내역만 (낼 돈 / 입금한 돈)
 */
import { badRequest } from './http';
import {
  LEDGER_KINDS,
  LEDGER_MAX_AMOUNT,
  MATERIAL_STATUSES,
  normalizeProcessCode,
  validateSiteDate,
  type LedgerKind,
  type MaterialStatus,
  type SiteRole,
  type SiteRow,
} from './sites';
import type { D1Database } from './types';

/* ───────────────────────── 자재 발주 ───────────────────────── */

export interface SiteMaterialRow {
  id: string;
  site_id: string;
  name: string;
  unit_price: number;
  qty: number;
  amount: number;
  arrival_date: string;
  process_code: string | null;
  status: string;
  vendor: string;
  memo: string;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export interface SiteMaterialFullView {
  id: string;
  site_id: string;
  name: string;
  unit_price: number;
  qty: number;
  amount: number;
  arrival_date: string;
  process_code: string | null;
  status: MaterialStatus;
  vendor: string;
  memo: string;
  created_by: string;
  created_at: number;
  updated_at: number;
}

/** 작업자에게 내려주는 자재 — 이름 · 도착일 · 공정 · 상태만 (단가·금액·거래처·메모 없음) */
export interface SiteMaterialWorkerView {
  id: string;
  site_id: string;
  name: string;
  arrival_date: string;
  process_code: string | null;
  status: MaterialStatus;
  created_at: number;
  updated_at: number;
}

export function normalizeMaterialStatus(value: unknown, fallback: MaterialStatus = 'ordered'): MaterialStatus {
  const v = String(value ?? '').trim().toLowerCase();
  return (MATERIAL_STATUSES as readonly string[]).includes(v) ? (v as MaterialStatus) : fallback;
}

export function materialFullView(row: SiteMaterialRow): SiteMaterialFullView {
  return {
    id: row.id,
    site_id: row.site_id,
    name: row.name,
    unit_price: Number(row.unit_price) || 0,
    qty: Number(row.qty) || 0,
    amount: Number(row.amount) || 0,
    arrival_date: row.arrival_date ?? '',
    process_code: row.process_code || null,
    status: normalizeMaterialStatus(row.status),
    vendor: row.vendor ?? '',
    memo: row.memo ?? '',
    created_by: row.created_by,
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

export function materialWorkerView(row: SiteMaterialRow): SiteMaterialWorkerView {
  return {
    id: row.id,
    site_id: row.site_id,
    name: row.name,
    arrival_date: row.arrival_date ?? '',
    process_code: row.process_code || null,
    status: normalizeMaterialStatus(row.status),
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

/** 역할에 맞는 자재 목록 — owner 만 단가·금액·거래처·메모를 본다 */
export function materialsForRole(
  rows: SiteMaterialRow[],
  role: SiteRole,
): { materials: (SiteMaterialFullView | SiteMaterialWorkerView)[]; total?: number } {
  if (role === 'owner') {
    const materials = rows.map(materialFullView);
    return { materials, total: materials.reduce((s, m) => s + (Number(m.amount) || 0), 0) };
  }
  return { materials: rows.map(materialWorkerView) };
}

/** 자재 단가 — 0 이상 정수 원 */
export function validateMaterialPrice(value: unknown, name = '단가'): number {
  if (value === undefined || value === null || value === '') return 0;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > LEDGER_MAX_AMOUNT) {
    throw badRequest(`${name}은 0 이상의 정수 원으로 입력해 주세요.`, { [name]: 'range' });
  }
  return n;
}

/** 자재 수량 — 0보다 큰 수 (소수 셋째 자리까지) */
export function validateMaterialQty(value: unknown): number {
  if (value === undefined || value === null || value === '') return 1;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) {
    throw badRequest('수량은 0보다 큰 숫자로 입력해 주세요.', { 수량: 'range' });
  }
  return Math.round(n * 1000) / 1000;
}

export function materialAmount(unitPrice: number, qty: number): number {
  return Math.round((Number(unitPrice) || 0) * (Number(qty) || 0));
}

export async function listSiteMaterials(db: D1Database, siteId: string): Promise<SiteMaterialRow[]> {
  const res = await db
    .prepare('SELECT * FROM site_materials WHERE site_id = ? ORDER BY created_at DESC')
    .bind(siteId)
    .all<SiteMaterialRow>();
  return res.results ?? [];
}

export async function getSiteMaterial(db: D1Database, siteId: string, materialId: string): Promise<SiteMaterialRow | null> {
  return db
    .prepare('SELECT * FROM site_materials WHERE site_id = ? AND id = ?')
    .bind(siteId, materialId)
    .first<SiteMaterialRow>();
}

/* ───────────────────────── 돈 원장 ───────────────────────── */

export interface SiteLedgerRow {
  id: string;
  site_id: string;
  user_id: string | null;
  kind: string;
  title: string;
  amount: number;
  work_date: string;
  schedule_id: string | null;
  paid: number;
  memo: string;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export interface SiteLedgerView {
  id: string;
  site_id: string;
  user_id: string | null;
  user_name: string;
  kind: LedgerKind;
  title: string;
  amount: number;
  work_date: string;
  schedule_id: string | null;
  paid: boolean;
  memo: string;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export interface SiteMoneySummary {
  /** 견적 금액 (받을 돈) */
  quote_amount: number;
  /** 자재 합계 (site_materials.amount 합) */
  material_total: number;
  /** 인건비 · 일당 합계 (ledger kind = labor_pay) */
  labor_total: number;
  /** 기타 지출 합계 (material_cost + other_expense) */
  other_total: number;
  /** 지출 합계 = 자재 + 인건비 + 기타 */
  expense_total: number;
  /** 남은 예산 = 견적 금액 − 지출 */
  remaining_budget: number;
  /** 예상 이익 = 견적 금액 − 지출 */
  expected_profit: number;
  /** 발주자 입금 합계 (ledger kind = client_payment) */
  client_paid_total: number;
  /** 받을 돈 잔액 = 견적 금액 − 발주자 입금 */
  receivable: number;
  material_count: number;
  entry_count: number;
}

export function normalizeLedgerKind(value: unknown, fallback: LedgerKind = 'other_expense'): LedgerKind {
  const v = String(value ?? '').trim().toLowerCase();
  return (LEDGER_KINDS as readonly string[]).includes(v) ? (v as LedgerKind) : fallback;
}

export function validateLedgerAmount(value: unknown, name = '금액'): number {
  if (value === undefined || value === null || value === '') {
    throw badRequest(`${name}을(를) 입력해 주세요.`, { [name]: 'required' });
  }
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > LEDGER_MAX_AMOUNT) {
    throw badRequest(`${name}은 0 이상의 정수 원으로 입력해 주세요.`, { [name]: 'range' });
  }
  return n;
}

export function normalizePaid(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null) return fallback;
  return value === true || value === 1 || value === '1' || value === 'true';
}

export function ledgerView(row: SiteLedgerRow, userName = ''): SiteLedgerView {
  return {
    id: row.id,
    site_id: row.site_id,
    user_id: row.user_id ?? null,
    user_name: userName || '',
    kind: normalizeLedgerKind(row.kind),
    title: row.title,
    amount: Number(row.amount) || 0,
    work_date: row.work_date ?? '',
    schedule_id: row.schedule_id ?? null,
    paid: Number(row.paid) === 1,
    memo: row.memo ?? '',
    created_by: row.created_by,
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

export async function listSiteLedger(db: D1Database, siteId: string): Promise<SiteLedgerView[]> {
  const res = await db
    .prepare(
      `SELECT l.*, COALESCE(u.name, '') AS user_name
       FROM site_ledger l LEFT JOIN users u ON u.id = l.user_id
       WHERE l.site_id = ?
       ORDER BY COALESCE(NULLIF(l.work_date, ''), '9999-99-99') ASC, l.created_at ASC`,
    )
    .bind(siteId)
    .all<SiteLedgerRow & { user_name: string }>();
  return (res.results ?? []).map((r) => ledgerView(r, r.user_name));
}

export async function getSiteLedgerRow(db: D1Database, siteId: string, entryId: string): Promise<SiteLedgerRow | null> {
  return db
    .prepare('SELECT * FROM site_ledger WHERE site_id = ? AND id = ?')
    .bind(siteId, entryId)
    .first<SiteLedgerRow>();
}

/** 현장 돈 요약 — 견적 금액 − 자재합 − 인건비/기타지출 = 예상 이익 */
export async function computeSiteMoneySummary(db: D1Database, site: SiteRow): Promise<SiteMoneySummary> {
  const matRes = await db
    .prepare('SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS n FROM site_materials WHERE site_id = ?')
    .bind(site.id)
    .first<{ total: number; n: number }>();
  const ledRes = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN kind = 'labor_pay' THEN amount ELSE 0 END), 0) AS labor,
         COALESCE(SUM(CASE WHEN kind IN ('material_cost', 'other_expense') THEN amount ELSE 0 END), 0) AS other,
         COALESCE(SUM(CASE WHEN kind = 'client_payment' THEN amount ELSE 0 END), 0) AS client_paid,
         COUNT(*) AS n
       FROM site_ledger WHERE site_id = ?`,
    )
    .bind(site.id)
    .first<{ labor: number; other: number; client_paid: number; n: number }>();

  const quote = Number(site.quote_amount) || 0;
  const materialTotal = Number(matRes?.total) || 0;
  const laborTotal = Number(ledRes?.labor) || 0;
  const otherTotal = Number(ledRes?.other) || 0;
  const expenseTotal = materialTotal + laborTotal + otherTotal;
  const clientPaid = Number(ledRes?.client_paid) || 0;

  return {
    quote_amount: quote,
    material_total: materialTotal,
    labor_total: laborTotal,
    other_total: otherTotal,
    expense_total: expenseTotal,
    remaining_budget: quote - expenseTotal,
    expected_profit: quote - expenseTotal,
    client_paid_total: clientPaid,
    receivable: quote - clientPaid,
    material_count: Number(matRes?.n) || 0,
    entry_count: Number(ledRes?.n) || 0,
  };
}

/* ───────────────────────── 내 지갑 (행위 기반) ───────────────────────── */

export interface WalletEntry {
  id: string;
  site_id: string;
  site_name: string;
  role: SiteRole;
  kind: LedgerKind;
  title: string;
  amount: number;
  work_date: string;
  paid: boolean;
  memo: string;
  user_id: string | null;
  user_name: string;
  is_mine: boolean;
  /** 입금 완료/대기 토글을 이 화면에서 바꿀 수 있는지 (관리자 또는 내 명의 행) */
  can_toggle_paid: boolean;
}

export interface WalletSiteRollup {
  site_id: string;
  site_name: string;
  role: SiteRole;
  entry_count: number;
  quote_amount?: number;
  receivable?: number;
  collected?: number;
  payable?: number;
  material_total?: number;
  my_labor_total?: number;
  my_labor_paid?: number;
  my_labor_unpaid?: number;
  client_paid?: number;
  client_due?: number;
}

export interface WalletSummary {
  /** 관리자 현장 — 받을 돈 (견적 금액 합) */
  receivable: number;
  /** 관리자 현장 — 이번 달 받은 돈 (발주자 입금 합) */
  collected: number;
  /** 관리자 현장 — 이번 달 나갈 돈 (자재 + 인건비 + 기타) */
  payable: number;
  /** 관리자 현장 — 이번 달 자재 합 (payable 에 포함) */
  material_total: number;
  /** 작업자 현장 — 내 일당 합계 */
  my_labor_total: number;
  my_labor_paid: number;
  my_labor_unpaid: number;
  /** 발주자 현장 — 이번 달 입금한 돈 */
  client_paid: number;
  /** 발주자 현장 — 이번 달 낼 돈 (미입금) */
  client_due: number;
  entry_count: number;
}

export interface WalletResponse {
  ok: true;
  month: string;
  summary: WalletSummary;
  sites: WalletSiteRollup[];
  entries: WalletEntry[];
  by_date: Record<string, WalletEntry[]>;
}

export async function getMyWallet(db: D1Database, userId: string, month: string): Promise<WalletResponse> {
  const memberRes = await db
    .prepare(
      `SELECT m.site_id, m.role, s.title, s.quote_amount
       FROM site_members m JOIN sites s ON s.id = m.site_id
       WHERE m.user_id = ?
       ORDER BY CASE s.status WHEN 'active' THEN 0 WHEN 'quote' THEN 1 ELSE 2 END, s.updated_at DESC`,
    )
    .bind(userId)
    .all<{ site_id: string; role: string; title: string; quote_amount: number | null }>();
  const memberships = memberRes.results ?? [];
  const roleBySite = new Map<string, SiteRole>();
  const nameBySite = new Map<string, string>();
  for (const m of memberships) {
    roleBySite.set(m.site_id, (m.role === 'owner' || m.role === 'client' ? m.role : 'worker') as SiteRole);
    nameBySite.set(m.site_id, m.title);
  }

  // 이번 달 원장 내역 (work_date 가 있으면 그 달, 없으면 만든 시각의 KST 달)
  const ledRes = await db
    .prepare(
      `SELECT l.*, s.title AS site_title, m.role AS my_role, COALESCE(u.name, '') AS user_name
       FROM site_ledger l
       JOIN sites s ON s.id = l.site_id
       JOIN site_members m ON m.site_id = l.site_id AND m.user_id = ?
       LEFT JOIN users u ON u.id = l.user_id
       WHERE substr(CASE WHEN l.work_date <> '' THEN l.work_date
                         ELSE date(l.created_at / 1000 + 32400, 'unixepoch') END, 1, 7) = ?
       ORDER BY COALESCE(NULLIF(l.work_date, ''), date(l.created_at / 1000 + 32400, 'unixepoch')) ASC, l.created_at ASC`,
    )
    .bind(userId, month)
    .all<SiteLedgerRow & { site_title: string; my_role: string; user_name: string }>();

  // 관리자 현장의 이번 달 자재 합 (도착일이 있으면 그 달, 없으면 만든 시각의 KST 달)
  const materialBySite = new Map<string, { total: number; n: number }>();
  const ownerSiteIds = memberships.filter((m) => m.role === 'owner').map((m) => m.site_id);
  for (let i = 0; i < ownerSiteIds.length; i += 50) {
    const chunk = ownerSiteIds.slice(i, i + 50);
    const placeholders = chunk.map(() => '?').join(',');
    const matRes = await db
      .prepare(
        `SELECT site_id, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS n
         FROM site_materials
         WHERE site_id IN (${placeholders})
           AND substr(CASE WHEN arrival_date <> '' THEN arrival_date
                           ELSE date(created_at / 1000 + 32400, 'unixepoch') END, 1, 7) = ?
         GROUP BY site_id`,
      )
      .bind(...chunk, month)
      .all<{ site_id: string; total: number; n: number }>();
    for (const r of matRes.results ?? []) materialBySite.set(r.site_id, { total: Number(r.total) || 0, n: Number(r.n) || 0 });
  }

  const summary: WalletSummary = {
    receivable: 0,
    collected: 0,
    payable: 0,
    material_total: 0,
    my_labor_total: 0,
    my_labor_paid: 0,
    my_labor_unpaid: 0,
    client_paid: 0,
    client_due: 0,
    entry_count: 0,
  };

  const rollups = new Map<string, WalletSiteRollup>();
  for (const m of memberships) {
    const role = roleBySite.get(m.site_id) ?? 'worker';
    const rollup: WalletSiteRollup = {
      site_id: m.site_id,
      site_name: m.title,
      role,
      entry_count: 0,
    };
    if (role === 'owner') {
      rollup.quote_amount = Number(m.quote_amount) || 0;
      rollup.receivable = rollup.quote_amount;
      rollup.collected = 0;
      rollup.payable = 0;
      rollup.material_total = materialBySite.get(m.site_id)?.total ?? 0;
      summary.receivable += rollup.quote_amount;
      summary.material_total += rollup.material_total;
      summary.payable += rollup.material_total;
      rollup.payable += rollup.material_total;
    } else if (role === 'worker') {
      rollup.my_labor_total = 0;
      rollup.my_labor_paid = 0;
      rollup.my_labor_unpaid = 0;
    } else {
      rollup.client_paid = 0;
      rollup.client_due = 0;
    }
    rollups.set(m.site_id, rollup);
  }

  const entries: WalletEntry[] = [];
  for (const row of ledRes.results ?? []) {
    const role = (row.my_role === 'owner' || row.my_role === 'client' ? row.my_role : 'worker') as SiteRole;
    const isMine = !!row.user_id && row.user_id === userId;
    // 역할별로 보이는 내역이 다르다 — 작업자는 내 명의 행만, 발주자는 발주자 입금만
    if (role === 'worker' && !isMine) continue;
    if (role === 'client' && row.kind !== 'client_payment') continue;

    const entry: WalletEntry = {
      id: row.id,
      site_id: row.site_id,
      site_name: row.site_title || nameBySite.get(row.site_id) || '',
      role,
      kind: normalizeLedgerKind(row.kind),
      title: row.title,
      amount: Number(row.amount) || 0,
      work_date: row.work_date ?? '',
      paid: Number(row.paid) === 1,
      memo: row.memo ?? '',
      user_id: row.user_id ?? null,
      user_name: row.user_name || '',
      is_mine: isMine,
      can_toggle_paid: role === 'owner' || isMine,
    };
    entries.push(entry);

    const rollup = rollups.get(row.site_id);
    if (rollup) rollup.entry_count += 1;
    summary.entry_count += 1;

    if (role === 'owner') {
      if (entry.kind === 'client_payment') {
        summary.collected += entry.amount;
        if (rollup) rollup.collected = (rollup.collected ?? 0) + entry.amount;
      } else if (entry.kind === 'labor_pay') {
        summary.payable += entry.amount;
        if (rollup) rollup.payable = (rollup.payable ?? 0) + entry.amount;
      } else if (entry.kind === 'material_cost' || entry.kind === 'other_expense') {
        summary.payable += entry.amount;
        if (rollup) rollup.payable = (rollup.payable ?? 0) + entry.amount;
      }
    } else if (role === 'worker') {
      if (entry.kind === 'labor_pay') {
        summary.my_labor_total += entry.amount;
        if (rollup) rollup.my_labor_total = (rollup.my_labor_total ?? 0) + entry.amount;
        if (entry.paid) {
          summary.my_labor_paid += entry.amount;
          if (rollup) rollup.my_labor_paid = (rollup.my_labor_paid ?? 0) + entry.amount;
        } else {
          summary.my_labor_unpaid += entry.amount;
          if (rollup) rollup.my_labor_unpaid = (rollup.my_labor_unpaid ?? 0) + entry.amount;
        }
      }
    } else if (role === 'client') {
      if (entry.paid) {
        summary.client_paid += entry.amount;
        if (rollup) rollup.client_paid = (rollup.client_paid ?? 0) + entry.amount;
      } else {
        summary.client_due += entry.amount;
        if (rollup) rollup.client_due = (rollup.client_due ?? 0) + entry.amount;
      }
    }
  }

  // 받을 돈 잔액(관리자) = 견적 − 발주자 입금 — 지갑의 receivable 은 '받을 돈' 그대로, 잔액은 rollup 에서
  for (const rollup of rollups.values()) {
    if (rollup.role === 'owner') {
      rollup.receivable = (rollup.quote_amount ?? 0) - (rollup.collected ?? 0);
    }
  }

  const by_date: Record<string, WalletEntry[]> = {};
  for (const e of entries) {
    const key = e.work_date || '';
    if (!by_date[key]) by_date[key] = [];
    by_date[key].push(e);
  }

  const sites = memberships.map((m) => rollups.get(m.site_id)!).filter(Boolean);
  return { ok: true, month, summary, sites, entries, by_date };
}

/** 내 지갑에서 입금 완료/대기 토글 — 관리자(자기 현장) 또는 내 명의 행만 */
export async function toggleWalletPaid(
  db: D1Database,
  userId: string,
  entryId: string,
  paidRaw: unknown,
): Promise<{ entry: SiteLedgerRow; paid: boolean } | null> {
  const row = await db.prepare('SELECT * FROM site_ledger WHERE id = ?').bind(entryId).first<SiteLedgerRow>();
  if (!row) return null;
  const member = await db
    .prepare('SELECT role FROM site_members WHERE site_id = ? AND user_id = ?')
    .bind(row.site_id, userId)
    .first<{ role: string }>();
  if (!member) return null;
  const isOwner = member.role === 'owner';
  const isMine = !!row.user_id && row.user_id === userId;
  if (!isOwner && !isMine) {
    const err = new Error('forbidden') as Error & { code?: string };
    err.code = 'forbidden';
    throw err;
  }
  const paid = normalizePaid(paidRaw, Number(row.paid) !== 1);
  const now = Date.now();
  await db
    .prepare('UPDATE site_ledger SET paid = ?, updated_at = ? WHERE id = ?')
    .bind(paid ? 1 : 0, now, entryId)
    .run();
  return { entry: { ...row, paid: paid ? 1 : 0, updated_at: now }, paid };
}

/** 일정 id 가 이 현장 것인지 */
export async function scheduleBelongsToSite(db: D1Database, siteId: string, scheduleId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS x FROM site_schedules WHERE site_id = ? AND id = ? LIMIT 1')
    .bind(siteId, scheduleId)
    .first<{ x: number }>();
  return !!row;
}

/** 일정 · 자재 검증에 쓰는 날짜(선택) — 빈 값은 '' */
export function validateOptionalDate(value: unknown, label: string): string {
  return validateSiteDate(value, label);
}

export function validateMaterialProcess(value: unknown): string | null {
  return normalizeProcessCode(value);
}
