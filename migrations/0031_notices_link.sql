-- 2026-12-30 알림함 항목을 누르면 해당 화면으로 이동 — notices.link (앱 화면 경로)
--  · 예: /room/room_xxx · /job/job_xxx · /seeker-detail/sk_xxx · /post/cp_xxx · /inquiry · /verify · /safety
--  · NULL 이면 알림함에 머문다 (예전 알림·전체 공지)
--  · functions/_lib/schema.ts ensurePlatformSchema 의 ensureColumns 도 같은 컬럼을 지연 보강한다.
ALTER TABLE notices ADD COLUMN link TEXT;
