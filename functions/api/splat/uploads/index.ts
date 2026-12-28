/**
 * /api/splat/uploads — 걷기 스캔 3D '나눠 올리기' 시작 (2026-12-28 · IMG_5160 연결 끊김 해결)
 *
 *  GET  /api/splat/uploads
 *       → { ok, configured, chunk_size, max_frames, max_bytes, chunk_max_bytes } (상태 확인용 · 저장 안 함)
 *
 *  POST /api/splat/uploads   (JSON { quality } 또는 빈 본문)
 *       → 200 { ok, upload_id, chunk_size, max_frames, max_bytes, chunk_max_bytes, expires_at }
 *       · GPU 가 꺼져 있으면 자동으로 켜고 503 { ok:false, code:'splat_waking', … } — 앱은 기동을 폴링한 뒤 다시 호출
 *       · 이후 앱은 POST /api/splat/uploads/:id/chunk 로 1~4장씩 나눠 올리고,
 *         POST /api/splat/uploads/:id/commit 으로 GPU POST /jobs 를 한 번에 보낸다.
 *       · 기존 POST /api/splat/jobs(한 번에 통째 업로드)는 구버전 앱 호환을 위해 그대로 둔다.
 */
import { ApiError, json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import { normalizeSplatQuality, splatConfig, splatNotConfigured } from '../../../_lib/splat';
import { ensureSplatSchema, ensureGpuReadyForUpload, splatWakingBody, touchUploadLease } from '../../../_lib/splatPower';
import {
  SPLAT_UPLOAD_CHUNK_MAX_BYTES,
  SPLAT_UPLOAD_CHUNK_MAX_FRAMES,
  SPLAT_UPLOAD_CHUNK_SIZE,
  SPLAT_UPLOAD_MAX_BYTES,
  SPLAT_UPLOAD_MAX_FRAMES,
  SPLAT_UPLOAD_TTL_MS,
  createSplatUpload,
} from '../../../_lib/splatUpload';

export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  return json({
    ok: true,
    configured: !!cfg,
    chunk_size: SPLAT_UPLOAD_CHUNK_SIZE,
    max_frames: SPLAT_UPLOAD_MAX_FRAMES,
    max_bytes: SPLAT_UPLOAD_MAX_BYTES,
    chunk_max_bytes: SPLAT_UPLOAD_CHUNK_MAX_BYTES,
    chunk_max_frames: SPLAT_UPLOAD_CHUNK_MAX_FRAMES,
  });
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) throw splatNotConfigured();

  let qualityRaw: unknown = 'standard';
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('application/json')) {
    try {
      const body = (await request.json()) as Record<string, unknown> | null;
      if (body && typeof body === 'object') qualityRaw = body.quality ?? 'standard';
    } catch {
      throw new ApiError(400, 'bad_request', '요청 본문(JSON)을 읽을 수 없어요.');
    }
  } else if (contentType.includes('multipart/form-data')) {
    // 앱 FormData 로 보낸 경우(quality 필드만)도 받아 준다
    try {
      const form = await request.formData();
      qualityRaw = form.get('quality') ?? 'standard';
    } catch {
      qualityRaw = 'standard';
    }
  }
  const quality = normalizeSplatQuality(qualityRaw);

  // GPU 확인 · 꺼져 있으면 자동으로 켠다 (기동 중이면 503 splat_waking — 앱이 폴링)
  const gate = await ensureGpuReadyForUpload(env, cfg);
  if (!gate.ready) return json(splatWakingBody(gate.view), 503);

  const db = env.DB;
  await ensureSplatSchema(db);
  const now = Date.now();
  await touchUploadLease(env, now);

  const upload = await createSplatUpload(db, { quality, now });
  return json({
    ok: true,
    upload_id: upload.upload_id,
    chunk_size: SPLAT_UPLOAD_CHUNK_SIZE,
    max_frames: SPLAT_UPLOAD_MAX_FRAMES,
    max_bytes: SPLAT_UPLOAD_MAX_BYTES,
    chunk_max_bytes: SPLAT_UPLOAD_CHUNK_MAX_BYTES,
    chunk_max_frames: SPLAT_UPLOAD_CHUNK_MAX_FRAMES,
    expires_at: upload.expires_at,
    expires_in_sec: Math.round(SPLAT_UPLOAD_TTL_MS / 1000),
  });
};
