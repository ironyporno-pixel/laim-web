-- 2026-12-30 내 공고·글 관리 (구인 공고 수정·조기 마감·삭제 + 장터·나눔 거래완료 표시·수정·삭제)
--  · jobs.deleted_at          — 올린 사람이 공고를 삭제(소프트 삭제)한 시각. 목록·상세에서 빠진다.
--  · community_posts.closed_at — 장터·나눔 글을 거래완료로 표시한 시각 (NULL = 거래중)
--  · functions/_lib/schema.ts ensurePlatformSchema 의 ensureColumns 도 같은 컬럼을 지연 보강한다.
ALTER TABLE jobs ADD COLUMN deleted_at INTEGER;
ALTER TABLE community_posts ADD COLUMN closed_at INTEGER;
