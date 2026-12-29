/**
 * /api/sites/:id/schedules/:scheduleId — 일정 편집 · 상태 변경 · 삭제 (현장 노트 2단계 · 2026-12-29)
 *
 *  PATCH  JSON { title?, process_code?, work_date?, end_date?, assignee_name?, memo?, status? }
 *         → { ok, schedule }
 *         · 관리자(owner): 전부 편집
 *         · 작업자(worker): status(할 일 ↔ 진행 중 ↔ 완료)만 — 다른 필드를 보내면 403
 *         · 발주자(client): 403
 *
 *  DELETE → { ok, deleted: id }  · 관리자(owner)만
 */
import { requireUser } from '../../../../_lib/auth';
import { badRequest, forbidden, json, notFound, readJson, vStr } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import {
  SCHEDULE_ASSIGNEE_MAX,
  SCHEDULE_MEMO_MAX,
  SCHEDULE_STATUSES,
  SCHEDULE_TITLE_MAX,
  ensureSitesSchema,
  normalizeProcessCode,
  requireSiteMember,
  requireSiteRole,
  type ScheduleStatus,
} from '../../../../_lib/sites';
import {
  getSiteSchedule,
  normalizeScheduleStatus,
  scheduleView,
  validateScheduleDates,
  type SiteScheduleRow,
} from '../../../../_lib/site-schedules';

const OWNER_ONLY_FIELDS = ['title', 'process_code', 'work_date', 'end_date', 'assignee_name', 'memo'] as const;

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);

  const row = await getSiteSchedule(db, site.id, String(params.scheduleId ?? ''));
  if (!row) throw notFound('일정을 찾을 수 없어요.');

  const body = await readJson(request);
  if (role === 'client') {
    throw forbidden('현장 관리자와 작업자만 일정을 바꿀 수 있어요.');
  }
  if (role === 'worker') {
    const touchesOwnerField = OWNER_ONLY_FIELDS.some((k) => body[k] !== undefined);
    if (touchesOwnerField) {
      throw forbidden('작업자는 일정 상태만 바꿀 수 있어요.');
    }
  }

  const sets: string[] = [];
  const bind: unknown[] = [];
  const next: SiteScheduleRow = { ...row };

  if (body.title !== undefined) {
    const title = vStr(body.title, '제목', { min: 1, max: SCHEDULE_TITLE_MAX });
    next.title = title;
    sets.push('title = ?');
    bind.push(title);
  }
  if (body.process_code !== undefined) {
    const code = normalizeProcessCode(body.process_code);
    next.process_code = code;
    sets.push('process_code = ?');
    bind.push(code);
  }
  if (body.work_date !== undefined || body.end_date !== undefined) {
    const workRaw = body.work_date !== undefined ? body.work_date : next.work_date;
    const endRaw = body.end_date !== undefined ? body.end_date : next.end_date;
    const dates = validateScheduleDates(workRaw, endRaw);
    next.work_date = dates.work_date;
    next.end_date = dates.end_date;
    sets.push('work_date = ?', 'end_date = ?');
    bind.push(dates.work_date, dates.end_date);
  }
  if (body.assignee_name !== undefined) {
    const assignee = vStr(body.assignee_name, '담당자', { min: 0, max: SCHEDULE_ASSIGNEE_MAX, optional: true });
    next.assignee_name = assignee;
    sets.push('assignee_name = ?');
    bind.push(assignee);
  }
  if (body.memo !== undefined) {
    const memo = vStr(body.memo, '메모', { min: 0, max: SCHEDULE_MEMO_MAX, optional: true });
    next.memo = memo;
    sets.push('memo = ?');
    bind.push(memo);
  }
  if (body.status !== undefined) {
    const s = String(body.status).trim().toLowerCase();
    if (!(SCHEDULE_STATUSES as readonly string[]).includes(s)) {
      throw badRequest('상태는 todo(할 일) · doing(진행 중) · done(완료) 중 하나여야 해요.', { 상태: 'enum' });
    }
    next.status = s as ScheduleStatus;
    sets.push('status = ?');
    bind.push(next.status);
  }

  if (sets.length === 0) throw badRequest('바꿀 내용이 없어요.');

  const now = Date.now();
  sets.push('updated_at = ?');
  bind.push(now);
  await db.batch([
    db.prepare(`UPDATE site_schedules SET ${sets.join(', ')} WHERE id = ? AND site_id = ?`).bind(...bind, row.id, site.id),
    db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id),
  ]);

  return json({ ok: true, schedule: scheduleView({ ...next, status: normalizeScheduleStatus(next.status), updated_at: now }) });
};

export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 일정을 삭제할 수 있어요.');

  const scheduleId = String(params.scheduleId ?? '');
  const row = await getSiteSchedule(db, site.id, scheduleId);
  if (!row) throw notFound('일정을 찾을 수 없어요.');

  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM site_schedules WHERE id = ? AND site_id = ?').bind(scheduleId, site.id),
    db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id),
  ]);
  return json({ ok: true, deleted: scheduleId });
};
