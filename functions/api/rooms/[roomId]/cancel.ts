import { randomHex, requireUser } from '../../../_lib/auth';
import { ApiError, badRequest, json, readJson, vEnum, vStr } from '../../../_lib/http';
import { sendPushToUser } from '../../../_lib/push';
import { pushPeerRoomEvent, pushRoomDto } from '../../../_lib/realtime';
import type { RoomDtoShape } from '../../../_lib/realtime';
import { getRoomDto, noticeStmt } from '../../../_lib/repo';
import { roomContext } from '../../../_lib/room';
import { ensurePlatformSchema } from '../../../_lib/schema';
import type { PagesContext } from '../../../_lib/types';

const CANCEL_KINDS = ['cancel', 'noshow'] as const;

/**
 * POST /api/rooms/:roomId/cancel — 작업 확정 취소 · 노쇼 접수
 *  body: { reason, kind: 'cancel' | 'noshow' }
 *
 *  · 작업확정 상태이고 아직 취소되지 않은 채팅방에서만 참여자(발주자 · 지원자)가 호출할 수 있다.
 *  · rooms.status / applications.status 는 CHECK 제약상 '취소' 값을 저장할 수 없어서
 *    cancelled_at 컬럼으로 취소를 표시하고, DTO(status)에서는 '취소' 로 내려준다.
 *  · 공고는 다시 '모집중' 으로 돌리고 확정자를 비운다.
 *  · 양쪽에 시스템 메시지 · 상대에게 알림 + 푸시 · 실시간 갱신.
 *  · kind === 'noshow' 이면 운영진 확인용 reports 접수 초안(target_type 'chat', reason '노쇼')을 만든다.
 *    (신뢰도 · 노쇼 횟수는 운영진이 확인하기 전에는 건드리지 않는다)
 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const { room, job, iAmContractor, peerId } = await roomContext(env.DB, params.roomId, user.id);
  if (room.kind === 'proposal') {
    throw new ApiError(409, 'proposal_room', '구직 제안 채팅에서는 작업 취소·노쇼 신고를 할 수 없어요.');
  }

  if (room.cancelled_at) {
    throw new ApiError(409, 'invalid_state', '이미 취소된 작업이에요.');
  }
  if (room.status !== '작업확정') {
    throw new ApiError(409, 'invalid_state', '작업 확정 상태일 때만 취소할 수 있어요.');
  }

  const body = await readJson(request);
  const kind = body.kind === undefined ? 'cancel' : vEnum(body.kind, '처리 종류', CANCEL_KINDS);
  const reason = vStr(body.reason, '사유', { min: 2, max: 300 });

  const now = Date.now();
  const reportId = kind === 'noshow' ? `rep_${randomHex(8)}` : '';
  const systemText =
    kind === 'noshow'
      ? `노쇼 신고가 접수됐어요. 운영진 확인 후 처리돼요. (사유: ${reason})`
      : `작업 확정이 취소됐어요. (사유: ${reason})`;

  const statements = [
    env.DB.prepare(
      `UPDATE rooms
          SET cancelled_at = ?, cancel_kind = ?, cancel_reason = ?, cancelled_by = ?, updated_at = ?
        WHERE id = ?`,
    ).bind(now, kind, reason, user.id, now, room.id),
    env.DB.prepare('UPDATE applications SET cancelled_at = ? WHERE id = ?').bind(now, room.application_id),
    env.DB.prepare("UPDATE jobs SET status = '모집중', confirmed_with = NULL WHERE id = ?").bind(job.id),
    env.DB.prepare(
      `INSERT INTO messages (id, room_id, sender_id, kind, text, created_at)
       VALUES (?, ?, NULL, 'system', ?, ?)`,
    ).bind(`msg_${crypto.randomUUID()}`, room.id, systemText, now),
  ];

  if (kind === 'noshow') {
    statements.push(
      env.DB.prepare(
        `INSERT INTO reports (id, reporter_id, target_type, target_id, reason, detail, status, created_at, evidence_url)
         VALUES (?, ?, 'chat', ?, '노쇼', ?, '접수', ?, NULL)`,
      ).bind(reportId, user.id, room.id, `${job.title} · ${reason}`, now),
    );
  }

  // 상대에게 가는 알림 · 푸시
  const peerTitle = kind === 'noshow' ? '노쇼 신고가 접수됐어요' : '작업 확정이 취소됐어요';
  const peerBody = kind === 'noshow' ? `${job.title} · 운영진 확인 후 처리돼요` : `${job.title} · 사유: ${reason}`;
  statements.push(noticeStmt(env.DB, peerId, 'system', peerTitle, peerBody, now, `/room/${room.id}`));

  // 내 쪽 알림 — 노쇼 접수 확인용
  if (kind === 'noshow') {
    statements.push(
      noticeStmt(env.DB, user.id, 'system', '노쇼 신고를 접수했어요', `${job.title} · 운영진이 확인하면 처리돼요.`, now, `/room/${room.id}`),
    );
  }

  await env.DB.batch(statements);

  const dto = await getRoomDto(env.DB, room.id, user.id);
  if (dto) {
    await Promise.all([
      pushPeerRoomEvent(
        env,
        room.id,
        peerId,
        dto as unknown as RoomDtoShape,
        user,
        iAmContractor,
        'cancel',
        { notices: true },
      ),
      pushRoomDto(env, user.id, dto, 'cancel', { notices: true }),
      sendPushToUser(env, peerId, {
        title: peerTitle,
        body: peerBody,
        data: { type: 'cancel', kind, roomId: room.id },
      }),
    ]);
  }

  return json({
    ok: true,
    kind,
    status: '취소',
    reportId: reportId || undefined,
    room: dto,
  });
};
