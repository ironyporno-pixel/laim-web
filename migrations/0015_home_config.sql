-- 라임(LAIM) D1 스키마 v15 — 홈 화면 구성 (관리자 콘솔 '홈 화면 구성' 탭)
--
--  · 새 테이블을 만들지 않고 기존 app_settings(key, value, updated_at) 를 재사용한다.
--  · app_settings.key = 'home_config' 에 JSON 으로 저장:
--      { "sections": [ { "key": "info"|"tools"|"jobs"|"community", "visible": true|false, "count": 1~10 } ] }
--      · 배열 순서 = laim.co.kr 첫 화면 섹션 순서
--      · info = 오늘의 현장 정보 · tools = 도구 추천 · jobs = 구인구직 한눈에 · community = 커뮤니티 최신
--  · 행이 없거나 값이 깨지면 API(GET /api/home-config)가 기본값을 돌려준다:
--      info 3 · tools 3 · jobs 3 · community 2 (모두 보임)
--  · GET /api/home-config (공개) · GET/PUT /api/admin/home-config (관리자)
--
-- ※ functions/_lib/schema.ts 의 ensurePlatformSchema() 가 app_settings 테이블을 지연 생성으로 보강한다.
--    (home_config 행은 없어도 기본값으로 동작하므로 이 INSERT 는 있어도 그만이다.)

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (
  'home_config',
  '{"sections":[{"key":"info","visible":true,"count":3},{"key":"tools","visible":true,"count":3},{"key":"jobs","visible":true,"count":3},{"key":"community","visible":true,"count":2}]}',
  0
);
