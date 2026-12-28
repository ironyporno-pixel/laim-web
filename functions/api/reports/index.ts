import { randomHex, requireUser } from '../../_lib/auth';
import { ensurePlatformSchema } from '../../_lib/schema';
import { badRequest, json, notFound, readJson, vEnum, vStr } from '../../_lib/http';
import {
  DAILY_REPORT_LIMIT,
  REPORT_TARGET_TYPES,
  countReportsToday,
  duplicateReportError,
  findDuplicateReport,
  reportDailyLimitError,
} from '../../_lib/reports';
import type { PagesContext } from '../../_lib/types';

const REPORT_REASONS = ['임금체불', '노쇼', '비매너', '허위공고', '기타'] as const;
const MAX_EVIDENCE_CHARS = 3_000_000;

interface ReportRow {
  id: string;
  reporter_id: string;
  target_type: string;
  target_id: string;
  reason: string;
  detail: string;
  status: string;
  created_at: number;
  evidence_url?: string | null;
}

/** 신고 대상 종류별 존재 확인 테이블 — community · seeker · comment 만 확인한다 */
const TARGET_TABLES: Record<string, string> = {
  community: 'community_posts',
  seeker: 'seeker_posts',
  comment: 'community_comments',
};

async function assertTargetExists(env: PagesContext['env'], targetType: string, targetId: string): Promise<void> {
  const table = TARGET_TABLES[targetType];
  if (!table || !targetId) return;
  const row = await env.DB.prepare(`SELECT id FROM ${table} WHERE id = ?`).bind(targetId).first<{ id: string }>();
  if (!row) throw notFound('신고할 글을 찾을 수 없어요.');
}

/** POST /api/reports — 안전 · 신고 센터에서 신고 접수
 *  정책 (2026-12-28)
 *   · 같은 사람이 같은 대상을 이미 신고했으면 409 '이미 신고한 글이에요.' (기각 제외)
 *   · 하루(KST) 5건을 넘으면 429 '오늘은 신고를 5번까지 할 수 있어요.'
 *   · 접수만으로는 전체에 숨기지 않는다 — 신고한 본인 앱/목록에서만 즉시 숨김 (reports 로 필터) */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const body = await readJson(request);

  const reason = vEnum(body.reason, '신고 유형', REPORT_REASONS);
  const detail = vStr(body.detail, '신고 내용', { min: 0, max: 1000, optional: true });
  const targetType = body.targetType === undefined ? 'etc' : vEnum(body.targetType, '대상 종류', REPORT_TARGET_TYPES);
  const targetId = body.targetId === undefined ? '' : vStr(String(body.targetId), '대상', { min: 0, max: 80, optional: true });
  // 증거 사진(선택) — data URL 또는 https URL 만 받는다
  let evidenceUrl = '';
  if (body.evidenceUrl !== undefined && body.evidenceUrl !== null && body.evidenceUrl !== '') {
    if (typeof body.evidenceUrl !== 'string') throw badRequest('증거 사진 형식이 올바르지 않아요.');
    const raw = body.evidenceUrl.trim();
    if (raw.length > MAX_EVIDENCE_CHARS) throw badRequest('증거 사진이 너무 커요. 한 장만, 조금 작게 줄여 주세요.');
    if (!/^(data:image\/[a-z0-9.+-]+;base64,|https:\/\/)/i.test(raw)) {
      throw badRequest('증거 사진은 이미지(data:image/…) 또는 https 주소만 올릴 수 있어요.');
    }
    evidenceUrl = raw;
  }
  if (reason !== '기타' && detail.length < 2) {
    throw badRequest('어떤 일이 있었는지 한 줄 이상 적어 주세요.', { detail: 'required' });
  }

  await ensurePlatformSchema(env.DB);
  const now = Date.now();

  // ① 같은 대상 중복 신고 — 기각된 신고는 다시 접수할 수 있다
  const dup = await findDuplicateReport(env.DB, user.id, targetType, targetId);
  if (dup) throw duplicateReportError();

  // ② 대상 글 존재 확인 (커뮤니티 글 · 구직글 · 댓글)
  await assertTargetExists(env, targetType, targetId);

  // ③ 하루(KST) 5건 한도
  const todayCount = await countReportsToday(env.DB, user.id, now);
  if (todayCount >= DAILY_REPORT_LIMIT) throw reportDailyLimitError();

  const id = `rep_${randomHex(8)}`;
  await env.DB.prepare(
    `INSERT INTO reports (id, reporter_id, target_type, target_id, reason, detail, status, created_at, evidence_url)
     VALUES (?, ?, ?, ?, ?, ?, '접수', ?, ?)`,
  )
    .bind(id, user.id, targetType, targetId, reason, detail, now, evidenceUrl || null)
    .run();

  return json(
    {
      ok: true,
      report: {
        id,
        targetType,
        targetId,
        reason,
        detail,
        status: '접수',
        hasEvidence: !!evidenceUrl,
        createdAt: now,
      },
    },
    201,
  );
};

/** GET /api/reports — 내가 접수한 신고 내역 (최신 순) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { results } = await env.DB.prepare(
    'SELECT id, target_type, target_id, reason, detail, status, created_at FROM reports WHERE reporter_id = ? ORDER BY created_at DESC LIMIT 50',
  )
    .bind(user.id)
    .all<ReportRow>();
  return json({
    ok: true,
    reports: (results ?? []).map((r) => ({
      id: r.id,
      targetType: r.target_type,
      targetId: r.target_id,
      reason: r.reason,
      detail: r.detail,
      status: r.status,
      createdAt: r.created_at,
    })),
  });
};
