import { isAdminUser } from '../_lib/admin';
import { getUserById, requireUser } from '../_lib/auth';
import { ACCOUNT_TYPES, ALL_ROLES, DONG_NAMES, PROCESSES } from '../_lib/domain';
import { ApiError, badRequest, json, readJson, vEnum, vInt, vStr } from '../_lib/http';
import { toProfile } from '../_lib/repo';
import { WITHDRAW_GRACE_DAYS, requestWithdrawal } from '../_lib/withdraw';
import type { PagesContext, UserRow } from '../_lib/types';

/** GET /api/me — 내 프로필 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  return json({ ok: true, profile: toProfile(user, isAdminUser(user, env)), isAdmin: isAdminUser(user, env) });
};

/** PATCH /api/me — 간편 지원 프로필 편집 (신뢰도·등급·인증 배지는 서버만 바꿀 수 있다) */
export const onRequestPatch = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const body = await readJson(request);

  const sets: string[] = [];
  const bind: unknown[] = [];

  if (body.name !== undefined) {
    const name = vStr(body.name, '닉네임', { min: 1, max: 20 });
    sets.push('name = ?, initial = ?');
    bind.push(name, name.charAt(0));
  }
  if (body.dong !== undefined) {
    const dong = vEnum(body.dong, '동네', DONG_NAMES);
    sets.push('dong = ?');
    bind.push(dong);
  }
  if (body.processes !== undefined) {
    if (!Array.isArray(body.processes) || body.processes.length < 1 || body.processes.length > 5) {
      throw badRequest('주력 공정은 1~3개를 골라 주세요.');
    }
    const processes = Array.from(
      new Set(
        body.processes.map((p) => {
          if (typeof p !== 'string' || !PROCESSES.includes(p as (typeof PROCESSES)[number])) {
            throw badRequest('알 수 없는 공정이에요.');
          }
          return p;
        }),
      ),
    );
    sets.push('processes = ?');
    bind.push(JSON.stringify(processes));
  }
  if (body.role !== undefined) {
    const role = vEnum(body.role, '역할', ALL_ROLES);
    sets.push('role = ?');
    bind.push(role);
  }
  if (body.accountType !== undefined) {
    const accountType = vEnum(body.accountType, '회원 유형', ACCOUNT_TYPES);
    sets.push('account_type = ?');
    bind.push(accountType);
  }
  if (body.careerYears !== undefined) {
    const years = vInt(body.careerYears, '경력 연수', { min: 0, max: 60 });
    sets.push('career_years = ?');
    bind.push(years);
  }
  if (body.bio !== undefined) {
    const bio = vStr(body.bio, '자기소개', { min: 0, max: 300, optional: true });
    sets.push('bio = ?');
    bind.push(bio);
  }
  if (body.equipment !== undefined) {
    const equipment = vStr(body.equipment, '장비·차량', { min: 0, max: 200, optional: true });
    sets.push('equipment = ?');
    bind.push(equipment);
  }
  if (body.photoUri !== undefined) {
    if (body.photoUri === null || body.photoUri === '') {
      sets.push('photo_uri = NULL');
    } else {
      const uri = vStr(body.photoUri, '프로필 사진', { min: 1, max: 800_000, trim: false });
      if (!uri.startsWith('data:image/') && !uri.startsWith('https://')) {
        throw badRequest('프로필 사진 형식이 올바르지 않아요.');
      }
      sets.push('photo_uri = ?');
      bind.push(uri);
    }
  }

  if (sets.length > 0) {
    bind.push(user.id);
    await env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...bind).run();
  }

  const updated = (await getUserById(env.DB, user.id)) as UserRow;
  return json({ ok: true, profile: toProfile(updated, isAdminUser(updated, env)), isAdmin: isAdminUser(updated, env) });
};

/** DELETE /api/me — 회원 탈퇴 (30일 유예 · 유예 중 재로그인/관리자 콘솔에서 복구 가능)
 *  · 바로 지우지 않고 withdraw_status='pending' 으로 둔다 — 세션·푸시·소셜 연결과 개인정보는 지금 정리,
 *    공고·지원·채팅·후기·글·사진은 30일 뒤 자동 파기(functions/_lib/withdraw.ts).
 *  · 본문(선택): { reason } — 탈퇴 사유 */
export const onRequestDelete = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  if (isAdminUser(user, env)) {
    throw badRequest('관리자 계정은 앱에서 바로 삭제할 수 없어요. 고객센터로 문의해 주세요.');
  }
  // 본문은 없어도 된다(앱 구버전은 본문 없이 보낸다)
  let reason = '';
  try {
    const text = await request.text();
    if (text && text.trim()) {
      const body = JSON.parse(text) as Record<string, unknown>;
      if (body && typeof body === 'object' && body.reason !== undefined && body.reason !== null) {
        if (typeof body.reason !== 'string') throw badRequest('탈퇴 사유 형식이 올바르지 않아요.');
        reason = body.reason.trim().slice(0, 200);
      }
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    // JSON 이 아니면 사유 없이 진행
  }

  const res = await requestWithdrawal(env.DB, user, { reason, source: 'app' });
  return json({
    ok: true,
    deleted: true,
    withdrawn: true,
    requestedAt: res.requestedAt,
    purgeAt: res.purgeAt,
    graceDays: WITHDRAW_GRACE_DAYS,
  });
};
