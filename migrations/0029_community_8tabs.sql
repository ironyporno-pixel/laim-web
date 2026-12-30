-- 2026-12-30 커뮤니티 8대 메뉴 — 익명 글 컬럼
--  · community_posts.cat 은 CHECK 없는 TEXT 라 새 분류(pay · warn · sos)에 DDL 이 필요 없다.
--  · 익명 글(현장톡 · 단가·일당 · 주의·미수금)만 anon = 1. 나머지는 0.
--  · functions/_lib/schema.ts ensurePlatformSchema 의 ensureColumns 도 같은 컬럼을 지연 보강한다.
ALTER TABLE community_posts ADD COLUMN anon INTEGER NOT NULL DEFAULT 0;
