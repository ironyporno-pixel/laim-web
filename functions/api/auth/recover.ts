import { createSession, getUserById, hashPin, randomHex } from '../../_lib/auth';
import { ACCOUNT_TYPES, ROLES } from '../../_lib/domain';
import { ApiError, conflict, json, readJson } from '../../_lib/http';
import { toProfile } from '../../_lib/repo';
import { isAdminUser } from '../../_lib/admin';
import {
  consumeWithdrawTicket,
  peekWithdrawTicket,
  purgePendingByPhone,
  purgeWithdrawal,
  restoreWithdrawal,
  type WithdrawalRow,
} from '../../_lib/withdraw';
import type { PagesContext, UserRow } from '../../_lib/types';

/**
 * POST /api/auth/recover — 탈퇴 유예 중인 번호를 OTP 로 확인한 뒤(verify 가 준 10분짜리 ticket)
 *   · action: 'restore' → 계정 되살리기 (전화번호 · 이름 · 활동 기록 복구, 바로 로그인)
 *   · action: 'new'     → 탈퇴 계정은 바로 파기하고 그 번호로 새 계정 가입 (name · accountType · role)
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const body = await readJson(request);
  const ticket = typeof body.ticket === 'string' ? body.ticket.trim() : '';
  const action = body.action === 'new' ? 'new' : body.action === 'restore' ? 'restore' : '';
  if (!action) throw new ApiError(400, 'bad_request', '복구할지 새로 가입할지 골라 주세요.');

  const now = Date.now();
  const ticketRow = await peekWithdrawTicket(env.DB, ticket, now);
  if (!ticketRow) {
    throw new ApiError(400, 'invalid_ticket', '확인이 만료됐어요. 휴대폰 번호로 다시 시작해 주세요.');
  }
  const wd = await env.DB.prepare('SELECT * FROM member_withdrawals WHERE id = ?')
    .bind(ticketRow.withdrawal_id)
    .first<WithdrawalRow>();
  if (!wd || wd.status !== 'pending') {
    throw new ApiError(409, 'not_pending', '이미 처리된 탈퇴 기록이에요. 휴대폰 번호로 다시 시작해 주세요.');
  }

  if (action === 'restore') {
    if (wd.purge_at <= now) {
      await consumeWithdrawTicket(env.DB, ticketRow.ticket_hash);
      await purgeWithdrawal(env.DB, wd, { now }).catch(() => undefined);
      throw new ApiError(410, 'withdraw_expired', '유예 기간이 지나 계정이 파기됐어요. 새로 가입해 주세요.');
    }
    const out = await restoreWithdrawal(env.DB, wd, { now });
    if (!out.ok) {
      if (out.code === 'expired') {
        await consumeWithdrawTicket(env.DB, ticketRow.ticket_hash);
        await purgeWithdrawal(env.DB, wd, { now }).catch(() => undefined);
        throw new ApiError(410, 'withdraw_expired', out.message);
      }
      if (out.code === 'phone_taken') throw conflict(out.message, 'phone_taken');
      if (out.code === 'not_pending') throw conflict(out.message, 'not_pending');
      throw new ApiError(404, 'not_found', out.message);
    }
    await consumeWithdrawTicket(env.DB, ticketRow.ticket_hash);
    const token = await createSession(env.DB, out.user.id, now);
    return json({
      ok: true,
      restored: true,
      isNew: false,
      token,
      profile: toProfile(out.user, isAdminUser(out.user, env)),
      purgeAt: wd.purge_at,
    });
  }

  // action === 'new' — 탈퇴 계정은 지금 파기하고 그 번호로 새 계정
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw new ApiError(400, 'bad_request', '이름(활동명)을 입력해 주세요.');
  if (name.length > 20) throw new ApiError(400, 'bad_request', '이름은 20자까지 입력할 수 있어요.');

  const phone = ticketRow.phone;
  const existing = await env.DB.prepare('SELECT id FROM users WHERE phone = ?').bind(phone).first<{ id: string }>();
  if (existing) throw conflict('이미 가입된 휴대폰 번호예요. 다시 로그인해 주세요.', 'phone_taken');

  const accountType =
    typeof body.accountType === 'string' && (ACCOUNT_TYPES as readonly string[]).includes(body.accountType)
      ? body.accountType
      : '작업자';
  const role =
    accountType === '작업자'
      ? typeof body.role === 'string' && (ROLES as readonly string[]).includes(body.role)
        ? body.role
        : '기공'
      : accountType;

  await consumeWithdrawTicket(env.DB, ticketRow.ticket_hash);
  await purgePendingByPhone(env.DB, phone, '탈퇴 후 새 계정 가입', now);

  const id = `u_${crypto.randomUUID()}`;
  const salt = randomHex(16);
  const hash = await hashPin(randomHex(24), salt);
  await env.DB.prepare(
    `INSERT INTO users (id, phone, pin_hash, pin_salt, name, initial, dong, processes, role, account_type, career_years, temp, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, '잠실동', '["목공"]', ?, ?, 0, 36.5, ?, ?)`,
  )
    .bind(id, phone, hash, salt, name, name.charAt(0), role, accountType, now, now)
    .run();

  const token = await createSession(env.DB, id, now);
  const user = (await getUserById(env.DB, id)) as UserRow;
  return json({ ok: true, restored: false, isNew: true, token, profile: toProfile(user, isAdminUser(user, env)) }, 201);
};
