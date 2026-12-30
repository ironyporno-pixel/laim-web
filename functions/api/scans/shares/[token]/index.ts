/**
 * /api/scans/shares/:token — 내 공유 링크 하나의 상태 보기 / 링크 끊기 (2026-12-30 · 빌드 25)
 *
 *  GET    /api/scans/shares/:token (로그인 + 만든 사람만)
 *         → { ok, share: { token, url, label, bytes, received_bytes, chunks, received_chunks,
 *                          state, views, created_at, updated_at } }
 *
 *  DELETE /api/scans/shares/:token (로그인 + 만든 사람만)
 *         → { ok, token, deleted: true } — 보관 조각까지 모두 지워 링크가 바로 열리지 않게 한다.
 *         남의 토큰·없는 토큰은 404 (존재 여부를 알려 주지 않는다).
 */

import { requireUser } from '../../../../_lib/auth';
import { ApiError, json } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import {
  deleteScanShare,
  ensureScanShareSchema,
  getScanShare,
  isScanShareToken,
  toScanShareMeta,
} from '../../../../_lib/scanShare';

function shareNotFound(): ApiError {
  return new ApiError(404, 'not_found', '공유 링크를 찾을 수 없어요.');
}

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const token = String(params.token ?? '').toLowerCase();
  if (!isScanShareToken(token)) throw shareNotFound();
  await ensureScanShareSchema(env.DB);
  const row = await getScanShare(env.DB, token);
  if (!row || row.owner_user_id !== user.id) throw shareNotFound();
  return json({
    ok: true,
    share: {
      ...toScanShareMeta(row),
      received_bytes: row.received_bytes,
      received_chunks: row.received_chunks,
    },
  });
};

export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const token = String(params.token ?? '').toLowerCase();
  if (!isScanShareToken(token)) throw shareNotFound();
  await ensureScanShareSchema(env.DB);
  const row = await getScanShare(env.DB, token);
  if (!row || row.owner_user_id !== user.id) throw shareNotFound();
  await deleteScanShare(env.DB, token);
  return json({ ok: true, token, deleted: true });
};
