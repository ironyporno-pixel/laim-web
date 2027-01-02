import { randomHex, requireUser } from '../../_lib/auth';
import { VERIFY_KINDS, VERIFY_KIND_LABEL, type VerifyKind } from '../../_lib/verificationKinds';
import { conflict, badRequest, json, readJson, vEnum, vStr } from '../../_lib/http';
import { noticeStmt } from '../../_lib/repo';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext } from '../../_lib/types';

// 인증 종류 — biz 사업자등록증 · license 자격증 · safety 건설기초안전교육 이수증 (2027-01-02 · 4차)
export { VERIFY_KINDS, VERIFY_KIND_LABEL, VERIFY_KIND_OPTIONS, isVerifyKind, verifyKindLabel } from '../../_lib/verificationKinds';
export type { VerifyKind } from '../../_lib/verificationKinds';

const MAX_DOC_CHARS = 3_000_000;

interface VerificationRow {
  id: string;
  user_id: string;
  kind: string;
  note: string;
  status: string;
  admin_note: string;
  created_at: number;
  reviewed_at: number | null;
}

/** GET /api/me/verify-request — 내 인증 서류 신청 최신 상태 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const { results } = await env.DB.prepare(
    `SELECT id, user_id, kind, note, status, admin_note, created_at, reviewed_at
       FROM verification_requests
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT 5`,
  )
    .bind(user.id)
    .all<VerificationRow>();

  const requests = (results ?? []).map((r) => ({
    id: r.id,
    kind: r.kind,
    kindLabel: VERIFY_KIND_LABEL[r.kind as VerifyKind] ?? r.kind,
    note: r.note,
    status: r.status,
    adminNote: r.admin_note,
    createdAt: r.created_at,
    reviewedAt: r.reviewed_at,
  }));

  return json({ ok: true, latest: requests[0] ?? null, requests });
};

/**
 * POST /api/me/verify-request — 사업자/자격 인증 서류 접수
 *  body: { kind: 'biz' | 'license' | 'safety', docDataUrl, note? }
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);

  const kind = vEnum(body.kind, '인증 종류', VERIFY_KINDS);
  const note = body.note === undefined ? '' : vStr(body.note, '메모', { min: 0, max: 500, optional: true });

  if (typeof body.docDataUrl !== 'string' || !body.docDataUrl.trim()) {
    throw badRequest('서류 사진을 첨부해 주세요.');
  }
  const docDataUrl = body.docDataUrl.trim();
  if (docDataUrl.length > MAX_DOC_CHARS) {
    throw badRequest('서류 사진이 너무 커요. 한 장만, 조금 작게 줄여 주세요.');
  }
  if (!/^(data:image\/[a-z0-9.+-]+;base64,|https:\/\/)/i.test(docDataUrl)) {
    throw badRequest('서류 사진은 이미지(data:image/…) 또는 https 주소만 올릴 수 있어요.');
  }

  const pending = await env.DB.prepare(
    "SELECT id FROM verification_requests WHERE user_id = ? AND status = '대기' LIMIT 1",
  )
    .bind(user.id)
    .first<{ id: string }>();
  if (pending) {
    throw conflict('이미 심사 중인 인증 신청이 있어요. 결과를 기다려 주세요.');
  }

  const now = Date.now();
  const id = `vr_${randomHex(8)}`;
  const kindLabel = VERIFY_KIND_LABEL[kind];
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO verification_requests (id, user_id, kind, doc_data_url, note, status, admin_note, created_at, reviewed_at)
       VALUES (?, ?, ?, ?, ?, '대기', '', ?, NULL)`,
    ).bind(id, user.id, kind, docDataUrl, note, now),
    noticeStmt(
      env.DB,
      user.id,
      'system',
      '인증 서류를 접수했어요',
      `${kindLabel} 서류가 접수됐어요. 운영진 확인 후 결과를 알려드려요.`,
      now,
      '/verify',
    ),
  ]);

  return json(
    {
      ok: true,
      request: { id, kind, kindLabel, note, status: '대기', createdAt: now },
    },
    201,
  );
};
