/**
 * GET /api/share-image/:id — 공유 링크( /p/:id )의 og:image 이미지
 *  · 공고(job_…)·커뮤니티 글(cp_…)에 사진이 있으면 그 첫 사진을 그대로 내려준다.
 *  · 사진이 없으면 디자인 시안 C(기본형) 이미지 /img/og/laim-share-default.png 로 보낸다.
 */
import type { PagesContext } from '../../_lib/types';
import { ensurePlatformSchema } from '../../_lib/schema';

const SITE_ORIGIN = 'https://laim.co.kr';
const DEFAULT_OG = SITE_ORIGIN + '/img/og/laim-share-default.png';

function dataUrlToResponse(dataUrl: string): Response | null {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(dataUrl.trim());
  if (!m) return null;
  try {
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': m[1],
        'Cache-Control': 'public, max-age=86400',
      },
    });
  } catch {
    return null;
  }
}

export const onRequestGet = async ({ env, params }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const id = String(params.id ?? '');
  let first: string | null = null;

  if (id.startsWith('job_') || id.startsWith('seed-job-')) {
    const row = await env.DB.prepare(
      `SELECT p.data_url AS data_url FROM job_photos p JOIN jobs j ON j.id = p.job_id
        WHERE p.job_id = ? AND j.deleted_at IS NULL ORDER BY p.position ASC LIMIT 1`,
    )
      .bind(id)
      .first<{ data_url: string }>();
    first = row?.data_url ?? null;
  } else if (id.startsWith('cp_') || id.startsWith('seed-post-')) {
    const row = await env.DB.prepare(
      'SELECT images_json FROM community_posts WHERE id = ? AND deleted_at IS NULL AND hidden_at IS NULL',
    )
      .bind(id)
      .first<{ images_json: string }>();
    if (row?.images_json) {
      try {
        const arr = JSON.parse(row.images_json);
        if (Array.isArray(arr) && typeof arr[0] === 'string') first = arr[0];
      } catch {
        /* 무시 */
      }
    }
  }

  if (first && /^https:\/\//i.test(first)) {
    return Response.redirect(first, 302);
  }
  if (first) {
    const img = dataUrlToResponse(first);
    if (img) return img;
  }
  return Response.redirect(DEFAULT_OG, 302);
};
