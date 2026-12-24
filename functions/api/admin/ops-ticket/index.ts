import { isAdminUser } from '../../../_lib/admin';
import { randomHex, requireUser, sha256Hex } from '../../../_lib/auth';
import { forbidden, json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

const TICKET_TTL_MS = 60_000;

/**
 * POST /api/admin/ops-ticket — 운영 콘솔 바로 입장용 1회용 티켓 발급 (관리자 전용)
 *
 * 앱에서 로그인한 관리자가 '관리자 콘솔'을 누르면 이 티켓을 받아
 * /ops-k9m2/#t=<ticket> 으로 이동한다. 프래그먼트(#)는 서버 요청에 실리지 않고,
 * 콘솔은 받자마자 주소에서 지운 뒤 POST /api/admin/ops-ticket/claim 으로 세션 토큰과 바꾼다.
 * 티켓 원문은 응답에만 있고 DB 에는 SHA-256 해시만 저장된다(60초·1회용).
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  if (!isAdminUser(user, env)) throw forbidden('관리자 권한이 없어요.');

  const now = Date.now();
  const ticket = randomHex(32); // 64자리 hex (256-bit)
  const ticketHash = await sha256Hex(ticket);
  const expiresAt = now + TICKET_TTL_MS;

  // 만료된 티켓과 같은 사용자의 이전 티켓을 정리한다(한 번에 하나만 유효)
  await env.DB.prepare('DELETE FROM ops_tickets WHERE expires_at <= ? OR user_id = ?')
    .bind(now, user.id)
    .run();
  await env.DB.prepare(
    'INSERT INTO ops_tickets (ticket_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
  )
    .bind(ticketHash, user.id, now, expiresAt)
    .run();

  return json({ ok: true, ticket, expiresAt });
};
