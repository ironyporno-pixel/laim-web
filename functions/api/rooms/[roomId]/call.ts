import { requireUser } from '../../../_lib/auth';
import {
  CALL_ID_PATTERN,
  CALL_SYSTEM_MISSED,
  CALL_SYSTEM_REJECTED,
  callSystemEndedText,
  ensureCallsTable,
  expireStaleCalls,
  findLiveCall,
  getCall,
  systemMessageStmt,
  toCallDto,
} from '../../../_lib/calls';
import { ApiError, badRequest, forbidden, json, notFound, readJson, vEnum, vStr } from '../../../_lib/http';
import { sendPushToUser } from '../../../_lib/push';
import { pushPeerRoomEvent, pushRoomDto, pushToUser } from '../../../_lib/realtime';
import type { RoomDtoShape } from '../../../_lib/realtime';
import { getRoomDto } from '../../../_lib/repo';
import { roomContext } from '../../../_lib/room';
import type { PagesContext } from '../../../_lib/types';

/**
 * 앱 내 1:1 음성 통화 신호 — /api/rooms/:roomId/call
 *
 *  GET  : 이 채팅방에 지금 살아 있는(ringing · active) 통화 상태 (앱이 열렸을 때 놓친 벨을 따라잡는 용도)
 *  POST : body { action: 'invite' | 'accept' | 'reject' | 'cancel' | 'end', callId?, reason? }
 *
 *  · invite (방 참여자 누구나) → calls 에 ringing 행 생성 · 상대에게 실시간 WS(type:'call', action:'invite') + Expo 푸시(data.type:'call')
 *  · accept (받는 사람)          → active · accepted_at = now · 건 사람에게 accept 신호
 *  · reject (받는 사람)          → rejected · 채팅에 "📞 통화 거절" 시스템 카드 · 건 사람에게 reject 신호
 *  · cancel (건 사람 · 벨 중)     → canceled(시간 초과 reason:'timeout' 이면 missed) · "📞 부재중 통화" 카드 · 받는 사람에게 cancel 신호
 *  · end    (양쪽 · 통화 중)      → ended · duration_ms 확정 · "📞 통화 2분 30초" 카드 · 상대에게 end 신호
 *
 *  오디오 중계는 /api/call-ws (→ laim-ws Worker 의 RoomHub DO `call:<callId>`) 가 맡는다.
 *  방 밖의 사람은 roomContext 가 403 으로 막고, 통화 참여자·상태는 이 파일이 다시 확인한다.
 */

const ACTIONS = ['invite', 'accept', 'reject', 'cancel', 'end'] as const;

/** GET /api/rooms/:roomId/call — 지금 걸려 있거나 통화 중인 통화 하나 */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room } = await roomContext(env.DB, params.roomId, user.id);
  await ensureCallsTable(env.DB);
  const now = Date.now();
  await expireStaleCalls(env.DB, room.id, now);
  const call = await findLiveCall(env.DB, room.id);
  const dto = call ? await toCallDto(env.DB, call, user.id) : null;
  return json({ ok: true, call: dto });
};

/** POST /api/rooms/:roomId/call — 통화 신호 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room, peerId } = await roomContext(env.DB, params.roomId, user.id);
  if (room.cancelled_at) {
    throw new ApiError(409, 'room_closed', '취소된 작업의 채팅방에서는 통화할 수 없어요.');
  }
  if (room.status === '작업완료') {
    throw new ApiError(409, 'room_closed', '작업이 완료된 채팅방에서는 통화할 수 없어요.');
  }

  await ensureCallsTable(env.DB);
  const body = await readJson(request);
  const action = vEnum(body.action, '통화 요청', ACTIONS);
  const now = Date.now();
  await expireStaleCalls(env.DB, room.id, now);

  /* ── invite: 벨 울리기 ── */
  if (action === 'invite') {
    const existing = await findLiveCall(env.DB, room.id);
    if (existing) {
      throw new ApiError(
        409,
        'call_busy',
        existing.status === 'ringing' ? '이미 통화가 걸려 있어요.' : '이미 통화 중이에요.',
      );
    }
    const callId = `call_${crypto.randomUUID()}`;
    await env.DB.prepare(
      `INSERT INTO calls (id, room_id, caller_id, callee_id, status, created_at) VALUES (?, ?, ?, ?, 'ringing', ?)`,
    )
      .bind(callId, room.id, user.id, peerId, now)
      .run();
    const call = await getCall(env.DB, callId);
    if (!call) throw new ApiError(500, 'call_create_failed', '통화를 시작하지 못했어요.');
    const dto = await toCallDto(env.DB, call, user.id);
    const roomDto = await getRoomDto(env.DB, room.id, user.id);
    await Promise.all([
      // 앱이 열려 있는 상대: 기존 사용자 실시간 WS 로 바로 벨 신호 (최소 동작)
      pushToUser(env, peerId, {
        type: 'call',
        action: 'invite',
        callId,
        roomId: room.id,
        fromName: user.name,
        createdAt: now,
      }),
      // 앱이 닫혀 있을 때를 위한 Expo 푸시 — APNs 키 연결 전에는 조용히 실패해도 통화 흐름은 그대로다
      sendPushToUser(env, peerId, {
        title: `${user.name}님의 라임 통화`,
        body: '통화가 왔어요 · 눌러서 받아 주세요',
        data: { type: 'call', action: 'invite', callId, roomId: room.id },
      }),
    ]);
    return json({ ok: true, call: dto, room: roomDto }, 201);
  }

  /* ── 그 밖의 신호: 기존 통화를 찾는다 ── */
  const callId = vStr(body.callId, '통화 번호', { min: 8, max: 80 });
  if (!CALL_ID_PATTERN.test(callId)) throw badRequest('통화 번호가 올바르지 않아요.');
  const call = await getCall(env.DB, callId);
  if (!call || call.room_id !== room.id) throw notFound('통화를 찾을 수 없어요.');
  const iAmCaller = call.caller_id === user.id;
  const iAmCallee = call.callee_id === user.id;
  if (!iAmCaller && !iAmCallee) throw forbidden('이 통화에 참여할 권한이 없어요.');
  const peerOfCall = iAmCaller ? call.callee_id : call.caller_id;

  /**
   * 벨이 울리는 통화를 거절/취소/부재중으로 마무리한다 —
   * 상태를 바꾸고 채팅에 시스템 카드를 남긴 뒤, 상대에게 채팅 갱신 + 통화 신호를 보낸다.
   */
  const finishRinging = async (
    outcome: 'rejected' | 'canceled' | 'missed',
    text: string,
    signalAction: 'reject' | 'cancel',
  ): Promise<Response> => {
    const { msgId, stmt } = systemMessageStmt(env.DB, room.id, text, now);
    const res = await env.DB.prepare(
      `UPDATE calls SET status = ?, ended_at = ?, duration_ms = 0, ended_by = ? WHERE id = ? AND status = 'ringing'`,
    )
      .bind(outcome, now, user.id, callId)
      .run();
    if (!res.meta?.changes) {
      // 다른 요청·시간 초과가 먼저 끝냈다 — 현재 상태를 그대로 돌려준다 (카드 중복 없음)
      const fresh = (await getCall(env.DB, callId)) ?? call;
      return json({
        ok: true,
        call: await toCallDto(env.DB, fresh, user.id),
        room: await getRoomDto(env.DB, room.id, user.id),
      });
    }
    await env.DB.batch([stmt, env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').bind(now, room.id)]);
    const dto = await getRoomDto(env.DB, room.id, user.id);
    if (dto) {
      await Promise.all([
        pushPeerRoomEvent(
          env,
          room.id,
          peerOfCall,
          dto as unknown as RoomDtoShape,
          user,
          room.contractor_id === user.id,
          'message',
          { messageId: msgId },
        ),
        pushRoomDto(env, user.id, dto, 'message', { messageId: msgId }),
        pushToUser(env, peerOfCall, {
          type: 'call',
          action: signalAction,
          callId,
          roomId: room.id,
          reason: outcome,
        }),
      ]);
    }
    const fresh = (await getCall(env.DB, callId)) ?? call;
    return json({ ok: true, call: await toCallDto(env.DB, fresh, user.id), room: dto });
  };

  /* ── accept: 받기 ── */
  if (action === 'accept') {
    if (!iAmCallee) throw forbidden('받는 사람만 통화를 받을 수 있어요.');
    if (call.status !== 'ringing') {
      throw new ApiError(409, 'call_not_ringing', '이미 끝났거나 받을 수 없는 통화예요.');
    }
    const res = await env.DB.prepare(
      `UPDATE calls SET status = 'active', accepted_at = ? WHERE id = ? AND status = 'ringing'`,
    )
      .bind(now, callId)
      .run();
    if (!res.meta?.changes) throw new ApiError(409, 'call_not_ringing', '이미 끝난 통화예요.');
    // 건 사람에게 수락 신호 → 양쪽 모두 /api/call-ws 로 오디오 채널을 연다
    await pushToUser(env, call.caller_id, {
      type: 'call',
      action: 'accept',
      callId,
      roomId: room.id,
      acceptedAt: now,
    });
    const fresh = (await getCall(env.DB, callId)) ?? call;
    return json({ ok: true, call: await toCallDto(env.DB, fresh, user.id) });
  }

  /* ── reject: 거절 ── */
  if (action === 'reject') {
    if (!iAmCallee) throw forbidden('받는 사람만 통화를 거절할 수 있어요.');
    if (call.status !== 'ringing') {
      if (call.status === 'active') throw new ApiError(409, 'call_active', '이미 받은 통화예요.');
      // 이미 끝났다 — 그대로 돌려준다 (재시도 멱등)
      return json({ ok: true, call: await toCallDto(env.DB, call, user.id) });
    }
    return finishRinging('rejected', CALL_SYSTEM_REJECTED, 'reject');
  }

  /* ── cancel: 건 사람이 벨을 끊는다 (reason:'timeout' → 부재중) ── */
  if (action === 'cancel') {
    if (!iAmCaller) throw forbidden('건 사람만 통화를 취소할 수 있어요.');
    if (call.status === 'active') {
      throw new ApiError(409, 'call_active', '이미 받은 통화예요. 통화를 끝내 주세요.');
    }
    if (call.status !== 'ringing') {
      return json({ ok: true, call: await toCallDto(env.DB, call, user.id) });
    }
    const outcome = body.reason === 'timeout' ? 'missed' : 'canceled';
    return finishRinging(outcome, CALL_SYSTEM_MISSED, 'cancel');
  }

  /* ── end: 통화 종료 ── */
  if (action === 'end') {
    if (call.status === 'ringing') {
      // 받기 전에 끝내기로 한 경우 — 건 사람은 취소(부재중), 받는 사람은 거절로 처리
      if (iAmCaller) return finishRinging('canceled', CALL_SYSTEM_MISSED, 'cancel');
      return finishRinging('rejected', CALL_SYSTEM_REJECTED, 'reject');
    }
    if (call.status !== 'active') {
      return json({ ok: true, call: await toCallDto(env.DB, call, user.id) });
    }
    const acceptedAt = call.accepted_at ?? now;
    const durationMs = Math.max(0, now - acceptedAt);
    const text = callSystemEndedText(durationMs);
    const { msgId, stmt } = systemMessageStmt(env.DB, room.id, text, now);
    const res = await env.DB.prepare(
      `UPDATE calls SET status = 'ended', ended_at = ?, duration_ms = ?, ended_by = ? WHERE id = ? AND status = 'active'`,
    )
      .bind(now, durationMs, user.id, callId)
      .run();
    if (!res.meta?.changes) {
      const fresh = (await getCall(env.DB, callId)) ?? call;
      return json({ ok: true, call: await toCallDto(env.DB, fresh, user.id) });
    }
    await env.DB.batch([stmt, env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').bind(now, room.id)]);
    const dto = await getRoomDto(env.DB, room.id, user.id);
    if (dto) {
      await Promise.all([
        pushPeerRoomEvent(
          env,
          room.id,
          peerOfCall,
          dto as unknown as RoomDtoShape,
          user,
          room.contractor_id === user.id,
          'message',
          { messageId: msgId },
        ),
        pushRoomDto(env, user.id, dto, 'message', { messageId: msgId }),
        pushToUser(env, peerOfCall, {
          type: 'call',
          action: 'end',
          callId,
          roomId: room.id,
          durationMs,
        }),
      ]);
    }
    const fresh = (await getCall(env.DB, callId)) ?? call;
    return json({ ok: true, call: await toCallDto(env.DB, fresh, user.id), room: dto });
  }

  throw badRequest('알 수 없는 통화 요청이에요.');
};
