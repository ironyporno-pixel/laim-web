/**
 * GET /s/:token/tour.json — 자동 로드뷰 투어 manifest (2026-12-30)
 *  · ready 상태인 투어 공유만. 토큰을 가진 사람만(로그인 불필요) · no-store · noindex
 */

import type { PagesContext } from '../../_lib/types';
import { ensureTourShareSchema, getTourShare, isTourShareToken } from '../../_lib/tourShare';

function notFound(): Response {
  return new Response(JSON.stringify({ ok: false, error: '찾을 수 없어요.' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive' },
  });
}

export const onRequestGet = async ({ env, params }: PagesContext): Promise<Response> => {
  const token = String(params.token ?? '').toLowerCase();
  if (!isTourShareToken(token)) return notFound();
  await ensureTourShareSchema(env.DB);
  const row = await getTourShare(env.DB, token);
  if (!row || row.state !== 'ready') return notFound();
  let manifest: unknown = null;
  try {
    manifest = JSON.parse(row.manifest);
  } catch {
    return notFound();
  }
  return new Response(JSON.stringify(manifest), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'Referrer-Policy': 'no-referrer',
    },
  });
};
