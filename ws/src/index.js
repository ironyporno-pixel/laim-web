/**
 * laim-ws — 라임(LAIM) 실시간 채팅 Worker · Durable Object(RoomHub)
 *
 * 구조
 *  - Durable Object `RoomHub` : 사용자 1명당 1개 인스턴스(`user:<userId>`).
 *    그 사용자의 WebSocket 연결(여러 기기·탭 포함)을 Hibernation API 로 붙잡고,
 *    Pages Functions 가 보내는 이벤트를 연결된 모든 소켓으로 즉시 브로드캐스트한다.
 *  - Pages Functions(`/api/*`)는 `ROOM_HUB` 바인딩으로 이 DO 를 부르고,
 *    WebSocket 업그레이드는 `functions/api/ws.ts` 가 티켓을 검증한 뒤 이 DO 로 넘긴다.
 *  - 이 Worker 의 fetch 는 workers.dev 예비 경로(`/api/ws?ticket=...`)도 직접 검증해 처리한다.
 *
 * 무료 플랜: SQLite 백엔드 DO(new_sqlite_classes) + Hibernation API 라 유휴 시간 과금이 없다.
 */

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let out = '';
  for (const b of new Uint8Array(buf)) out += b.toString(16).padStart(2, '0');
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const upgrade = (request.headers.get('Upgrade') || '').toLowerCase();

    if (url.pathname === '/api/ws' && upgrade === 'websocket') {
      // workers.dev 예비 경로: Pages Function 을 거치지 않아도 티켓을 직접 검증한다.
      const ticket = url.searchParams.get('ticket') || '';
      if (!/^[a-f0-9]{64}$/.test(ticket)) {
        return json({ ok: false, code: 'invalid_ticket', error: '실시간 연결 티켓이 올바르지 않아요.' }, 401);
      }
      const ticketHash = await sha256Hex(ticket);
      let row = null;
      try {
        row = await env.DB.prepare(
          'DELETE FROM ws_tickets WHERE ticket_hash = ? AND expires_at > ? RETURNING user_id',
        )
          .bind(ticketHash, Date.now())
          .first();
      } catch (err) {
        console.error('[laim-ws] ticket lookup failed:', err && err.message ? err.message : err);
        return json({ ok: false, code: 'ws_unavailable', error: '실시간 연결을 사용할 수 없어요.' }, 503);
      }
      if (!row || !row.user_id) {
        return json({ ok: false, code: 'invalid_ticket', error: '실시간 연결 티켓이 만료됐어요.' }, 401);
      }
      const stub = env.ROOM_HUB.get(env.ROOM_HUB.idFromName(`user:${row.user_id}`));
      return stub.fetch(request);
    }

    if (url.pathname === '/' || url.pathname === '/health') {
      return json({ ok: true, name: 'laim-ws', time: Date.now() });
    }
    return json({ ok: false, code: 'not_found', error: 'Not found' }, 404);
  },
};

export class RoomHub {
  constructor(state, env) {
    this.ctx = state;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const upgrade = (request.headers.get('Upgrade') || '').toLowerCase();

    if (upgrade === 'websocket') {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];

      // Hibernation API: 유휴 상태가 되면 DO 가 메모리에서 내려가도 연결은 유지된다.
      this.ctx.acceptWebSocket(server);
      try {
        server.serializeAttachment({ connectedAt: Date.now() });
        server.send(JSON.stringify({ type: 'ready', serverTime: Date.now() }));
      } catch {
        /* ready 전송 실패는 무시 */
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === '/notify' && request.method === 'POST') {
      let payload;
      try {
        payload = await request.json();
      } catch {
        return json({ ok: false, code: 'bad_request', error: 'JSON 본문이 필요해요.' }, 400);
      }
      const text = JSON.stringify(payload);
      let sent = 0;
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(text);
          sent += 1;
        } catch {
          try {
            ws.close(1011, 'send failed');
          } catch {
            /* 무시 */
          }
        }
      }
      return json({ ok: true, sent });
    }

    if (url.pathname === '/status') {
      return json({ ok: true, connections: this.ctx.getWebSockets().length, time: Date.now() });
    }

    return json({ ok: false, code: 'not_found', error: 'Not found' }, 404);
  }

  /** 클라이언트가 보내는 메시지: 연결 유지용 ping/pong 만 처리 */
  async webSocketMessage(ws, message) {
    let text = '';
    if (typeof message === 'string') text = message;
    else {
      try {
        text = new TextDecoder().decode(message);
      } catch {
        return;
      }
    }
    try {
      const data = JSON.parse(text);
      if (data && data.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', t: Date.now() }));
      }
    } catch {
      /* 알 수 없는 메시지는 무시 */
    }
  }

  async webSocketClose(ws, code, reason) {
    try {
      ws.close(code === 1005 ? 1000 : code, reason || '');
    } catch {
      /* 무시 */
    }
  }

  async webSocketError(ws) {
    try {
      ws.close(1011, 'error');
    } catch {
      /* 무시 */
    }
  }
}
