import { ensureAdminSchema, isAdminUser, logAdminAction, maskPhone, requireAdmin } from '../../../_lib/admin';
import { isUserBanned } from '../../../_lib/auth';
import { badRequest, json, notFound, readJson, vStr } from '../../../_lib/http';
import { purgeWithdrawal, requestWithdrawal, type WithdrawalRow } from '../../../_lib/withdraw';
import type { PagesContext, UserRow } from '../../../_lib/types';

const DAY_MS = 86_400_000;
const MAX_BAN_DAYS = 3650; // 최대 10년

function vOptBool(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw badRequest(`${name} 값은 true/false 여야 해요.`);
  return value;
}

/** KST 기준 'M/D' — 로그·응답 표시용 */
function fmtKstMonthDay(ms: number): string {
  const d = new Date(ms + 9 * 3600 * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

/**
 * 정지 기간(일) — null/0/빈값이면 영구 정지(null), 양수면 일수(반올림, 1~3650)
 */
function parseBanDays(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) throw badRequest('정지 기간은 0 이상의 일수로 입력해 주세요.');
  if (n === 0) return null;
  const days = Math.round(n);
  if (days > MAX_BAN_DAYS) throw badRequest(`정지 기간은 최대 ${MAX_BAN_DAYS}일까지 정할 수 있어요.`);
  return Math.max(1, days);
}

function banLogDetail(until: number | null, days: number | null, reason: string): string {
  const dur = until === null ? '영구 정지' : `${days}일 정지 (~${fmtKstMonthDay(until)})`;
  return reason ? `${dur} (${reason})` : dur;
}

function userResponse(u: UserRow, env: Parameters<typeof isAdminUser>[1]) {
  const banned = isUserBanned(u);
  return {
    id: u.id,
    name: u.name,
    verifiedPhone: !!u.verified_phone,
    verifiedBiz: !!u.verified_biz,
    isAdmin: isAdminUser(u, env),
    isAdminFlag: Number(u.is_admin) === 1,
    banned,
    bannedAt: banned ? (u.banned_at ?? null) : null,
    bannedUntil: banned ? (u.banned_until ?? null) : null,
    bannedReason: banned ? (u.banned_reason ?? '') : '',
    withdrawStatus: u.withdraw_status ?? null,
    withdrawnAt: u.withdraw_status ? (u.withdrawn_at ?? null) : null,
    purgeAt: u.withdraw_status ? (u.purge_at ?? null) : null,
  };
}

/**
 * PATCH /api/admin/users/:id — 관리자 권한 · 사업자/휴대폰 인증 · 회원 정지/해제 (관리자 전용)
 *  · banned: true  + bannedDays(1~3650) 또는 bannedUntil(epoch ms) → 기간 정지
 *  · banned: true  + 기간 생략/null/0                              → 영구 정지
 *  · banned: false                                                 → 정지 해제
 */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(params.id).first<UserRow>();
  if (!target) throw notFound('회원을 찾을 수 없어요.');
  if (target.withdraw_status) {
    throw badRequest('탈퇴 유예 중인 회원이에요. 「탈퇴 회원 관리」에서 복구하거나 즉시 파기할 수 있어요.');
  }

  const body = await readJson(request);
  const isAdmin = vOptBool(body.isAdmin, '관리자 권한');
  const verifiedBiz = vOptBool(body.verifiedBiz, '사업자 인증');
  const verifiedPhone = vOptBool(body.verifiedPhone, '휴대폰 인증');
  const banned = vOptBool(body.banned, '정지');
  const bannedReason =
    body.bannedReason === undefined
      ? undefined
      : vStr(body.bannedReason, '정지 사유', { min: 0, max: 200, optional: true });

  if (isAdmin === undefined && verifiedBiz === undefined && verifiedPhone === undefined && banned === undefined) {
    throw badRequest('바꿀 값이 없어요. (isAdmin · verifiedBiz · verifiedPhone · banned)');
  }
  if (isAdmin === false && target.id === admin.id) {
    throw badRequest('본인의 관리자 권한은 해제할 수 없어요.');
  }
  const targetIsAdmin = isAdminUser(target, env);
  if (banned !== undefined) {
    if (target.id === admin.id) throw badRequest('본인 계정은 정지할 수 없어요.');
    if (targetIsAdmin) throw badRequest('관리자 계정은 정지할 수 없어요.');
  }

  const now = Date.now();
  const sets: string[] = [];
  const bind: unknown[] = [];
  const changed: string[] = [];

  if (isAdmin !== undefined) {
    sets.push('is_admin = ?');
    bind.push(isAdmin ? 1 : 0);
    changed.push(isAdmin ? '관리자 지정' : '관리자 해제');
  }
  if (verifiedBiz !== undefined) {
    sets.push('verified_biz = ?');
    bind.push(verifiedBiz ? 1 : 0);
    changed.push(verifiedBiz ? '사업자 인증 부여' : '사업자 인증 해제');
  }
  if (verifiedPhone !== undefined) {
    sets.push('verified_phone = ?');
    bind.push(verifiedPhone ? 1 : 0);
    changed.push(verifiedPhone ? '휴대폰 인증 부여' : '휴대폰 인증 해제');
  }

  let banDetail = '';
  if (banned === true) {
    let days: number | null = null;
    let until: number | null = null;
    if (body.bannedUntil !== undefined && body.bannedUntil !== null && body.bannedUntil !== '') {
      const u = Number(body.bannedUntil);
      if (!Number.isFinite(u) || u <= now) throw badRequest('정지 종료 시각은 지금보다 뒤여야 해요.');
      if (u - now > MAX_BAN_DAYS * DAY_MS) {
        throw badRequest(`정지 기간은 최대 ${MAX_BAN_DAYS}일까지 정할 수 있어요.`);
      }
      until = Math.round(u);
      days = Math.max(1, Math.round((until - now) / DAY_MS));
    } else if (body.bannedDays !== undefined) {
      days = parseBanDays(body.bannedDays);
      until = days === null ? null : now + days * DAY_MS;
    }
    const reason = (bannedReason !== undefined ? bannedReason : (target.banned_reason ?? '')).trim();
    sets.push('banned_at = ?', 'banned_until = ?', 'banned_reason = ?');
    bind.push(now, until, reason ? reason : null);
    banDetail = banLogDetail(until, days, reason);
  } else if (banned === false) {
    sets.push('banned_at = NULL', 'banned_until = NULL', 'banned_reason = NULL');
    banDetail = '정지 해제';
  }

  if (sets.length === 0) throw badRequest('바꿀 값이 없어요.');

  bind.push(target.id);
  await env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...bind).run();

  // 정지하면 기존 로그인 세션도 즉시 정리 (해제 후에는 다시 로그인)
  if (banned === true) {
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id).run();
  }

  const updated = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(target.id).first<UserRow>()) as UserRow;

  // 작업 로그
  if (banned === true) {
    const extra = changed.length ? ` · ${changed.join(', ')}` : '';
    await logAdminAction(env.DB, admin, {
      action: 'user.ban',
      targetType: 'user',
      targetId: target.id,
      detail: `${target.name}(${maskPhone(target.phone)}) ${banDetail}${extra}`,
    });
  } else if (banned === false) {
    const extra = changed.length ? ` · ${changed.join(', ')}` : '';
    await logAdminAction(env.DB, admin, {
      action: 'user.unban',
      targetType: 'user',
      targetId: target.id,
      detail: `${target.name}(${maskPhone(target.phone)}) ${banDetail}${extra}`,
    });
  } else {
    await logAdminAction(env.DB, admin, {
      action: 'user.update',
      targetType: 'user',
      targetId: target.id,
      detail: `${target.name}(${maskPhone(target.phone)}) ${changed.join(', ')}`,
    });
  }

  return json({ ok: true, user: userResponse(updated, env) });
};

/**
 * DELETE /api/admin/users/:id — 관리자 강제 탈퇴 (본인 · 관리자 계정 불가)
 *  · 탈퇴 기록(member_withdrawals)을 남긴 뒤 즉시 파기한다 — 유예 없이 바로 삭제(기존 동작과 같지만 기록이 남는다)
 *  · 유예를 두고 탈퇴시키려면 「탈퇴 회원 관리」의 복구/즉시 파기를 쓴다
 */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(params.id).first<UserRow>();
  if (!target) throw notFound('회원을 찾을 수 없어요.');
  if (target.id === admin.id) throw badRequest('본인 계정은 강제 탈퇴시킬 수 없어요.');
  if (isAdminUser(target, env)) throw badRequest('관리자 계정은 강제 탈퇴시킬 수 없어요.');

  const now = Date.now();
  // 탈퇴 기록을 남기고(세션 · 푸시 · 소셜 연결 정리 + 개인정보 마스킹) 곧바로 완전 파기
  const res = await requestWithdrawal(env.DB, target, { reason: '관리자 강제 탈퇴', source: 'admin', byAdminId: admin.id, note: '관리자 강제 탈퇴 (즉시 파기)' }, now);
  const wd = await env.DB.prepare('SELECT * FROM member_withdrawals WHERE id = ?').bind(res.id).first<WithdrawalRow>();
  if (wd) await purgeWithdrawal(env.DB, wd, { now, note: '관리자 강제 탈퇴 (즉시 파기)' });

  await logAdminAction(env.DB, admin, {
    action: 'user.delete',
    targetType: 'user',
    targetId: target.id,
    detail: `${target.name}(${maskPhone(target.phone)}) 강제 탈퇴 · 기록 ${res.id}`,
  });

  return json({ ok: true, deleted: target.id, withdrawalId: res.id });
};
