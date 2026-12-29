/**
 * /api/splat/uploads — 걷기 스캔 3D '나눠 올리기' 시작 (2026-12-28 · IMG_5160 연결 끊김 해결)
 *
 *  2026-12-29: GPU 서버가 켜지는 동안(약 10분) 사진을 먼저 올려 둘 수 있게, 기동 중(starting)에도
 *  업로드 세션을 바로 만들어 200 을 돌려준다. 서버가 준비돼야 업로드가 시작되던 때는 10분 기동과
 *  임대 시간이 맞물려 서버가 준비되자마자 잠드는 일이 반복됐다.
 *
 *  GET  /api/splat/uploads
 *       → { ok, configured, chunk_size, max_frames, max_bytes, chunk_max_bytes } (상태 확인용 · 저장 안 함)
 *
 *  POST /api/splat/uploads   (JSON { quality } 또는 빈 본문)
 *       → 200 { ok, upload_id, chunk_size, max_frames, max_bytes, chunk_max_bytes,
 *               server_state, eta_min_sec, eta_max_sec, elapsed_sec, expires_at, expires_in_sec }
 *       · GPU 가 꺼져 있으면 자동으로 켠다(ensureAwake). 기동 중이어도 업로드 세션을 만들고 200
 *         (server_state:'starting') — 앱은 서버를 기다리지 않고 사진을 먼저 올려 둔다.
 *       · 자동 전원 장치가 없으면 503 splat_power_unavailable, 기동 실패면 502 splat_wake_failed.
 *       · 이후 앱은 POST /api/splat/uploads/:id/chunk 로 1~4장씩 나눠 올리고,
 *         POST /api/splat/uploads/:id/commit 으로 GPU POST /jobs 를 한 번에 보낸다.
 *         (commit 때 아직 기동 중이면 503 splat_waking — 스테이징은 그대로 두어 앱이 준비된 뒤 commit 만 다시 부른다.)
 *       · 기존 POST /api/splat/jobs(한 번에 통째 업로드)는 구버전 앱 호환을 위해 그대로 둔다.
 *  2026-12-29: 로그인 토큰(Authorization)이 있으면 업로드 세션에 주인(owner_user_id)을 적어 둔다 —
 *  서버 자동 commit 으로 잡이 시작돼도 완성 푸시·알림이 회원에게 가게 한다.
 */
import { ApiError, json } from '../../../_lib/http';
import { optionalUser } from '../../../_lib/auth';
import type { PagesContext } from '../../../_lib/types';
import { normalizeSplatQuality, splatConfig, splatNotConfigured } from '../../../_lib/splat';
import { ensureAwake, ensureSplatSchema, touchUploadLease } from '../../../_lib/splatPower';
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

  // GPU 를 켠다 — 꺼져 있으면 자동 start, 이미 기동 중이면 그대로. 기동 중(starting)이어도 업로드 세션을 만든다.
  const view = await ensureAwake(env, cfg);
  if (view.state === 'unavailable') {
    throw new ApiError(503, 'splat_power_unavailable', '3D 서버가 꺼져 있고 자동으로 켤 수 없어요. 잠시 후 다시 시도해 주세요.');
  }
  if (view.state === 'failed') {
    throw new ApiError(502, 'splat_wake_failed', '3D 서버를 켜지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  const db = env.DB;
  await ensureSplatSchema(db);
  const now = Date.now();
  await touchUploadLease(env, now);

  // 로그인 토큰이 있으면 세션 주인을 기억한다 — 서버 자동 commit 으로 잡이 시작돼도 완성 푸시를 보내려면 필요하다 (2026-12-29)
  const owner = await optionalUser(request, env.DB).catch(() => null);
  const upload = await createSplatUpload(db, { quality, now, ownerUserId: owner?.id ?? null });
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
    // GPU 상태 정보 — 'starting' 이어도 사진은 지금부터 올려 두면 된다 (commit 때 ready 여야 GPU 로 넘어간다)
    server_state: view.state,
    eta_min_sec: view.etaMinSec,
    eta_max_sec: view.etaMaxSec,
    elapsed_sec: view.elapsedSec,
  });
};
