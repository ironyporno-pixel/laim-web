import { requireUser } from '../../../_lib/auth';
import { ApiError, badRequest, json, readJson, vStr } from '../../../_lib/http';
import { notifyOtherApplicantsJobClosed } from '../../../_lib/jobClose';
import { sendPushToUser } from '../../../_lib/push';
import { pushPeerRoomEvent, pushRoomDto } from '../../../_lib/realtime';
import type { RoomDtoShape } from '../../../_lib/realtime';
import { getRoomDto, noticeStmt } from '../../../_lib/repo';
import { roomContext } from '../../../_lib/room';
import type { PagesContext } from '../../../_lib/types';

/** POST /api/rooms/:roomId/confirm — 작업 확정 카드 보내기 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room, job, peerId, peer } = await roomContext(env.DB, params.roomId, user.id);
  if (room.kind === 'proposal') {
    throw new ApiError(409, 'proposal_room', '구직 제안 채팅에서는 작업 확정을 할 수 없어요.');
  }
  if (room.cancelled_at || (room.status !== '지원완료' && room.status !== '채팅중')) {
    throw new ApiError(409, 'invalid_state', '이미 작업이 확정됐거나 종료된 채팅방이에요.');
  }

  const body = await readJson(request);
  const rawCard = (body.card && typeof body.card === 'object' ? body.card : body) as Record<string, unknown>;
  const card = {
    dateLabel: vStr(rawCard.dateLabel, '날짜', { min: 1, max: 40 }),
    timeLabel: vStr(rawCard.timeLabel, '시간', { min: 1, max: 20 }),
    address: vStr(rawCard.address, '장소', { min: 1, max: 120 }),
    payLabel: vStr(rawCard.payLabel, '조건', { min: 1, max: 60 }),
    payNote: vStr(rawCard.payNote, '지급 안내', { min: 0, max: 60, optional: true }),
  };
  if (!card.address) throw badRequest('장소를 입력해 주세요.');

  const now = Date.now();
  const statements = [
    env.DB.prepare(
      `INSERT INTO messages (id, room_id, sender_id, kind, text, confirm_json, created_at)
       VALUES (?, ?, ?, 'confirm', '작업 확정', ?, ?)`,
    ).bind(`msg_${crypto.randomUUID()}`, room.id, user.id, JSON.stringify(card), now),
    env.DB.prepare(
      `INSERT INTO messages (id, room_id, sender_id, kind, text, created_at)
       VALUES (?, ?, NULL, 'system', '작업이 확정됐어요. 양쪽 내 활동에 표시됩니다.', ?)`,
    ).bind(`msg_${crypto.randomUUID()}`, room.id, now + 1),
    env.DB.prepare(`UPDATE rooms SET status = '작업확정', updated_at = ? WHERE id = ?`).bind(now, room.id),
    env.DB.prepare(`UPDATE applications SET status = '작업확정' WHERE id = ?`).bind(room.application_id),
    env.DB.prepare(`UPDATE jobs SET status = '마감', confirmed_with = ? WHERE id = ?`).bind(peer?.name ?? null, job.id),
    noticeStmt(
      env.DB,
      user.id,
      'hired',
      '작업을 확정했어요',
      `${job.title} · ${card.dateLabel} ${card.timeLabel}`,
      now,
      `/room/${room.id}`,
    ),
    noticeStmt(
      env.DB,
      peerId,
      'hired',
      '작업이 확정됐어요',
      `${job.title} · ${card.dateLabel} ${card.timeLabel}`,
      now,
      `/room/${room.id}`,
    ),
  ];
  await env.DB.batch(statements);

  // 채용 확정: 이 공고에 지원했던 다른 지원자들에게도 '채용이 완료됐어요' 알림 · 실시간 sync · 앱 푸시 (공고당 1회)
  await notifyOtherApplicantsJobClosed(env, job, [user.id, peerId, room.contractor_id, room.applicant_id], now);

  const dto = await getRoomDto(env.DB, room.id, user.id);
  // 실시간: 상대 화면에 확정 카드·상태·알림 즉시 반영 (내 다른 기기 포함)
  if (dto) {
    await Promise.all([
      pushPeerRoomEvent(
        env,
        room.id,
        peerId,
        dto as unknown as RoomDtoShape,
        user,
        room.contractor_id === user.id,
        'confirm',
        { notices: true },
      ),
      pushRoomDto(env, user.id, dto, 'confirm', { notices: true }),
      sendPushToUser(env, peerId, {
        title: '작업이 확정됐어요',
        body: `${job.title} · ${card.dateLabel} ${card.timeLabel}`,
        data: { type: 'confirm', roomId: room.id },
      }),
    ]);
  }
  return json({ ok: true, room: dto });
};
