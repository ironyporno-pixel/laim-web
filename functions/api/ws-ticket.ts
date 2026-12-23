import { randomHex, requireUser, sha256Hex } from '../_lib/auth';
import { ApiError, json } from '../_lib/http';
import type { PagesContext } from '../_lib/types';

const TICKET_TTL_MS = 60_000;

/**
 * POST /api/ws-ticket — 실시간 채팅(WebSocket) 연결용 1회용 티켓 발급
 * 브라우저 WebSocket 은 헤더를 못 넣으므로, 로그인한 클라이언트가 여기서 60초 티켓을 받아
 * `wss://.../api/ws?ticket=...` 으로 연결한다. 티켓 원문은 응답에만 있고 DB 에는 해시만 저장된다.
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  if (!env.ROOM_HUB) {
    throw new ApiError(503, 'ws_unavailable', '실시간 연결을 사용할 수 없어요.');
  }

  const now = Date.now();
  const ticket = randomHex(32); // 64자리 hex (256-bit)
  const ticketHash = await sha256Hex(ticket);
  const expiresAt = now + TICKET_TTL_MS;

  await env.DB.prepare('DELETE FROM ws_tickets WHERE expires_at <= ?').bind(now).run();
  await env.DB.prepare(
    'INSERT INTO ws_tickets (ticket_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
  )
    .bind(ticketHash, user.id, now, expiresAt)
    .run();

  return json({ ok: true, ticket, expiresAt });
};
