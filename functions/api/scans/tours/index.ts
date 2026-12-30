/**
 * /api/scans/tours — 자동 로드뷰 투어 원격 공유 링크 (2026-12-30)
 *
 *  모두 로그인(Authorization: Bearer <앱 세션 토큰>) 필요 — 본인 투어만 다룬다.
 *
 *  GET  /api/scans/tours
 *       → { ok, count, items: [ { token, url, label, spots, bytes, state, views, created_at, updated_at } ] }
 *
 *  POST /api/scans/tours   JSON { label?, manifest }
 *       → 201 { ok, token, url, label, spots, bytes, chunk_bytes, max_bytes }
 *         · manifest: { v:1, title, spots:[{ name, bytes, links:[{ to, yaw, label }] }] }
 *           links.to 는 spots 배열의 0부터 index
 *         · 이후 앱은 POST /api/scans/tours/:token/photo?i=N&seq=S 로 지점 사진을 768KB 조각으로 올리고,
 *           POST /api/scans/tours/:token/complete 로 마감한다 → https://laim.co.kr/s/:token
 */

import { requireUser } from '../../../_lib/auth';
import { ApiError, badRequest, json, readJson } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import {
  TOUR_SHARE_CHUNK_BYTES,
  TOUR_SHARE_MAX_BYTES,
  createTourShare,
  ensureTourShareSchema,
  normalizeTourShareLabel,
  toTourShareMeta,
  tourShareUrl,
  validateTourShareManifest,
  type TourShareRow,
} from '../../../_lib/tourShare';

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensureTourShareSchema(env.DB);
  const res = await env.DB.prepare(
    `SELECT token, owner_user_id, label, manifest, spot_count, total_photo_bytes, state, views, created_at, updated_at
     FROM tour_shares WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT 100`,
  )
    .bind(user.id)
    .all<TourShareRow>();
  const items = (res.results ?? []).map(toTourShareMeta);
  return json({ ok: true, count: items.length, items });
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const body = await readJson(request);
  const check = validateTourShareManifest(body.manifest);
  if (!check.ok) throw badRequest(check.message, { manifest: 'invalid' });
  if (check.totalBytes > TOUR_SHARE_MAX_BYTES) {
    throw new ApiError(413, 'payload_too_large', '투어 전체 사진이 너무 커요(최대 60MB).');
  }
  await ensureTourShareSchema(env.DB);
  const now = Date.now();
  const row = await createTourShare(env.DB, {
    ownerUserId: user.id,
    label: normalizeTourShareLabel(body.label) || check.manifest.title,
    manifest: check.manifest,
    spotCount: check.spotCount,
    totalBytes: check.totalBytes,
    now,
  });
  return json(
    {
      ok: true,
      token: row.token,
      url: tourShareUrl(row.token),
      label: row.label,
      spots: row.spot_count,
      bytes: row.total_photo_bytes,
      chunk_bytes: TOUR_SHARE_CHUNK_BYTES,
      max_bytes: TOUR_SHARE_MAX_BYTES,
      created_at: row.created_at,
    },
    201,
  );
};
