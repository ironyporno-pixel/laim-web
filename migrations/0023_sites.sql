-- 라임(LAIM) 현장 노트 1단계 — 현장 · 현장 사람 · 현장에 붙인 3D 스캔 (2026-12-29)
--
--  · sites        : 현장 하나 (이름 · 주소 · 평수 · 상태(active 진행 중 | quote 견적 | closed 마감) · 기간)
--  · site_members : 현장마다 사람마다 역할 (owner 관리자 | worker 작업자 | client 발주자) — 만든 사람이 자동 owner
--  · site_splats  : 현장에 붙인 3D 스캔 링크 (job_id 하나가 한 현장에만 붙는다 · 방 이름 room_label)
--
-- ※ functions/_lib/sites.ts 의 ensureSitesSchema() 가 첫 요청에 같은 DDL 을 지연 실행한다 — 이 파일을 미리 돌리지 않아도 동작한다(멱등).
-- ※ 기존 splat_jobs · splat_results · splat_uploads 는 건드리지 않는다 (새 테이블만 추가).

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  area_pyeong REAL,
  status TEXT NOT NULL DEFAULT 'active',
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sites_owner ON sites(owner_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS site_members (
  site_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'worker',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_site_members_user ON site_members(user_id, site_id);

CREATE TABLE IF NOT EXISTS site_splats (
  job_id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  room_label TEXT NOT NULL DEFAULT '',
  added_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_site_splats_site ON site_splats(site_id, created_at DESC);
