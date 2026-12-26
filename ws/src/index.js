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

const CALL_ID_PATTERN = /^call_[A-Za-z0-9_-]{8,64}$/;

/** Hibernation 으로 깬 소켓의 첨부값(어떤 종류의 연결인지) — 실패하면 null */
function safeAttachment(ws) {
  try {
    return typeof ws.deserializeAttachment === 'function' ? ws.deserializeAttachment() : null;
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const upgrade = (request.headers.get('Upgrade') || '').toLowerCase();

    if (url.pathname === '/api/call-ws' && upgrade === 'websocket') {
      // 통화 오디오 예비 경로(workers.dev): 티켓을 D1 에서 직접 검증하고 통화 참여·상태를 확인한다.
      const ticket = url.searchParams.get('ticket') || '';
      if (!/^[a-f0-9]{64}$/.test(ticket)) {
        return json({ ok: false, code: 'invalid_ticket', error: '실시간 연결 티켓이 올바르지 않아요.' }, 401);
      }
      const callId = url.searchParams.get('callId') || '';
      if (!CALL_ID_PATTERN.test(callId)) {
        return json({ ok: false, code: 'invalid_call', error: '통화 번호가 올바르지 않아요.' }, 400);
      }
      const ticketHash = await sha256Hex(ticket);
      let userId = null;
      let call = null;
      try {
        const row = await env.DB.prepare(
          'DELETE FROM ws_tickets WHERE ticket_hash = ? AND expires_at > ? RETURNING user_id',
        )
          .bind(ticketHash, Date.now())
          .first();
        userId = row && row.user_id ? row.user_id : null;
        if (userId) {
          call = await env.DB.prepare('SELECT id, caller_id, callee_id, status FROM calls WHERE id = ?')
            .bind(callId)
            .first();
        }
      } catch (err) {
        console.error('[laim-ws] call ticket/call lookup failed:', err && err.message ? err.message : err);
        return json({ ok: false, code: 'ws_unavailable', error: '실시간 연결을 사용할 수 없어요.' }, 503);
      }
      if (!userId) {
        return json({ ok: false, code: 'invalid_ticket', error: '실시간 연결 티켓이 만료됐어요.' }, 401);
      }
      if (!call) {
        return json({ ok: false, code: 'call_not_found', error: '통화를 찾을 수 없어요.' }, 404);
      }
      if (call.caller_id !== userId && call.callee_id !== userId) {
        return json({ ok: false, code: 'forbidden', error: '이 통화에 참여할 권한이 없어요.' }, 403);
      }
      if (call.status !== 'active') {
        return json({ ok: false, code: 'call_not_active', error: '통화 중일 때만 연결할 수 있어요.' }, 409);
      }
      const callStub = env.ROOM_HUB.get(env.ROOM_HUB.idFromName(`call:${callId}`));
      return callStub.fetch(request);
    }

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

  /**
   * cron(매분) — 걷며 3D 스캔 GPU(SaladCloud laim-splat-gpu) 유휴 자동 끄기.
   *
   *  Pages Functions 에는 cron trigger 가 없어서, 이미 배포돼 있는 이 Worker 의 cron 을 쓴다.
   *  하는 일은 Pages Function `/api/splat/server/reap` 한 번 호출이 전부다 —
   *  잡(queued/running)이 도는 중이면 절대 끄지 않고, 잡이 없고 임대(lease)가 끝났을 때만 Salad stop.
   *  SALAD_API_KEY·임대·잡 상태는 전부 Pages 쪽(_lib/splatPower.ts · D1)에 있어 여기 옮기지 않는다.
   */
  async scheduled(event, env, ctx) {
    const url = String(env.SPLAT_REAP_URL || 'https://laim.co.kr/api/splat/server/reap');
    try {
      const res = await fetch(url, { method: 'POST', headers: { Accept: 'application/json' } });
      if (!res.ok) console.warn('[laim-ws] splat reap non-ok:', res.status);
    } catch (err) {
      console.error('[laim-ws] splat reap failed:', err && err.message ? err.message : err);
    }
    try {
      await this.sweepChatMedia(env);
    } catch (err) {
      console.error('[laim-ws] chat media sweep failed:', err && err.message ? err.message : err);
    }
  }

  /**
   * cron(매분) — 보관 30일이 지난 채팅 영상 정리 (R2 CHAT_MEDIA 바인딩이 있을 때만).
   * D1 chat_media 의 expires_at <= now 행을 최대 100건씩 지운다.
   */
  async sweepChatMedia(env) {
    const bucket = env && env.CHAT_MEDIA;
    const db = env && env.DB;
    if (!bucket || !db) return;
    const now = Date.now();
    let deleted = 0;
    for (let round = 0; round < 5; round += 1) {
      let rows = [];
      try {
        const due = await db
          .prepare('SELECT id, r2_key FROM chat_media WHERE expires_at <= ? ORDER BY expires_at ASC LIMIT 100')
          .bind(now)
          .all();
        rows = (due && due.results) || [];
      } catch (err) {
        console.error('[laim-ws] chat_media sweep lookup failed:', err && err.message ? err.message : err);
        return;
      }
      if (!rows.length) break;
      for (const row of rows) {
        try {
          if (row.r2_key) await bucket.delete(row.r2_key);
        } catch (err) {
          console.warn('[laim-ws] R2 delete failed:', row.id, err && err.message ? err.message : err);
          continue; // 다음 cron 에서 다시 시도한다 (행을 남겨 둠)
        }
        try {
          await db.prepare('DELETE FROM chat_media WHERE id = ?').bind(row.id).run();
          deleted += 1;
        } catch (err) {
          console.warn('[laim-ws] chat_media row delete failed:', row.id, err && err.message ? err.message : err);
        }
      }
      if (rows.length < 100) break;
    }
    console.log(`[laim-ws] chat_media sweep done: ${deleted} expired video(s) removed`);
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

    if (upgrade === 'websocket' && url.pathname === '/api/call-ws') {
      // 통화 오디오 중계 — 통화 1건(call:<callId>)당 DO 1개, 소켓은 두 명(발신·수신)만 받는다.
      //  · 클라이언트 → DO : 바이너리 프레임 (16kHz · 16bit · mono PCM 100ms = 3200바이트)
      //  · DO → 상대 소켓 : 받은 프레임을 그대로 중계 (발신 WebSocket 메시지는 과금되지 않는다)
      if (this.ctx.getWebSockets().length >= 2) {
        return json({ ok: false, code: 'call_full', error: '통화 연결이 이미 가득 찼어요.' }, 409);
      }
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server);
      try {
        server.serializeAttachment({
          kind: 'call',
          callId: url.searchParams.get('callId') || '',
          connectedAt: Date.now(),
        });
        server.send(JSON.stringify({ type: 'ready', serverTime: Date.now() }));
        const count = this.ctx.getWebSockets().length;
        for (const ws of this.ctx.getWebSockets()) {
          try {
            ws.send(JSON.stringify({ type: 'call-peers', count }));
          } catch {
            /* 무시 */
          }
        }
      } catch {
        /* ready 전송 실패는 무시 */
      }
      return new Response(null, { status: 101, webSocket: client });
    }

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

  /**
   * 클라이언트가 보내는 메시지
   *  · 통화 소켓(attachment.kind === 'call'): 바이너리 = PCM 오디오 → 상대 소켓으로 그대로 중계 · 텍스트 = ping/pong
   *  · 채팅 소켓: 연결 유지용 ping/pong 만 처리
   */
  async webSocketMessage(ws, message) {
    const attachment = safeAttachment(ws);
    if (attachment && attachment.kind === 'call') {
      if (typeof message === 'string') {
        try {
          const data = JSON.parse(message);
          if (data && data.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', t: Date.now() }));
          }
        } catch {
          /* 알 수 없는 제어 메시지는 무시 */
        }
        return;
      }
      // 바이너리 = 오디오 청크 — 같은 통화의 다른 소켓(한 명)에게 그대로 전달
      for (const other of this.ctx.getWebSockets()) {
        if (other === ws) continue;
        const otherAttachment = safeAttachment(other);
        if (otherAttachment && otherAttachment.kind === 'call') {
          try {
            other.send(message);
          } catch {
            try {
              other.close(1011, 'send failed');
            } catch {
              /* 무시 */
            }
          }
        }
      }
      return;
    }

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
    const attachment = safeAttachment(ws);
    try {
      ws.close(code === 1005 ? 1000 : code, reason || '');
    } catch {
      /* 무시 */
    }
    // 통화 소켓이 끊기면 남은 한 명에게 알린다 — 앱은 그 즉시 통화 종료(end)로 마무리한다
    if (attachment && attachment.kind === 'call') {
      for (const other of this.ctx.getWebSockets()) {
        if (other === ws) continue;
        const otherAttachment = safeAttachment(other);
        if (otherAttachment && otherAttachment.kind === 'call') {
          try {
            other.send(JSON.stringify({ type: 'call-peer-left' }));
          } catch {
            /* 무시 */
          }
        }
      }
    }
  }

  async webSocketError(ws) {
    const attachment = safeAttachment(ws);
    try {
      ws.close(1011, 'error');
    } catch {
      /* 무시 */
    }
    if (attachment && attachment.kind === 'call') {
      for (const other of this.ctx.getWebSockets()) {
        if (other === ws) continue;
        const otherAttachment = safeAttachment(other);
        if (otherAttachment && otherAttachment.kind === 'call') {
          try {
            other.send(JSON.stringify({ type: 'call-peer-left' }));
          } catch {
            /* 무시 */
          }
        }
      }
    }
  }
}
