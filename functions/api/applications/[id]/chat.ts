import { requireUser } from '../../../_lib/auth';
import { forbidden, json, notFound } from '../../../_lib/http';
import { pushRoomEvent } from '../../../_lib/realtime';
import { getRoomDto } from '../../../_lib/repo';
import type { ApplicationRow, JobRow, PagesContext, RoomRow, UserRow } from '../../../_lib/types';

/**
 * POST /api/applications/:id/chat — 발주자가 지원자와의 채팅방을 연다.
 * 지원 시 채팅방이 이미 만들어져 있고, 없으면 여기서 새로 만든다.
 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const app = await env.DB.prepare('SELECT * FROM applications WHERE id = ?').bind(params.id).first<ApplicationRow>();
  if (!app) throw notFound('지원 내역을 찾을 수 없어요.');
  const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(app.job_id).first<JobRow>();
  if (!job) throw notFound('공고를 찾을 수 없어요.');
  if (job.owner_id !== user.id && app.applicant_id !== user.id) {
    throw forbidden('이 지원 내역을 볼 권한이 없어요.');
  }

  const now = Date.now();
  let room = await env.DB.prepare('SELECT * FROM rooms WHERE application_id = ?').bind(app.id).first<RoomRow>();
  if (!room) {
    const applicant = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(app.applicant_id).first<UserRow>();
    const roomId = `room_${crypto.randomUUID()}`;
    const statements = [
      env.DB.prepare(
        `INSERT INTO rooms (id, job_id, application_id, contractor_id, applicant_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '채팅중', ?, ?)`,
      ).bind(roomId, job.id, app.id, job.owner_id, app.applicant_id, now, now),
      env.DB.prepare(
        `INSERT INTO messages (id, room_id, sender_id, kind, text, created_at) VALUES (?, ?, ?, 'text', ?, ?)`,
      ).bind(
        `msg_${crypto.randomUUID()}`,
        roomId,
        app.applicant_id,
        `안녕하세요, 지원한 ${applicant?.name ?? '지원자'}입니다.\n${app.message}`,
        now,
      ),
    ];
    await env.DB.batch(statements);
    room = (await env.DB.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId).first<RoomRow>()) as RoomRow;
  } else if (room.status === '지원완료' && room.contractor_id === user.id) {
    // 발주자가 채팅을 열면 '채팅중'으로 바뀐다 (체험 모드와 같은 동작)
    await env.DB.batch([
      env.DB.prepare(`UPDATE rooms SET status = '채팅중', updated_at = ? WHERE id = ?`).bind(now, room.id),
      env.DB.prepare(`UPDATE applications SET status = '채팅중' WHERE id = ? AND status = '지원완료'`).bind(app.id),
    ]);
  }

  const dto = await getRoomDto(env.DB, room.id, user.id);
  // 실시간: 상대(지원자 또는 발주자)의 채팅 목록에 방·상태를 즉시 반영
  const otherId = room.contractor_id === user.id ? room.applicant_id : room.contractor_id;
  await pushRoomEvent(env, room.id, otherId, 'room', { notices: true });
  return json({ ok: true, roomId: room.id, room: dto });
};
