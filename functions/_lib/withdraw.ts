/**
 * 회원 탈퇴 · 30일 유예(복구 가능) · 자동 파기
 *
 *  설계 (2026-12-31)
 *   · 탈퇴 요청(DELETE /api/me) 즉시
 *       - 모든 세션 · 푸시 토큰 · 인증번호 · 소셜 연결을 끊고
 *       - users 행의 개인정보(전화번호 · 이름 · 프로필 사진 · 소개 · 장비 · 이메일 · PIN)를 지우거나 마스킹한다.
 *         전화번호는 'wd:<user_id>' 로 바꿔 UNIQUE 를 비워 같은 번호로 바로 재가입할 수 있게 한다.
 *       - users.withdraw_status = 'pending', withdrawn_at · purge_at(신청 + 30일) · withdraw_reason 기록, last_login_at NULL
 *       - member_withdrawals 에 한 행 기록(마스킹 이름·전화 + 유예 중에만 두는 복구용 원본 이름·전화)
 *   · 유예(30일) 중
 *       - 같은 번호로 OTP 인증하면 '탈퇴한 계정이 있어요' → 복구(restore) 또는 새 계정으로 가입(new)
 *       - 관리자 콘솔 「탈퇴 회원 관리」에서 복구 · 즉시 삭제 가능
 *   · 파기(purge) — 유예 만료(purge_at <= now) 뒤 자동
 *       - users 행 삭제 → 연결된 공고 · 지원 · 채팅 · 후기 · 커뮤니티 글 · 사진 등이 외래키 CASCADE 로 함께 삭제
 *       - member_withdrawals 의 복구용 원본 이름·전화를 NULL 로 지우고 status = 'purged' (마스킹 값만 남김)
 *       - 자동 실행: /api/* 미들웨어(5분에 한 번) · 기존 cron 이 부르는 /api/splat/server/reap · POST /api/withdraw/purge-due
 */

import { maskPhone } from './admin';
import { randomHex, sha256Hex } from './auth';
import { ensurePlatformSchema } from './schema';
import type { D1Database, UserRow } from './types';

/** 탈퇴 후 복구할 수 있는 유예 기간(일) */
export const WITHDRAW_GRACE_DAYS = 30;
export const WITHDRAW_GRACE_MS = WITHDRAW_GRACE_DAYS * 86_400_000;
/** 탈퇴한 번호 OTP 확인 뒤 복구/새 가입을 고르는 1회용 티켓 유효 시간 */
export const WITHDRAW_TICKET_TTL_MS = 10 * 60 * 1000;

export type WithdrawSource = 'app' | 'admin' | 'mail';
export type WithdrawStatus = 'pending' | 'restored' | 'purged';

export interface WithdrawalRow {
  id: string;
  user_id: string;
  name: string | null;
  phone: string | null;
  name_masked: string;
  phone_masked: string;
  reason: string;
  source: WithdrawSource;
  status: WithdrawStatus;
  requested_at: number;
  purge_at: number;
  resolved_at: number | null;
  resolved_by: string | null;
  note: string;
}

export interface WithdrawTicketRow {
  ticket_hash: string;
  withdrawal_id: string;
  phone: string;
  created_at: number;
  expires_at: number;
}

/** 이름 마스킹 — 홍길동 → 홍*동, 김라임 → 김**임, 두 글자 → 김* */
export function maskName(name: string): string {
  const chars = Array.from((name ?? '').trim());
  if (chars.length === 0) return '';
  if (chars.length <= 2) return `${chars[0]}*`;
  return `${chars[0]}${'*'.repeat(chars.length - 2)}${chars[chars.length - 1]}`;
}

export interface RequestWithdrawalInput {
  reason?: string;
  source?: WithdrawSource;
  note?: string;
  byAdminId?: string | null;
}

/**
 * 탈퇴 신청 — 계정을 바로 지우지 않고 유예 상태로 둔다.
 * 개인정보(전화·이름·사진·소개·PIN·이메일)와 세션·푸시·소셜 연결은 지금 정리한다.
 */
export async function requestWithdrawal(
  db: D1Database,
  user: UserRow,
  input: RequestWithdrawalInput = {},
  now = Date.now(),
): Promise<{ id: string; requestedAt: number; purgeAt: number }> {
  await ensurePlatformSchema(db);
  const id = `wdr_${crypto.randomUUID()}`;
  const purgeAt = now + WITHDRAW_GRACE_MS;
  const reason = (input.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const source: WithdrawSource = input.source ?? 'app';
  const note = (input.note ?? '').slice(0, 300);
  // 전화번호 UNIQUE 를 비워 같은 번호로 바로 재가입할 수 있게 한다 (원래 번호는 member_withdrawals.phone 에 유예 동안만)
  const tombstone = `wd:${user.id}`;

  await db.batch([
    db
      .prepare(
        `INSERT INTO member_withdrawals
           (id, user_id, name, phone, name_masked, phone_masked, reason, source, status, requested_at, purge_at, resolved_by, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      )
      .bind(
        id,
        user.id,
        user.name,
        user.phone,
        maskName(user.name),
        maskPhone(user.phone),
        reason,
        source,
        now,
        purgeAt,
        input.byAdminId ?? null,
        note,
      ),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    db.prepare('DELETE FROM push_tokens WHERE user_id = ?').bind(user.id),
    db.prepare('DELETE FROM phone_otps WHERE phone = ?').bind(user.phone),
    db.prepare('DELETE FROM oauth_identities WHERE user_id = ?').bind(user.id),
    db
      .prepare(
        `UPDATE users SET
           phone = ?, name = '탈퇴회원', initial = '탈', photo_uri = NULL, bio = '', equipment = '',
           email = NULL, email_verified = 0, pin_hash = '', pin_salt = '', last_login_at = NULL,
           banned_at = NULL, banned_until = NULL, banned_reason = NULL,
           withdraw_status = 'pending', withdrawn_at = ?, purge_at = ?, withdraw_reason = ?
         WHERE id = ?`,
      )
      .bind(tombstone, now, purgeAt, reason, user.id),
  ]);

  return { id, requestedAt: now, purgeAt };
}

/**
 * 완전 파기 — users 행을 지워 연결된 모든 데이터를 CASCADE 로 함께 삭제하고,
 * 탈퇴 기록의 복구용 원본 이름·전화도 NULL 로 지운다(마스킹 값만 남김).
 */
export async function purgeWithdrawal(
  db: D1Database,
  wd: WithdrawalRow,
  opts: { note?: string; now?: number } = {},
): Promise<void> {
  const now = opts.now ?? Date.now();
  const phone = wd.phone ?? '';
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(wd.user_id),
    db.prepare('DELETE FROM push_tokens WHERE user_id = ?').bind(wd.user_id),
    db.prepare('DELETE FROM oauth_identities WHERE user_id = ?').bind(wd.user_id),
    db.prepare('DELETE FROM withdraw_tickets WHERE withdrawal_id = ?').bind(wd.id),
    db.prepare('DELETE FROM phone_otps WHERE phone = ?').bind(phone || `wd:${wd.user_id}`),
    // 개인 프로필 페이지 v2 (0038) — 프로필 꾸미기·포트폴리오도 함께 파기
    db.prepare('DELETE FROM user_portfolio_items WHERE user_id = ?').bind(wd.user_id),
    db.prepare('DELETE FROM user_profile_meta WHERE user_id = ?').bind(wd.user_id),
    db.prepare('DELETE FROM users WHERE id = ?').bind(wd.user_id),
    db
      .prepare(`UPDATE member_withdrawals SET status = 'purged', name = NULL, phone = NULL, resolved_at = ?, note = ? WHERE id = ?`)
      .bind(now, (opts.note ?? wd.note ?? '').slice(0, 300), wd.id),
  ]);
}

/** 유예가 끝난(purge_at <= now) 탈퇴 건을 파기한다 — 실패해도 조용히 0 을 돌려준다(다음 기회에 다시 시도) */
export async function purgeDueWithdrawals(db: D1Database, now = Date.now(), limit = 50): Promise<number> {
  try {
    await ensurePlatformSchema(db);
    const res = await db
      .prepare(`SELECT * FROM member_withdrawals WHERE status = 'pending' AND purge_at <= ? ORDER BY purge_at ASC LIMIT ?`)
      .bind(now, limit)
      .all<WithdrawalRow>();
    let purged = 0;
    for (const wd of res.results ?? []) {
      try {
        await purgeWithdrawal(db, wd, { now });
        purged += 1;
      } catch {
        // 한 건이 실패해도 나머지는 계속
      }
    }
    return purged;
  } catch {
    return 0;
  }
}

/** 그 번호로 유예 중인 탈퇴 건 (아직 파기 전) */
export async function findPendingWithdrawalByPhone(db: D1Database, phone: string): Promise<WithdrawalRow | null> {
  await ensurePlatformSchema(db);
  return db
    .prepare(`SELECT * FROM member_withdrawals WHERE phone = ? AND status = 'pending' ORDER BY requested_at DESC LIMIT 1`)
    .bind(phone)
    .first<WithdrawalRow>();
}

/** 새 계정을 만들 때 — 같은 번호로 남아 있는 유예 중 탈퇴 건은 바로 파기한다(번호 재사용) */
export async function purgePendingByPhone(db: D1Database, phone: string, note = '', now = Date.now()): Promise<number> {
  await ensurePlatformSchema(db);
  const res = await db
    .prepare(`SELECT * FROM member_withdrawals WHERE phone = ? AND status = 'pending'`)
    .bind(phone)
    .all<WithdrawalRow>();
  let purged = 0;
  for (const wd of res.results ?? []) {
    try {
      await purgeWithdrawal(db, wd, { now, note: note || wd.note });
      purged += 1;
    } catch {
      // 무시
    }
  }
  return purged;
}

export type RestoreOutcome =
  | { ok: true; user: UserRow }
  | { ok: false; code: 'not_found' | 'not_pending' | 'expired' | 'phone_taken'; message: string };

/** 유예 중인 계정 되살리기 — 전화번호 · 이름을 되돌리고 탈퇴 표시를 지운다 */
export async function restoreWithdrawal(
  db: D1Database,
  wd: WithdrawalRow,
  opts: { byAdminId?: string | null; now?: number } = {},
): Promise<RestoreOutcome> {
  await ensurePlatformSchema(db);
  const now = opts.now ?? Date.now();
  if (wd.status !== 'pending') {
    return { ok: false, code: 'not_pending', message: '이미 처리된 탈퇴 기록이에요.' };
  }
  if (wd.purge_at <= now) {
    return { ok: false, code: 'expired', message: '유예 기간이 지나 이미 파기된 계정이에요.' };
  }
  if (!wd.phone || !wd.name) {
    return { ok: false, code: 'not_pending', message: '복구할 정보가 없어요.' };
  }
  const taken = await db
    .prepare('SELECT id FROM users WHERE phone = ? AND id != ?')
    .bind(wd.phone, wd.user_id)
    .first<{ id: string }>();
  if (taken) {
    return {
      ok: false,
      code: 'phone_taken',
      message: '같은 번호로 새 계정이 이미 있어 복구할 수 없어요. 새 계정을 이용해 주세요.',
    };
  }
  const target = await db.prepare('SELECT * FROM users WHERE id = ?').bind(wd.user_id).first<UserRow>();
  if (!target) return { ok: false, code: 'not_found', message: '복구할 계정을 찾을 수 없어요.' };

  await db.batch([
    db
      .prepare(
        `UPDATE users SET
           phone = ?, name = ?, initial = ?,
           withdraw_status = NULL, withdrawn_at = NULL, purge_at = NULL, withdraw_reason = NULL,
           last_login_at = ?
         WHERE id = ?`,
      )
      .bind(wd.phone, wd.name, Array.from(wd.name)[0] ?? '?', now, wd.user_id),
    db
      .prepare(
        `UPDATE member_withdrawals SET status = 'restored', resolved_at = ?, resolved_by = ?, name = NULL, phone = NULL WHERE id = ?`,
      )
      .bind(now, opts.byAdminId ?? null, wd.id),
    db.prepare('DELETE FROM withdraw_tickets WHERE withdrawal_id = ?').bind(wd.id),
  ]);

  const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(wd.user_id).first<UserRow>();
  if (!user) return { ok: false, code: 'not_found', message: '복구할 계정을 찾을 수 없어요.' };
  return { ok: true, user };
}

/* ───────────── 복구 · 새 가입 선택 티켓 (OTP 확인 뒤 10분) ───────────── */

export async function createWithdrawTicket(
  db: D1Database,
  withdrawalId: string,
  phone: string,
  now = Date.now(),
): Promise<{ ticket: string; expiresAt: number }> {
  const ticket = randomHex(24);
  const ticketHash = await sha256Hex(`withdraw-ticket:${ticket}`);
  const expiresAt = now + WITHDRAW_TICKET_TTL_MS;
  await db.batch([
    db.prepare('DELETE FROM withdraw_tickets WHERE expires_at <= ?').bind(now),
    db
      .prepare('INSERT INTO withdraw_tickets (ticket_hash, withdrawal_id, phone, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .bind(ticketHash, withdrawalId, phone, now, expiresAt),
  ]);
  return { ticket, expiresAt };
}

export async function peekWithdrawTicket(db: D1Database, ticket: string, now = Date.now()): Promise<WithdrawTicketRow | null> {
  const raw = (ticket ?? '').trim();
  if (!/^[a-f0-9]{16,128}$/i.test(raw)) return null;
  const ticketHash = await sha256Hex(`withdraw-ticket:${raw.toLowerCase()}`);
  const row = await db
    .prepare('SELECT * FROM withdraw_tickets WHERE ticket_hash = ?')
    .bind(ticketHash)
    .first<WithdrawTicketRow>();
  if (!row || row.expires_at <= now) return null;
  return row;
}

export async function consumeWithdrawTicket(db: D1Database, ticketHash: string): Promise<void> {
  await db.prepare('DELETE FROM withdraw_tickets WHERE ticket_hash = ?').bind(ticketHash).run();
}

/** 콘솔 목록·CSV 표시용 — 탈퇴 기록 한 건을 응답 모양으로 */
export function toWithdrawalDto(wd: WithdrawalRow, now = Date.now()) {
  const pending = wd.status === 'pending';
  const msLeft = pending ? Math.max(0, wd.purge_at - now) : 0;
  return {
    id: wd.id,
    userId: wd.user_id,
    nameMasked: wd.name_masked,
    phoneMasked: wd.phone_masked,
    reason: wd.reason ?? '',
    source: wd.source,
    status: wd.status,
    requestedAt: wd.requested_at,
    purgeAt: wd.purge_at,
    daysLeft: pending ? Math.ceil(msLeft / 86_400_000) : 0,
    resolvedAt: wd.resolved_at ?? null,
    resolvedBy: wd.resolved_by ?? null,
    note: wd.note ?? '',
  };
}
