import { sha256Hex } from '../_lib/auth';
import { CALL_ID_PATTERN, ensureCallsTable, getCall } from '../_lib/calls';
import { json } from '../_lib/http';
import type { PagesContext } from '../_lib/types';

/**
 * GET /api/call-ws?ticket=<1회용 티켓>&callId=<callId> — 통화 오디오 WebSocket 업그레이드
 *
 * 1) Upgrade: websocket 헤더 확인
 * 2) ws_tickets 에서 티켓 해시를 원자적으로 꺼내(삭제하며 RETURNING) user_id 확인 — 60초·1회용 (기존 ws-ticket 재사용)
 * 3) calls 에서 통화가 'active' 이고 이 사람이 발신자·수신자인지 확인 — 방 참여자만 통화 오디오 채널에 들어온다
 * 4) Durable Object(`call:<callId>`, laim-ws Worker 의 RoomHub 클래스)로 요청을 넘겨 101 응답
 *    → DO 가 두 소켓(발신·수신) 사이로 바이너리 PCM 청크(16kHz·16bit·mono)를 그대로 중계한다.
 *
 * 주의: 이 응답(101 + webSocket)은 `_middleware.ts` 에서 헤더를 다시 입히지 않고 그대로 통과시킨다.
 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const upgrade = (request.headers.get('Upgrade') ?? '').toLowerCase();
  if (upgrade !== 'websocket') {
    return json({ ok: false, code: 'upgrade_required', error: 'WebSocket 연결만 받아요.' }, 426);
  }

  const url = new URL(request.url);
  const ticket = url.searchParams.get('ticket') ?? '';
  if (!/^[a-f0-9]{64}$/.test(ticket)) {
    return json({ ok: false, code: 'invalid_ticket', error: '실시간 연결 티켓이 올바르지 않아요.' }, 401);
  }
  const callId = url.searchParams.get('callId') ?? '';
  if (!CALL_ID_PATTERN.test(callId)) {
    return json({ ok: false, code: 'invalid_call', error: '통화 번호가 올바르지 않아요.' }, 400);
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
    console.error('[call-ws] ticket lookup failed:', err instanceof Error ? err.message : err);
    return json({ ok: false, code: 'ws_unavailable', error: '실시간 연결을 사용할 수 없어요.' }, 503);
  }

  if (!userId) {
    return json({ ok: false, code: 'invalid_ticket', error: '실시간 연결 티켓이 만료됐어요.' }, 401);
  }

  await ensureCallsTable(env.DB);
  const call = await getCall(env.DB, callId);
  if (!call) {
    return json({ ok: false, code: 'call_not_found', error: '통화를 찾을 수 없어요.' }, 404);
  }
  if (call.caller_id !== userId && call.callee_id !== userId) {
    return json({ ok: false, code: 'forbidden', error: '이 통화에 참여할 권한이 없어요.' }, 403);
  }
  if (call.status !== 'active') {
    return json({ ok: false, code: 'call_not_active', error: '통화 중일 때만 연결할 수 있어요.' }, 409);
  }

  if (!env.ROOM_HUB) {
    return json({ ok: false, code: 'ws_unavailable', error: '실시간 연결을 사용할 수 없어요.' }, 503);
  }

  const stub = env.ROOM_HUB.get(env.ROOM_HUB.idFromName(`call:${callId}`));
  // 원본 업그레이드 요청을 그대로 넘긴다 (DO 가 WebSocketPair 를 만들어 101 응답 · pathname 이 /api/call-ws 면 통화 모드)
  return stub.fetch(request);
};
