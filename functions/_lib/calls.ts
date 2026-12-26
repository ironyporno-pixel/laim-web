/**
 * 앱 내 1:1 음성 통화 — 통화 세션(D1 `calls`) · 상태 전이 도우미 · 채팅 카드 문구
 *
 * 상태: ringing(벨) → active(통화 중) → ended(종료)
 *       ringing → rejected(받는 사람 거절) | canceled(발신자 취소) | missed(벨 시간 초과 · 부재중)
 *
 *  · 오디오 중계는 이 파일이 아니라 `laim-ws` Worker 의 RoomHub DO(`call:<callId>`)가 맡는다.
 *  · 통화 오디오 채널 입장 검증은 `functions/api/call-ws.ts` 가 이 테이블의 status='active' 와 참여자 여부로 한다.
 *  · 통화 기록은 기존 messages 테이블의 kind='system'(sender_id NULL) 카드로 남긴다 — 스키마 변경 없음.
 *      "📞 통화 거절" · "📞 부재중 통화" · "📞 통화 2분 30초"
 *    (문구 형식은 앱 src/domain/call.ts 의 formatCallDuration 과 같아야 한다)
 */

import type { D1Database, D1PreparedStatement } from './types';

/** 벨이 울리는 최대 시간 (앱 CALL_RING_TIMEOUT_MS 와 동일) */
export const CALL_RING_TIMEOUT_MS = 45_000;
/** 안전장치 — 종료 신호를 못 받은 통화가 이보다 오래 active 로 남으면 서버가 정리한다 */
export const CALL_MAX_ACTIVE_MS = 3 * 60 * 60 * 1000;

export const CALL_SYSTEM_REJECTED = '📞 통화 거절';
export const CALL_SYSTEM_MISSED = '📞 부재중 통화';

export const CALL_ID_PATTERN = /^call_[A-Za-z0-9_-]{8,64}$/;

export type CallStatus = 'ringing' | 'active' | 'rejected' | 'canceled' | 'ended' | 'missed';

export interface CallRow {
  id: string;
  room_id: string;
  caller_id: string;
  callee_id: string;
  status: CallStatus;
  created_at: number;
  accepted_at: number | null;
  ended_at: number | null;
  duration_ms: number | null;
  ended_by: string | null;
}

export interface CallDto {
  id: string;
  roomId: string;
  callerId: string;
  calleeId: string;
  callerName: string;
  calleeName: string;
  /** 요청한 사람(viewer) 관점 */
  direction: 'incoming' | 'outgoing';
  status: CallStatus;
  createdAt: number;
  acceptedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
}

let ensured = false;

/** calls 테이블을 첫 요청에서 지연 보강한다 (migrations/0016_calls.sql 과 같은 내용) */
export async function ensureCallsTable(db: D1Database): Promise<void> {
  if (ensured) return;
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS calls (
          id TEXT PRIMARY KEY,
          room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
          caller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          callee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'ringing'
            CHECK (status IN ('ringing', 'active', 'rejected', 'canceled', 'ended', 'missed')),
          created_at INTEGER NOT NULL,
          accepted_at INTEGER,
          ended_at INTEGER,
          duration_ms INTEGER,
          ended_by TEXT
        )`,
      )
      .run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_calls_room ON calls(room_id, created_at DESC)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_calls_status ON calls(status, created_at)').run();
    ensured = true;
  } catch {
    // 다음 요청에서 다시 시도
  }
}

/** "2분 30초" · "45초" · "1시간 2분" — 앱 formatCallDuration 과 같은 규칙 */
export function formatCallDurationKo(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  let totalSec = Math.floor(safe / 1000);
  if (safe > 0 && totalSec === 0) totalSec = 1;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return m > 0 ? `${h}시간 ${m}분` : `${h}시간`;
  if (m > 0) return s > 0 ? `${m}분 ${s}초` : `${m}분`;
  return `${s}초`;
}

export function callSystemEndedText(durationMs: number): string {
  return `📞 통화 ${formatCallDurationKo(durationMs)}`;
}

export async function getCall(db: D1Database, callId: string): Promise<CallRow | null> {
  return db.prepare('SELECT * FROM calls WHERE id = ?').bind(callId).first<CallRow>();
}

/** 채팅방에서 지금 살아 있는(ringing · active) 통화 하나 */
export async function findLiveCall(db: D1Database, roomId: string): Promise<CallRow | null> {
  return db
    .prepare(`SELECT * FROM calls WHERE room_id = ? AND status IN ('ringing', 'active') ORDER BY created_at DESC LIMIT 1`)
    .bind(roomId)
    .first<CallRow>();
}

/** 시스템 카드 메시지 INSERT 문 — 반환한 msgId 는 실시간 푸시에 쓴다 */
export function systemMessageStmt(
  db: D1Database,
  roomId: string,
  text: string,
  now: number,
): { msgId: string; stmt: D1PreparedStatement } {
  const msgId = `msg_${crypto.randomUUID()}`;
  const stmt = db
    .prepare(
      `INSERT INTO messages (id, room_id, sender_id, kind, text, created_at)
       VALUES (?, ?, NULL, 'system', ?, ?)`,
    )
    .bind(msgId, roomId, text, now);
  return { msgId, stmt };
}

/**
 * 오래된 통화 정리 — 종료 신호를 못 받은 통화를 서버가 마무리한다.
 *  · ringing 이 벨 시간(45초)을 넘겼으면 missed + "📞 부재중 통화" 카드
 *  · active 가 3시간을 넘겼으면 ended + 종료 카드 (경과 시간은 받은 시각 ~ created+3시간)
 * 실시간 푸시는 하지 않는다 (다음 조회·신호 때 앱이 상태를 다시 읽는다).
 */
export async function expireStaleCalls(db: D1Database, roomId: string, now: number): Promise<number> {
  let expired = 0;
  try {
    const stale = await db
      .prepare(`SELECT * FROM calls WHERE room_id = ? AND status IN ('ringing', 'active')`)
      .bind(roomId)
      .all<CallRow>();
    for (const call of stale.results ?? []) {
      if (call.status === 'ringing' && now - call.created_at > CALL_RING_TIMEOUT_MS) {
        const endedAt = call.created_at + CALL_RING_TIMEOUT_MS;
        const { stmt } = systemMessageStmt(db, roomId, CALL_SYSTEM_MISSED, now);
        await db.batch([
          db
            .prepare(`UPDATE calls SET status = 'missed', ended_at = ?, duration_ms = 0 WHERE id = ? AND status = 'ringing'`)
            .bind(endedAt, call.id),
          stmt,
          db.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').bind(now, roomId),
        ]);
        expired += 1;
      } else if (call.status === 'active' && call.accepted_at && now - call.accepted_at > CALL_MAX_ACTIVE_MS) {
        const durationMs = Math.max(0, now - call.accepted_at);
        const { stmt } = systemMessageStmt(db, roomId, callSystemEndedText(durationMs), now);
        await db.batch([
          db
            .prepare(`UPDATE calls SET status = 'ended', ended_at = ?, duration_ms = ? WHERE id = ? AND status = 'active'`)
            .bind(now, durationMs, call.id),
          stmt,
          db.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').bind(now, roomId),
        ]);
        expired += 1;
      }
    }
  } catch (err) {
    console.warn('[calls] expireStaleCalls failed:', err instanceof Error ? err.message : err);
  }
  return expired;
}

/** 통화 행 → 응답 DTO (상대 이름 · 내 관점 direction 포함) */
export async function toCallDto(db: D1Database, call: CallRow, viewerId: string): Promise<CallDto> {
  let callerName = '발신자';
  let calleeName = '상대';
  try {
    const { results } = await db
      .prepare('SELECT id, name FROM users WHERE id IN (?, ?)')
      .bind(call.caller_id, call.callee_id)
      .all<{ id: string; name: string }>();
    for (const row of results ?? []) {
      if (row.id === call.caller_id) callerName = row.name;
      if (row.id === call.callee_id) calleeName = row.name;
    }
  } catch {
    // 이름 조회 실패는 기본값으로
  }
  return {
    id: call.id,
    roomId: call.room_id,
    callerId: call.caller_id,
    calleeId: call.callee_id,
    callerName,
    calleeName,
    direction: call.caller_id === viewerId ? 'outgoing' : 'incoming',
    status: call.status,
    createdAt: call.created_at,
    acceptedAt: call.accepted_at ?? null,
    endedAt: call.ended_at ?? null,
    durationMs: call.duration_ms ?? null,
  };
}

