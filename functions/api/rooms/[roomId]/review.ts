import { requireUser } from '../../../_lib/auth';
import { isAdminUser } from '../../../_lib/admin';
import {
  REHIRE_TAG,
  REVIEW_TAGS,
  clampTemp,
  parseJsonArray,
  reviewDelta,
  round1,
} from '../../../_lib/domain';
import { ApiError, badRequest, json, readJson, vStr } from '../../../_lib/http';
import { pushPeerRoomEvent, pushRoomDto } from '../../../_lib/realtime';
import type { RoomDtoShape } from '../../../_lib/realtime';
import { getRoomDto, noticeStmt, toProfile } from '../../../_lib/repo';
import { roomContext } from '../../../_lib/room';
import type { PagesContext, UserRow } from '../../../_lib/types';

/** POST /api/rooms/:roomId/review — 작업 완료 후 상대에게 추천 태그 + 한 줄 후기 남기기 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room, job, iAmContractor, peerId } = await roomContext(env.DB, params.roomId, user.id);
  if (room.kind === 'proposal') {
    throw new ApiError(409, 'proposal_room', '구직 제안 채팅에서는 후기를 남길 수 없어요.');
  }
  if (room.status !== '작업완료') {
    throw new ApiError(409, 'invalid_state', '작업이 완료된 뒤에만 후기를 남길 수 있어요.');
  }
  const already = iAmContractor ? !!room.reviewed_by_contractor : !!room.reviewed_by_applicant;
  if (already) throw new ApiError(409, 'already_reviewed', '이미 후기를 남긴 작업이에요.');

  const body = await readJson(request);
  if (!Array.isArray(body.tags) || body.tags.length < 1 || body.tags.length > 5) {
    throw badRequest('추천 태그를 1~5개 골라 주세요.');
  }
  const tags: string[] = [];
  for (const t of body.tags) {
    if (typeof t !== 'string' || !(REVIEW_TAGS as readonly string[]).includes(t)) {
      throw badRequest('알 수 없는 추천 태그가 있어요.');
    }
    if (!tags.includes(t)) tags.push(t);
  }
  const note = vStr(body.note, '한 줄 후기', { min: 0, max: 200, optional: true }) || null;

  const reviewee = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(peerId).first<UserRow>();
  if (!reviewee) throw new ApiError(404, 'not_found', '후기를 받을 사람을 찾을 수 없어요.');

  const delta = reviewDelta(tags);
  const before = round1(reviewee.temp);
  const after = clampTemp(before + delta);
  const prevTags = parseJsonArray(reviewee.tags_received);
  const nextTags = Array.from(new Set([...tags, ...prevTags])).slice(0, 30);
  const rehireInc = tags.includes(REHIRE_TAG) ? 1 : 0;

  const now = Date.now();
  const reviewId = `rev_${crypto.randomUUID()}`;
  const messageId = `msg_${crypto.randomUUID()}`;
  const reviewJson = JSON.stringify({ tags, delta, note: note ?? undefined });

  const statements = [
    env.DB.prepare(
      `INSERT INTO reviews (id, room_id, reviewer_id, reviewee_id, tags, delta, note, message_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(reviewId, room.id, user.id, peerId, JSON.stringify(tags), delta, note, messageId, now),
    env.DB.prepare(
      `INSERT INTO messages (id, room_id, sender_id, kind, text, review_json, created_at)
       VALUES (?, ?, ?, 'review', '추천 태그를 남겼어요', ?, ?)`,
    ).bind(messageId, room.id, user.id, reviewJson, now),
    env.DB.prepare(
      `INSERT INTO messages (id, room_id, sender_id, kind, text, created_at)
       VALUES (?, ?, NULL, 'system', ?, ?)`,
    ).bind(
      `msg_${crypto.randomUUID()}`,
      room.id,
      `${reviewee.name}님의 신뢰도가 ${before.toFixed(1)}° → ${after.toFixed(1)}°가 됐어요 (+${delta.toFixed(1)}°)`,
      now + 1,
    ),
    env.DB.prepare(
      `UPDATE users SET temp = ?, tags_received = ?, rehires = rehires + ? WHERE id = ?`,
    ).bind(after, JSON.stringify(nextTags), rehireInc, peerId),
    iAmContractor
      ? env.DB.prepare('UPDATE rooms SET reviewed_by_contractor = 1, updated_at = ? WHERE id = ?').bind(now, room.id)
      : env.DB.prepare('UPDATE rooms SET reviewed_by_applicant = 1, updated_at = ? WHERE id = ?').bind(now, room.id),
    noticeStmt(
      env.DB,
      peerId,
      'system',
      '추천 태그가 도착했어요',
      `${user.name}님이 ${job.title} 작업 후기를 남겼어요 · +${delta.toFixed(1)}°`,
      now,
      `/room/${room.id}`,
    ),
  ];
  await env.DB.batch(statements);

  const updatedMe = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first<UserRow>()) as UserRow;
  const dto = await getRoomDto(env.DB, room.id, user.id);
  // 실시간: 받은 후기·신뢰도 변화·알림을 양쪽 화면에 즉시 반영
  if (dto) {
    await Promise.all([
      pushPeerRoomEvent(
        env,
        room.id,
        peerId,
        dto as unknown as RoomDtoShape,
        user,
        iAmContractor,
        'review',
        { notices: true },
      ),
      pushRoomDto(env, user.id, dto, 'review'),
    ]);
  }
  return json({ ok: true, room: dto, me: toProfile(updatedMe, isAdminUser(updatedMe, env)), delta });
};
