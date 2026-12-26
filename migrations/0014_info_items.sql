-- 라임(LAIM) D1 스키마 v14 — 현장 정보 헤드라인 (info_items)
--
--  · 현장 사람들에게 유용한 소식(자격증 · 안전교육/직업학교(교육) · 직업훈련 · 채용 · 정책)을
--    매일 자동 수집해 laim.co.kr 첫 화면 '현장 정보' 헤드라인으로 보여 준다.
--  · category 는 자격증 · 교육 · 훈련 · 채용 · 정책 중 하나.
--      안전교육 · 직업학교 · 훈련기관 은 '교육'/'훈련' 으로 정리한다(API 가 별칭을 자동 변환).
--  · url 은 UNIQUE — 같은 원문 링크는 한 번만 저장한다 (중복 수집 방지).
--  · pinned = 1 이면 목록 맨 위에 고정, hidden = 1 이면 공개 API(/api/info)에서 숨긴다.
--  · created_at 은 밀리초(epoch ms) 정수 — 다른 테이블과 같은 방식.
--  · published_at 은 원문 게시일 (YYYY-MM-DD 또는 ISO 8601 문자열, 모르면 빈 문자열).
--
-- ※ functions/_lib/schema.ts 의 ensurePlatformSchema() 가 같은 테이블을 지연 생성으로 대신한다.
--    (마이그레이션을 손으로 먼저 돌리지 않아도 첫 API 요청에서 테이블이 만들어진다.)

CREATE TABLE IF NOT EXISTS info_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '교육' CHECK (category IN ('자격증', '교육', '훈련', '채용', '정책')),
  source TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  published_at TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_info_items_url ON info_items(url);
CREATE INDEX IF NOT EXISTS idx_info_items_created ON info_items(created_at DESC);
