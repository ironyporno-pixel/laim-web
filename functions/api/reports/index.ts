import { randomHex, requireUser } from '../../_lib/auth';
import { ensurePlatformSchema } from '../../_lib/schema';
import { badRequest, json, readJson, vEnum, vStr } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

const REPORT_REASONS = ['임금체불', '노쇼', '비매너', '허위공고', '기타'] as const;
const REPORT_TARGET_TYPES = ['user', 'job', 'chat', 'community', 'etc'] as const;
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

/** POST /api/reports — 안전 · 신고 센터에서 신고 접수 */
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

  const now = Date.now();
  const id = `rep_${randomHex(8)}`;
  await ensurePlatformSchema(env.DB);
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
