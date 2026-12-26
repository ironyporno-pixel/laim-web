-- 라임(LAIM) D1 스키마 — 걷며 3D 스캔 GPU 자동 켜기·끄기 · 결과 보관 (2026-12-26)
--
--  · splat_server          : GPU 컨테이너 그룹(laim-splat-gpu) 전원 상태 1행 (기동 시각 · 임대 만료 · 마지막 stop)
--  · splat_jobs            : 프록시를 거친 3D 복원 잡 (활성 잡 판별 · 결과 보관 여부 · 보관 잠금)
--  · splat_results         : 보관된 결과 꾸러미 메타 (R2 또는 D1 대체 보관)
--  · splat_result_chunks   : R2 가 없을 때 .splat 을 조각(base64)으로 나눠 둔 임시 보관
--
-- ※ functions/_lib/splatPower.ts 의 ensureSplatSchema() 가 첫 요청에 같은 DDL 을 지연 실행한다 —
--    이 파일을 미리 돌리지 않아도 동작한다(멱등).

CREATE TABLE IF NOT EXISTS splat_server (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  state TEXT NOT NULL DEFAULT 'stopped',
  awake_at INTEGER,
  ready_at INTEGER,
  last_activity_at INTEGER,
  lease_until INTEGER NOT NULL DEFAULT 0,
  stop_requested_at INTEGER,
  stop_reason TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS splat_jobs (
  job_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'queued',
  quality TEXT NOT NULL DEFAULT '',
  frames INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER,
  stored_at INTEGER,
  archive_started_at INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_splat_jobs_status ON splat_jobs(status, updated_at);

CREATE TABLE IF NOT EXISTS splat_results (
  job_id TEXT PRIMARY KEY,
  splat_bytes INTEGER NOT NULL DEFAULT 0,
  ply_bytes INTEGER NOT NULL DEFAULT 0,
  gaussians INTEGER,
  storage TEXT NOT NULL DEFAULT '',
  splat_chunks INTEGER NOT NULL DEFAULT 0,
  ply_chunks INTEGER NOT NULL DEFAULT 0,
  stored_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS splat_result_chunks (
  job_id TEXT NOT NULL,
  format TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (job_id, format, seq)
);
