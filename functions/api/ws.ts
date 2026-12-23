import { sha256Hex } from '../_lib/auth';
import { json } from '../_lib/http';
import type { PagesContext } from '../_lib/types';

/**
 * GET /api/ws?ticket=<1회용 티켓> — 실시간 채팅 WebSocket 업그레이드
 *
 * 1) Upgrade: websocket 헤더 확인
 * 2) ws_tickets 에서 티켓 해시를 원자적으로 꺼내(삭제하며 RETURNING) user_id 확인 — 60초·1회용
 * 3) 사용자별 Durable Object(`user:<userId>`, laim-ws Worker 의 RoomHub)로 요청을 넘겨 101 응답
 *
 * 주의: 이 응답(101 + webSocket)은 `_middleware.ts` 에서 헤더를 다시 입히지 않고 그대로 통과시킨다.
 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const upgrade = (request.headers.get('Upgrade') ?? '').toLowerCase();
  if (upgrade !== 'websocket') {
    return json(
      { ok: false, code: 'upgrade_required', error: 'WebSocket 연결만 받아요.' },
      426,
    );
  }

  const url = new URL(request.url);
  const ticket = url.searchParams.get('ticket') ?? '';
  if (!/^[a-f0-9]{64}$/.test(ticket)) {
    return json(
      { ok: false, code: 'invalid_ticket', error: '실시간 연결 티켓이 올바르지 않아요.' },
      401,
    );
  }

  const ticketHash = await sha256Hex(ticket);
  const now = Date.now();
  let userId: string | null = null;
  try {
    const row = await env.DB.prepare(
      'DELETE FROM ws_tickets WHERE ticket_hash = ? AND expires_at > ? RETURNING user_id',
    )
      .bind(ticketHash, now)
      .first<{ user_id: string }>();
    userId = row?.user_id ?? null;
  } catch (err) {
    console.error('[ws] ticket lookup failed:', err instanceof Error ? err.message : err);
    return json(
      { ok: false, code: 'ws_unavailable', error: '실시간 연결을 사용할 수 없어요.' },
      503,
    );
  }

  if (!userId) {
    return json(
      { ok: false, code: 'invalid_ticket', error: '실시간 연결 티켓이 만료됐어요.' },
      401,
    );
  }

  if (!env.ROOM_HUB) {
    return json(
      { ok: false, code: 'ws_unavailable', error: '실시간 연결을 사용할 수 없어요.' },
      503,
    );
  }

  const stub = env.ROOM_HUB.get(env.ROOM_HUB.idFromName(`user:${userId}`));
  // 원본 업그레이드 요청을 그대로 넘긴다 (DO 가 WebSocketPair 를 만들어 101 응답)
  return stub.fetch(request);
};
