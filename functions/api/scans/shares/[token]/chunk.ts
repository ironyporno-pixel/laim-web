/**
 * POST /api/scans/shares/:token/chunk?seq=N — USDZ 조각 하나를 D1 에 저장 (2026-12-30 · 빌드 25)
 *
 *  · 로그인 필요 + 만든 사람(owner)만. 남의 토큰이면 404 (존재 여부를 알려 주지 않는다).
 *  · 본문: 원본 바이트 그대로 (Content-Type: application/octet-stream, 최대 768KB)
 *    — expo/fetch 는 FormData 파일 파트를 거부하므로 앱이 파일을 조각내어 원시 바이트로 보낸다.
 *  · seq 0 ~ total_chunks-1. 마지막 조각만 짧고 나머지는 정확히 chunk_bytes 여야 한다.
 *  · 같은 seq 를 다시 보내면 덮어쓴다(재시도해도 겹치지 않음).
 *  응답 200 { ok, token, seq, received_chunks, total_chunks, received_bytes, total_bytes }
 *  오류: 404 not_found · 409 share_closed · 413 payload_too_large · 400 bad_request
 */

import { requireUser } from '../../../../_lib/auth';
import { ApiError, badRequest, json } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import {
  ensureScanShareSchema,
  expectedScanShareChunkBytes,
  getScanShare,
  isScanShareToken,
  putScanShareChunk,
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
  if (row.state !== 'open') {
    throw new ApiError(409, 'share_closed', '이미 공유 링크가 완성됐어요.');
  }

  const seqRaw = new URL(request.url).searchParams.get('seq');
  const seq = Number(seqRaw);
  if (seqRaw === null || seqRaw === '' || !Number.isInteger(seq) || seq < 0 || seq >= row.total_chunks) {
    throw badRequest('조각 번호(seq)가 올바르지 않아요.');
  }
  const expected = expectedScanShareChunkBytes(row.total_bytes, seq);
  if (expected <= 0) throw badRequest('조각 번호(seq)가 올바르지 않아요.');

  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > expected + 1024) {
    throw new ApiError(413, 'payload_too_large', '조각이 너무 커요. 정해진 크기로 나눠 보내 주세요.');
  }

  let buf: Uint8Array;
  try {
    buf = new Uint8Array(await request.arrayBuffer());
  } catch {
    throw badRequest('조각을 읽지 못했어요. 다시 보내 주세요.');
  }
  if (buf.byteLength !== expected) {
    throw badRequest(`조각 크기가 맞지 않아요. (받은 ${buf.byteLength}바이트 · 기대 ${expected}바이트)`);
  }

  const counts = await putScanShareChunk(db, token, seq, buf, Date.now());
  return json({
    ok: true,
    token,
    seq,
    received_chunks: counts.chunks,
    total_chunks: row.total_chunks,
    received_bytes: counts.bytes,
    total_bytes: row.total_bytes,
  });
};
