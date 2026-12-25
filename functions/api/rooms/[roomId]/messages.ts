import { requireUser } from '../../../_lib/auth';
import { ApiError, json, readJson, vStr } from '../../../_lib/http';
import { sendPushToUser } from '../../../_lib/push';
import { pushPeerRoomEvent } from '../../../_lib/realtime';
import type { RoomDtoShape } from '../../../_lib/realtime';
import { getRoomDto, noticeStmt } from '../../../_lib/repo';
import { markRoomRead, roomContext } from '../../../_lib/room';
import type { PagesContext } from '../../../_lib/types';

/** GET /api/rooms/:roomId/messages — 메시지 목록 */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room } = await roomContext(env.DB, params.roomId, user.id);
  const dto = await getRoomDto(env.DB, room.id, user.id);
  return json({ ok: true, roomId: room.id, messages: dto?.messages ?? [] });
};

/** POST /api/rooms/:roomId/messages — 메시지 보내기 (작업 완료된 방은 읽기 전용) */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room, job, peerId } = await roomContext(env.DB, params.roomId, user.id);
  if (room.status === '작업완료') {
    throw new ApiError(409, 'room_closed', '작업이 완료된 채팅방에는 메시지를 보낼 수 없어요.');
  }
  if (room.cancelled_at) {
    throw new ApiError(409, 'room_closed', '취소된 작업의 채팅방에는 메시지를 보낼 수 없어요.');
  }

  const body = await readJson(request);
  const text = vStr(body.text, '메시지', { min: 1, max: 500 });
  const now = Date.now();
  const msgId = `msg_${crypto.randomUUID()}`;

  const statements = [
    env.DB.prepare(
      `INSERT INTO messages (id, room_id, sender_id, kind, text, created_at) VALUES (?, ?, ?, 'text', ?, ?)`,
    ).bind(msgId, room.id, user.id, text, now),
    env.DB.prepare(
      `UPDATE rooms SET updated_at = ?,
              status = CASE WHEN status = '지원완료' THEN '채팅중' ELSE status END
       WHERE id = ?`,
    ).bind(now, room.id),
    env.DB.prepare(
      `UPDATE applications SET status = CASE WHEN status = '지원완료' THEN '채팅중' ELSE status END
       WHERE id = ?`,
    ).bind(room.application_id),
    noticeStmt(env.DB, peerId, 'chat', '새 메시지가 왔어요', `${user.name}: ${text.slice(0, 60)}`, now),
  ];
  await env.DB.batch(statements);
  await markRoomRead(env.DB, room.id, user.id, now);

  const dto = await getRoomDto(env.DB, room.id, user.id);
  // 실시간: 상대 화면의 메시지·채팅 목록 미리보기/안읽음·알림 탭에 즉시 반영
  // (발신자 DTO 를 받는 사람 관점으로 뒤집어 추가 조회 없이 푸시)
  if (dto) {
    await pushPeerRoomEvent(
      env,
      room.id,
      peerId,
      dto as unknown as RoomDtoShape,
      user,
      room.contractor_id === user.id,
      'message',
      { notices: true, messageId: msgId },
    );
  }
  await sendPushToUser(env, peerId, {
    title: user.name,
    body: text.slice(0, 80),
    data: { type: 'chat', roomId: room.id },
  });
  return json({ ok: true, messageId: msgId, room: dto, jobTitle: job.title }, 201);
};
