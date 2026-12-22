-- 라임(LAIM) D1 스키마 v1
-- 계정/프로필 · 구인 공고 · 구직글 · 지원 · 채팅방/메시지 · 후기/신뢰도 · 알림 · 찜
-- 시각(created_at, updated_at 등)은 모두 유닉스 밀리초(ms) 정수다.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,              -- 숫자만 남긴 휴대폰 번호 (예: 01012345678)
  pin_hash TEXT NOT NULL,                  -- PBKDF2-SHA256 해시 (hex)
  pin_salt TEXT NOT NULL,                  -- 무작위 salt (hex)
  name TEXT NOT NULL,
  initial TEXT NOT NULL,
  dong TEXT NOT NULL DEFAULT '잠실동',
  processes TEXT NOT NULL DEFAULT '["목공"]',   -- JSON 배열 (최대 3)
  role TEXT NOT NULL DEFAULT '기공',
  career_years INTEGER NOT NULL DEFAULT 0,
  bio TEXT NOT NULL DEFAULT '',
  equipment TEXT NOT NULL DEFAULT '',
  photo_uri TEXT,
  temp REAL NOT NULL DEFAULT 36.5,         -- 신뢰도(°)
  completed_jobs INTEGER NOT NULL DEFAULT 0,
  rehires INTEGER NOT NULL DEFAULT 0,
  tags_received TEXT NOT NULL DEFAULT '[]', -- JSON 배열 (최신 순)
  no_shows INTEGER NOT NULL DEFAULT 0,
  verified_biz INTEGER NOT NULL DEFAULT 0,
  verified_phone INTEGER NOT NULL DEFAULT 0,
  response_rate INTEGER NOT NULL DEFAULT 100,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,             -- 세션 토큰의 SHA-256 (hex)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  urgent INTEGER NOT NULL DEFAULT 0,
  process TEXT NOT NULL,
  role TEXT NOT NULL,
  title TEXT NOT NULL,
  short_title TEXT NOT NULL,
  site TEXT NOT NULL DEFAULT '',
  dong TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  start_date TEXT NOT NULL,                -- KST 기준 'YYYY-MM-DD'
  period_days INTEGER NOT NULL DEFAULT 1,
  time_range TEXT NOT NULL DEFAULT '08:00~17:00',
  pay_type TEXT NOT NULL,
  pay_amount INTEGER NOT NULL DEFAULT 0,
  memo TEXT NOT NULL DEFAULT '',
  image_key TEXT,
  status TEXT NOT NULL DEFAULT '모집중' CHECK (status IN ('모집중', '마감', '완료')),
  confirmed_with TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_owner ON jobs(owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS job_photos (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  data_url TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_photos_job ON job_photos(job_id, position);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  applicant_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL DEFAULT '',
  available TEXT NOT NULL DEFAULT '',
  proposed_pay INTEGER,
  status TEXT NOT NULL DEFAULT '지원완료'
    CHECK (status IN ('지원완료', '채팅중', '작업확정', '작업완료', '다음에')),
  created_at INTEGER NOT NULL,
  UNIQUE (job_id, applicant_id)
);
CREATE INDEX IF NOT EXISTS idx_applications_applicant ON applications(applicant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_applications_job ON applications(job_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  application_id TEXT NOT NULL UNIQUE REFERENCES applications(id) ON DELETE CASCADE,
  contractor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  applicant_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT '지원완료'
    CHECK (status IN ('지원완료', '채팅중', '작업확정', '작업완료')),
  reviewed_by_contractor INTEGER NOT NULL DEFAULT 0,
  reviewed_by_applicant INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rooms_contractor ON rooms(contractor_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rooms_applicant ON rooms(applicant_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  sender_id TEXT REFERENCES users(id) ON DELETE SET NULL,  -- NULL = 시스템 메시지
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'system', 'confirm', 'review')),
  text TEXT NOT NULL DEFAULT '',
  confirm_json TEXT,                       -- kind='confirm' 확정 카드 JSON
  review_json TEXT,                        -- kind='review' { tags, delta, note } JSON
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  reviewer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tags TEXT NOT NULL,                      -- JSON 배열
  delta REAL NOT NULL,
  note TEXT,
  message_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (room_id, reviewer_id)
);
CREATE INDEX IF NOT EXISTS idx_reviews_reviewee ON reviews(reviewee_id, created_at DESC);

CREATE TABLE IF NOT EXISTS room_reads (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS seeker_posts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  process TEXT NOT NULL,
  role TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  pay_type TEXT NOT NULL,
  pay_amount INTEGER NOT NULL DEFAULT 0,
  available TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_seeker_posts_created ON seeker_posts(created_at DESC);

CREATE TABLE IF NOT EXISTS notices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notices_user ON notices(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, job_id)
);

-- 중복 가입/세션 정리를 돕는 인덱스
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_jobs_process ON jobs(process);
