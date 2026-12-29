/**
 * /api/sites/:id/role — 「이 현장에서 나는?」 내 역할 설정 (현장 노트 1단계 · 2026-12-29)
 *
 *  PATCH /api/sites/:id/role   JSON { role: 'owner' | 'worker' | 'client' }
 *        → { ok, site: 상세 }
 *
 *  · 현장마다 사람마다 역할을 하나 정한다 — owner(관리자) · worker(작업자) · client(발주자)
 *  · 현장을 만든 사람은 자동으로 owner 로 시작한다. 지금(1단계)은 초대 코드가 없어
 *    자기 역할만 바꿀 수 있다 — 바꾸면 보이는 탭(돈 탭은 owner 만)만 따라 바뀐다.
 *  · 나중 단계에서 초대 코드·권한 분리가 붙어도 이 자리가 그대로 쓰인다.
 */
import { requireUser } from '../../../_lib/auth';
import { badRequest, json, readJson } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import {
  ensureSitesSchema,
  listSiteDetails,
  normalizeSiteRole,
  requireSiteMember,
} from '../../../_lib/sites';

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, member } = await requireSiteMember(db, String(params.id ?? ''), user.id);

  const body = await readJson(request);
  const role = normalizeSiteRole(body.role);
  if (!role) throw badRequest('역할은 owner(관리자) · worker(작업자) · client(발주자) 중 하나여야 해요.');

  const now = Date.now();
  await db
    .prepare('UPDATE site_members SET role = ?, updated_at = ? WHERE site_id = ? AND user_id = ?')
    .bind(role, now, site.id, member.user_id)
    .run();

  const detail = await listSiteDetails(db, site, role);
  return json({ ok: true, site: detail });
};
