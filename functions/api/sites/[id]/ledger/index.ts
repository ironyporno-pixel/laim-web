/**
 * /api/sites/:id/ledger — 현장 돈 원장 목록 · 추가 (현장 노트 3단계 · 2026-12-29)
 *
 *  GET  → { ok, entries: [ { id, site_id, user_id, user_name, kind, title, amount, work_date, schedule_id,
 *                            paid(boolean), memo, created_by, created_at, updated_at } ], summary }
 *         · 관리자(owner) 전용 — 작업자 · 발주자는 403 (작업자는 GET /api/my/wallet 으로 자기 일당만 본다)
 *         · summary: { quote_amount, material_total, labor_total, other_total, expense_total,
 *                      remaining_budget(견적−지출), expected_profit(견적−지출), client_paid_total, receivable,
 *                      material_count, entry_count }
 *
 *  POST JSON { kind, title, amount, work_date?, schedule_id?, user_id?, paid?, memo? }
 *       · kind = income_quote | labor_pay | material_cost | client_payment | other_expense
 *       → 201 { ok, entry, summary }
 */
import { requireUser } from '../../../../_lib/auth';
import { badRequest, json, readJson, vStr } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import {
  LEDGER_KINDS,
  LEDGER_MEMO_MAX,
  LEDGER_TITLE_MAX,
  ensureSitesSchema,
  requireSiteMember,
  requireSiteRole,
  validateSiteDate,
  type LedgerKind,
} from '../../../../_lib/sites';
import {
  computeSiteMoneySummary,
  ledgerView,
  listSiteLedger,
  normalizePaid,
  scheduleBelongsToSite,
  validateLedgerAmount,
  type SiteLedgerRow,
} from '../../../../_lib/site-money';
import { randomHex } from '../../../../_lib/auth';

async function isSiteMemberUserId(db: PagesContext['env']['DB'], siteId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS x FROM site_members WHERE site_id = ? AND user_id = ? LIMIT 1')
    .bind(siteId, userId)
    .first<{ x: number }>();
  return !!row;
}

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 돈 내역을 볼 수 있어요.');

  const entries = await listSiteLedger(db, site.id);
  const summary = await computeSiteMoneySummary(db, site);
  return json({ ok: true, entries, summary });
};

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 돈 내역을 추가할 수 있어요.');

  const body = await readJson(request);
  const kindRaw = String(body.kind ?? '').trim().toLowerCase();
  if (!(LEDGER_KINDS as readonly string[]).includes(kindRaw)) {
    throw badRequest('종류는 income_quote · labor_pay · material_cost · client_payment · other_expense 중 하나여야 해요.', { 종류: 'enum' });
  }
  const kind = kindRaw as LedgerKind;
  const title = vStr(body.title, '내용', { min: 1, max: LEDGER_TITLE_MAX });
  const amount = validateLedgerAmount(body.amount, '금액');
  const workDate = validateSiteDate(body.work_date, '날짜');

  let scheduleId: string | null = null;
  if (body.schedule_id !== undefined && body.schedule_id !== null && String(body.schedule_id).trim() !== '') {
    scheduleId = String(body.schedule_id).trim();
    if (!(await scheduleBelongsToSite(db, site.id, scheduleId))) {
      throw badRequest('이 현장의 일정이 아니에요.', { 일정: 'invalid' });
    }
  }
  let targetUserId: string | null = null;
  if (body.user_id !== undefined && body.user_id !== null && String(body.user_id).trim() !== '') {
    targetUserId = String(body.user_id).trim();
    if (!(await isSiteMemberUserId(db, site.id, targetUserId))) {
      throw badRequest('이 현장의 사람이 아니에요.', { 사람: 'invalid' });
    }
  }
  const paid = normalizePaid(body.paid, kind === 'client_payment');
  const memo = vStr(body.memo, '메모', { min: 0, max: LEDGER_MEMO_MAX, optional: true });

  const now = Date.now();
  const id = randomHex(12);
  await db
    .prepare(
      `INSERT INTO site_ledger
        (id, site_id, user_id, kind, title, amount, work_date, schedule_id, paid, memo, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, site.id, targetUserId, kind, title, amount, workDate, scheduleId, paid ? 1 : 0, memo, user.id, now, now)
    .run();
  await db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id).run();

  const row: SiteLedgerRow = {
    id,
    site_id: site.id,
    user_id: targetUserId,
    kind,
    title,
    amount,
    work_date: workDate,
    schedule_id: scheduleId,
    paid: paid ? 1 : 0,
    memo,
    created_by: user.id,
    created_at: now,
    updated_at: now,
  };
  let userName = '';
  if (targetUserId) {
    const u = await db.prepare('SELECT name FROM users WHERE id = ?').bind(targetUserId).first<{ name: string }>();
    userName = u?.name ?? '';
  }
  const summary = await computeSiteMoneySummary(db, { ...site, updated_at: now });
  return json({ ok: true, entry: ledgerView(row, userName), summary }, 201);
};
