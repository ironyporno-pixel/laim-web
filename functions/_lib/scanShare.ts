/**
 * 3D 스캔 USDZ 원격 공유 링크 — D1 조각 보관 · 스트리밍 · 조회 (2026-12-30 · 빌드 25)
 *
 *  · RoomPlan USDZ(수 MB~수십 MB)를 768KB(=base64 1,048,576글자) 조각으로 잘라 D1 에 보관한다.
 *      - 조각 하나가 D1 행 한도(2MB) 아래로 안전하고, 읽을 때도 한 조각씩만 메모리에 올린다.
 *      - R2 는 아직 비활성(유료 구독 안 켬) → 기존 splat 결과 보관과 같은 D1 조각 패턴을 따른다.
 *  · 토큰은 128비트 난수 32자리 hex — 추측 불가능. 토큰을 가진 사람만 보기(로그인 불필요),
 *    만들기·목록·삭제는 로그인한 본인(owner_user_id)만.
 *  · 링크 페이지·파일에는 사용자 정보·위치를 넣지 않는다 — label 은 사용자가 이름 붙인 경우만.
 */

import type { D1Database } from './types';
import { base64ToBytes, bytesToBase64 } from './splatStore';

/** 조각 하나의 원본 바이트 — 768KB × 4/3 = 1,048,576글자 (D1 행 2MB 한도 아래) */
export const SCAN_SHARE_CHUNK_BYTES = 786_432;
/** USDZ 상한 — 설계서 §8 청크 상한 60MB 와 같다 */
export const SCAN_SHARE_MAX_BYTES = 60 * 1024 * 1024;
export const SCAN_SHARE_LABEL_MAX = 60;
export const SCAN_SHARE_ORIGIN = 'https://laim.co.kr';
/** 32자리 hex(128비트) 난수 토큰 */
export const SCAN_SHARE_TOKEN_RE = /^[0-9a-f]{32}$/;
export const SCAN_SHARE_MIME = 'model/vnd.usdz+zip';

const DDL = [
  `CREATE TABLE IF NOT EXISTS scan_shares (
    token TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    total_bytes INTEGER NOT NULL DEFAULT 0,
    received_bytes INTEGER NOT NULL DEFAULT 0,
    total_chunks INTEGER NOT NULL DEFAULT 0,
    received_chunks INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'open',
    views INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_scan_shares_owner ON scan_shares(owner_user_id, created_at DESC)',
  `CREATE TABLE IF NOT EXISTS scan_share_chunks (
    token TEXT NOT NULL,
    seq INTEGER NOT NULL,
    data TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    PRIMARY KEY (token, seq)
  )`,
];

export interface ScanShareRow {
  token: string;
  owner_user_id: string;
  label: string;
  total_bytes: number;
  received_bytes: number;
  total_chunks: number;
  received_chunks: number;
  state: string;
  views: number;
  created_at: number;
  updated_at: number;
}

export type ScanSharePublicMeta = {
  token: string;
  url: string;
  label: string;
  bytes: number;
  chunks: number;
  state: string;
  views: number;
  created_at: number;
  updated_at: number;
};

let ensured = false;

/** scan_shares · scan_share_chunks 보강 (격리 프로세스당 한 번) */
export async function ensureScanShareSchema(db: D1Database): Promise<void> {
  if (ensured) return;
  try {
    for (const sql of DDL) {
      try {
        await db.prepare(sql).run();
      } catch {
        // 하나가 실패해도 나머지는 진행
      }
    }
    ensured = true;
  } catch {
    // 다음 요청에서 다시 시도
  }
}

export function newScanShareToken(): string {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += b.toString(16).padStart(2, '0');
  return out;
}

export function isScanShareToken(v: unknown): v is string {
  return typeof v === 'string' && SCAN_SHARE_TOKEN_RE.test(v);
}

/** 공유 링크 — https://laim.co.kr/s/<token> */
export function scanShareUrl(token: string): string {
  return `${SCAN_SHARE_ORIGIN}/s/${token}`;
}

/** 공개 파일 주소 — https://laim.co.kr/s/<token>/model.usdz */
export function scanShareFileUrl(token: string): string {
  return `${SCAN_SHARE_ORIGIN}/s/${token}/model.usdz`;
}

/** 조각 수 = ceil(전체 바이트 / 조각 바이트) */
export function scanShareChunkCount(totalBytes: number): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
  return Math.ceil(totalBytes / SCAN_SHARE_CHUNK_BYTES);
}

/** seq 번째 조각이 가져야 할 바이트 수 (마지막 조각은 나머지) */
export function expectedScanShareChunkBytes(totalBytes: number, seq: number): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0 || seq < 0) return 0;
  const start = seq * SCAN_SHARE_CHUNK_BYTES;
  if (start >= totalBytes) return 0;
  return Math.min(SCAN_SHARE_CHUNK_BYTES, totalBytes - start);
}

/** 사용자가 붙인 이름만 — 제어문자 제거 · 공백 정리 · 60자 제한 (빈 값이면 '') */
export function normalizeScanShareLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > SCAN_SHARE_LABEL_MAX ? clean.slice(0, SCAN_SHARE_LABEL_MAX).trim() : clean;
}

export async function getScanShare(db: D1Database, token: string): Promise<ScanShareRow | null> {
  try {
    const row = await db
      .prepare('SELECT * FROM scan_shares WHERE token = ?')
      .bind(token)
      .first<ScanShareRow>();
    return row ?? null;
  } catch {
    return null;
  }
}

export async function createScanShare(
  db: D1Database,
  opts: { ownerUserId: string; label: string; totalBytes: number; now: number },
): Promise<ScanShareRow> {
  const token = newScanShareToken();
  const totalChunks = scanShareChunkCount(opts.totalBytes);
  const row: ScanShareRow = {
    token,
    owner_user_id: opts.ownerUserId,
    label: normalizeScanShareLabel(opts.label),
    total_bytes: opts.totalBytes,
    received_bytes: 0,
    total_chunks: totalChunks,
    received_chunks: 0,
    state: 'open',
    views: 0,
    created_at: opts.now,
    updated_at: opts.now,
  };
  await db
    .prepare(
      `INSERT INTO scan_shares
         (token, owner_user_id, label, total_bytes, received_bytes, total_chunks, received_chunks, state, views, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.token,
      row.owner_user_id,
      row.label,
      row.total_bytes,
      row.received_bytes,
      row.total_chunks,
      row.received_chunks,
      row.state,
      row.views,
      row.created_at,
      row.updated_at,
    )
    .run();
  return row;
}

/** 조각 하나 저장(같은 seq 덮어쓰기 · 재시도해도 겹치지 않음) → 받은 조각 수·바이트 합계 */
export async function putScanShareChunk(
  db: D1Database,
  token: string,
  seq: number,
  bytes: Uint8Array,
  now: number,
): Promise<{ chunks: number; bytes: number }> {
  const b64 = bytesToBase64(bytes);
  await db
    .prepare(
      `INSERT INTO scan_share_chunks (token, seq, data, bytes)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(token, seq) DO UPDATE SET data = excluded.data, bytes = excluded.bytes`,
    )
    .bind(token, seq, b64, bytes.byteLength)
    .run();
  const sum = await db
    .prepare('SELECT COUNT(*) AS c, COALESCE(SUM(bytes), 0) AS b FROM scan_share_chunks WHERE token = ?')
    .bind(token)
    .first<{ c: number; b: number }>();
  const chunks = Number(sum?.c) || 0;
  const total = Number(sum?.b) || 0;
  await db
    .prepare(
      "UPDATE scan_shares SET received_chunks = ?, received_bytes = ?, updated_at = ? WHERE token = ? AND state = 'open'",
    )
    .bind(chunks, total, now, token)
    .run();
  return { chunks, bytes: total };
}

export async function markScanShareReady(db: D1Database, token: string, now: number): Promise<void> {
  await db
    .prepare("UPDATE scan_shares SET state = 'ready', updated_at = ? WHERE token = ? AND state = 'open'")
    .bind(now, token)
    .run();
}

export async function deleteScanShare(db: D1Database, token: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM scan_share_chunks WHERE token = ?').bind(token),
    db.prepare('DELETE FROM scan_shares WHERE token = ?').bind(token),
  ]);
}

export async function bumpScanShareViews(db: D1Database, token: string): Promise<void> {
  try {
    await db.prepare('UPDATE scan_shares SET views = views + 1 WHERE token = ?').bind(token).run();
  } catch {
    /* 조회수는 실패해도 페이지에 영향 없음 */
  }
}

export function toScanShareMeta(row: ScanShareRow): ScanSharePublicMeta {
  return {
    token: row.token,
    url: scanShareUrl(row.token),
    label: row.label,
    bytes: row.total_bytes,
    chunks: row.total_chunks,
    state: row.state,
    views: row.views,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * 보관된 조각들을 [start, end] 바이트 구간만 골라 스트림으로 내보낸다 (양끝 포함).
 *  · 한 번에 최대 4조각(768KB×4 ≈ 3MB)씩만 D1 에서 읽어 메모리를 아낀다.
 *  · full 요청은 start=0, end=total_bytes-1 로 부르면 그대로 전체 스트림이 된다.
 */
export function streamScanShareBytes(
  db: D1Database,
  token: string,
  start: number,
  end: number,
): ReadableStream<Uint8Array> {
  const C = SCAN_SHARE_CHUNK_BYTES;
  let cursor = start;
  let closed = false;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (closed) return;
      if (cursor > end) {
        closed = true;
        controller.close();
        return;
      }
      const firstSeq = Math.floor(cursor / C);
      const lastSeq = Math.min(Math.floor(end / C), firstSeq + 3);
      let res: { results?: { seq: number; data: string }[] } | null = null;
      try {
        res = await db
          .prepare('SELECT seq, data FROM scan_share_chunks WHERE token = ? AND seq >= ? AND seq <= ? ORDER BY seq')
          .bind(token, firstSeq, lastSeq)
          .all<{ seq: number; data: string }>();
      } catch {
        closed = true;
        controller.error(new Error('chunk_read_failed'));
        return;
      }
      const bySeq = new Map<number, string>();
      for (const row of res?.results ?? []) bySeq.set(row.seq, row.data);

      for (let seq = firstSeq; seq <= lastSeq; seq += 1) {
        const b64 = bySeq.get(seq);
        if (!b64) {
          closed = true;
          controller.error(new Error('chunk_missing'));
          return;
        }
        let decoded: Uint8Array;
        try {
          decoded = base64ToBytes(b64);
        } catch {
          closed = true;
          controller.error(new Error('chunk_decode_failed'));
          return;
        }
        const chunkStart = seq * C;
        const lo = Math.max(0, cursor - chunkStart);
        const hi = Math.min(decoded.length, end - chunkStart + 1);
        if (hi > lo) controller.enqueue(decoded.subarray(lo, hi));
        cursor = chunkStart + Math.max(lo, hi);
        if (cursor > end) break;
      }
      if (cursor > end) {
        closed = true;
        controller.close();
      }
    },
    cancel() {
      closed = true;
    },
  });
}
