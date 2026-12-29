/**
 * /api/sites/:id/schedules — 현장 일정 목록 · 일정 추가 (현장 노트 2단계 · 2026-12-29)
 *
 *  GET  /api/sites/:id/schedules?month=YYYY-MM (현장 사람 누구나 · 로그인 필요)
 *       → { ok, schedules: [ { id, site_id, title, process_code, work_date, end_date,
 *                             assignee_name, memo, status(todo|doing|done), created_by, created_at, updated_at } ], month }
 *       · month 를 빼면 이 현장의 모든 일정
 *
 *  POST /api/sites/:id/schedules   · 관리자(owner)만
 *       JSON { title, process_code?, work_date, end_date?, assignee_name?, memo?, status? }
 *       → 201 { ok, schedule }
 *
 *       공정 21종 기본 일정 채우기 (preset):
 *       JSON { preset: 'auto21', start_date?, replace? }
 *       → 201 { ok, created: 21, schedules: [ ...21개 ] }
 *       · 시작일(없으면 현장 시작일 → 오늘 KST)부터 SCHEDULE_PROCESS_TEMPLATE 순서·기본 일수대로 차례로 배치
 *       · 이미 일정이 있으면 409 already_has_schedules (replace: true 면 지우고 새로 채운다)
 */
import { requireUser } from '../../../../_lib/auth';
import { badRequest, json, readJson, vStr } from '../../../../_lib/http';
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
  validateMonthKey,
  type ScheduleStatus,
} from '../../../../_lib/sites';
import {
  createAuto21Schedules,
  listSiteSchedules,
  newScheduleId,
  normalizeScheduleStatus,
  scheduleView,
  validateScheduleDates,
  type SiteScheduleRow,
} from '../../../../_lib/site-schedules';

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site } = await requireSiteMember(db, String(params.id ?? ''), user.id);

  const url = new URL(request.url);
  const monthRaw = url.searchParams.get('month');
  let month: string | undefined;
  if (monthRaw !== null && monthRaw.trim() !== '') month = validateMonthKey(monthRaw, '월');

  const schedules = await listSiteSchedules(db, site.id, month);
  return json({ ok: true, schedules, month: month ?? null });
};

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 일정을 추가할 수 있어요.');

  const body = await readJson(request);

  if (body.preset === 'auto21') {
    const schedules = await createAuto21Schedules(db, site.id, site.start_date ?? '', body, user.id);
    return json({ ok: true, created: schedules.length, schedules }, 201);
  }

  const processCode = normalizeProcessCode(body.process_code);
  const titleRaw = typeof body.title === 'string' ? body.title.trim() : '';
  const title = titleRaw || processCode || '';
  if (!title) throw badRequest('제목을 입력해 주세요.', { 제목: 'required' });
  if (title.length > SCHEDULE_TITLE_MAX) {
    throw badRequest(`제목은 ${SCHEDULE_TITLE_MAX}자 이하로 입력해 주세요.`, { 제목: 'length' });
  }
  const { work_date, end_date } = validateScheduleDates(body.work_date, body.end_date);
  const assignee = vStr(body.assignee_name, '담당자', { min: 0, max: SCHEDULE_ASSIGNEE_MAX, optional: true });
  const memo = vStr(body.memo, '메모', { min: 0, max: SCHEDULE_MEMO_MAX, optional: true });
  let status: ScheduleStatus = 'todo';
  if (body.status !== undefined) {
    const s = String(body.status).trim().toLowerCase();
    if (!(SCHEDULE_STATUSES as readonly string[]).includes(s)) {
      throw badRequest('상태는 todo(할 일) · doing(진행 중) · done(완료) 중 하나여야 해요.', { 상태: 'enum' });
    }
    status = s as ScheduleStatus;
  }

  const now = Date.now();
  const id = newScheduleId();
  await db.batch([
    db
      .prepare(
        `INSERT INTO site_schedules
          (id, site_id, title, process_code, work_date, end_date, assignee_name, memo, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, site.id, title, processCode, work_date, end_date, assignee, memo, status, user.id, now, now),
    db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id),
  ]);

  const row: SiteScheduleRow = {
    id,
    site_id: site.id,
    title,
    process_code: processCode,
    work_date,
    end_date,
    assignee_name: assignee,
    memo,
    status,
    created_by: user.id,
    created_at: now,
    updated_at: now,
  };
  return json({ ok: true, schedule: scheduleView(row) }, 201);
};
