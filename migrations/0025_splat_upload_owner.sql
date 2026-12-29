-- 2026-12-29 — 걷며 3D 스캔 업로드 세션 주인(owner_user_id) · 서버 자동 commit
-- (같은 내용을 functions/_lib/splatPower.ts 의 ensureSplatSchema → ensureSplatUploadColumns 가 지연 보강한다 — 이 파일은 수동 적용용 · 한 번만 실행)
--  · splat_uploads.owner_user_id : 업로드를 시작한 로그인 회원 id. reapSplatServer 가 GPU ready 직후 앱 대신 commit 할 때
--    그 잡의 splat_jobs.owner_user_id 로 물려주어 완성 푸시·알림이 회원에게 가게 한다 (익명이면 NULL).
ALTER TABLE splat_uploads ADD COLUMN owner_user_id TEXT;
