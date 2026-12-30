-- 3D 스캔 USDZ 원격 공유 링크 (2026-12-30 · 빌드 25)
--  · 앱에서 스캔한 RoomPlan USDZ 를 D1 에 조각(base64 · 768KB = 1,048,576글자)으로 나눠 보관하고
--    추측 불가능한 토큰 링크(https://laim.co.kr/s/<token>)로만 열람한다.
--  · 업로드·목록·삭제는 로그인한 본인만, 보기는 토큰을 가진 사람만(로그인 불필요).
--  · functions/_lib/scanShare.ts 의 ensureScanShareSchema() 가 첫 요청에 같은 DDL 을 지연 생성하므로
--    이 파일은 기록용 · 멱등(IF NOT EXISTS)이다.
CREATE TABLE IF NOT EXISTS scan_shares (
  token TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  total_bytes INTEGER NOT NULL DEFAULT 0,
  received_bytes INTEGER NOT NULL DEFAULT 0,
  total_chunks INTEGER NOT NULL DEFAULT 0,
  received_chunks INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'open',
  views INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scan_shares_owner ON scan_shares(owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS scan_share_chunks (
  token TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (token, seq)
);
