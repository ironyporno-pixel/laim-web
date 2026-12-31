/**
 * 자동 로드뷰 투어 원격 공유 — D1 보관 · 조회 (2026-12-30)
 *
 *  · 투어 하나(지점 여러 개 · 지점마다 360°×180° 파노라마 JPEG · 이웃 지점 화살표)를
 *    추측 불가능한 128비트 토큰 링크(https://laim.co.kr/s/<token>)로 연다.
 *  · 작은 manifest(지점 이름·링크·사진 크기)는 tour_shares 행에 JSON 으로,
 *    사진 JPEG 은 768KB 조각(base64 · 1,048,576글자)으로 tour_share_photos 에 나눠 보관한다.
 *      - 조각 하나가 D1 행 한도(2MB) 아래로 안전하고, 읽을 때도 조각씩만 메모리에 올린다.
 *      - 기존 scan_shares · scan_share_chunks(USDZ 링크)와 같은 패턴.
 *  · 토큰을 가진 사람만 보기(로그인 불필요), 만들기·목록·삭제는 로그인한 본인만.
 *  · 위치·전화번호 같은 개인정보는 넣지 않는다 — 사용자가 붙인 투어 이름과 지점 이름만.
 */

import type { D1Database } from './types';
import { base64ToBytes, bytesToBase64 } from './splatStore';

/** 조각 하나의 원본 바이트 — 768KB × 4/3 = 1,048,576글자 (D1 행 2MB 한도 아래) */
export const TOUR_SHARE_CHUNK_BYTES = 786_432;
/** 투어 전체 사진 상한 — 스캔 공유와 같은 60MB */
export const TOUR_SHARE_MAX_BYTES = 60 * 1024 * 1024;
/** 사진 한 장 상한 — 파노라마 JPEG 한 장 */
export const TOUR_SHARE_MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const TOUR_SHARE_MAX_SPOTS = 60;
export const TOUR_SHARE_LABEL_MAX = 60;
export const TOUR_SHARE_SPOT_NAME_MAX = 24;
export const TOUR_SHARE_ORIGIN = 'https://laim.co.kr';
/** 32자리 hex(128비트) 난수 토큰 */
export const TOUR_SHARE_TOKEN_RE = /^[0-9a-f]{32}$/;

const DDL = [
  `CREATE TABLE IF NOT EXISTS tour_shares (
    token TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    manifest TEXT NOT NULL,
    spot_count INTEGER NOT NULL DEFAULT 0,
    total_photo_bytes INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'open',
    views INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_tour_shares_owner ON tour_shares(owner_user_id, created_at DESC)',
  `CREATE TABLE IF NOT EXISTS tour_share_photos (
    token TEXT NOT NULL,
    idx INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    data TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    PRIMARY KEY (token, idx, seq)
  )`,
];

export interface TourShareRow {
  token: string;
  owner_user_id: string;
  label: string;
  manifest: string;
  spot_count: number;
  total_photo_bytes: number;
  state: string;
  views: number;
  created_at: number;
  updated_at: number;
}

export type TourShareManifestSpot = {
  name: string;
  bytes: number;
  /** 층 표시(1층·2층·계단실 …) — 있으면 층 칩을 보여 준다 (빌드 35) */
  floor?: string;
  /** 지점 위치(m, AR 월드) — 있으면 「지도 · 자동 연결」을 보여 준다 (빌드 35) */
  x?: number;
  z?: number;
  links: { to: number; yaw: number; label: string; kind?: 'stairs_up' | 'stairs_down' }[];
};

export type TourShareManifest = {
  v: 1;
  title: string;
  spots: TourShareManifestSpot[];
};

let ensured = false;

/** tour_shares · tour_share_photos 보강 (격리 프로세스당 한 번) */
export async function ensureTourShareSchema(db: D1Database): Promise<void> {
  if (ensured) return;
  try {
    for (const sql of DDL) {
      try {
        await db.prepare(sql).run();
      } catch {
        /* 하나가 실패해도 나머지는 진행 */
      }
    }
    ensured = true;
  } catch {
    /* 다음 요청에서 다시 시도 */
  }
}

export function newTourShareToken(): string {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += b.toString(16).padStart(2, '0');
  return out;
}

export function isTourShareToken(v: unknown): v is string {
  return typeof v === 'string' && TOUR_SHARE_TOKEN_RE.test(v);
}

/** 공유 링크 — https://laim.co.kr/s/<token> */
export function tourShareUrl(token: string): string {
  return `${TOUR_SHARE_ORIGIN}/s/${token}`;
}

export function normalizeTourShareLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > TOUR_SHARE_LABEL_MAX ? clean.slice(0, TOUR_SHARE_LABEL_MAX).trim() : clean;
}

function cleanName(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max).trim() : clean;
}

/** 사진 하나가 차지하는 조각 수 */
export function tourPhotoChunkCount(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.ceil(bytes / TOUR_SHARE_CHUNK_BYTES);
}

export type ManifestCheck =
  | { ok: true; manifest: TourShareManifest; spotCount: number; totalBytes: number }
  | { ok: false; message: string };

/** 앱이 보낸 manifest 검증·정규화 — 형식이 틀리면 이유를 남긴다 */
export function validateTourShareManifest(raw: unknown): ManifestCheck {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: '투어 정보가 올바르지 않아요.' };
  const o = raw as Record<string, unknown>;
  if (o.v !== 1) return { ok: false, message: '투어 정보 버전이 올바르지 않아요.' };
  if (!Array.isArray(o.spots) || o.spots.length === 0) return { ok: false, message: '지점이 없어요.' };
  if (o.spots.length > TOUR_SHARE_MAX_SPOTS) return { ok: false, message: `지점은 ${TOUR_SHARE_MAX_SPOTS}곳까지 담을 수 있어요.` };

  const rawSpots = o.spots as unknown[];
  const names: string[] = [];
  const bytesList: number[] = [];
  let totalBytes = 0;
  for (let i = 0; i < rawSpots.length; i += 1) {
    const s = rawSpots[i];
    if (!s || typeof s !== 'object') return { ok: false, message: '지점 정보가 올바르지 않아요.' };
    const so = s as Record<string, unknown>;
    const bytes = Number(so.bytes);
    if (!Number.isInteger(bytes) || bytes < 1 || bytes > TOUR_SHARE_MAX_PHOTO_BYTES) {
      return { ok: false, message: '사진 크기가 올바르지 않아요.' };
    }
    totalBytes += bytes;
    names.push(cleanName(so.name, TOUR_SHARE_SPOT_NAME_MAX) || `지점 ${i + 1}`);
    bytesList.push(bytes);
  }
  if (totalBytes > TOUR_SHARE_MAX_BYTES) return { ok: false, message: '투어 전체 사진이 너무 커요(최대 60MB).' };

  const spots: TourShareManifestSpot[] = [];
  for (let i = 0; i < rawSpots.length; i += 1) {
    const so = rawSpots[i] as Record<string, unknown>;
    const links: TourShareManifestSpot['links'] = [];
    const seen = new Set<number>();
    const rawLinks = Array.isArray(so.links) ? (so.links as unknown[]) : [];
    for (const rl of rawLinks.slice(0, 12)) {
      if (!rl || typeof rl !== 'object') continue;
      const lo = rl as Record<string, unknown>;
      const to = Number(lo.to);
      if (!Number.isInteger(to) || to < 0 || to >= rawSpots.length || to === i || seen.has(to)) continue;
      const yawRaw = Number(lo.yaw);
      const yaw = Number.isFinite(yawRaw) ? ((Math.round(yawRaw) % 360) + 360) % 360 : 0;
      const label = cleanName(lo.label, TOUR_SHARE_SPOT_NAME_MAX) || names[to];
      seen.add(to);
      const link: TourShareManifestSpot['links'][number] = { to, yaw, label };
      if (lo.kind === 'stairs_up' || lo.kind === 'stairs_down') link.kind = lo.kind;
      links.push(link);
    }
    const spot: TourShareManifestSpot = { name: names[i], bytes: bytesList[i], links };
    const floor = cleanName(so.floor, 8);
    if (floor) spot.floor = floor;
    const x = Number(so.x);
    const z = Number(so.z);
    if (Number.isFinite(x) && Number.isFinite(z) && Math.abs(x) < 1000 && Math.abs(z) < 1000) {
      spot.x = Math.round(x * 100) / 100;
      spot.z = Math.round(z * 100) / 100;
    }
    spots.push(spot);
  }

  const manifest: TourShareManifest = {
    v: 1,
    title: cleanName(o.title, TOUR_SHARE_LABEL_MAX) || '라임 자동 로드뷰',
    spots,
  };
  return { ok: true, manifest, spotCount: spots.length, totalBytes };
}

export async function getTourShare(db: D1Database, token: string): Promise<TourShareRow | null> {
  try {
    const row = await db.prepare('SELECT * FROM tour_shares WHERE token = ?').bind(token).first<TourShareRow>();
    return row ?? null;
  } catch {
    return null;
  }
}

export async function createTourShare(
  db: D1Database,
  opts: { ownerUserId: string; label: string; manifest: TourShareManifest; spotCount: number; totalBytes: number; now: number },
): Promise<TourShareRow> {
  const token = newTourShareToken();
  const row: TourShareRow = {
    token,
    owner_user_id: opts.ownerUserId,
    label: normalizeTourShareLabel(opts.label) || opts.manifest.title,
    manifest: JSON.stringify(opts.manifest),
    spot_count: opts.spotCount,
    total_photo_bytes: opts.totalBytes,
    state: 'open',
    views: 0,
    created_at: opts.now,
    updated_at: opts.now,
  };
  await db
    .prepare(
      `INSERT INTO tour_shares (token, owner_user_id, label, manifest, spot_count, total_photo_bytes, state, views, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.token,
      row.owner_user_id,
      row.label,
      row.manifest,
      row.spot_count,
      row.total_photo_bytes,
      row.state,
      row.views,
      row.created_at,
      row.updated_at,
    )
    .run();
  return row;
}

/** 사진 조각 하나 저장(같은 idx·seq 덮어쓰기 · 재시도해도 겹치지 않음) */
export async function putTourSharePhotoChunk(
  db: D1Database,
  token: string,
  idx: number,
  seq: number,
  bytes: Uint8Array,
  now: number,
): Promise<void> {
  const b64 = bytesToBase64(bytes);
  await db
    .prepare(
      `INSERT INTO tour_share_photos (token, idx, seq, data, bytes)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(token, idx, seq) DO UPDATE SET data = excluded.data, bytes = excluded.bytes`,
    )
    .bind(token, idx, seq, b64, bytes.byteLength)
    .run();
  await db.prepare('UPDATE tour_shares SET updated_at = ? WHERE token = ? AND state = ?').bind(now, token, 'open').run();
}

/** 사진 하나의 조각들을 순서대로 읽어 합친다 — 빠진 조각이 있으면 null */
export async function readTourSharePhoto(db: D1Database, token: string, idx: number): Promise<Uint8Array | null> {
  let res: { results?: { seq: number; data: string }[] } | null = null;
  try {
    res = await db
      .prepare('SELECT seq, data FROM tour_share_photos WHERE token = ? AND idx = ? ORDER BY seq')
      .bind(token, idx)
      .all<{ seq: number; data: string }>();
  } catch {
    return null;
  }
  const rows = res?.results ?? [];
  if (rows.length === 0) return null;
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].seq !== i) return null; // 중간 조각이 빠짐
    let dec: Uint8Array;
    try {
      dec = base64ToBytes(rows[i].data);
    } catch {
      return null;
    }
    parts.push(dec);
    total += dec.length;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export type TourShareProgressRow = { idx: number; chunks: number; bytes: number };

export async function listTourSharePhotoProgress(db: D1Database, token: string): Promise<TourShareProgressRow[]> {
  const res = await db
    .prepare('SELECT idx, COUNT(*) AS chunks, COALESCE(SUM(bytes), 0) AS bytes FROM tour_share_photos WHERE token = ? GROUP BY idx')
    .bind(token)
    .all<TourShareProgressRow>();
  return res?.results ?? [];
}

export async function markTourShareReady(db: D1Database, token: string, now: number): Promise<void> {
  await db.prepare("UPDATE tour_shares SET state = 'ready', updated_at = ? WHERE token = ? AND state = 'open'").bind(now, token).run();
}

export async function deleteTourShare(db: D1Database, token: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM tour_share_photos WHERE token = ?').bind(token),
    db.prepare('DELETE FROM tour_shares WHERE token = ?').bind(token),
  ]);
}

export async function bumpTourShareViews(db: D1Database, token: string): Promise<void> {
  try {
    await db.prepare('UPDATE tour_shares SET views = views + 1 WHERE token = ?').bind(token).run();
  } catch {
    /* 조회수는 실패해도 페이지에 영향 없음 */
  }
}

export function toTourShareMeta(row: TourShareRow) {
  return {
    token: row.token,
    url: tourShareUrl(row.token),
    label: row.label,
    spots: row.spot_count,
    bytes: row.total_photo_bytes,
    state: row.state,
    views: row.views,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
