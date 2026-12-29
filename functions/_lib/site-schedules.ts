/**
 * 현장 노트 2단계 — 일정(site_schedules) 도우미 (2026-12-29)
 *
 *  · 일정 1건: 제목 · 공정(21종 중 선택 · null 허용) · work_date · end_date(선택) · 담당자 · 메모 · 상태(todo|doing|done)
 *  · 「공정 21종 기본 일정 채우기」(preset: 'auto21') — SCHEDULE_PROCESS_TEMPLATE 순서·기본 일수대로 시작일부터 차례로 배치
 *  · 조회는 현장 사람 누구나(관리자 · 작업자 · 발주자), 추가·삭제·내용 편집은 관리자만, 작업자는 상태만 바꿀 수 있다
 *  · 내 달력(GET /api/my/calendar) 은 내가 속한 모든 현장의 일정을 날짜별(days)로 묶어 돌려준다
 */
import { randomHex } from './auth';
import { badRequest, conflict } from './http';
import {
  SCHEDULE_PROCESSES,
  SCHEDULE_PROCESS_TEMPLATE,
  SCHEDULE_STATUSES,
  addDaysYmd,
  kstTodayYmd,
  validateSiteDate,
} from './sites';
import type { D1Database } from './types';

export type ScheduleStatusValue = (typeof SCHEDULE_STATUSES)[number];

export interface SiteScheduleRow {
  id: string;
  site_id: string;
  title: string;
  process_code: string | null;
  work_date: string;
  end_date: string;
  assignee_name: string;
  memo: string;
  status: string;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export interface SiteScheduleView {
  id: string;
  site_id: string;
  title: string;
  process_code: string | null;
  work_date: string;
  end_date: string;
  assignee_name: string;
  memo: string;
  status: ScheduleStatusValue;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export interface MyCalendarScheduleView extends SiteScheduleView {
  site_name: string;
  role: string;
}

export function newScheduleId(): string {
  return randomHex(12);
}

export function normalizeScheduleStatus(value: unknown, fallback: ScheduleStatusValue = 'todo'): ScheduleStatusValue {
  const v = String(value ?? '').trim().toLowerCase();
  return (SCHEDULE_STATUSES as readonly string[]).includes(v) ? (v as ScheduleStatusValue) : fallback;
}

export function scheduleView(row: SiteScheduleRow): SiteScheduleView {
  const code = row.process_code ? String(row.process_code) : null;
  return {
    id: row.id,
    site_id: row.site_id,
    title: row.title,
    process_code: code && SCHEDULE_PROCESSES.includes(code) ? code : code || null,
    work_date: row.work_date,
    end_date: row.end_date ?? '',
    assignee_name: row.assignee_name ?? '',
    memo: row.memo ?? '',
    status: normalizeScheduleStatus(row.status),
    created_by: row.created_by,
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

/** 일정 목록 — month('YYYY-MM') 가 있으면 그 달에 걸친 일정만 (시작일 또는 종료일이 그 달) */
export async function listSiteSchedules(
  db: D1Database,
  siteId: string,
  month?: string,
): Promise<SiteScheduleView[]> {
  if (month) {
    const from = `${month}-01`;
    const [y, m] = month.split('-').map((p) => Number(p));
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const to = `${month}-${last < 10 ? `0${last}` : `${last}`}`;
    const res = await db
      .prepare(
        `SELECT * FROM site_schedules
         WHERE site_id = ?
           AND ((work_date >= ? AND work_date <= ?) OR (end_date <> '' AND end_date >= ? AND end_date <= ?))
         ORDER BY work_date ASC, created_at ASC`,
      )
      .bind(siteId, from, to, from, to)
      .all<SiteScheduleRow>();
    return (res.results ?? []).map(scheduleView);
  }
  const res = await db
    .prepare('SELECT * FROM site_schedules WHERE site_id = ? ORDER BY work_date ASC, created_at ASC')
    .bind(siteId)
    .all<SiteScheduleRow>();
  return (res.results ?? []).map(scheduleView);
}

export async function getSiteSchedule(db: D1Database, siteId: string, scheduleId: string): Promise<SiteScheduleRow | null> {
  return db
    .prepare('SELECT * FROM site_schedules WHERE site_id = ? AND id = ?')
    .bind(siteId, scheduleId)
    .first<SiteScheduleRow>();
}

/** 일정 입력값 정리 — 추가/편집 공용 검증 */
export interface ScheduleInput {
  title: string;
  process_code: string | null;
  work_date: string;
  end_date: string;
  assignee_name: string;
  memo: string;
  status: ScheduleStatusValue;
}

export function validateScheduleDates(workDateRaw: unknown, endDateRaw: unknown): { work_date: string; end_date: string } {
  const workDate = validateSiteDate(workDateRaw, '날짜');
  if (!workDate) throw badRequest('날짜를 입력해 주세요.', { 날짜: 'required' });
  const endDate = validateSiteDate(endDateRaw, '종료일');
  if (endDate && endDate < workDate) {
    throw badRequest('종료일이 시작일보다 빠를 수 없어요.', { 종료일: 'order' });
  }
  return { work_date: workDate, end_date: endDate };
}

/** 공정 21종 기본 일정 미리보기 (앱과 같은 순서 · 기본 일수) */
export function buildAuto21Preview(startYmd: string): { process_code: string; title: string; work_date: string; end_date: string }[] {
  const out: { process_code: string; title: string; work_date: string; end_date: string }[] = [];
  let cursor = startYmd;
  for (const item of SCHEDULE_PROCESS_TEMPLATE) {
    const end = addDaysYmd(cursor, Math.max(0, item.days - 1));
    out.push({
      process_code: item.name,
      title: item.name,
      work_date: cursor,
      end_date: item.days > 1 ? end : '',
    });
    cursor = addDaysYmd(cursor, Math.max(1, item.days));
  }
  return out;
}

/**
 * 공정 21종 기본 일정 일괄 추가 (관리자만 — 라우트에서 확인).
 * 이미 일정이 있으면 replace: true 일 때만 지우고 새로 채운다.
 */
export async function createAuto21Schedules(
  db: D1Database,
  siteId: string,
  siteStartDate: string,
  body: Record<string, unknown>,
  userId: string,
): Promise<SiteScheduleView[]> {
  const existing = await db
    .prepare('SELECT COUNT(*) AS n FROM site_schedules WHERE site_id = ?')
    .bind(siteId)
    .first<{ n: number }>();
  const count = Number(existing?.n) || 0;
  const replace = body.replace === true || body.replace === 'true';
  if (count > 0 && !replace) {
    throw conflict('이미 일정이 있어요. 새로 채우려면 기존 일정을 지우고 다시 채워 주세요.', 'already_has_schedules');
  }

  const rawStart = body.start_date ?? body.work_date;
  let startDate = validateSiteDate(rawStart, '시작일');
  if (!startDate) startDate = validateSiteDate(siteStartDate, '시작일');
  if (!startDate) startDate = kstTodayYmd();

  const preview = buildAuto21Preview(startDate);
  const now = Date.now();
  const statements = [];
  if (count > 0) statements.push(db.prepare('DELETE FROM site_schedules WHERE site_id = ?').bind(siteId));
  for (const item of preview) {
    statements.push(
      db
        .prepare(
          `INSERT INTO site_schedules
            (id, site_id, title, process_code, work_date, end_date, assignee_name, memo, status, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, '', '', 'todo', ?, ?, ?)`,
        )
        .bind(newScheduleId(), siteId, item.title, item.process_code, item.work_date, item.end_date, userId, now, now),
    );
  }
  statements.push(db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, siteId));
  await db.batch(statements);

  return listSiteSchedules(db, siteId);
}

export function processListMessage(): string {
  return SCHEDULE_PROCESSES.join(' · ');
}
