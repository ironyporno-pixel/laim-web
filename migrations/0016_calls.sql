-- 앱 내 1:1 음성 통화 세션 (2026-12-26 · 빌드 22)
--
--  상태: ringing(벨) → active(통화 중) → ended(종료)
--        ringing → rejected(받는 사람 거절) | canceled(발신자 취소) | missed(벨 시간 초과 · 부재중)
--
--  · 오디오 중계는 laim-ws Worker 의 RoomHub Durable Object(`call:<callId>`) 가 맡는다 (이 테이블은 상태만).
--  · 통화 기록 카드는 기존 messages 테이블의 kind='system'(sender_id NULL) 로 남긴다 — messages 스키마 변경 없음.
--  · functions/_lib/calls.ts 의 ensureCallsTable() 이 첫 요청에서 같은 테이블을 지연 생성하므로
--    이 마이그레이션을 먼저 돌리지 않아도 동작한다 (비파괴 · 새 테이블만 추가).

CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  caller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  callee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'ringing'
    CHECK (status IN ('ringing', 'active', 'rejected', 'canceled', 'ended', 'missed')),
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,                     -- 받은 시각 (ms) — 통화 시간의 시작
  ended_at INTEGER,
  duration_ms INTEGER,                     -- ended 일 때 확정된 통화 시간 (accepted_at ~ ended_at)
  ended_by TEXT                            -- 종료·거절·취소를 누른 user id
);

CREATE INDEX IF NOT EXISTS idx_calls_room ON calls(room_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_calls_status ON calls(status, created_at);
