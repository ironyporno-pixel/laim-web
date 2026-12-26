-- 라임(LAIM) 채팅 사진·영상 첨부 (2026-12-26)
--
--  · messages.images_json : 사진 메시지의 사진 배열 (JSON — data:image/jpeg;base64,… data URL, 최대 3장 · 장당 60만 자)
--  · messages.video_json  : 영상 메시지 { id, durationMs, width, height, size, mime } JSON
--      ※ messages.kind 는 'text' 그대로다. 사진·영상이 붙어도 kind='text' 로 저장해
--        기존 안읽음 계산 · 알림 · 미리보기가 그대로 동작한다 (CHECK 제약 변경 없음 — ALTER ADD COLUMN 만).
--  · chat_media           : Cloudflare R2(CHAT_MEDIA 바인딩)에 올린 채팅 영상 메타데이터.
--      업로드 후 30일(expires_at) 뒤 만료되며, laim-ws Worker 의 scheduled(cron) 가 R2 객체와 행을 지운다.
--      R2 바인딩은 wrangler.toml 의 [[r2_buckets]] CHAT_MEDIA (버킷 생성 후 주석 해제).
--
-- ※ functions/_lib/chatMedia.ts 의 ensureChatMediaSchema() 가 첫 요청에서 같은 보강을 지연 실행한다.

ALTER TABLE messages ADD COLUMN images_json TEXT;
ALTER TABLE messages ADD COLUMN video_json TEXT;

CREATE TABLE IF NOT EXISTS chat_media (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'video' CHECK (kind IN ('video')),
  r2_key TEXT NOT NULL,                     -- R2 객체 키: chat/<roomId>/<id>.<ext>
  mime TEXT NOT NULL DEFAULT 'video/mp4',
  size INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  message_id TEXT,                          -- 첨부된 메시지 id (NULL = 아직 안 보낸 업로드)
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL               -- created_at + 30일
);

CREATE INDEX IF NOT EXISTS idx_chat_media_expires ON chat_media(expires_at);
CREATE INDEX IF NOT EXISTS idx_chat_media_room ON chat_media(room_id, created_at DESC);
