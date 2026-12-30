import { requireUser } from '../../../_lib/auth';
import { isAdminUser } from '../../../_lib/admin';
import { COMPLETE_DELTA, clampTemp, round1 } from '../../../_lib/domain';
import { ApiError, json } from '../../../_lib/http';
import { notifyOtherApplicantsJobClosed } from '../../../_lib/jobClose';
import { sendPushToUser } from '../../../_lib/push';
import { pushPeerRoomEvent, pushRoomDto } from '../../../_lib/realtime';
import type { RoomDtoShape } from '../../../_lib/realtime';
import { getRoomDto, noticeStmt, toProfile } from '../../../_lib/repo';
import { roomContext } from '../../../_lib/room';
import type { PagesContext, UserRow } from '../../../_lib/types';

/** POST /api/rooms/:roomId/complete — 작업 완료 처리 (양쪽 신뢰도 +1.0°, 완료 작업 +1건) */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room, job, peerId } = await roomContext(env.DB, params.roomId, user.id);
  if (room.kind === 'proposal') {
    throw new ApiError(409, 'proposal_room', '구직 제안 채팅에서는 작업 완료 처리를 할 수 없어요.');
  }
  if (room.cancelled_at || room.status !== '작업확정') {
    throw new ApiError(409, 'invalid_state', '작업 확정 상태일 때만 완료 처리할 수 있어요.');
  }

  const meRow = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first<UserRow>();
  const peerRow = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(peerId).first<UserRow>();
  if (!meRow || !peerRow) throw new ApiError(404, 'not_found', '참여자를 찾을 수 없어요.');

  const meBefore = round1(meRow.temp);
  const meAfter = clampTemp(meBefore + COMPLETE_DELTA);
  const peerAfter = clampTemp(round1(peerRow.temp) + COMPLETE_DELTA);
  const now = Date.now();

  const statements = [
    env.DB.prepare(
      `INSERT INTO messages (id, room_id, sender_id, kind, text, created_at)
       VALUES (?, ?, NULL, 'system', ?, ?)`,
    ).bind(
      `msg_${crypto.randomUUID()}`,
      room.id,
      `작업이 완료됐어요 · 신뢰도 +${COMPLETE_DELTA.toFixed(1)}° (${meBefore.toFixed(1)}° → ${meAfter.toFixed(1)}°)`,
      now,
    ),
    env.DB.prepare(`UPDATE rooms SET status = '작업완료', updated_at = ? WHERE id = ?`).bind(now, room.id),
    env.DB.prepare(`UPDATE applications SET status = '작업완료' WHERE id = ?`).bind(room.application_id),
    env.DB.prepare(`UPDATE jobs SET status = '완료' WHERE id = ?`).bind(job.id),
    env.DB.prepare('UPDATE users SET temp = ?, completed_jobs = completed_jobs + 1 WHERE id = ?').bind(
      meAfter,
      user.id,
    ),
    env.DB.prepare('UPDATE users SET temp = ?, completed_jobs = completed_jobs + 1 WHERE id = ?').bind(
      peerAfter,
      peerId,
    ),
    noticeStmt(env.DB, user.id, 'hired', '작업이 완료됐어요', `${job.title} · 추천 태그를 남겨 보세요`, now, `/room/${room.id}`),
    noticeStmt(env.DB, peerId, 'hired', '작업이 완료됐어요', `${job.title} · 추천 태그를 남겨 보세요`, now, `/room/${room.id}`),
  ];
  await env.DB.batch(statements);

  // 채용 완료: 공고에 지원했던 다른 지원자들에게도 '채용이 완료됐어요' 알림 · 실시간 sync · 앱 푸시
  // (작업 확정 때 이미 보낸 공고면 closed_notified_at 표시로 건너뛴다 — 공고당 1회)
  await notifyOtherApplicantsJobClosed(env, job, [user.id, peerId, room.contractor_id, room.applicant_id], now);

  const updatedMe = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first<UserRow>()) as UserRow;
  const dto = await getRoomDto(env.DB, room.id, user.id);
  // 실시간: 완료 상태·신뢰도 변화·알림을 양쪽 화면에 즉시 반영
  if (dto) {
    await Promise.all([
      pushPeerRoomEvent(
        env,
        room.id,
        peerId,
        dto as unknown as RoomDtoShape,
        user,
        room.contractor_id === user.id,
        'complete',
        { notices: true },
      ),
      pushRoomDto(env, user.id, dto, 'complete', { notices: true }),
      sendPushToUser(env, peerId, {
        title: '작업이 완료됐어요',
        body: `${job.title} · 추천 태그를 남겨 보세요`,
        data: { type: 'complete', roomId: room.id },
      }),
    ]);
  }
  return json({ ok: true, room: dto, me: toProfile(updatedMe, isAdminUser(updatedMe, env)) });
};
