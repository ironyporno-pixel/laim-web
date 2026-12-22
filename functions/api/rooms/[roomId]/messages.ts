import { requireUser } from '../../../_lib/auth';
import { ApiError, json, readJson, vStr } from '../../../_lib/http';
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
  return json({ ok: true, messageId: msgId, room: dto, jobTitle: job.title }, 201);
};
