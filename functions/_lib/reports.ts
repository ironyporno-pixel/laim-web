/** 신고 정책 — 대상 종류 · 하루 한도(KST 5건) · 중복 방지 · 처리완료/기각 시 숨김·복구 */

import { ApiError } from './http';
import type { D1Database } from './types';

/** 신고 대상 종류 — POST /api/reports 의 targetType 허용 값 */
export const REPORT_TARGET_TYPES = ['user', 'job', 'chat', 'community', 'seeker', 'comment', 'etc'] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

/** 하루(KST 기준) 신고 한도 */
export const DAILY_REPORT_LIMIT = 5;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** KST 기준 그 날 00:00 의 UTC ms */
export function kstDayStart(now = Date.now()): number {
  return Math.floor((now + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS;
}

/** 오늘(KST) 접수한 신고 수 — 기각 포함, 실제 접수된 레코드 기준 */
export async function countReportsToday(db: D1Database, reporterId: string, now = Date.now()): Promise<number> {
  const start = kstDayStart(now);
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND created_at >= ? AND created_at < ?')
    .bind(reporterId, start, start + DAY_MS)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** 같은 사람이 같은 대상을 이미 신고했는지 (기각된 신고는 제외) */
export async function findDuplicateReport(
  db: D1Database,
  reporterId: string,
  targetType: string,
  targetId: string,
): Promise<{ id: string } | null> {
  if (!targetId) return null;
  const row = await db
    .prepare(
      `SELECT id FROM reports
        WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND status != '기각'
        LIMIT 1`,
    )
    .bind(reporterId, targetType, targetId)
    .first<{ id: string }>();
  return row ?? null;
}

/** 한 사람이 신고한 대상 id 집합 — 목록에서 그 사람에게만 숨길 때 쓴다 (기각 제외) */
export async function reportedTargetIdSet(
  db: D1Database,
  reporterId: string | null | undefined,
  targetType: string,
): Promise<Set<string>> {
  if (!reporterId) return new Set();
  try {
    const { results } = await db
      .prepare(
        `SELECT target_id FROM reports
          WHERE reporter_id = ? AND target_type = ? AND status != '기각' AND target_id != ''`,
      )
      .bind(reporterId, targetType)
      .all<{ target_id: string }>();
    return new Set((results ?? []).map((r) => r.target_id));
  } catch {
    return new Set();
  }
}

/** 처리완료 시 전체에서 숨길 수 있는 대상 테이블 */
const HIDE_TABLES: Record<string, string> = {
  community: 'community_posts',
  seeker: 'seeker_posts',
  comment: 'community_comments',
};

/**
 * 신고 상태 변경에 따라 대상을 전체 공개/숨김 처리한다.
 *  · 처리완료 → hidden_at · hidden_report_id 기록 (전체 숨김)
 *  · 처리완료에서 다른 상태로(기각 포함) → 이 신고가 숨긴 경우에만 원상복구
 *  · job · user · chat 은 기존 흐름(공고 마감·회원 정지·채팅 신고)을 그대로 둔다
 */
export async function applyReportStatusChange(
  db: D1Database,
  row: { id: string; target_type: string; target_id: string; status: string },
  nextStatus: string,
  now = Date.now(),
): Promise<'hidden' | 'restored' | 'none'> {
  const table = HIDE_TABLES[row.target_type];
  if (!table || !row.target_id) return 'none';

  if (nextStatus === '처리완료' && row.status !== '처리완료') {
    await db
      .prepare(`UPDATE ${table} SET hidden_at = ?, hidden_report_id = ? WHERE id = ?`)
      .bind(now, row.id, row.target_id)
      .run();
    return 'hidden';
  }
  if (nextStatus !== '처리완료' && row.status === '처리완료') {
    await db
      .prepare(`UPDATE ${table} SET hidden_at = NULL, hidden_report_id = NULL WHERE id = ? AND hidden_report_id = ?`)
      .bind(row.target_id, row.id)
      .run();
    return 'restored';
  }
  return 'none';
}

/** 429 하루 한도 초과 오류 */
export function reportDailyLimitError(): ApiError {
  return new ApiError(429, 'report_limit', '오늘은 신고를 5번까지 할 수 있어요.');
}

/** 409 중복 신고 오류 */
export function duplicateReportError(): ApiError {
  return new ApiError(409, 'duplicate_report', '이미 신고한 글이에요.');
}
