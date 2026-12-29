/**
 * /api/sites/:id/ledger/:entryId — 돈 원장 편집 · 입금 토글 · 삭제 (현장 노트 3단계 · 2026-12-29)
 *
 *  PATCH JSON { kind?, title?, amount?, work_date?, schedule_id?, user_id?, paid?, memo? }  · 관리자(owner)만
 *        → { ok, entry, summary }
 *  DELETE → { ok, deleted: id, summary }  · 관리자(owner)만
 */
import { requireUser } from '../../../../_lib/auth';
import { badRequest, json, notFound, readJson, vStr } from '../../../../_lib/http';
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
  getSiteLedgerRow,
  ledgerView,
  normalizePaid,
  scheduleBelongsToSite,
  validateLedgerAmount,
  type SiteLedgerRow,
} from '../../../../_lib/site-money';

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 돈 내역을 바꿀 수 있어요.');

  const row = await getSiteLedgerRow(db, site.id, String(params.entryId ?? ''));
  if (!row) throw notFound('돈 내역을 찾을 수 없어요.');

  const body = await readJson(request);
  const sets: string[] = [];
  const bind: unknown[] = [];
  const next: SiteLedgerRow = { ...row };

  if (body.kind !== undefined) {
    const k = String(body.kind).trim().toLowerCase();
    if (!(LEDGER_KINDS as readonly string[]).includes(k)) {
      throw badRequest('종류는 income_quote · labor_pay · material_cost · client_payment · other_expense 중 하나여야 해요.', { 종류: 'enum' });
    }
    next.kind = k as LedgerKind;
    sets.push('kind = ?');
    bind.push(next.kind);
  }
  if (body.title !== undefined) {
    next.title = vStr(body.title, '내용', { min: 1, max: LEDGER_TITLE_MAX });
    sets.push('title = ?');
    bind.push(next.title);
  }
  if (body.amount !== undefined) {
    next.amount = validateLedgerAmount(body.amount, '금액');
    sets.push('amount = ?');
    bind.push(next.amount);
  }
  if (body.work_date !== undefined) {
    next.work_date = validateSiteDate(body.work_date, '날짜');
    sets.push('work_date = ?');
    bind.push(next.work_date);
  }
  if (body.schedule_id !== undefined) {
    if (body.schedule_id === null || String(body.schedule_id).trim() === '') {
      next.schedule_id = null;
    } else {
      const sid = String(body.schedule_id).trim();
      if (!(await scheduleBelongsToSite(db, site.id, sid))) {
        throw badRequest('이 현장의 일정이 아니에요.', { 일정: 'invalid' });
      }
      next.schedule_id = sid;
    }
    sets.push('schedule_id = ?');
    bind.push(next.schedule_id);
  }
  if (body.user_id !== undefined) {
    if (body.user_id === null || String(body.user_id).trim() === '') {
      next.user_id = null;
    } else {
      const uid = String(body.user_id).trim();
      const member = await db
        .prepare('SELECT 1 AS x FROM site_members WHERE site_id = ? AND user_id = ? LIMIT 1')
        .bind(site.id, uid)
        .first<{ x: number }>();
      if (!member) throw badRequest('이 현장의 사람이 아니에요.', { 사람: 'invalid' });
      next.user_id = uid;
    }
    sets.push('user_id = ?');
    bind.push(next.user_id);
  }
  if (body.paid !== undefined) {
    next.paid = normalizePaid(body.paid, Number(row.paid) === 1) ? 1 : 0;
    sets.push('paid = ?');
    bind.push(next.paid);
  }
  if (body.memo !== undefined) {
    next.memo = vStr(body.memo, '메모', { min: 0, max: LEDGER_MEMO_MAX, optional: true });
    sets.push('memo = ?');
    bind.push(next.memo);
  }
  if (sets.length === 0) throw badRequest('바꿀 내용이 없어요.');

  const now = Date.now();
  sets.push('updated_at = ?');
  bind.push(now);
  await db.batch([
    db.prepare(`UPDATE site_ledger SET ${sets.join(', ')} WHERE id = ? AND site_id = ?`).bind(...bind, row.id, site.id),
    db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id),
  ]);

  let userName = '';
  if (next.user_id) {
    const u = await db.prepare('SELECT name FROM users WHERE id = ?').bind(next.user_id).first<{ name: string }>();
    userName = u?.name ?? '';
  }
  const summary = await computeSiteMoneySummary(db, { ...site, updated_at: now });
  return json({ ok: true, entry: ledgerView({ ...next, updated_at: now }, userName), summary });
};

export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 돈 내역을 삭제할 수 있어요.');

  const entryId = String(params.entryId ?? '');
  const row = await getSiteLedgerRow(db, site.id, entryId);
  if (!row) throw notFound('돈 내역을 찾을 수 없어요.');

  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM site_ledger WHERE id = ? AND site_id = ?').bind(entryId, site.id),
    db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id),
  ]);
  const summary = await computeSiteMoneySummary(db, { ...site, updated_at: now });
  return json({ ok: true, deleted: entryId, summary });
};
