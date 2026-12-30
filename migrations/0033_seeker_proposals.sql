-- 2026-12-30 구직 제안 채팅 · 구직글 찜
--  · rooms.kind ('job' 기본 · 'proposal' = 구직글 제안으로 열린 채팅방)
--  · rooms.seeker_post_id — 구직 제안 방이면 연결된 구직글 id
--  · applications.source ('apply' 기본 · 'proposal' = 구직 제안용 숨김 지원 행 → 내 지원 목록에서 뺀다)
--  · jobs.kind ('job' 기본 · 'proposal' = 제안 방 제목·급여를 실어 나르는 숨김 공고, deleted_at = 생성 시각)
--  · seeker_favorites — 구직글 찜 (사람별 한 번)
--  · functions/_lib/schema.ts ensurePlatformSchema 의 ensureColumns · DDL 도 같은 것을 지연 보강한다.
ALTER TABLE rooms ADD COLUMN kind TEXT NOT NULL DEFAULT 'job';
ALTER TABLE rooms ADD COLUMN seeker_post_id TEXT;
ALTER TABLE applications ADD COLUMN source TEXT NOT NULL DEFAULT 'apply';
ALTER TABLE jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'job';

CREATE TABLE IF NOT EXISTS seeker_favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seeker_id TEXT NOT NULL REFERENCES seeker_posts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, seeker_id)
);
CREATE INDEX IF NOT EXISTS idx_seeker_favorites_user ON seeker_favorites(user_id, created_at DESC);
