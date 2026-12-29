/**
 * /api/sites/:id/invites — 현장 초대 코드 만들기 · 목록 (현장 노트 4단계 · 2026-12-29)
 *
 *  GET  → { ok, invites: [ { code, role(worker|client), expires_at, expired, used_count, max_uses, remaining_uses, created_at } ] }
 *         · 관리자(owner)만 — 활성 코드만 (폐기·만료·인원 마감 제외)
 *
 *  POST JSON { role: 'worker' | 'client', expires_in_days?, max_uses? }
 *       → 201 { ok, invite }
 *       · 관리자(owner)만 · 기간 기본 7일(1~90) · max_uses 비우면 제한 없음(1~100)
 *       · 초대받은 사람은 자기 계정으로 로그인해 POST /api/sites/join { code } 로 그 역할로 합류한다
 *         (발주자도 익명 링크가 아니라 자기 계정으로 들어온다)
 */
import { requireUser } from '../../../../_lib/auth';
import { json, readJson } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import { ensureSitesSchema, requireSiteMember, requireSiteRole } from '../../../../_lib/sites';
import {
  createSiteInvite,
  listActiveInvites,
  normalizeExpiresInDays,
  normalizeInviteRole,
  normalizeMaxUses,
} from '../../../../_lib/site-invites';

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 초대 코드를 볼 수 있어요.');

  const invites = await listActiveInvites(db, site.id, Date.now());
  return json({ ok: true, invites });
};

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 초대 코드를 만들 수 있어요.');

  const body = await readJson(request);
  const inviteRole = normalizeInviteRole(body.role);
  const expiresInDays = normalizeExpiresInDays(body.expires_in_days);
  const maxUses = normalizeMaxUses(body.max_uses);
  const invite = await createSiteInvite(db, site.id, inviteRole, user.id, expiresInDays, maxUses, Date.now());
  return json({ ok: true, invite }, 201);
};
