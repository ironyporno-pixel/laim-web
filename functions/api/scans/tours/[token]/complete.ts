/**
 * POST /api/scans/tours/:token/complete — 자동 로드뷰 투어 공유를 공개(ready)로 마감 (2026-12-30)
 *
 *  · 로그인 + 만든 사람(owner)만. 남의 토큰이면 404.
 *  · 지점마다 사진 조각이 기대 수만큼(manifest.spots[i].bytes → ceil(bytes/768KB)) 다 왔는지 확인한다.
 *    모자라면 409 share_incomplete. 이미 ready 면 그대로 링크를 돌려준다(중복 호출 안전).
 *  응답 200 { ok, token, url, spots, bytes, created_at[, already: true] }
 */

import { requireUser } from '../../../../_lib/auth';
import { ApiError, json } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import {
  ensureTourShareSchema,
  getTourShare,
  isTourShareToken,
  listTourSharePhotoProgress,
  markTourShareReady,
  tourPhotoChunkCount,
  tourShareUrl,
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

  if (row.state === 'ready') {
    return json({ ok: true, token, url: tourShareUrl(token), spots: row.spot_count, bytes: row.total_photo_bytes, created_at: row.created_at, already: true });
  }

  let manifest: TourShareManifest;
  try {
    manifest = JSON.parse(row.manifest) as TourShareManifest;
  } catch {
    throw shareNotFound();
  }
  const progress = await listTourSharePhotoProgress(db, token);
  const byIdx = new Map(progress.map((p) => [p.idx, p]));
  for (let i = 0; i < manifest.spots.length; i += 1) {
    const expectChunks = tourPhotoChunkCount(manifest.spots[i].bytes);
    const got = byIdx.get(i);
    if (!got || got.chunks !== expectChunks || got.bytes !== manifest.spots[i].bytes) {
      throw new ApiError(409, 'share_incomplete', `아직 투어 사진이 다 올라가지 않았어요. (${i + 1}번째 지점)`);
    }
  }
  await markTourShareReady(db, token, Date.now());
  return json({ ok: true, token, url: tourShareUrl(token), spots: row.spot_count, bytes: row.total_photo_bytes, created_at: row.created_at });
};
