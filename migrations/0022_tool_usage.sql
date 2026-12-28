-- 2026-12-28 — 도구별 사용 횟수 통계 (POST /api/usage/tool → GET /api/admin/usage)
--
--  · tool_usage : 도구를 열 때마다 한 줄 쌓인다 (앱·웹이 POST /api/usage/tool 을 부르면 기록)
--      · user_id  : Authorization 토큰이 있으면 회원 id, 익명이면 NULL
--      · tool_id  : 허용 목록의 도구 id (functions/_lib/toolUsage.ts)
--      · source   : app · web 등 호출한 곳 (선택)
--      · ip_hash  : 남용 방지(IP당 분당 60회)용 해시 — 원래 IP 는 저장하지 않는다
--  · functions/_lib/toolUsage.ts 의 ensureToolUsageSchema() 가 첫 요청에 같은 DDL 을 지연 실행한다 — 멱등.

CREATE TABLE IF NOT EXISTS tool_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  tool_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tool_usage_created ON tool_usage(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tool_usage_tool ON tool_usage(tool_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tool_usage_ip ON tool_usage(ip_hash, created_at);
