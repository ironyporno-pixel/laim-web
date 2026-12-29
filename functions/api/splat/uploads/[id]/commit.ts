/**
 * POST /api/splat/uploads/:id/commit — 나눠 올린 사진들을 GPU POST /jobs 한 번으로 조립해 보낸다
 *
 *  요청: JSON { quality } (생략하면 처음 POST /api/splat/uploads 때의 quality)
 *  응답: 202 { ok, job_id, status, poll_interval_sec, status_url, result_url } — 기존 POST /api/splat/jobs 와 같은 모양
 *
 *  · 스테이징(splat_upload_frames · splat_upload_parts)의 사진을 frame_index 순서대로
 *    frame_0001.jpg … 로 다시 붙여 multipart 를 만든다 (사진 한 장씩만 메모리에 올렸다가 버린다).
 *  · 성공하면 잡을 등록(splat_jobs)하고 잡 ID 만 남긴다(중복 commit 은 같은 잡을 돌려준다).
 *    2026-12-29 부터 성공 뒤에도 스테이징 사진(프레임·조각)은 지우지 않는다 — GPU 인스턴스가 바뀌어 잡이
 *    사라졌을 때 이 원본으로 자동 재시작(splatPower.recoverLostJob)하기 위해서다.
 *    원본은 결과 보관에 성공하거나 잡이 실패로 끝날 때 releaseStagingForJob 이 지운다.
 *  · GPU 가 다시 잠들어 기동 중이면 503 splat_waking — 스테이징은 그대로 두어 앱이 준비된 뒤 commit 만 다시 부른다.
 *  · commit 이 중간에 끊겨 committing 잠금이 남았을 때: 180초(SPLAT_UPLOAD_COMMIT_STALE_MS) 안이면 409 commit_in_progress,
 *    그보다 오래된 잠금은 끊긴 요청으로 보고 다시 잡아 정상 진행한다 (앱 [다시 시도] 가 스스로 풀린다).
 *  2026-12-29: reapSplatServer 가 GPU ready 직후 서버가 대신 commit(autoCommitStagedUploads) 할 수 있다.
 *    그 잠금과 부딪히면 잠시(최대 4초) 기다려 결과를 확인하고 — 이미 committed 면 같은 잡을 duplicate 로 돌려준다.
 *    아직 진행 중이면 409 commit_in_progress (앱은 잠시 뒤 다시 불러 같은 잡을 받는다).
 *  · 전송 시도가 끝나 실패한 경우(400·413·5xx 등)는 스테이징을 즉시 청소한다.
 *    단, 서버에 닿지 못한 일시적 네트워크 오류(splat_unreachable)는 잠금만 풀어 두어 commit 재시도를 허용한다(30분 뒤 만료).
 */
import { ApiError, json } from '../../../../_lib/http';
import { optionalUser } from '../../../../_lib/auth';
import type { D1Database, PagesContext } from '../../../../_lib/types';
import { normalizeSplatQuality, splatConfig, splatNotConfigured, submitSplatJobToGpu } from '../../../../_lib/splat';
import { ensureSplatSchema, ensureGpuReadyForUpload, recordJob, splatWakingBody, touchUploadLease } from '../../../../_lib/splatPower';
import {
  SPLAT_UPLOAD_MAX_BYTES,
  SPLAT_UPLOAD_MAX_FRAMES,
  abortSplatUpload,
  buildStagedUploadForm,
  claimSplatUploadCommit,
  getSplatUpload,
  isSplatUploadCommitActive,
  listSplatUploadFrames,
  markSplatUploadCommitted,
  releaseSplatUploadCommit,
  type SplatUploadRow,
} from '../../../../_lib/splatUpload';

/** 다른 요청(서버 자동 commit 포함)이 잠금을 잡고 있을 때 결과를 기다리는 최대 시간 */
const COMMIT_SETTLE_WAIT_MS = 4000;
const COMMIT_SETTLE_STEP_MS = 600;

/**
 * committing 잠금이 풀릴 때까지 잠깐 기다린다 — 서버 자동 commit 이 먼저 잡았을 때
 * 그 결과(committed · job_id)를 duplicate 로 돌려주기 위해서다.
 *  · null: 업로드가 사라졌거나 만료됐다 (404) · 아직 committing 이면 그대로 돌려준다 (409)
 */
async function waitForUploadCommitSettle(db: D1Database, uploadId: string): Promise<SplatUploadRow | null> {
  const deadline = Date.now() + COMMIT_SETTLE_WAIT_MS;
  let row: SplatUploadRow | null = null;
  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, COMMIT_SETTLE_STEP_MS));
    row = await getSplatUpload(db, uploadId, Date.now());
    if (!row) return null;
    if (row.state !== 'committing' || !isSplatUploadCommitActive(row, Date.now())) return row;
  }
  return row;
}

function uploadNotFound(): ApiError {
  return new ApiError(404, 'upload_not_found', '올리던 사진을 찾지 못했어요. 처음부터 다시 올려 주세요.');
}

function jobResponse(jobId: string, status: string, pollIntervalSec: number, extra: Record<string, unknown> = {}): Response {
  return json(
    {
      ok: true,
      job_id: jobId,
      status,
      poll_interval_sec: pollIntervalSec,
      status_url: `/api/splat/jobs/${jobId}`,
      result_url: `/api/splat/jobs/${jobId}/result?format=splat`,
      ...extra,
    },
    202,
  );
}

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) throw splatNotConfigured();

  const uploadId = String(params.id ?? '');
  const db = env.DB;
  await ensureSplatSchema(db);

  const now = Date.now();
  let upload = await getSplatUpload(db, uploadId, now);
  if (!upload) throw uploadNotFound();

  // 중복 commit — 이미 보낸 잡을 그대로 돌려준다 (앱 재시도에 idempotent)
  if (upload.state === 'committed' && upload.job_id) {
    return jobResponse(upload.job_id, 'queued', 3, { duplicate: true });
  }
  // 최근에 시작된 commit 잠금이면 409 — 단, 서버 자동 commit 이 먼저 잡았을 수 있으니 잠깐 기다려 결과를 확인한다.
  //  오래된(끊긴 >STALE) committing 잠금은 아래 claim 이 되찾아 정상 진행한다.
  if (isSplatUploadCommitActive(upload, now)) {
    const settled = await waitForUploadCommitSettle(db, uploadId);
    if (!settled) throw uploadNotFound();
    if (settled.state === 'committed' && settled.job_id) {
      return jobResponse(settled.job_id, 'queued', 3, { duplicate: true });
    }
    if (isSplatUploadCommitActive(settled, Date.now())) {
      throw new ApiError(409, 'commit_in_progress', '지금 3D로 보내는 중이에요. 잠시만 기다려 주세요.');
    }
    // 잠금이 풀렸다(끊기거나 실패로 되돌아감) — 이어서 아래에서 내가 잡는다
    upload = settled;
    if (upload.state === 'committed' && upload.job_id) {
      return jobResponse(upload.job_id, 'queued', 3, { duplicate: true });
    }
  }

  let qualityRaw: unknown = upload.quality;
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('application/json')) {
    try {
      const body = (await request.json()) as Record<string, unknown> | null;
      if (body && typeof body === 'object' && body.quality !== undefined && body.quality !== null) {
        qualityRaw = body.quality;
      }
    } catch {
      /* 빈 본문 허용 */
    }
  }
  const quality = normalizeSplatQuality(qualityRaw);

  const frames = await listSplatUploadFrames(db, uploadId);
  if (frames.length === 0) {
    throw new ApiError(400, 'upload_empty', '올린 사진이 없어요. 사진을 먼저 올려 주세요.');
  }
  if (frames.length > SPLAT_UPLOAD_MAX_FRAMES) {
    throw new ApiError(413, 'payload_too_large', `사진은 ${SPLAT_UPLOAD_MAX_FRAMES}장까지 보낼 수 있어요.`);
  }
  const totalBytes = frames.reduce((s, f) => s + (Number(f.bytes) || 0), 0);
  if (totalBytes > SPLAT_UPLOAD_MAX_BYTES) {
    throw new ApiError(413, 'payload_too_large', '사진 합계 용량이 커요. 장수를 줄이거나 해상도를 낮춰 주세요.');
  }

  // GPU 가 떠 있는지 확인 — 다시 잠들었으면 기동시키고, 스테이징은 그대로 둔 채 503 splat_waking
  const gate = await ensureGpuReadyForUpload(env, cfg);
  if (!gate.ready) return json(splatWakingBody(gate.view), 503);

  if (!(await claimSplatUploadCommit(db, uploadId, Date.now()))) {
    const again = await getSplatUpload(db, uploadId, Date.now());
    if (again?.state === 'committed' && again.job_id) return jobResponse(again.job_id, 'queued', 3, { duplicate: true });
    throw new ApiError(409, 'commit_in_progress', '지금 3D로 보내는 중이에요. 잠시만 기다려 주세요.');
  }
  await touchUploadLease(env, Date.now());

  try {
    // 스테이징된 사진을 frame_0001.jpg … 순서의 multipart 로 조립 (한 장씩 읽고 버린다)
    const out = await buildStagedUploadForm(db, uploadId, frames, quality);

    const submitted = await submitSplatJobToGpu(cfg, out);
    // 로그인 토큰이 있으면 잡 주인을 기억한다 — 완성 푸시용 (없으면 업로드 세션에 적어 둔 주인, 그것도 없으면 익명 잡)
    const owner = await optionalUser(request, env.DB).catch(() => null);
    const ownerId = owner?.id ?? upload.owner_user_id ?? null;
    await recordJob(env, { jobId: submitted.jobId, quality, frames: frames.length, ownerUserId: ownerId });
    await markSplatUploadCommitted(db, uploadId, submitted.jobId, Date.now(), ownerId);
    return jobResponse(submitted.jobId, submitted.status, submitted.pollIntervalSec, { frames: frames.length });
  } catch (err) {
    const code = err instanceof ApiError ? err.code : '';

    // 일부 조각이 비어 있거나 잘못됐다 — 스테이징을 버리고 처음부터 다시 올리게 한다
    if (code === 'upload_incomplete') {
      await abortSplatUpload(db, uploadId);
      throw err;
    }
    // GPU 서버에 닿지 못한 일시적 네트워크 오류 — 잠금만 풀어 commit 재시도를 허용 (30분 뒤 만료)
    if (code === 'splat_unreachable') {
      await releaseSplatUploadCommit(db, uploadId, Date.now());
      throw err;
    }
    // GPU 응답(4xx/5xx)으로 실패 — 전송 시도가 끝났으니 스테이징을 청소한다 (성공/실패 모두 청소)
    await abortSplatUpload(db, uploadId);
    throw err;
  }
};
