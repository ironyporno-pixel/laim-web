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
  ensureJobRow,
  ensureSplatSchema,
  expireLeaseSoon,
  fetchUpstreamJobStatus,
  finalizeDoneJob,
  getJobRow,
  SPLAT_FAILURE_GRACE_MS,
  updateJobRow,
  type SplatJobRow,
} from '../../../_lib/splatPower';
import { getStoredResultMeta, splatStoreKind, type StoredResultMeta } from '../../../_lib/splatStore';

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

export const onRequestGet = async ({ params, env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) throw splatNotConfigured();

  const id = String(params.id ?? '');
  if (!isSplatJobId(id)) throw new ApiError(404, 'not_found', '스캔을 찾을 수 없어요.');

  const db = env.DB;
  await ensureSplatSchema(db);
  const now = Date.now();

  // 1) 이미 보관된 결과가 있으면 GPU 상태와 무관하게 완료로 답한다 (재생·내려받기 계속 동작)
  const stored = await getStoredResultMeta(env, id);
  if (stored) {
    const jobRow = await getJobRow(db, id);
    return json(storedDonePayload(id, stored, jobRow));
  }

  // 2) GPU 에 묻는다
  const up = await fetchUpstreamJobStatus(cfg, id);
  if (up.kind === 'not_found') {
    throw new ApiError(404, 'not_found', '스캔을 찾을 수 없어요. 보관 기간(14일)이 지났을 수 있어요.');
  }
  if (up.kind === 'error') {
    throw new ApiError(502, 'splat_unreachable', '3D 복원 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  const data = up.data;
  const norm = normalizeSplatJob(id, data);
  const status = String(norm.status);
  const jobRow = await getJobRow(db, id);
  if (!jobRow) await ensureJobRow(db, id, now);

  if (status === 'queued' || status === 'running') {
    // 3초 폴링마다 D1 에 쓰지 않도록 — 상태가 바뀌었거나 30초 지났을 때만 갱신
    if (!jobRow || jobRow.status !== status || now - Number(jobRow.updated_at || 0) > 30_000) {
      await updateJobRow(db, id, { status, updated_at: now });
    }
    return json({ ...norm, stored: false, storage: splatStoreKind(env), stopped: false });
  }

  if (status === 'failed') {
    await updateJobRow(db, id, {
      status: 'failed',
      finished_at: now,
      updated_at: now,
      error: typeof norm.error === 'string' ? norm.error.slice(0, SPLAT_ERROR_MAX_CHARS) : null,
    });
    // 실패 — 재시도 여유(5분)만 남기고 임대를 줄인다
    await expireLeaseSoon(env, now + SPLAT_FAILURE_GRACE_MS, now);
    return json({ ...norm, stored: false, storage: splatStoreKind(env), stopped: false });
  }

  // done — 결과 보관 → (다른 잡이 없으면) GPU 끄기
  const fin = await finalizeDoneJob(env, cfg, id, data, now);
  return json({
    ...norm,
    stored: fin.stored,
    storage: fin.storage,
    stopped: fin.stopped,
    storage_error: fin.error ?? null,
  });
};
