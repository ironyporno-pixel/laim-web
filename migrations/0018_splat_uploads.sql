-- 라임(LAIM) D1 스키마 — 걷기 스캔 3D '나눠 올리기(chunked upload)' 스테이징 (2026-12-28)
--
--  · splat_uploads       : 업로드 한 건 메타(품질 · 상태 · 장수 · 합계 바이트 · 만료 · commit 상태 · 잡 ID)
--  · splat_upload_frames : 프레임 한 장 메타(순번 · 파일 이름 · MIME · 바이트 · 조각 수)
--  · splat_upload_parts  : 사진 한 장을 base64 450,000글자 조각으로 나눠 둔 임시 보관 (D1 행 한도 2MB 아래)
--
-- ※ functions/_lib/splatPower.ts 의 ensureSplatSchema() 가 첫 요청에 같은 DDL 을 지연 실행한다 — 이 파일을 미리 돌리지 않아도 동작한다(멱등).
-- ※ commit 이 끝나면(성공/실패 모두) 프레임·조각 행은 즉시 지운다.

CREATE TABLE IF NOT EXISTS splat_uploads (
  upload_id TEXT PRIMARY KEY,
  quality TEXT NOT NULL DEFAULT 'standard',
  state TEXT NOT NULL DEFAULT 'open',
  frame_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  job_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  commit_started_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_splat_uploads_updated ON splat_uploads(updated_at);

CREATE TABLE IF NOT EXISTS splat_upload_frames (
  upload_id TEXT NOT NULL,
  frame_index INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT 'image/jpeg',
  bytes INTEGER NOT NULL DEFAULT 0,
  parts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (upload_id, frame_index)
);

CREATE TABLE IF NOT EXISTS splat_upload_parts (
  upload_id TEXT NOT NULL,
  frame_index INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (upload_id, frame_index, seq)
);
