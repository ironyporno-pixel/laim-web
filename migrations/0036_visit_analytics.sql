-- 2026-12-31 — 자체 방문 분석 (POST /api/visit → GET /api/admin/visits · 운영 콘솔 '방문 분석' 탭)
--
--  · visit_visits : 페이지뷰 한 줄 = 한 화면 방문. 체류 시간은 페이지를 떠날 때(가시성 hidden · pagehide) 같은 행에 채운다.
--      · session_id  : 익명 세션 ID (첫 방문 브라우저 쿠키, 30분 비활동이면 새 세션)
--      · visitor_id  : 익명 방문자 ID (브라우저 localStorage, 1년 유지) — 고유 방문자 수 세는 데만 쓴다
--      · path        : 정규화한 화면 경로 (/ · /app/home · /app/job/:id · /quote …)
--      · title       : 화면 제목 (선택 · 80자)
--      · platform    : web | app | quote | tools
--      · is_entry    : 그 세션의 첫 페이지뷰면 1 (유입 경로 · UTM · 첫 진입 페이지는 이 행에서만 집계)
--      · ref_kind    : direct(직접) | search(검색) | sns | link(외부 링크) | internal(사이트 내 이동)
--      · ref_host    : 외부 referrer 호스트만 저장 (전체 주소 · 경로는 저장하지 않는다)
--      · utm_source · utm_medium · utm_campaign : 첫 진입 주소의 UTM 파라미터
--      · duration_ms : 그 화면에 머문 시간(ms) — 서버에서 30분 상한 · 최댓값만 반영
--      · ip_hash     : 남용 방지(IP 해시당 분당 120 페이지뷰) 전용 SHA-256 해시 — 원본 IP 는 저장하지 않는다
--      · 회원 ID · 이름 · 전화번호 등 개인정보와 연결하지 않는다 (Authorization 토큰도 읽지 않는다)
--  · 180일이 지난 행은 수집 요청이 가끔(1%) 정리한다.
--  · functions/_lib/visits.ts 의 ensureVisitSchema() 가 첫 요청에 같은 DDL 을 지연 실행한다 — 멱등.

CREATE TABLE IF NOT EXISTS visit_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'web',
  is_entry INTEGER NOT NULL DEFAULT 0,
  ref_kind TEXT NOT NULL DEFAULT 'direct',
  ref_host TEXT NOT NULL DEFAULT '',
  utm_source TEXT NOT NULL DEFAULT '',
  utm_medium TEXT NOT NULL DEFAULT '',
  utm_campaign TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_visit_created ON visit_visits(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_visit_session ON visit_visits(session_id);
CREATE INDEX IF NOT EXISTS idx_visit_visitor ON visit_visits(visitor_id);
CREATE INDEX IF NOT EXISTS idx_visit_path ON visit_visits(path, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_visit_ip ON visit_visits(ip_hash, created_at);
