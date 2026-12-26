/**
 * 채팅 사진·영상 첨부 도우미 — 입력 검증 · D1 스키마 지연 보강 · 메시지 미리보기
 *
 * 설계 (2026-12-26)
 *  · 사진: 기존 커뮤니티 글과 같은 작은 data URL(JPEG)을 `messages.images_json` 에 저장한다.
 *      - 한 장 ≤ 600,000자, 한 번에 ≤ 3장, 합계 ≤ 1,500,000자
 *        (Cloudflare D1 행 크기 한도 2,000,000바이트 아래로 안전하게 들어오도록 잡은 값)
 *      - 앱이 1600px 내외 · JPEG 로 줄여 보내므로 보통 한 장 20만~45만 자다.
 *  · 영상: Cloudflare R2 버킷(CHAT_MEDIA 바인딩)에 올리고 `chat_media` 행으로 관리한다.
 *      - 바인딩이 없으면(기본 상태) 업로드 API 가 503 media_not_configured — 앱은 사진만 보낸다.
 *      - 올린 영상은 메시지를 보낼 때 `video: { mediaId }` 로 붙인다. 안 붙은 업로드는 30일 뒤 만료.
 *      - 보관 30일(expires_at) 이 지나면 `GET /api/chat-media/:id` 가 404 로 막고,
 *        laim-ws Worker 의 scheduled(cron) 이 R2 객체와 행을 지운다.
 *      - 재생 URL 은 `/api/chat-media/<id>` (무작위 UUID — 링크를 아는 사람만 접근, Range 요청 지원).
 *
 *  ※ messages.kind 는 'text' 그대로 둔다 — CHECK 제약을 바꾸려면 테이블을 다시 만들어야 하고,
 *    기존 안읽음·알림·미리보기 계산이 kind='text' 기준이라 그대로 재사용한다.
 */

import { badRequest } from './http';
import type { D1Database } from './types';

export const CHAT_MAX_PHOTOS = 3;
export const CHAT_MAX_IMAGE_CHARS = 600_000;
export const CHAT_MAX_IMAGE_TOTAL_CHARS = 1_500_000;
/** 커뮤니티 글(IMAGE_RE)과 같은 규칙 — data:image/… data URL 또는 https 주소 */
export const CHAT_IMAGE_RE = /^(data:image\/[a-z0-9.+-]+;base64,|https:\/\/)/i;

/** 영상 한 개 최대 크기 (30MB) — R2 무료 10GB · 30일 보관 기준 */
export const CHAT_VIDEO_MAX_BYTES = 30_000_000;
/** 영상 최대 길이 (60초) — 앱이 60초로 자르고 540p 로 줄여 올린다 */
export const CHAT_VIDEO_MAX_MS = 60_000;
export const CHAT_VIDEO_MIMES = ['video/mp4', 'video/quicktime'] as const;
/** 보관 기간 — 올린 때부터 30일 */
export const CHAT_MEDIA_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const CHAT_MEDIA_ID_RE = /^cm_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ChatMediaRow {
  id: string;
  room_id: string;
  uploader_id: string;
  kind: string;
  r2_key: string;
  mime: string;
  size: number;
  duration_ms: number;
  width: number;
  height: number;
  message_id: string | null;
  created_at: number;
  expires_at: number;
}

/** messages.video_json 에 저장하는 모양 (url 은 DTO 만들 때 붙인다) */
export interface ChatVideoRef {
  id: string;
  durationMs: number;
  width: number;
  height: number;
  size: number;
  mime: string;
}

/** 앱 DTO 의 영상 모양 — url 은 `/api/chat-media/<id>` 상대 경로 */
export interface ChatVideoDto extends ChatVideoRef {
  url: string;
}

let ensured = false;

/**
 * 0017_chat_media.sql 과 같은 보강을 첫 요청에서 지연 실행한다.
 *  · messages.images_json / messages.video_json 컬럼 추가 (ALTER ADD COLUMN — 비파괴)
 *  · chat_media 테이블 · 인덱스 생성
 */
export async function ensureChatMediaSchema(db: D1Database): Promise<void> {
  if (ensured) return;
  try {
    const info = await db.prepare('PRAGMA table_info(messages)').all<{ name: string }>();
    const cols = new Set((info.results ?? []).map((c) => c.name));
    if (!cols.has('images_json')) {
      try {
        await db.prepare('ALTER TABLE messages ADD COLUMN images_json TEXT').run();
      } catch {
        /* 다른 요청이 먼저 추가했을 수 있다 */
      }
    }
    if (!cols.has('video_json')) {
      try {
        await db.prepare('ALTER TABLE messages ADD COLUMN video_json TEXT').run();
      } catch {
        /* 다른 요청이 먼저 추가했을 수 있다 */
      }
    }
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS chat_media (
          id TEXT PRIMARY KEY,
          room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
          uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind TEXT NOT NULL DEFAULT 'video' CHECK (kind IN ('video')),
          r2_key TEXT NOT NULL,
          mime TEXT NOT NULL DEFAULT 'video/mp4',
          size INTEGER NOT NULL DEFAULT 0,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          width INTEGER NOT NULL DEFAULT 0,
          height INTEGER NOT NULL DEFAULT 0,
          message_id TEXT,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        )`,
      )
      .run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_chat_media_expires ON chat_media(expires_at)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_chat_media_room ON chat_media(room_id, created_at DESC)').run();
    ensured = true;
  } catch (err) {
    console.warn('[chatMedia] ensure schema failed:', err instanceof Error ? err.message : err);
  }
}

/** 사진 배열 검증 — 형식 · 장수 · 장당/합계 용량을 확인하고 정리된 배열을 돌려준다 */
export function validateChatImages(value: unknown): string[] {
  if (!Array.isArray(value)) throw badRequest('사진은 배열로 보내 주세요.');
  if (value.length > CHAT_MAX_PHOTOS) {
    throw badRequest(`사진은 최대 ${CHAT_MAX_PHOTOS}장까지 보낼 수 있어요.`);
  }
  let total = 0;
  const images: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') throw badRequest('사진 형식이 올바르지 않아요.');
    const s = raw.trim();
    if (!s || !CHAT_IMAGE_RE.test(s)) {
      throw badRequest('사진은 이미지(data:image/…) 또는 https 주소만 보낼 수 있어요.');
    }
    if (s.length > CHAT_MAX_IMAGE_CHARS) {
      throw badRequest('사진 한 장이 너무 커요. 조금 작게 줄여 다시 보내 주세요.');
    }
    total += s.length;
    if (total > CHAT_MAX_IMAGE_TOTAL_CHARS) {
      throw badRequest('사진 용량이 너무 커요. 장수를 줄여 주세요.');
    }
    images.push(s);
  }
  return images;
}

/** 알림 · 푸시에 쓸 한 줄 미리보기 — 사진·영상만 있는 메시지는 글 대신 안내 문구 */
export function chatMessagePreview(text: string, images: string[], hasVideo: boolean): string {
  const t = text.trim();
  if (t) return t;
  if (hasVideo) return '영상을 보냈어요';
  if (images.length > 1) return `사진 ${images.length}장을 보냈어요`;
  if (images.length === 1) return '사진을 보냈어요';
  return '새 메시지가 왔어요';
}

/** messages.images_json → 사진 배열 (없거나 깨졌으면 undefined) */
export function parseChatImages(raw?: string | null): string[] | undefined {
  if (!raw) return undefined;
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return undefined;
    const images = arr.filter((v): v is string => typeof v === 'string' && CHAT_IMAGE_RE.test(v));
    return images.length ? images : undefined;
  } catch {
    return undefined;
  }
}

/** messages.video_json → DTO 영상 (url 포함) (없거나 깨졌으면 undefined) */
export function parseChatVideo(raw?: string | null): ChatVideoDto | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as Partial<ChatVideoRef>;
    if (!v || typeof v.id !== 'string' || !CHAT_MEDIA_ID_RE.test(v.id)) return undefined;
    return {
      id: v.id,
      url: `/api/chat-media/${v.id}`,
      durationMs: Number(v.durationMs) || 0,
      width: Number(v.width) || 0,
      height: Number(v.height) || 0,
      size: Number(v.size) || 0,
      mime: typeof v.mime === 'string' && v.mime ? v.mime : 'video/mp4',
    };
  } catch {
    return undefined;
  }
}

/** 쿼리 문자열 숫자 — 범위를 넘으면 잘라 낸다 (영상 메타데이터용) */
export function clampNum(value: string | null, min: number, max: number, fallback = 0): number {
  const n = Number(value ?? NaN);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}
