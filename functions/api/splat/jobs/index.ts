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
import { optionalUser } from '../../../_lib/auth';
import type { PagesContext } from '../../../_lib/types';
import {
  SPLAT_MAX_IMAGE_BYTES,
  SPLAT_MAX_IMAGES,
  SPLAT_MAX_UPLOAD_BYTES,
  SPLAT_QUALITIES,
  normalizeSplatQuality,
  splatConfig,
  splatNotConfigured,
  submitSplatJobToGpu,
} from '../../../_lib/splat';
import {
  checkGatewayHealth,
  ensureGpuReadyForUpload,
  recordJob,
  saladConfig,
  splatWakingBody,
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
  const gate = await ensureGpuReadyForUpload(env, cfg);
  if (!gate.ready) return json(splatWakingBody(gate.view), 503);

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

  const submitted = await submitSplatJobToGpu(cfg, out);
  const jobId = submitted.jobId;

  // 로그인 토큰이 있으면 잡 주인을 기억한다 — 완성됐을 때 푸시를 보내기 위해서 (없으면 익명 잡, 기존처럼 동작)
  const owner = await optionalUser(request, env.DB).catch(() => null);

  // 잡 등록 — reap(유휴 정리)과 자동 끄기가 "잡이 도는 중"을 알 수 있게
  await recordJob(env, { jobId, quality, frames: count, ownerUserId: owner?.id ?? null });

  return json(
    {
      ok: true,
      job_id: jobId,
      status: submitted.status,
      poll_interval_sec: submitted.pollIntervalSec,
      status_url: `/api/splat/jobs/${jobId}`,
      result_url: `/api/splat/jobs/${jobId}/result?format=splat`,
    },
    202,
  );
};
