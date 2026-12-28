/**
 * 도구별 사용 횟수 통계 — 허용 도구 목록 · 라벨 · 지연 스키마 · KST 날짜 도우미
 *
 *  · 앱(laim-app) 도구 탭 ToolKey: pay · scan · ruler · level · unit · stair · tile · calc · mapping
 *  · 웹(laim-web/tools) 도구 탭: wmcam · dict · mat · pay · stair · tile · unit · level · calc · color
 *  · 견적 스튜디오(quote) — 스캔 결과에서 넘어가는 도구
 *  · 표기가 흔들릴 수 있는 값은 별칭으로 정리한다 (calculator → calc · laser → level)
 */

import type { D1Database } from './types';

export const TOOL_LABELS: Record<string, string> = {
  pay: '일당 · 정산',
  scan: '3D 스캔',
  ruler: 'AR 줄자',
  level: '레이저 레벨',
  unit: '평 · 헤베 · 루베',
  stair: '계단 · 경사',
  tile: '타일 분할',
  calc: '물량 계산',
  mapping: '프로젝터 매핑',
  wmcam: '워터마크 캠',
  dict: '현장 용어 사전',
  mat: '자재 규격 사전',
  color: '컬러 스포이드',
  area: '면적 계산',
  quote: '견적 스튜디오',
};

export const TOOL_ALIASES: Record<string, string> = {
  calculator: 'calc',
  laser: 'level',
  leveler: 'level',
  watermarks: 'wmcam',
  dictionary: 'dict',
  material: 'mat',
};

export const TOOL_IDS = Object.keys(TOOL_LABELS);

/** 남용 방지 — 같은 IP 해시로 1분에 60회까지 기록한다 */
export const TOOL_USAGE_RATE_LIMIT = 60;
export const TOOL_USAGE_RATE_WINDOW_MS = 60 * 1000;
/** 통계 보관 기간 — 이보다 오래된 기록은 가끔 정리한다 (180일) */
export const TOOL_USAGE_KEEP_MS = 180 * 24 * 60 * 60 * 1000;

/** 도구 id 를 허용 목록에 맞춘다 — 허용되지 않은 값은 null */
export function normalizeToolId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s || s.length > 40) return null;
  if (Object.prototype.hasOwnProperty.call(TOOL_LABELS, s)) return s;
  if (Object.prototype.hasOwnProperty.call(TOOL_ALIASES, s)) return TOOL_ALIASES[s];
  return null;
}

export function toolLabel(toolId: string): string {
  return TOOL_LABELS[toolId] ?? toolId;
}

export const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** KST 기준 그 날 00:00 의 UTC ms */
export function kstDayStart(now: number = Date.now()): number {
  return Math.floor((now + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS;
}

/** KST 기준 'YYYY-MM-DD' */
export function kstDayKey(ms: number): string {
  const d = new Date(ms + KST_OFFSET_MS);
  const p = (n: number) => (n < 10 ? '0' : '') + n;
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

let ensured = false;

/** tool_usage 테이블 지연 생성 (migrations/0022_tool_usage.sql 과 같은 내용 — 멱등) */
export async function ensureToolUsageSchema(db: D1Database): Promise<void> {
  if (ensured || !db) return;
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS tool_usage (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT,
          tool_id TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT '',
          ip_hash TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        )`,
      )
      .run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_tool_usage_created ON tool_usage(created_at DESC)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_tool_usage_tool ON tool_usage(tool_id, created_at DESC)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_tool_usage_ip ON tool_usage(ip_hash, created_at)').run();
    ensured = true;
  } catch {
    // 다음 요청에서 다시 시도
  }
}
