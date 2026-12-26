import { requireUser } from '../../../_lib/auth';
import {
  CHAT_MEDIA_ID_RE,
  CHAT_MEDIA_TTL_MS,
  CHAT_VIDEO_MAX_BYTES,
  CHAT_VIDEO_MAX_MS,
  CHAT_VIDEO_MIMES,
  clampNum,
  ensureChatMediaSchema,
} from '../../../_lib/chatMedia';
import { ApiError, badRequest, json } from '../../../_lib/http';
import { roomContext } from '../../../_lib/room';
import type { PagesContext } from '../../../_lib/types';

/**
 * POST /api/rooms/:roomId/media?durationMs=&width=&height= — 채팅 영상 올리기
 *
 *  · 본문: 영상 파일 원본 바이트 (Content-Type: video/mp4 | video/quicktime) — 최대 30MB
 *  · Cloudflare R2 버킷(CHAT_MEDIA 바인딩)에 `chat/<roomId>/<id>.<ext>` 키로 저장한다.
 *    바인딩이 없으면(아직 R2 미활성) 503 media_not_configured — 앱은 사진만 보낸다.
 *  · 올린 뒤 `POST /api/rooms/:roomId/messages` 에 `{ video: { mediaId } }` 로 붙여 메시지를 보낸다.
 *  · 보관 30일: customMetadata.expiresAt + chat_media.expires_at. 만료 뒤에는 GET 이 404,
 *    laim-ws Worker 의 scheduled(cron) 가 R2 객체와 행을 지운다.
 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room } = await roomContext(env.DB, params.roomId, user.id);
  if (room.status === '작업완료') {
    throw new ApiError(409, 'room_closed', '작업이 완료된 채팅방에는 메시지를 보낼 수 없어요.');
  }
  if (room.cancelled_at) {
    throw new ApiError(409, 'room_closed', '취소된 작업의 채팅방에는 메시지를 보낼 수 없어요.');
  }
  if (!env.CHAT_MEDIA) {
    throw new ApiError(503, 'media_not_configured', '영상 보내기는 아직 준비 중이에요. 사진으로 보내 주세요.');
  }
  await ensureChatMediaSchema(env.DB);

  const mime = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!(CHAT_VIDEO_MIMES as readonly string[]).includes(mime)) {
    throw badRequest('영상은 MP4 형식만 올릴 수 있어요.');
  }
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > CHAT_VIDEO_MAX_BYTES) {
    throw new ApiError(413, 'payload_too_large', '영상이 너무 커요. 60초 이하로 짧게 잘라 보내 주세요.');
  }

  const buf = await request.arrayBuffer();
  if (buf.byteLength === 0) throw badRequest('영상 파일이 비어 있어요.');
  if (buf.byteLength > CHAT_VIDEO_MAX_BYTES) {
    throw new ApiError(413, 'payload_too_large', '영상이 너무 커요. 60초 이하로 짧게 잘라 보내 주세요.');
  }

  const url = new URL(request.url);
  const durationMs = clampNum(url.searchParams.get('durationMs'), 0, CHAT_VIDEO_MAX_MS * 2, 0);
  const width = clampNum(url.searchParams.get('width'), 0, 8000, 0);
  const height = clampNum(url.searchParams.get('height'), 0, 8000, 0);

  const now = Date.now();
  const expiresAt = now + CHAT_MEDIA_TTL_MS;
  const id = `cm_${crypto.randomUUID()}`;
  if (!CHAT_MEDIA_ID_RE.test(id)) throw new ApiError(500, 'internal_error', '영상 번호를 만들지 못했어요.');
  const ext = mime === 'video/quicktime' ? 'mov' : 'mp4';
  const key = `chat/${room.id}/${id}.${ext}`;

  await env.CHAT_MEDIA.put(key, buf, {
    httpMetadata: { contentType: mime, cacheControl: 'private, max-age=86400' },
    customMetadata: {
      roomId: room.id,
      uploaderId: user.id,
      expiresAt: String(expiresAt),
    },
  });

  try {
    await env.DB.prepare(
      `INSERT INTO chat_media (id, room_id, uploader_id, kind, r2_key, mime, size, duration_ms, width, height, message_id, created_at, expires_at)
       VALUES (?, ?, ?, 'video', ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    )
      .bind(id, room.id, user.id, key, mime, buf.byteLength, durationMs, width, height, now, expiresAt)
      .run();
  } catch (err) {
    // 메타데이터 저장에 실패하면 R2 객체도 남기지 않는다
    try {
      await env.CHAT_MEDIA.delete(key);
    } catch {
      /* 무시 */
    }
    throw err;
  }

  return json(
    {
      ok: true,
      media: {
        id,
        kind: 'video',
        url: `/api/chat-media/${id}`,
        durationMs,
        width,
        height,
        size: buf.byteLength,
        mime,
        expiresAt,
      },
    },
    201,
  );
};
