/**
 * GET /api/splat/jobs/{id} — 걸으며 스캔 3D 복원 잡 상태 (GPU GET /jobs/{id} 프록시)
 *
 *  응답: { ok, job_id, status: queued|running|done|failed, stage, progress(0~1), preset, error,
 *          created_at, updated_at, finished_at, gaussians, result_url, result_url_ply,
 *          stored, storage, stopped }
 *
 *  · 잡 ID 는 24자리 hex 난수(96비트)라 주소를 아는 사람만 볼 수 있다 (로그인 없이 결과 보기).
 *  · 결과 꾸러미(.splat/.ply) 주소는 전부 이 프록시 경로로 바꿔 내려 준다 — GPU 주소는 노출하지 않는다.
 *  · status=done 을 처음 받으면 그 자리에서 결과를 영구 보관소(R2 또는 D1 대체)에 올리고,
 *    다른 활성 잡이 없으면 GPU(SaladCloud)를 끈다 → 응답의 stored/stopped 가 그 결과.
 *  · 이미 보관된 잡은 GPU 가 꺼져 있어도 D1 만으로 done 을 답한다 (뷰어·다시보기용).
 *
 *  2026-12-29(컨테이너 재시작 생존 — 잡 465bac7d… 유실 사고):
 *  · D1 이 이미 failed 로 끝낸 잡은 GPU 와 무관하게 D1 에 적힌 실패를 그대로 답한다(404 아님).
 *  · GPU 가 ready 인데 이 잡이 없으면(컨테이너가 바뀜) D1 에 남겨 둔 원본 사진으로 같은 잡을 자동으로
 *    다시 맡긴다(recoverLostJob) — 앱은 같은 job_id 로 계속 폴링하면 된다. 원본이 없거나 한도를 넘으면 failed.
 *  · 재시작 뒤 다시 맡긴 잡은 GPU 쪽 잡 id 가 다르다(splat_jobs.gpu_job_id) — GPU 조회는 그 id 로 한다.
 */
import { ApiError, json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import {
  SPLAT_ERROR_MAX_CHARS,
  isSplatJobId,
  normalizeSplatJob,
  splatConfig,
  splatNotConfigured,
} from '../../../_lib/splat';
import {
  SPLAT_ERROR_LOST,
  SPLAT_JOB_NEW_GRACE_MS,
  ensureJobRow,
  ensureSplatSchema,
  expireLeaseSoon,
  failSplatJob,
  fetchUpstreamJobStatus,
  finalizeDoneJob,
  getJobRow,
  gpuJobIdOf,
  recoverLostJob,
  SPLAT_FAILURE_GRACE_MS,
  updateJobRow,
  type SplatJobRow,
} from '../../../_lib/splatPower';
import { getStoredResultMeta, splatStoreKind, type StoredResultMeta } from '../../../_lib/splatStore';
import { releaseStagingForJob } from '../../../_lib/splatUpload';

function storedDonePayload(id: string, meta: StoredResultMeta, jobRow: SplatJobRow | null): Record<string, unknown> {
  const finishedAt = jobRow?.finished_at ?? meta.stored_at;
  return {
    ok: true,
    job_id: id,
    status: 'done',
    stage: 'done',
    progress: 1,
    preset: jobRow?.quality || null,
    error: null,
    created_at: jobRow?.created_at ?? null,
    updated_at: finishedAt,
    finished_at: finishedAt,
    gaussians: meta.gaussians ?? null,
    result_url: `/api/splat/jobs/${id}/result?format=splat`,
    result_url_ply: meta.ply_bytes > 0 ? `/api/splat/jobs/${id}/result?format=ply` : null,
    stored: true,
    storage: meta.storage,
    stored_at: meta.stored_at,
    stopped: false,
  };
}

/** D1 에 적힌 실패를 그대로 답한다 (GPU 가 잡을 잃었거나 꺼져도 같은 실패를 본다) */
function failedPayload(id: string, row: SplatJobRow, storage: string): Record<string, unknown> {
  const finishedAt = row.finished_at ?? row.updated_at ?? null;
  return {
    ok: true,
    job_id: id,
    status: 'failed',
    stage: null,
    progress: 0,
    preset: row.quality || null,
    error: row.error ? String(row.error).slice(0, SPLAT_ERROR_MAX_CHARS) : 'failed',
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? finishedAt,
    finished_at: finishedAt,
    gaussians: null,
    result_url: null,
    result_url_ply: null,
    stored: false,
    storage,
    stopped: false,
  };
}

/** 아직 GPU 가 처리 중(또는 막 다시 맡긴) 상태 — 앱은 계속 폴링한다 */
function pendingPayload(id: string, row: SplatJobRow, now: number, storage: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    job_id: id,
    status: 'queued',
    stage: null,
    progress: 0,
    preset: row.quality || null,
    error: null,
    created_at: row.created_at ?? null,
    updated_at: now,
    finished_at: null,
    gaussians: null,
    result_url: null,
    result_url_ply: null,
    stored: false,
    storage,
    stopped: false,
    ...extra,
  };
}

export const onRequestGet = async ({ params, env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) throw splatNotConfigured();

  const id = String(params.id ?? '');
  if (!isSplatJobId(id)) throw new ApiError(404, 'not_found', '스캔을 찾을 수 없어요.');

  const db = env.DB;
  await ensureSplatSchema(db);
  const now = Date.now();
  const storage = splatStoreKind(env);

  // 1) 이미 보관된 결과가 있으면 GPU 상태와 무관하게 완료로 답한다 (재생·내려받기 계속 동작)
  const stored = await getStoredResultMeta(env, id);
  if (stored) {
    const jobRow = await getJobRow(db, id);
    return json(storedDonePayload(id, stored, jobRow));
  }

  const jobRow = await getJobRow(db, id);

  // 2) D1 이 이미 실패로 끝낸 잡 — GPU 가 잡을 잃었거나 꺼져도 같은 실패 응답(앱이 [다시 시도] 상태로)
  if (jobRow && jobRow.status === 'failed') {
    return json(failedPayload(id, jobRow, storage));
  }

  // 3) GPU 에 묻는다 — 재시작 뒤 다시 맡긴 잡은 gpu_job_id 로
  const gpuId = gpuJobIdOf(jobRow, id);
  const up = await fetchUpstreamJobStatus(cfg, gpuId);
  if (up.kind === 'not_found') {
    if (!jobRow) {
      throw new ApiError(404, 'not_found', '스캔을 찾을 수 없어요. 보관 기간(14일)이 지났을 수 있어요.');
    }
    // GPU 에서 이 잡이 사라졌다 — 갓 보낸 잡이면 잠시 기다리고, 아니면 자동 재시작/실패
    const age = now - Number(jobRow.created_at || 0);
    if (age < SPLAT_JOB_NEW_GRACE_MS) return json(pendingPayload(id, jobRow, now, storage));
    const rec = await recoverLostJob(env, cfg, jobRow, now);
    if (rec.action === 'failed') {
      await failSplatJob(db, id, now, rec.error ?? SPLAT_ERROR_LOST);
      const after = (await getJobRow(db, id)) ?? jobRow;
      return json(failedPayload(id, after, storage));
    }
    if (rec.action === 'resumed') {
      return json(pendingPayload(id, jobRow, now, storage, { recovered: true }));
    }
    return json(pendingPayload(id, jobRow, now, storage));
  }
  if (up.kind === 'error') {
    throw new ApiError(502, 'splat_unreachable', '3D 복원 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  const data = up.data;
  const norm = normalizeSplatJob(id, data);
  const status = String(norm.status);
  if (!jobRow) await ensureJobRow(db, id, now);

  if (status === 'queued' || status === 'running') {
    // 3초 폴링마다 D1 에 쓰지 않도록 — 상태가 바뀌었거나 30초 지났을 때만 갱신
    if (!jobRow || jobRow.status !== status || now - Number(jobRow.updated_at || 0) > 30_000) {
      await updateJobRow(db, id, { status, updated_at: now });
    }
    return json({ ...norm, stored: false, storage, stopped: false });
  }

  if (status === 'failed') {
    await updateJobRow(db, id, {
      status: 'failed',
      finished_at: now,
      updated_at: now,
      error: typeof norm.error === 'string' ? norm.error.slice(0, SPLAT_ERROR_MAX_CHARS) : null,
    });
    // 잡이 끝났으니 원본 사진(스테이징)은 지운다
    await releaseStagingForJob(db, id, now);
    // 실패 — 재시도 여유(5분)만 남기고 임대를 줄인다
    await expireLeaseSoon(env, now + SPLAT_FAILURE_GRACE_MS, now);
    return json({ ...norm, stored: false, storage, stopped: false });
  }

  // done — 결과 보관 → (다른 잡이 없으면) GPU 끄기
  const fin = await finalizeDoneJob(env, cfg, id, data, now, gpuId);
  return json({
    ...norm,
    stored: fin.stored,
    storage: fin.storage,
    stopped: fin.stopped,
    storage_error: fin.error ?? null,
  });
};
