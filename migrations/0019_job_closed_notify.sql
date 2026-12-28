-- 채용 완료 알림 (2026-12-28)
--
--  공고가 마감(작업 확정)되거나 완료되면 그 공고에 지원했던 다른 지원자에게
--  '채용이 완료됐어요' 알림을 보낸다 (functions/_lib/jobClose.ts).
--  한 공고에 대해서는 한 번만 보내도록 보낸 시각을 jobs.closed_notified_at 에 남긴다.
--
--  · functions/_lib/schema.ts 의 ensurePlatformSchema() 가 첫 요청에서 같은 컬럼을 지연 보강하므로
--    이 마이그레이션을 먼저 돌리지 않아도 동작한다 (비파괴 · 컬럼 추가만 · 한 번만 실행).

ALTER TABLE jobs ADD COLUMN closed_notified_at INTEGER;
