import { requireUser } from '../../../_lib/auth';
import {
  CHAT_MEDIA_ID_RE,
  chatMessagePreview,
  ensureChatMediaSchema,
  validateChatImages,
} from '../../../_lib/chatMedia';
import type { ChatMediaRow, ChatVideoRef } from '../../../_lib/chatMedia';
import { ApiError, badRequest, json, readJson, vStr } from '../../../_lib/http';
import { sendPushToUser } from '../../../_lib/push';
import { pushPeerRoomEvent } from '../../../_lib/realtime';
import type { RoomDtoShape } from '../../../_lib/realtime';
import { getRoomDto, isBlockedBetween, noticeStmt } from '../../../_lib/repo';
import { markRoomRead, roomContext } from '../../../_lib/room';
import { ensurePlatformSchema } from '../../../_lib/schema';
import type { PagesContext } from '../../../_lib/types';

/** GET /api/rooms/:roomId/messages — 메시지 목록 */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room } = await roomContext(env.DB, params.roomId, user.id);
  await ensureChatMediaSchema(env.DB);
  const dto = await getRoomDto(env.DB, room.id, user.id);
  return json({ ok: true, roomId: room.id, messages: dto?.messages ?? [] });
};

/**
 * POST /api/rooms/:roomId/messages — 메시지 보내기 (작업 완료된 방은 읽기 전용)
 *
 * 본문: { text?: string, images?: string[], video?: { mediaId: string } }
 *  · 글만 있으면 기존과 동일 (text 1~500자).
 *  · 사진(최대 3장 · data:image/… data URL · 장당 60만 자 · 합계 150만 자 이하)만 / 영상만 / 글+첨부 모두 된다.
 *  · 영상은 먼저 `POST /api/rooms/:roomId/media` 로 올려 받은 mediaId 를 붙인다 (R2 CHAT_MEDIA 바인딩 필요).
 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const { room, job, peerId } = await roomContext(env.DB, params.roomId, user.id);
  // 어느 방향이든 차단된 상대와는 메시지를 주고받지 못한다 (서버 차단이 실제로 막도록)
  if (await isBlockedBetween(env.DB, user.id, peerId)) {
    throw new ApiError(403, 'blocked', '차단된 상대와는 메시지를 주고받을 수 없어요.');
  }
  if (room.status === '작업완료') {
    throw new ApiError(409, 'room_closed', '작업이 완료된 채팅방에는 메시지를 보낼 수 없어요.');
  }
  if (room.cancelled_at) {
    throw new ApiError(409, 'room_closed', '취소된 작업의 채팅방에는 메시지를 보낼 수 없어요.');
  }
  await ensureChatMediaSchema(env.DB);

  const body = await readJson(request);
  const now = Date.now();

  // 사진 — 작은 data URL 만 (D1 행 2MB 한도 안쪽: 장당 60만 자 · 합계 150만 자)
  const images = body.images === undefined || body.images === null ? [] : validateChatImages(body.images);

  // 영상 — R2 에 미리 올려 둔 chat_media 행을 확인해 붙인다
  let videoRef: ChatVideoRef | null = null;
  let videoMediaId: string | null = null;
  if (body.video !== undefined && body.video !== null) {
    const raw = body.video as Record<string, unknown>;
    const mediaId = typeof raw?.mediaId === 'string' ? raw.mediaId.trim() : '';
    if (!CHAT_MEDIA_ID_RE.test(mediaId)) throw badRequest('영상 정보가 올바르지 않아요.');
    const media = await env.DB.prepare('SELECT * FROM chat_media WHERE id = ?')
      .bind(mediaId)
      .first<ChatMediaRow>();
    if (!media || media.kind !== 'video' || media.room_id !== room.id || media.uploader_id !== user.id) {
      throw badRequest('올린 영상을 찾을 수 없어요. 다시 올려 주세요.');
    }
    if (media.message_id) throw badRequest('이미 보낸 영상이에요. 다시 올려 주세요.');
    if (media.expires_at <= now) {
      // 만료된 업로드는 이 김에 정리한다
      await env.DB.prepare('DELETE FROM chat_media WHERE id = ?').bind(media.id).run();
      try {
        if (env.CHAT_MEDIA) await env.CHAT_MEDIA.delete(media.r2_key);
      } catch {
        /* 무시 — cron 이 다시 지운다 */
      }
      throw badRequest('영상 보관 기간이 지났어요. 다시 올려 주세요.');
    }
    videoMediaId = media.id;
    videoRef = {
      id: media.id,
      durationMs: media.duration_ms ?? 0,
      width: media.width ?? 0,
      height: media.height ?? 0,
      size: media.size ?? 0,
      mime: media.mime || 'video/mp4',
    };
  }

  // 글은 첨부가 있을 때 비어 있어도 된다 (글만 보낼 때는 1자 이상)
  const text = vStr(body.text, '메시지', { min: 0, max: 500, optional: true });
  if (!text && images.length === 0 && !videoRef) {
    throw badRequest('메시지를 입력해 주세요.', { 메시지: 'required' });
  }

  const preview = chatMessagePreview(text, images, !!videoRef);
  const msgId = `msg_${crypto.randomUUID()}`;

  const statements = [
    env.DB.prepare(
      `INSERT INTO messages (id, room_id, sender_id, kind, text, images_json, video_json, created_at)
       VALUES (?, ?, ?, 'text', ?, ?, ?, ?)`,
    ).bind(
      msgId,
      room.id,
      user.id,
      text,
      images.length ? JSON.stringify(images) : null,
      videoRef ? JSON.stringify(videoRef) : null,
      now,
    ),
    ...(videoMediaId
      ? [env.DB.prepare('UPDATE chat_media SET message_id = ? WHERE id = ?').bind(msgId, videoMediaId)]
      : []),
    env.DB.prepare(
      `UPDATE rooms SET updated_at = ?,
              status = CASE WHEN status = '지원완료' THEN '채팅중' ELSE status END
       WHERE id = ?`,
    ).bind(now, room.id),
    env.DB.prepare(
      `UPDATE applications SET status = CASE WHEN status = '지원완료' THEN '채팅중' ELSE status END
       WHERE id = ?`,
    ).bind(room.application_id),
    noticeStmt(env.DB, peerId, 'chat', '새 메시지가 왔어요', `${user.name}: ${preview.slice(0, 60)}`, now, `/room/${room.id}`),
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
    body: preview.slice(0, 80),
    data: { type: 'chat', roomId: room.id },
  });
  return json({ ok: true, messageId: msgId, room: dto, jobTitle: job.title }, 201);
};
