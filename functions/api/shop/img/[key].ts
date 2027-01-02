/**
 * GET /api/shop/img/:key — 관리자가 올린 자재 상품 사진 (Cloudflare R2 버킷 SHOP_IMAGES)
 *  · key 예: `shop/2f1c….webp` (POST /api/admin/shop-images 가 올린 키)
 *  · 바인딩이 없거나 없는 사진이면 404 — 정적 샘플(/shop/img/…)은 Pages 가 직접 서빙한다.
 */

import { ApiError } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

const IMAGE_KEY_RE = /^shop\/[A-Za-z0-9._-]{4,80}$/;

function mimeFromKey(key: string): string {
  const ext = (key.split('.').pop() || '').toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  return 'image/webp';
}

export const onRequestGet = async ({ env, params }: PagesContext): Promise<Response> => {
  const key = decodeURIComponent(String(params?.key ?? ''));
  if (!IMAGE_KEY_RE.test(key)) throw new ApiError(404, 'not_found', '사진을 찾을 수 없어요.');
  if (!env.SHOP_IMAGES) throw new ApiError(404, 'not_found', '사진을 찾을 수 없어요.');
  const obj = await env.SHOP_IMAGES.get(key);
  if (!obj) throw new ApiError(404, 'not_found', '사진을 찾을 수 없어요.');
  const headers = new Headers();
  headers.set('Content-Type', mimeFromKey(key));
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  return new Response(obj.body ?? (await obj.arrayBuffer()), { status: 200, headers });
};
