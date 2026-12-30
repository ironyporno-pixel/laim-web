-- 자동 로드뷰 투어 원격 공유 링크 (2026-12-30)
--  · 투어 하나(지점 여러 개 · 지점마다 360°×180° 파노라마 JPEG · 이웃 지점 화살표)를
--    추측 불가능한 토큰 링크(https://laim.co.kr/s/<token>)로 연다.
--  · manifest(지점 이름·사진 크기·화살표)는 tour_shares.manifest JSON, 사진 JPEG 은 768KB 조각(base64)으로 tour_share_photos 보관.
--  · 업로드·목록·삭제는 로그인한 본인만, 보기는 토큰을 가진 사람만(로그인 불필요).
--  · functions/_lib/tourShare.ts 의 ensureTourShareSchema() 가 첫 요청에 같은 DDL 을 지연 생성하므로 이 파일은 기록용 · 멱등.
CREATE TABLE IF NOT EXISTS tour_shares (
  token TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  manifest TEXT NOT NULL,
  spot_count INTEGER NOT NULL DEFAULT 0,
  total_photo_bytes INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'open',
  views INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tour_shares_owner ON tour_shares(owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tour_share_photos (
  token TEXT NOT NULL,
  idx INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  data TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (token, idx, seq)
);
