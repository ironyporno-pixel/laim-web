/**
 * /api/sites/join — 초대 코드로 현장에 합류 (현장 노트 4단계 · 2026-12-29)
 *
 *  POST JSON { code }  (로그인 필요)
 *       → 201 { ok, joined: true, already_member: false, role, site: 상세 }
 *       → 200 { ok, joined: false, already_member: true, role, site: 상세 }  — 이미 이 현장의 사람이면 현재 역할 그대로
 *
 *  · 초대 코드의 역할(worker 작업자 | client 발주자)로 site_members 에 들어간다
 *  · 발주자도 익명 링크가 아니라 자기 계정으로 로그인해 들어온다
 *  · 없거나 폐기·만료·인원 마감된 코드 → 404 / 410 invite_invalid
 */
import { requireUser } from '../../_lib/auth';
import { json, notFound, readJson } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';
import { ensureSitesSchema, getSiteRow, listSiteDetails } from '../../_lib/sites';
import { joinSiteByInvite } from '../../_lib/site-invites';

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);

  const body = await readJson(request);
  const result = await joinSiteByInvite(db, user.id, body.code, Date.now());
  const siteRow = await getSiteRow(db, result.site_id);
  if (!siteRow) throw notFound('현장을 찾을 수 없어요.');
  const detail = await listSiteDetails(db, siteRow, result.role);
  const status = result.joined ? 201 : 200;
  return json(
    { ok: true, joined: result.joined, already_member: result.already_member, role: result.role, site: detail },
    status,
  );
};
