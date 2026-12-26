/**
 * /api/splat/jobs — 걷기 스캔 프레임을 GPU 3D 가우시안 복원 서버(laim-splat-gpu)로 넘기는 프록시
 *
 *  GET  /api/splat/jobs
 *       → { ok, configured, autoPower, storage, serverReady, presets, maxImages }
 *         configured=false 이면 아직 SPLAT_API_TOKEN / SPLAT_API_URL 이 설정되지 않은 것 (503 아님 — 앱이 미리 안내)
 *         autoPower=true 면 SALAD_API_KEY 가 있어 꺼진 GPU 를 자동으로 켤 수 있다
 *
 *  POST /api/splat/jobs   (multipart/form-data: images 파일들 1~120장 + quality=fast|standard|quality)
 *       → 202 { ok, job_id, status, poll_interval_sec, status_url, result_url }
 *       · 사진들은 서버에서 그대로 GPU POST /jobs (multipart) 로 넘긴다. Bearer 토큰은 서버에만 있다.
 *       · GPU 가 꺼져 있으면(게이트웨이 /health 실패) Salad start 를 걸고
 *         503 { ok:false, code:'splat_waking', state, elapsed_sec, eta_min_sec, eta_max_sec, retry_after_sec } 를 돌려준다.
 *            (앱은 상태를 폴링해 ready 가 되면 자동으로 다시 올린다 — 보통 앱은 먼저 POST /api/splat/server/wake 를 부른다)
 *       · GPU 오류: 429 → 429 splat_busy, 400 → 400 splat_bad_request, 401/403 → 502 splat_auth, 그 밖 → 502
 *
 *  환경변수: SPLAT_API_TOKEN (GPU Bearer), SPLAT_API_URL (게이트웨이, 예: https://…salad.cloud),
 *            SALAD_API_KEY (SaladCloud Public API — 자동 켜기/끄기), SPLAT_RESULTS (R2 바인딩, 결과 영구 보관)
 */
import { ApiError, badRequest, json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import {
  SPLAT_MAX_IMAGE_BYTES,
  SPLAT_MAX_IMAGES,
  SPLAT_MAX_UPLOAD_BYTES,
  SPLAT_QUALITIES,
  SPLAT_UPSTREAM_TIMEOUT_MS,
  normalizeSplatQuality,
  splatConfig,
  splatNotConfigured,
  upstreamDetail,
} from '../../../_lib/splat';
import {
  checkGatewayHealth,
  ensureAwake,
  recordJob,
  saladConfig,
  touchUploadLease,
} from '../../../_lib/splatPower';
import { splatStoreKind } from '../../../_lib/splatStore';

const ALLOWED_MIME = /^image\/(jpeg|jpg|png|webp)$/i;

export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) {
    return json({
      ok: true,
      configured: false,
      autoPower: false,
      storage: 'none',
      serverReady: false,
      presets: SPLAT_QUALITIES,
      maxImages: SPLAT_MAX_IMAGES,
    });
  }
  // 가볍게 게이트웨이 헬스만 본다 (꺼져 있으면 403 이 금방 온다)
  const health = await checkGatewayHealth(cfg);
  return json({
    ok: true,
    configured: true,
    autoPower: !!saladConfig(env),
    storage: splatStoreKind(env),
    serverReady: health.ok,
    presets: SPLAT_QUALITIES,
    maxImages: SPLAT_MAX_IMAGES,
  });
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) throw splatNotConfigured();

  // 0) GPU 가 떠 있는지 먼저 확인 — 꺼져 있으면 자동으로 켜고, 준비될 때까지 앱이 폴링하게 한다
  const health = await checkGatewayHealth(cfg);
  if (!health.ok) {
    const view = await ensureAwake(env, cfg);
    if (view.state !== 'ready') {
      if (view.state === 'unavailable') {
        throw new ApiError(503, 'splat_power_unavailable', '3D 서버가 꺼져 있고 자동으로 켤 수 없어요. 잠시 후 다시 시도해 주세요.');
      }
      if (view.state === 'failed') {
        throw new ApiError(502, 'splat_wake_failed', '3D 서버를 켜지 못했어요. 잠시 후 다시 시도해 주세요.');
      }
      return json(
        {
          ok: false,
          code: 'splat_waking',
          error: '3D 서버를 켜고 있어요. 보통 4~7분 걸려요. 준비되면 자동으로 이어서 올려요.',
          state: view.state,
          elapsed_sec: view.elapsedSec,
          eta_min_sec: view.etaMinSec,
          eta_max_sec: view.etaMaxSec,
          retry_after_sec: 5,
        },
        503,
      );
    }
  }

  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw badRequest('multipart/form-data 로 사진 파일들을 보내 주세요.');
  }
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > SPLAT_MAX_UPLOAD_BYTES) {
    throw new ApiError(413, 'payload_too_large', '사진이 너무 많거나 커요. 장수를 줄이거나 해상도를 낮춰 주세요.');
  }

  // 업로드가 시작됐다 — 업로드 도중 reaper 가 끄지 않게 임대 연장
  await touchUploadLease(env, Date.now());

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw badRequest('사진 업로드 양식을 읽지 못했어요. 다시 시도해 주세요.');
  }

  const uploads: File[] = [];
  for (const key of ['images', 'photos', 'files']) {
    for (const item of form.getAll(key)) {
      if (typeof item !== 'string') uploads.push(item as File);
    }
  }
  if (uploads.length === 0) throw badRequest('올릴 사진이 없어요.');
  if (uploads.length > SPLAT_MAX_IMAGES) {
    throw new ApiError(413, 'payload_too_large', `사진은 한 번에 ${SPLAT_MAX_IMAGES}장까지 보낼 수 있어요.`);
  }

  const quality = normalizeSplatQuality(form.get('quality'));

  // GPU 로 넘길 multipart 를 새로 만든다 (파일 이름을 frame_0001.jpg 순서로 정리)
  const out = new FormData();
  out.append('quality', quality);
  let count = 0;
  for (const file of uploads) {
    if (!file || file.size === 0) continue;
    if (file.size > SPLAT_MAX_IMAGE_BYTES) {
      throw new ApiError(413, 'payload_too_large', '사진 한 장이 너무 커요(최대 25MB). 해상도를 낮춰 주세요.');
    }
    const type = (file.type || 'image/jpeg').toLowerCase();
    if (!ALLOWED_MIME.test(type)) {
      throw badRequest('사진은 JPEG · PNG · WebP 만 올릴 수 있어요.');
    }
    count += 1;
    const name = `frame_${String(count).padStart(4, '0')}.jpg`;
    out.append('images', file, name);
  }
  if (count === 0) throw badRequest('올릴 사진이 없어요.');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SPLAT_UPSTREAM_TIMEOUT_MS);
  let upstream: Response;
  try {
    upstream = await fetch(`${cfg.baseUrl}/jobs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' },
      body: out,
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timer);
    throw new ApiError(502, 'splat_unreachable', '3D 복원 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  clearTimeout(timer);

  const text = await upstream.text();
  let data: Record<string, unknown> | null = null;
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    data = null;
  }

  if (!upstream.ok) {
    const detail = upstreamDetail(text);
    if (upstream.status === 429) {
      throw new ApiError(429, 'splat_busy', '지금 3D 복원 작업이 많아요. 잠시 후 다시 시도해 주세요.');
    }
    if (upstream.status === 401 || upstream.status === 403) {
      throw new ApiError(502, 'splat_auth', '3D 복원 서버 인증 설정(SPLAT_API_TOKEN)을 확인해 주세요.');
    }
    if (upstream.status === 400) {
      throw new ApiError(400, 'splat_bad_request', detail || '3D 복원 서버가 사진을 받지 못했어요.');
    }
    if (upstream.status === 413) {
      throw new ApiError(413, 'payload_too_large', detail || '사진 용량이 너무 커요.');
    }
    throw new ApiError(502, 'splat_upstream_error', '3D 복원 서버가 잠시 문제가 있어요. 잠시 후 다시 시도해 주세요.');
  }

  const jobId = typeof data?.job_id === 'string' ? data.job_id : '';
  if (!/^[0-9a-f]{24}$/.test(jobId)) {
    throw new ApiError(502, 'splat_invalid_response', '3D 복원 서버 응답을 해석하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  // 잡 등록 — reap(유휴 정리)과 자동 끄기가 "잡이 도는 중"을 알 수 있게
  await recordJob(env, { jobId, quality, frames: count });

  return json(
    {
      ok: true,
      job_id: jobId,
      status: typeof data?.status === 'string' ? data.status : 'queued',
      poll_interval_sec: Number(data?.poll_interval_sec) || 3,
      status_url: `/api/splat/jobs/${jobId}`,
      result_url: `/api/splat/jobs/${jobId}/result?format=splat`,
    },
    202,
  );
};
