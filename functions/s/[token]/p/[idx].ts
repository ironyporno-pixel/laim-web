/**
 * GET /s/:token/p/:idx — 자동 로드뷰 지점 파노라마 JPEG (2026-12-30)
 *  · ready 상태인 투어 공유만. 토큰을 가진 사람만(로그인 불필요).
 *  · D1 에 조각(base64)으로 나눠 보관한 사진을 순서대로 읽어 합쳐 내려준다 — 한 지점 사진은 보통 수백 KB.
 *  · Content-Type image/jpeg · private, no-store · noindex · no-referrer
 */

import type { PagesContext } from '../../../_lib/types';
import { ensureTourShareSchema, getTourShare, isTourShareToken, readTourSharePhoto } from '../../../_lib/tourShare';

function jpegHeaders(length: number): Headers {
  const headers = new Headers();
  headers.set('Content-Type', 'image/jpeg');
  headers.set('Content-Length', String(length));
  headers.set('Cache-Control', 'private, max-age=300');
  headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  return headers;
}

function notFound(): Response {
  return new Response('사진을 찾을 수 없어요.', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive' },
  });
}

export const onRequestGet = async ({ env, params }: PagesContext): Promise<Response> => {
  const token = String(params.token ?? '').toLowerCase();
  const idx = Number(params.idx);
  if (!isTourShareToken(token) || !Number.isInteger(idx) || idx < 0) return notFound();
  await ensureTourShareSchema(env.DB);
  const row = await getTourShare(env.DB, token);
  if (!row || row.state !== 'ready' || idx >= row.spot_count) return notFound();
  const bytes = await readTourSharePhoto(env.DB, token, idx);
  if (!bytes || bytes.byteLength === 0) return notFound();
  return new Response(bytes as unknown as BodyInit, { status: 200, headers: jpegHeaders(bytes.byteLength) });
};
