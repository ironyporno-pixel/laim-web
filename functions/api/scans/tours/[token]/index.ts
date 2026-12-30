/**
 * /api/scans/tours/:token — 내 자동 로드뷰 공유 링크 상태 보기 / 링크 끊기 (2026-12-30)
 *
 *  GET    → { ok, share: { token, url, label, spots, bytes, state, views, created_at, updated_at } } (로그인 + 만든 사람만)
 *  DELETE → { ok, token, deleted: true } — 보관 사진 조각까지 지워 링크가 바로 열리지 않게 한다.
 *           남의 토큰·없는 토큰은 404.
 */

import { requireUser } from '../../../../_lib/auth';
import { ApiError, json } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import { deleteTourShare, ensureTourShareSchema, getTourShare, isTourShareToken, toTourShareMeta } from '../../../../_lib/tourShare';

function shareNotFound(): ApiError {
  return new ApiError(404, 'not_found', '공유 링크를 찾을 수 없어요.');
}

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const token = String(params.token ?? '').toLowerCase();
  if (!isTourShareToken(token)) throw shareNotFound();
  await ensureTourShareSchema(env.DB);
  const row = await getTourShare(env.DB, token);
  if (!row || row.owner_user_id !== user.id) throw shareNotFound();
  return json({ ok: true, share: toTourShareMeta(row) });
};

export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const token = String(params.token ?? '').toLowerCase();
  if (!isTourShareToken(token)) throw shareNotFound();
  await ensureTourShareSchema(env.DB);
  const row = await getTourShare(env.DB, token);
  if (!row || row.owner_user_id !== user.id) throw shareNotFound();
  await deleteTourShare(env.DB, token);
  return json({ ok: true, token, deleted: true });
};
