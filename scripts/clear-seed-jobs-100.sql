-- 라임(LAIM) 구인 공고·구직글 시드(seed-job-% · seed-seeker-%)만 걷어내기 (2026-12-31)
--
-- 지우는 것 : 구인 100건(seed-job-%) · 구직 100건(seed-seeker-%)과 그 글에 딸린
--             지원(applications) · 채팅방(rooms, 메시지·읽음 포함) · 찜(favorites·seeker_favorites) · 현장사진(job_photos) · 신고(reports)
--             + 시드 구직글로 열린 '구직 제안' 방(rooms.kind='proposal')과 그 숨김 공고(jobs.kind='proposal')
-- 안 지우는 것: 회원 100명(seed-%) · 커뮤니티 글 · 실제 사용자가 쓴 공고·구직글 · 기존 job_·seek_ id 글
-- 실행: npx wrangler d1 execute laim-db --remote --file=scripts/clear-seed-jobs-100.sql
-- 멱등: 여러 번 실행해도 안전. seed-% 글이 이미 없으면 아무것도 지워지지 않는다.
PRAGMA defer_foreign_keys = TRUE;

-- 1) 시드 공고에 딸린 것들 (jobs 삭제 시 applications·rooms·job_photos·favorites 는 외래키 CASCADE 로도 지워지지만 먼저 명시적으로 지운다)
DELETE FROM favorites    WHERE job_id LIKE 'seed-job-%';
DELETE FROM job_photos   WHERE job_id LIKE 'seed-job-%';
DELETE FROM applications WHERE job_id LIKE 'seed-job-%';
DELETE FROM reports      WHERE target_id LIKE 'seed-job-%' OR target_id LIKE 'seed-seeker-%';

-- 2) 시드 구직글로 열린 제안 채팅방 + 제안용 숨김 공고 (jobs → applications → rooms → messages CASCADE)
DELETE FROM jobs WHERE kind = 'proposal' AND id IN (SELECT job_id FROM rooms WHERE seeker_post_id LIKE 'seed-seeker-%');
DELETE FROM seeker_favorites WHERE seeker_id LIKE 'seed-seeker-%';
DELETE FROM seeker_posts     WHERE id LIKE 'seed-seeker-%';

-- 3) 시드 공고·구직글
DELETE FROM jobs WHERE id LIKE 'seed-job-%';

-- 확인 (모두 0 이어야 함):
--   SELECT COUNT(*) FROM jobs         WHERE id LIKE 'seed-job-%';
--   SELECT COUNT(*) FROM seeker_posts WHERE id LIKE 'seed-seeker-%';
--   SELECT COUNT(*) FROM favorites    WHERE job_id LIKE 'seed-job-%';
-- 그대로 남아 있어야 함:
--   SELECT COUNT(*) FROM users WHERE id LIKE 'seed-%';  → 100
