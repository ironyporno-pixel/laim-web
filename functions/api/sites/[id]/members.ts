/**
 * /api/sites/:id/members — 현장 사람 목록 (현장 노트 4단계 · 2026-12-29)
 *
 *  GET → { ok, members: [ { user_id, user_name, role(owner|worker|client), created_at } ] }
 *      · 현장 사람이면 누구나 (역할·이름만 — 연락처·단가 같은 민감 정보는 넣지 않는다)
 */
import { requireUser } from '../../../_lib/auth';
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import { ensureSitesSchema, requireSiteMember } from '../../../_lib/sites';
import { listSiteMembers } from '../../../_lib/site-invites';

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  const members = await listSiteMembers(db, site.id);
  return json({ ok: true, members });
};
