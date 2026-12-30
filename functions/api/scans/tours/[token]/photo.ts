/**
 * POST /api/scans/tours/:token/photo?i=N&seq=S — 자동 로드뷰 지점 사진 조각 하나를 D1 에 저장 (2026-12-30)
 *
 *  · 로그인 + 만든 사람(owner)만. 남의 토큰이면 404.
 *  · 본문: JPEG 원본 바이트 그대로(application/octet-stream · 최대 768KB 조각).
 *  · i = 지점 index(0부터) · seq = 그 지점 사진의 조각 번호(0부터).
 *    사진 크기(manifest.spots[i].bytes)로 기대 조각 수·조각 크기를 정한다.
 *  응답 200 { ok, token, idx, seq, received_chunks, total_chunks }
 */

import { requireUser } from '../../../../_lib/auth';
import { ApiError, badRequest, json } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import {
  TOUR_SHARE_CHUNK_BYTES,
  ensureTourShareSchema,
  getTourShare,
  isTourShareToken,
  putTourSharePhotoChunk,
  tourPhotoChunkCount,
  type TourShareManifest,
} from '../../../../_lib/tourShare';

function shareNotFound(): ApiError {
  return new ApiError(404, 'not_found', '공유 링크를 찾을 수 없어요.');
}

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const token = String(params.token ?? '').toLowerCase();
  if (!isTourShareToken(token)) throw shareNotFound();

  const db = env.DB;
  await ensureTourShareSchema(db);
  const row = await getTourShare(db, token);
  if (!row || row.owner_user_id !== user.id) throw shareNotFound();
  if (row.state !== 'open') throw new ApiError(409, 'share_closed', '이미 공유 링크가 완성됐어요.');

  let manifest: TourShareManifest;
  try {
    manifest = JSON.parse(row.manifest) as TourShareManifest;
  } catch {
    throw shareNotFound();
  }
  const url = new URL(request.url);
  const idxRaw = url.searchParams.get('i');
  const seqRaw = url.searchParams.get('seq');
  const idx = Number(idxRaw);
  const seq = Number(seqRaw);
  if (idxRaw === null || idxRaw === '' || !Number.isInteger(idx) || idx < 0 || idx >= manifest.spots.length) {
    throw badRequest('지점 번호(i)가 올바르지 않아요.');
  }
  const photoBytes = manifest.spots[idx].bytes;
  const totalChunks = tourPhotoChunkCount(photoBytes);
  if (seqRaw === null || seqRaw === '' || !Number.isInteger(seq) || seq < 0 || seq >= totalChunks) {
    throw badRequest('조각 번호(seq)가 올바르지 않아요.');
  }
  const expected = Math.min(TOUR_SHARE_CHUNK_BYTES, photoBytes - seq * TOUR_SHARE_CHUNK_BYTES);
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

  await putTourSharePhotoChunk(db, token, idx, seq, buf, Date.now());
  return json({ ok: true, token, idx, seq, received_chunks: totalChunks, total_chunks: totalChunks });
};
