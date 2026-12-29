/**
 * /api/sites/:id/splats — 현장에 3D 스캔 붙이기 (현장 노트 1단계 · 2026-12-29)
 *
 *  POST /api/sites/:id/splats   JSON { job_id, room_label? }
 *       → { ok, site: 상세 }
 *
 *  · job_id = 3D 스캔 잡 ID (24자리 hex · /api/splat/jobs/{id} 로 보는 그 ID). 뷰어가 그대로 연다.
 *  · room_label = 방 이름(거실 · 주방 …) — 비워도 된다 (앱은 '3D 스캔' 으로 보여 준다)
 *  · 관리자(owner)·작업자(worker)만 붙일 수 있다 (발주자는 못 붙인다 — 설계 권한표)
 *  · 같은 job_id 는 한 현장에만 붙는다 — 다른 현장에 이미 붙어 있으면 409 already_attached
 *  · 같은 현장에 다시 붙이면 방 이름만 갱신한다 (idempotent)
 *  · 실제로 있는 3D 스캔인지 확인한다 (splat_jobs 또는 보관된 결과 splat_results)
 */
import { requireUser } from '../../../../_lib/auth';
import { badRequest, conflict, json, notFound, readJson, vStr } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import { isSplatJobId } from '../../../../_lib/splat';
import {
  SITE_ROOM_LABEL_MAX,
  ensureSitesSchema,
  listSiteDetails,
  requireSiteMember,
  requireSiteRole,
  splatJobExists,
} from '../../../../_lib/sites';

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner', 'worker'], '현장 관리자와 작업자만 3D 스캔을 붙일 수 있어요.');

  const body = await readJson(request);
  const jobId = typeof body.job_id === 'string' ? body.job_id.trim().toLowerCase() : '';
  if (!isSplatJobId(jobId)) throw badRequest('3D 스캔 ID가 올바르지 않아요.');
  const roomLabel = vStr(body.room_label, '방 이름', { min: 0, max: SITE_ROOM_LABEL_MAX, optional: true });

  if (!(await splatJobExists(db, jobId))) throw notFound('3D 스캔을 찾을 수 없어요.');

  const now = Date.now();
  const existing = await db
    .prepare('SELECT site_id, room_label FROM site_splats WHERE job_id = ?')
    .bind(jobId)
    .first<{ site_id: string; room_label: string }>();
  if (existing && existing.site_id !== site.id) {
    throw conflict('다른 현장에 이미 붙어 있는 3D 스캔이에요.', 'already_attached');
  }
  if (existing) {
    if (roomLabel) {
      await db
        .prepare('UPDATE site_splats SET room_label = ?, updated_at = ? WHERE job_id = ?')
        .bind(roomLabel, now, jobId)
        .run();
    }
  } else {
    await db
      .prepare(
        `INSERT INTO site_splats (job_id, site_id, room_label, added_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(jobId, site.id, roomLabel, user.id, now, now)
      .run();
  }
  await db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id).run();

  const detail = await listSiteDetails(db, { ...site, updated_at: now }, role);
  return json({ ok: true, site: detail, attached: jobId });
};
