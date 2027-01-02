/**
 * POST /api/admin/shop-images — 자재 상품 사진 올리기 (관리자 전용 · 2027-01-02)
 *
 *  · 본문: 사진 원본 바이트 (Content-Type: image/webp | image/jpeg | image/png) — 최대 5MB
 *  · Cloudflare R2 버킷 SHOP_IMAGES 바인딩에 `shop/<uuid>.<ext>` 키로 저장 → { ok:true, url:'/api/shop/img/shop/<uuid>.<ext>' }
 *  · 그 url 을 상품의 image 에 넣어 저장하면 앱·웹이 그 사진을 본다.
 *  · SHOP_IMAGES 바인딩이 없으면 503 image_storage_not_configured — 관리자 화면은 URL 입력으로 계속 쓸 수 있다.
 */

import { logAdminAction, requireAdmin } from '../../_lib/admin';
import { ApiError, badRequest, json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

const MAX_BYTES = 5 * 1024 * 1024;
const MIME_EXT: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  if (!env.SHOP_IMAGES) {
    throw new ApiError(503, 'image_storage_not_configured', '사진 저장소(R2 버킷 SHOP_IMAGES)가 아직 연결되지 않았어요. 사진 주소(URL)를 직접 입력해 주세요.');
  }
  const mime = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const ext = MIME_EXT[mime];
  if (!ext) throw badRequest('사진은 WEBP · JPG · PNG 형식만 올릴 수 있어요.', { image: 'unsupported_type' });
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    throw new ApiError(413, 'payload_too_large', '사진은 5MB 이하로 올려 주세요.');
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength === 0) throw badRequest('사진 파일이 비어 있어요.', { image: 'empty' });
  if (buf.byteLength > MAX_BYTES) throw new ApiError(413, 'payload_too_large', '사진은 5MB 이하로 올려 주세요.');

  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 24);
  const key = `shop/${id}.${ext}`;
  await env.SHOP_IMAGES.put(key, buf, {
    httpMetadata: { contentType: mime, cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { uploaderId: admin.id, uploadedAt: String(Date.now()) },
  });
  await logAdminAction(env.DB, admin, { action: 'shop_image.upload', targetType: 'shop_image', targetId: key, detail: `${mime} · ${buf.byteLength}B` });
  return json({ ok: true, key, url: `/api/shop/img/${key}`, size: buf.byteLength }, 201);
};
