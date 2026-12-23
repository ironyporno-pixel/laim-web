import { isAdminUser, requireAdmin } from '../../../_lib/admin';
import { badRequest, json, notFound, readJson } from '../../../_lib/http';
import type { PagesContext, UserRow } from '../../../_lib/types';

function vOptBool(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw badRequest(`${name} 값은 true/false 여야 해요.`);
  return value;
}

/** PATCH /api/admin/users/:id — 관리자 권한 · 사업자 인증 · 휴대폰 인증 토글 (관리자 전용) */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(params.id).first<UserRow>();
  if (!target) throw notFound('회원을 찾을 수 없어요.');

  const body = await readJson(request);
  const isAdmin = vOptBool(body.isAdmin, '관리자 권한');
  const verifiedBiz = vOptBool(body.verifiedBiz, '사업자 인증');
  const verifiedPhone = vOptBool(body.verifiedPhone, '휴대폰 인증');

  if (isAdmin === undefined && verifiedBiz === undefined && verifiedPhone === undefined) {
    throw badRequest('바꿀 값이 없어요. (isAdmin · verifiedBiz · verifiedPhone)');
  }
  if (isAdmin === false && target.id === admin.id) {
    throw badRequest('본인의 관리자 권한은 해제할 수 없어요.');
  }

  const sets: string[] = [];
  const bind: unknown[] = [];
  if (isAdmin !== undefined) {
    sets.push('is_admin = ?');
    bind.push(isAdmin ? 1 : 0);
  }
  if (verifiedBiz !== undefined) {
    sets.push('verified_biz = ?');
    bind.push(verifiedBiz ? 1 : 0);
  }
  if (verifiedPhone !== undefined) {
    sets.push('verified_phone = ?');
    bind.push(verifiedPhone ? 1 : 0);
  }
  bind.push(target.id);
  await env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...bind).run();

  const updated = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(target.id).first<UserRow>()) as UserRow;
  return json({
    ok: true,
    user: {
      id: updated.id,
      name: updated.name,
      verifiedPhone: !!updated.verified_phone,
      verifiedBiz: !!updated.verified_biz,
      isAdmin: isAdminUser(updated, env),
      isAdminFlag: Number(updated.is_admin) === 1,
    },
  });
};
