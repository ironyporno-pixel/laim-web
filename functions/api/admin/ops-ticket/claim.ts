import { isAdminUser } from '../../../_lib/admin';
import { createSession, getUserById, sha256Hex } from '../../../_lib/auth';
import { ApiError, json, readJson } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

const EXPIRED_MESSAGE = '입장 시간이 지났어요. 앱에서 관리자 콘솔을 다시 눌러 주세요.';

/**
 * POST /api/admin/ops-ticket/claim — { ticket } → 운영 콘솔 세션 토큰 발급
 *
 * 앱에서 받은 1회용 티켓을 세션 토큰과 맞바꾼다.
 * - 티켓 해시를 DELETE … RETURNING 으로 원자적으로 꺼내 한 번만 쓰이게 한다(60초 만료).
 * - 티켓을 발급한 사용자가 지금도 관리자인지 다시 확인한다(권한이 회수됐으면 403).
 * - 콘솔용으로 새 세션을 만들므로, 콘솔에서 로그아웃해도 앱 로그인은 그대로다.
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const body = await readJson(request);
  const ticket = typeof body.ticket === 'string' ? body.ticket.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(ticket)) {
    throw new ApiError(401, 'invalid_ticket', EXPIRED_MESSAGE);
  }

  const ticketHash = await sha256Hex(ticket);
  const now = Date.now();

  let userId: string | null = null;
  try {
    const row = await env.DB.prepare(
      'DELETE FROM ops_tickets WHERE ticket_hash = ? AND expires_at > ? RETURNING user_id',
    )
      .bind(ticketHash, now)
      .first<{ user_id: string }>();
    userId = row?.user_id ?? null;
  } catch (err) {
    console.error('[ops-ticket] claim failed:', err instanceof Error ? err.message : err);
    throw new ApiError(503, 'ops_unavailable', '지금은 콘솔에 들어갈 수 없어요. 잠시 후 다시 시도해 주세요.');
  }

  // 지난 티켓 정리(실패해도 응답에는 영향 없음)
  try {
    await env.DB.prepare('DELETE FROM ops_tickets WHERE expires_at <= ?').bind(now).run();
  } catch {
    /* 무시 */
  }

  if (!userId) throw new ApiError(401, 'invalid_ticket', EXPIRED_MESSAGE);

  const user = await getUserById(env.DB, userId);
  if (!user || !isAdminUser(user, env)) {
    throw new ApiError(403, 'forbidden', '관리자 권한이 있는 계정만 들어갈 수 있어요.');
  }

  const token = await createSession(env.DB, user.id, now);
  return json({ ok: true, token });
};
