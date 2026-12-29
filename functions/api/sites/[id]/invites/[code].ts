/**
 * /api/sites/:id/invites/:code — 초대 코드 폐기 (현장 노트 4단계 · 2026-12-29)
 *
 *  DELETE → { ok, revoked: code }  · 관리자(owner)만 (revoked = 1 로 표시 · 행은 남는다)
 */
import { requireUser } from '../../../../_lib/auth';
import { json } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import { ensureSitesSchema, requireSiteMember, requireSiteRole } from '../../../../_lib/sites';
import { revokeSiteInvite } from '../../../../_lib/site-invites';

export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 초대 코드를 폐기할 수 있어요.');

  const code = await revokeSiteInvite(db, site.id, String(params.code ?? ''));
  return json({ ok: true, revoked: code });
};
