/**
 * /api/admin/splat/:id — 3D 스캔 작업 한 건 관리 (관리자 전용)
 *
 * PATCH  { action: 'cancel' } — 진행 중(queued · running) 작업을 실패 처리한다 (error: '관리자 취소')
 * DELETE — 보관된 결과(splat_results · splat_result_chunks · R2 개체)와 splat_jobs 행을 정리한다
 *          · 진행 중인 작업은 먼저 취소해야 지울 수 있다
 */
import { ensureAdminSchema, logAdminAction, requireAdmin } from '../../../_lib/admin';
import { badRequest, conflict, json, notFound, readJson } from '../../../_lib/http';
import { isSplatJobId } from '../../../_lib/splat';
import { ensureSplatSchema, getJobRow, updateJobRow } from '../../../_lib/splatPower';
import { getStoredResultMeta, splatResultObjectKey } from '../../../_lib/splatStore';
import type { PagesContext } from '../../../_lib/types';

function validJobId(raw: string | undefined): string {
  const id = String(raw ?? '');
  if (!isSplatJobId(id)) throw notFound('3D 스캔 작업을 찾을 수 없어요.');
  return id;
}

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  await ensureSplatSchema(env.DB);
  const db = env.DB;
  const jobId = validJobId(params.id);

  const body = await readJson(request);
  if (body.action !== 'cancel') throw badRequest("지원하지 않는 작업이에요. (action: 'cancel')");

  const job = await getJobRow(db, jobId);
  if (!job) throw notFound('3D 스캔 작업을 찾을 수 없어요.');
  if (job.status !== 'queued' && job.status !== 'running') {
    throw conflict('진행 중인 작업만 취소할 수 있어요.');
  }

  const now = Date.now();
  await updateJobRow(db, jobId, {
    status: 'failed',
    finished_at: now,
    updated_at: now,
    error: '관리자 취소',
  });

  await logAdminAction(db, admin, {
    action: 'splat.cancel',
    targetType: 'splat_job',
    targetId: jobId,
    detail: `3D 스캔 작업 취소 (${job.status} → failed · 프레임 ${Number(job.frames ?? 0)}장)`,
  });

  return json({ ok: true, jobId, status: 'failed' });
};

export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  await ensureSplatSchema(env.DB);
  const db = env.DB;
  const jobId = validJobId(params.id);

  const [job, meta] = await Promise.all([getJobRow(db, jobId), getStoredResultMeta(env, jobId)]);
  if (!job && !meta) throw notFound('3D 스캔 작업을 찾을 수 없어요.');
  if (job && (job.status === 'queued' || job.status === 'running')) {
    throw conflict('진행 중인 작업은 먼저 취소한 뒤 지울 수 있어요.');
  }

  let r2Deleted: string[] = [];
  if (meta?.storage === 'r2' && env.SPLAT_RESULTS) {
    const keys = [
      splatResultObjectKey(jobId, 'splat'),
      splatResultObjectKey(jobId, 'ply'),
      `splat/${jobId}/meta.json`,
    ];
    try {
      await env.SPLAT_RESULTS.delete(keys);
      r2Deleted = keys;
    } catch (err) {
      console.warn('[admin/splat] r2 delete failed:', err instanceof Error ? err.message : err);
    }
  }

  const chunkRes = await db.prepare('DELETE FROM splat_result_chunks WHERE job_id = ?').bind(jobId).run();
  const resultRes = await db.prepare('DELETE FROM splat_results WHERE job_id = ?').bind(jobId).run();
  const jobRes = await db.prepare('DELETE FROM splat_jobs WHERE job_id = ?').bind(jobId).run();

  const deleted = {
    chunks: Number(chunkRes.meta?.changes ?? 0),
    result: Number(resultRes.meta?.changes ?? 0),
    job: Number(jobRes.meta?.changes ?? 0),
    r2: r2Deleted.length,
  };

  await logAdminAction(db, admin, {
    action: 'splat.result_delete',
    targetType: 'splat_job',
    targetId: jobId,
    detail: `3D 스캔 결과 삭제 — 결과 ${deleted.result}건 · 조각 ${deleted.chunks}개 · 작업 ${deleted.job}건${
      deleted.r2 ? ` · R2 ${deleted.r2}개` : ''
    }${meta ? ` (${meta.storage})` : ''}`,
  });

  return json({ ok: true, jobId, deleted });
};
