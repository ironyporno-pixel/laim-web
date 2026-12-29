/**
 * /api/sites/:id/splats/:jobId — 현장에서 3D 스캔 떼기 (현장 노트 1단계 · 2026-12-29)
 *
 *  DELETE → { ok, site: 상세, detached: jobId }
 *
 *  · 관리자(owner)·작업자(worker)만 뗄 수 있다
 *  · 현장과의 연결(site_splats)만 지운다 — 3D 스캔 결과(splat_jobs · splat_results)는 그대로 남는다
 *  · 이 현장에 붙어 있지 않은 job_id 면 404
 */
import { requireUser } from '../../../../_lib/auth';
import { json, notFound } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import { isSplatJobId } from '../../../../_lib/splat';
import { ensureSitesSchema, listSiteDetails, requireSiteMember, requireSiteRole } from '../../../../_lib/sites';

export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner', 'worker'], '현장 관리자와 작업자만 3D 스캔을 뗄 수 있어요.');

  const jobId = String(params.jobId ?? '').trim().toLowerCase();
  if (!isSplatJobId(jobId)) throw notFound('이 현장에 붙어 있는 3D 스캔이 아니에요.');

  const res = await db
    .prepare('DELETE FROM site_splats WHERE site_id = ? AND job_id = ?')
    .bind(site.id, jobId)
    .run();
  if (!res.meta.changes) throw notFound('이 현장에 붙어 있는 3D 스캔이 아니에요.');

  const now = Date.now();
  await db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id).run();

  const detail = await listSiteDetails(db, { ...site, updated_at: now }, role);
  return json({ ok: true, site: detail, detached: jobId });
};
