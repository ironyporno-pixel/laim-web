/**
 * POST /api/scans/shares/:token/complete — 조각을 다 올린 공유 링크를 공개(ready)로 마감 (2026-12-30 · 빌드 25)
 *
 *  · 로그인 필요 + 만든 사람(owner)만. 남의 토큰이면 404.
 *  · 모든 조각(received_bytes == total_bytes · received_chunks == total_chunks)이 차야 ready.
 *    모자라면 409 share_incomplete.
 *  · 이미 ready 면 그대로 링크를 돌려준다(중복 호출 안전).
 *  응답 200 { ok, token, url, bytes, chunks, created_at[, already: true] }
 */

import { requireUser } from '../../../../_lib/auth';
import { ApiError, json } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import {
  ensureScanShareSchema,
  getScanShare,
  isScanShareToken,
  markScanShareReady,
  scanShareUrl,
} from '../../../../_lib/scanShare';

function shareNotFound(): ApiError {
  return new ApiError(404, 'not_found', '공유 링크를 찾을 수 없어요.');
}

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const token = String(params.token ?? '').toLowerCase();
  if (!isScanShareToken(token)) throw shareNotFound();

  const db = env.DB;
  await ensureScanShareSchema(db);
  const row = await getScanShare(db, token);
  if (!row || row.owner_user_id !== user.id) throw shareNotFound();

  if (row.state === 'ready') {
    return json({
      ok: true,
      token,
      url: scanShareUrl(token),
      bytes: row.total_bytes,
      chunks: row.total_chunks,
      created_at: row.created_at,
      already: true,
    });
  }

  if (row.received_bytes !== row.total_bytes || row.received_chunks !== row.total_chunks) {
    throw new ApiError(
      409,
      'share_incomplete',
      `아직 3D 파일이 다 올라가지 않았어요. (${row.received_chunks}/${row.total_chunks}조각 · ${row.received_bytes}/${row.total_bytes}바이트)`,
    );
  }

  await markScanShareReady(db, token, Date.now());
  return json({
    ok: true,
    token,
    url: scanShareUrl(token),
    bytes: row.total_bytes,
    chunks: row.total_chunks,
    created_at: row.created_at,
  });
};
