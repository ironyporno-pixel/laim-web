-- 라임(LAIM) 현장 노트 2~4단계 — 일정 · 자재 발주 · 돈(원장) · 초대 코드 (2026-12-29)
--
--  · sites.quote_amount : 견적 금액 (정수 원 · NULL 허용) — 관리자만 API 로 내려준다 (ALTER 자동 보강)
--  · site_schedules     : 현장 일정 (공정 21종 중 선택 · work_date/end_date · 담당자 · 메모 · 상태 todo|doing|done)
--  · site_materials     : 자재 발주 (단가·수량·금액·도착일·공정·상태 ordered|received · 거래처)
--  · site_ledger        : 현장 돈 원장 (income_quote | labor_pay | material_cost | client_payment | other_expense)
--  · site_invites       : 초대 코드 (역할 worker|client · 만료 시각 · 사용 횟수 · 폐기)
--
-- ※ functions/_lib/sites.ts 의 ensureSitesSchema() 가 첫 요청에 같은 DDL 을 지연 실행한다 — 이 파일을 미리 돌리지 않아도 동작한다(멱등).
-- ※ 기존 sites · site_members · site_splats 와 3D 스캔 테이블은 그대로 둔다 (새 테이블만 추가 · quote_amount 컬럼만 보강).

ALTER TABLE sites ADD COLUMN quote_amount INTEGER;

CREATE TABLE IF NOT EXISTS site_schedules (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  title TEXT NOT NULL,
  process_code TEXT,
  work_date TEXT NOT NULL,
  end_date TEXT NOT NULL DEFAULT '',
  assignee_name TEXT NOT NULL DEFAULT '',
  memo TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_site_schedules_site ON site_schedules(site_id, work_date, created_at);
CREATE INDEX IF NOT EXISTS idx_site_schedules_date ON site_schedules(work_date);

CREATE TABLE IF NOT EXISTS site_materials (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  name TEXT NOT NULL,
  unit_price INTEGER NOT NULL DEFAULT 0,
  qty REAL NOT NULL DEFAULT 1,
  amount INTEGER NOT NULL DEFAULT 0,
  arrival_date TEXT NOT NULL DEFAULT '',
  process_code TEXT,
  status TEXT NOT NULL DEFAULT 'ordered',
  vendor TEXT NOT NULL DEFAULT '',
  memo TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_site_materials_site ON site_materials(site_id, created_at);

CREATE TABLE IF NOT EXISTS site_ledger (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  user_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0,
  work_date TEXT NOT NULL DEFAULT '',
  schedule_id TEXT,
  paid INTEGER NOT NULL DEFAULT 0,
  memo TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_site_ledger_site ON site_ledger(site_id, work_date, created_at);
CREATE INDEX IF NOT EXISTS idx_site_ledger_user ON site_ledger(user_id, work_date);

CREATE TABLE IF NOT EXISTS site_invites (
  code TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  role TEXT NOT NULL,
  created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0,
  max_uses INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_site_invites_site ON site_invites(site_id, created_at DESC);
