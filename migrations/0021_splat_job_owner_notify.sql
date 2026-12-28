-- 2026-12-28 — 걷며 3D 스캔 잡 소유자 · 완성 푸시 표시
-- (같은 내용을 functions/_lib/splatPower.ts 의 ensureSplatSchema 가 지연 보강한다 — 이 파일은 수동 적용용)
ALTER TABLE splat_jobs ADD COLUMN owner_user_id TEXT;
ALTER TABLE splat_jobs ADD COLUMN notified_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_splat_jobs_owner ON splat_jobs(owner_user_id, created_at DESC);
