-- 라임(LAIM) D1 스키마 v13 — 플랫폼 운영 기능
--
--  · reports.evidence_url         : 신고 증거 사진 (data:image/… 또는 https URL)
--  · rooms.cancelled_at / cancel_kind / cancel_reason / cancelled_by
--  · applications.cancelled_at    : 작업 확정 취소 · 노쇼 처리
--      ※ rooms.status · applications.status 는 CHECK 제약으로 '취소' 를 저장할 수 없다.
--        (D1 은 CHECK 를 바꾸려면 테이블을 다시 만들어야 하고, 부모 테이블 DROP 시 ON DELETE CASCADE 로
--         채팅 메시지까지 함께 지워진다 — 그래서 테이블 재생성은 하지 않는다.)
--        취소는 cancelled_at 으로 표시하고, API 응답(DTO)에서 status 를 '취소' 로 내려준다.
--        공고는 다시 '모집중' 으로 돌리고 confirmed_with 를 비운다.
--  · verification_requests        : 사업자/자격 인증 서류 접수 (status: 대기 | 승인 | 반려)
--  · user_blocks                  : 차단 목록 (blocker_id, blocked_id)
--  · community_posts              : 커뮤니티 글 (소프트 삭제: deleted_at)
--
-- ※ ALTER TABLE 은 이 파일에서 한 번만 실행한다.
--    functions/_lib/schema.ts 의 ensurePlatformSchema() 가 같은 보강을 지연 실행으로 대신한다.

ALTER TABLE reports ADD COLUMN evidence_url TEXT;

ALTER TABLE rooms ADD COLUMN cancelled_at INTEGER;
ALTER TABLE rooms ADD COLUMN cancel_kind TEXT;
ALTER TABLE rooms ADD COLUMN cancel_reason TEXT;
ALTER TABLE rooms ADD COLUMN cancelled_by TEXT;

ALTER TABLE applications ADD COLUMN cancelled_at INTEGER;

CREATE TABLE IF NOT EXISTS verification_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'biz',          -- biz(사업자등록증) · license(자격증)
  doc_data_url TEXT NOT NULL,                 -- 서류 사진 (data URL · https URL)
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '대기' CHECK (status IN ('대기', '승인', '반려')),
  admin_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_verification_requests_status ON verification_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_verification_requests_user ON verification_requests(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks(blocked_id);

CREATE TABLE IF NOT EXISTS community_posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cat TEXT NOT NULL DEFAULT 'review',         -- review · tip · market · promo
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]',
  likes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_community_posts_created ON community_posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_community_posts_author ON community_posts(author_id, created_at DESC);
