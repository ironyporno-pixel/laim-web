/**
 * 걷기 스캔 3D — 나눠 올리기(chunked upload) 스테이징 저장소 (D1)
 *
 *  문제(2026-12-28 · IMG_5160): 49장/~20MB 를 한 번의 multipart/form-data POST 로 폰 → Cloudflare → GPU 에
 *  통째로 보내다 iOS 에서 연결이 끊겼다(사진을 올리는 중에 연결이 끊겼어요).
 *  해결: 앱이 1~4장(약 4MB)씩 작은 요청으로 여러 번 나눠 올려 D1 에 임시 보관하고,
 *        마지막 commit 한 번으로 서버가 frame_0001.jpg… 순서의 multipart 를 조립해 GPU POST /jobs 로 보낸다.
 *
 *  저장 방식 — R2 바인딩이 아직 운영에 없으므로(wrangler.toml 주석) D1 에 조각으로 보관한다.
 *   · splat_uploads        : 업로드 한 건 메타(품질 · 장수 · 합계 바이트 · 만료 · commit 상태)
 *   · splat_upload_frames  : 프레임 한 장 메타(순번 · 파일 이름 · MIME · 바이트 · 조각 수)
 *   · splat_upload_parts   : base64 조각 — 행 하나가 SPLAT_UPLOAD_PART_CHARS(450,000글자 ≈ 450KB)
 *                            (D1 행 한도 2,000,000바이트 아래로 안전하게 · 한 장이 2MB여도 6행)
 *
 *  안전 상한 — Worker 메모리(128MB) 안에서 commit 이 blob 들을 조립해야 하므로
 *   · 한 업로드 합계 36MB · 최대 100장
 *   · 한 chunk 요청 합계 10MB · 8장
 *   · 임시 보관 TTL 30분 · 미완료 업로드는 최근 SPLAT_UPLOAD_KEEP_OPEN(2)건만 남긴다 (D1 500MB 보호)
 *   · commit 이 실패하면(전송 시도가 끝난 뒤) 프레임·조각을 즉시 지운다.
 *   · 2026-12-29(컨테이너 재시작 생존 — 잡 465bac7d… 유실 사고): commit 성공 뒤에도 원본 사진을 바로 지우지 않고
 *     **결과가 보관되거나 잡이 실패로 끝날 때까지** 남겨 둔다. GPU 인스턴스가 바뀌어 잡이 사라지면
 *     이 원본으로 같은 잡을 자동으로 다시 맡긴다(splatPower.recoverLostJob).
 *     → 지우는 곳은 finalizeDoneJob(보관 성공) · failSplatJob(실패) 의 releaseStagingForJob 하나뿐이다.
 *   · 2026-12-29(GPU ready 뒤 앱이 백그라운드라 commit 못 한 사고): reapSplatServer 가 GPU ready 를 확인하면
 *     앱 폴링을 기다리지 않고 **서버가 대신 commit** 한다(splatPower.autoCommitStagedUploads — buildStagedUploadForm →
 *     submitSplatJobToGpu). 완성 푸시를 보낼 수 있게 업로드 세션에 만든 사람(owner_user_id)을 기억하고,
 *     GPU 가 기동하는 동안에는 열려 있는 세션의 만료를 기동 임대 끝까지 늘려 둔다(renewOpenSplatUploadsForWake).
 */
import { ApiError } from './http';
import { base64ToBytes, bytesToBase64 } from './splatStore';
import type { D1Database } from './types';

/** 앱에 권장하는 한 묶음 장수 */
export const SPLAT_UPLOAD_CHUNK_SIZE = 4;
/** 한 업로드 최대 장수 (commit 재조립 메모리 안전 상한) */
export const SPLAT_UPLOAD_MAX_FRAMES = 100;
/** 한 업로드 최대 합계 바이트(원본 기준) */
export const SPLAT_UPLOAD_MAX_BYTES = 36 * 1024 * 1024;
/** 한 chunk 요청 최대 합계 바이트 */
export const SPLAT_UPLOAD_CHUNK_MAX_BYTES = 10 * 1024 * 1024;
/** 한 chunk 요청 최대 장수 */
export const SPLAT_UPLOAD_CHUNK_MAX_FRAMES = 8;
/** D1 행 하나에 넣는 base64 글자 수 (450KB) */
export const SPLAT_UPLOAD_PART_CHARS = 450_000;
/** 업로드 스테이징 유효 시간 (마지막 갱신 + 30분) */
export const SPLAT_UPLOAD_TTL_MS = 30 * 60 * 1000;
/** D1 에 동시에 남겨 두는 미완료 업로드 최대 건수 */
export const SPLAT_UPLOAD_KEEP_OPEN = 2;
/** commit 잠금이 살아 있다고 보는 최대 시간 — 이보다 오래된 committing 은 끊긴 요청으로 보고 되찾는다
 *  (앱 commit 타임아웃 180s · GPU 전송 타임아웃 120s 보다 넉넉히) */
export const SPLAT_UPLOAD_COMMIT_STALE_MS = 180_000;
/** commit 성공 뒤 원본 사진을 남겨 두는 시간 — 잡 최대 실행(35분) + 자동 재시작 기회(최대 45분)를 덮는다 */
export const SPLAT_UPLOAD_JOB_TTL_MS = 90 * 60 * 1000;
export const SPLAT_UPLOAD_ID_RE = /^[0-9a-f]{24}$/;

export interface SplatUploadRow {
  upload_id: string;
  quality: string;
  state: string; // open | committing | committed
  frame_count: number;
  total_bytes: number;
  job_id: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
  commit_started_at: number | null;
  /** 업로드 세션을 만든(또는 commit 한) 로그인 회원 id — 서버 자동 commit 잡의 완성 푸시용. 익명이면 null */
  owner_user_id?: string | null;
}

export interface SplatUploadFrameRow {
  upload_id: string;
  frame_index: number;
  name: string;
  mime: string;
  bytes: number;
  parts: number;
  updated_at: number;
}

/** 24자리 hex 난수 업로드 ID (96비트) */
export function newSplatUploadId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

export function isSplatUploadId(value: string): boolean {
  return SPLAT_UPLOAD_ID_RE.test(value);
}

export async function purgeSplatUpload(db: D1Database, uploadId: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM splat_upload_parts WHERE upload_id = ?').bind(uploadId),
    db.prepare('DELETE FROM splat_upload_frames WHERE upload_id = ?').bind(uploadId),
    db.prepare('DELETE FROM splat_uploads WHERE upload_id = ?').bind(uploadId),
  ]);
}

/** 업로드의 프레임·조각만 지운다 (성공한 commit 행은 잡 ID 재응답용으로 남긴다) */
export async function clearSplatUploadFrames(db: D1Database, uploadId: string, now: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM splat_upload_parts WHERE upload_id = ?').bind(uploadId),
    db.prepare('DELETE FROM splat_upload_frames WHERE upload_id = ?').bind(uploadId),
    db
      .prepare('UPDATE splat_uploads SET frame_count = 0, total_bytes = 0, updated_at = ?, expires_at = ? WHERE upload_id = ?')
      .bind(now, now + SPLAT_UPLOAD_TTL_MS, uploadId),
  ]);
}

/** 만료된 업로드와 오래된 미완료 업로드를 정리한다 (D1 500MB 보호) */
export async function pruneSplatUploads(db: D1Database, now: number, keepOpen: number = SPLAT_UPLOAD_KEEP_OPEN): Promise<number> {
  let rows: { upload_id: string; state: string; expires_at: number }[] = [];
  try {
    const res = await db
      .prepare('SELECT upload_id, state, expires_at FROM splat_uploads ORDER BY updated_at DESC')
      .all<{ upload_id: string; state: string; expires_at: number }>();
    rows = res.results ?? [];
  } catch {
    return 0;
  }
  const drop: string[] = [];
  let openKept = 0;
  for (const r of rows) {
    const expired = Number(r.expires_at) <= now;
    if (r.state === 'open' || r.state === 'committing') {
      if (expired || openKept >= keepOpen) {
        drop.push(r.upload_id);
        continue;
      }
      openKept += 1;
    } else if (expired) {
      drop.push(r.upload_id);
    }
  }
  for (const id of drop) {
    try {
      await purgeSplatUpload(db, id);
    } catch {
      /* 정리 실패는 다음 요청에서 다시 */
    }
  }
  return drop.length;
}

export async function createSplatUpload(
  db: D1Database,
  input: { quality: string; now?: number; ownerUserId?: string | null },
): Promise<SplatUploadRow> {
  const now = input.now ?? Date.now();
  await pruneSplatUploads(db, now);
  const row: SplatUploadRow = {
    upload_id: newSplatUploadId(),
    quality: input.quality || 'standard',
    state: 'open',
    frame_count: 0,
    total_bytes: 0,
    job_id: null,
    created_at: now,
    updated_at: now,
    expires_at: now + SPLAT_UPLOAD_TTL_MS,
    commit_started_at: null,
    owner_user_id: input.ownerUserId ?? null,
  };
  await db
    .prepare(
      `INSERT INTO splat_uploads (upload_id, quality, state, frame_count, total_bytes, job_id, created_at, updated_at, expires_at, commit_started_at, owner_user_id)
       VALUES (?, ?, 'open', 0, 0, NULL, ?, ?, ?, NULL, ?)`,
    )
    .bind(row.upload_id, row.quality, now, now, row.expires_at, row.owner_user_id ?? null)
    .run();
  return row;
}

/** 만료되지 않은 업로드 한 건 — 없거나 만료면 null */
export async function getSplatUpload(db: D1Database, uploadId: string, now: number = Date.now()): Promise<SplatUploadRow | null> {
  if (!isSplatUploadId(uploadId)) return null;
  let row: SplatUploadRow | null = null;
  try {
    row = await db.prepare('SELECT * FROM splat_uploads WHERE upload_id = ?').bind(uploadId).first<SplatUploadRow>();
  } catch {
    return null;
  }
  if (!row) return null;
  if (Number(row.expires_at) <= now && row.state !== 'committed') return null;
  return row;
}

/** 업로드 임대·만료 연장 (chunk 마다) */
export async function touchSplatUpload(db: D1Database, uploadId: string, now: number): Promise<void> {
  await db
    .prepare('UPDATE splat_uploads SET updated_at = ?, expires_at = ? WHERE upload_id = ?')
    .bind(now, now + SPLAT_UPLOAD_TTL_MS, uploadId)
    .run();
}

export async function listSplatUploadFrames(db: D1Database, uploadId: string): Promise<SplatUploadFrameRow[]> {
  const res = await db
    .prepare('SELECT upload_id, frame_index, name, mime, bytes, parts, updated_at FROM splat_upload_frames WHERE upload_id = ? ORDER BY frame_index ASC')
    .bind(uploadId)
    .all<SplatUploadFrameRow>();
  return res.results ?? [];
}

export async function getSplatUploadFrame(
  db: D1Database,
  uploadId: string,
  frameIndex: number,
): Promise<SplatUploadFrameRow | null> {
  const row = await db
    .prepare('SELECT upload_id, frame_index, name, mime, bytes, parts, updated_at FROM splat_upload_frames WHERE upload_id = ? AND frame_index = ?')
    .bind(uploadId, frameIndex)
    .first<SplatUploadFrameRow>();
  return row ?? null;
}

export interface StoreFrameResult {
  frameCount: number;
  totalBytes: number;
  replaced: boolean;
  parts: number;
}

/**
 * 프레임 한 장을 base64 조각으로 나눠 D1 에 저장한다 (같은 frame_index 는 덮어쓰기 — idempotent).
 *  · 조각 하나가 SPLAT_UPLOAD_PART_CHARS(450,000글자) — 행 한도 2MB 아래로 안전
 */
export async function storeSplatUploadFrame(
  db: D1Database,
  input: { uploadId: string; frameIndex: number; mime: string; name: string; bytes: Uint8Array; now: number },
): Promise<StoreFrameResult> {
  const { uploadId, frameIndex, bytes, now } = input;
  if (!bytes.byteLength) throw new ApiError(400, 'bad_request', '빈 사진 파일이에요.');
  const b64 = bytesToBase64(bytes);
  const parts: string[] = [];
  for (let i = 0; i < b64.length; i += SPLAT_UPLOAD_PART_CHARS) {
    parts.push(b64.slice(i, i + SPLAT_UPLOAD_PART_CHARS));
  }
  const existing = await getSplatUploadFrame(db, uploadId, frameIndex);

  const statements = [
    db.prepare('DELETE FROM splat_upload_parts WHERE upload_id = ? AND frame_index = ?').bind(uploadId, frameIndex),
  ];
  for (let seq = 0; seq < parts.length; seq += 1) {
    statements.push(
      db
        .prepare('INSERT INTO splat_upload_parts (upload_id, frame_index, seq, data) VALUES (?, ?, ?, ?)')
        .bind(uploadId, frameIndex, seq, parts[seq]),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO splat_upload_frames (upload_id, frame_index, name, mime, bytes, parts, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(upload_id, frame_index) DO UPDATE SET
           name = excluded.name, mime = excluded.mime, bytes = excluded.bytes, parts = excluded.parts, updated_at = excluded.updated_at`,
      )
      .bind(uploadId, frameIndex, input.name, input.mime, bytes.byteLength, parts.length, now),
  );
  await db.batch(statements);

  const totals = await db
    .prepare('SELECT COUNT(*) AS c, COALESCE(SUM(bytes), 0) AS b FROM splat_upload_frames WHERE upload_id = ?')
    .bind(uploadId)
    .first<{ c: number; b: number }>();
  const frameCount = Number(totals?.c ?? 0);
  const totalBytes = Number(totals?.b ?? 0);
  await db
    .prepare('UPDATE splat_uploads SET frame_count = ?, total_bytes = ?, updated_at = ?, expires_at = ? WHERE upload_id = ?')
    .bind(frameCount, totalBytes, now, now + SPLAT_UPLOAD_TTL_MS, uploadId)
    .run();
  return { frameCount, totalBytes, replaced: !!existing, parts: parts.length };
}

/** 프레임 한 장의 조각을 이어 붙여 원본 바이트로 되돌린다 (한 장씩만 메모리에 올린다) */
export async function readSplatUploadFrameBytes(
  db: D1Database,
  uploadId: string,
  frame: SplatUploadFrameRow,
): Promise<Uint8Array> {
  const res = await db
    .prepare('SELECT seq, data FROM splat_upload_parts WHERE upload_id = ? AND frame_index = ? ORDER BY seq ASC')
    .bind(uploadId, frame.frame_index)
    .all<{ seq: number; data: string }>();
  const parts = res.results ?? [];
  if (!parts.length || parts.length !== Number(frame.parts)) {
    throw new ApiError(409, 'upload_incomplete', '올리던 사진이 일부 비어 있어요. 다시 올려 주세요.');
  }
  const joined = parts.map((p) => p.data).join('');
  return base64ToBytes(joined);
}

/**
 * commit 성공 기록 — 잡 ID 를 남긴다 (중복 commit 은 같은 잡을 돌려준다).
 *  · 2026-12-29 부터 프레임·조각을 지우지 않는다 — 결과 보관 또는 잡 실패 때 releaseStagingForJob 이 지운다.
 *     GPU 컨테이너가 바뀌어 잡이 사라져도 이 원본으로 자동 재시작할 수 있게.
 */
export async function markSplatUploadCommitted(
  db: D1Database,
  uploadId: string,
  jobId: string,
  now: number,
  ownerUserId?: string | null,
): Promise<void> {
  await db
    .prepare(
      "UPDATE splat_uploads SET state = 'committed', job_id = ?, updated_at = ?, expires_at = ?, owner_user_id = COALESCE(owner_user_id, ?) WHERE upload_id = ?",
    )
    .bind(jobId, now, now + SPLAT_UPLOAD_JOB_TTL_MS, ownerUserId ?? null, uploadId)
    .run();
}

/**
 * 서버 자동 commit 후보 — 열려 있고(state='open') 사진이 있으며(frame_count>0) 아직 만료 전이고
 * 상한(장수 · 용량) 안인 업로드 (최근 갱신 순).
 *  · reapSplatServer 가 GPU ready 를 확인했을 때 앱 폴링 없이도 잡을 시작하는 데 쓴다.
 *  · 이미 만료된 세션(expires_at <= now)은 절대 되살리지 않는다 — 오래된 실패 세션은 정리 대상이다.
 */
export async function listOpenSplatUploadsForCommit(
  db: D1Database,
  now: number,
  limit = 1,
): Promise<SplatUploadRow[]> {
  try {
    const res = await db
      .prepare(
        `SELECT * FROM splat_uploads
         WHERE state = 'open' AND frame_count > 0 AND expires_at > ?
           AND frame_count <= ? AND total_bytes <= ?
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .bind(now, SPLAT_UPLOAD_MAX_FRAMES, SPLAT_UPLOAD_MAX_BYTES, Math.max(1, Math.floor(limit)))
      .all<SplatUploadRow>();
    return res.results ?? [];
  } catch {
    return [];
  }
}

/**
 * GPU 기동을 기다리는 동안 열려 있는 업로드 세션의 만료를 연장한다 (아직 만료 전인 것만 — 만료된 세션은 되살리지 않는다).
 *  · 기동이 늦어져(최대 15분) 업로드 세션이 만료되면 ready 직후 자동 commit 이 404 upload_not_found 로 실패한다.
 *  · 기동 임대 끝 + 여유(SPLAT_UPLOAD_WAKE_GRACE_MS)까지는 살려 두어, ready 가 되는 순간 서버가 곧바로 잡는다.
 */
export async function renewOpenSplatUploadsForWake(db: D1Database, until: number, now: number): Promise<void> {
  try {
    await db
      .prepare(
        `UPDATE splat_uploads SET expires_at = MAX(expires_at, ?)
         WHERE state = 'open' AND frame_count > 0 AND expires_at > ? AND expires_at < ?`,
      )
      .bind(until, now, until)
      .run();
  } catch {
    /* 기한 연장 실패는 reap 을 막지 않는다 */
  }
}

/** 잡에 묶인(committed) 업로드 한 건 — 자동 재시작 때 원본을 찾는 데 쓴다 */
export async function getCommittedUploadForJob(db: D1Database, jobId: string): Promise<SplatUploadRow | null> {
  try {
    const row = await db
      .prepare("SELECT * FROM splat_uploads WHERE job_id = ? AND state = 'committed' ORDER BY updated_at DESC LIMIT 1")
      .bind(jobId)
      .first<SplatUploadRow>();
    return row ?? null;
  } catch {
    return null;
  }
}

/** 잡이 도는 동안 원본 보관 기한을 연장한다 */
export async function extendCommittedUpload(db: D1Database, uploadId: string, now: number): Promise<void> {
  await db
    .prepare("UPDATE splat_uploads SET expires_at = ?, updated_at = ? WHERE upload_id = ? AND state = 'committed'")
    .bind(now + SPLAT_UPLOAD_JOB_TTL_MS, now, uploadId)
    .run();
}

/**
 * 잡이 끝났을 때(done 보관 성공 · failed) 그 잡의 원본 사진(프레임·조각)을 지운다.
 *  · 업로드 행(state='committed' · job_id)은 남겨 중복 commit 에 같은 잡을 돌려준다.
 *  · 실패해도 잡 마무리를 막지 않는다.
 */
export async function releaseStagingForJob(db: D1Database, jobId: string, now: number): Promise<number> {
  let ids: string[] = [];
  try {
    const res = await db
      .prepare("SELECT upload_id FROM splat_uploads WHERE job_id = ? AND state = 'committed'")
      .bind(jobId)
      .all<{ upload_id: string }>();
    ids = (res.results ?? []).map((r) => r.upload_id);
  } catch {
    return 0;
  }
  let cleared = 0;
  for (const uploadId of ids) {
    try {
      await clearSplatUploadFrames(db, uploadId, now);
      cleared += 1;
    } catch {
      /* 다음 정리 기회에 */
    }
  }
  return cleared;
}

/** 스테이징된 사진을 frame_0001.jpg … 순서의 multipart 로 조립한다 (commit · 자동 재시작이 함께 쓴다) */
export async function buildStagedUploadForm(
  db: D1Database,
  uploadId: string,
  frames: SplatUploadFrameRow[],
  quality: string,
): Promise<FormData> {
  const out = new FormData();
  out.append('quality', quality);
  for (let i = 0; i < frames.length; i += 1) {
    const bytes = await readSplatUploadFrameBytes(db, uploadId, frames[i]);
    const blob = new Blob([bytes as unknown as BlobPart], { type: frames[i].mime || 'image/jpeg' });
    out.append('images', blob, `frame_${String(i + 1).padStart(4, '0')}.jpg`);
  }
  return out;
}

/** commit 실패로 업로드를 버린다 (전송 시도가 끝난 뒤 — 성공/실패 모두 청소) */
export async function abortSplatUpload(db: D1Database, uploadId: string): Promise<void> {
  try {
    await purgeSplatUpload(db, uploadId);
  } catch {
    /* 무시 */
  }
}

/**
 * commit 잠금이 아직 살아 있는지 (판정 기준은 하나 — commit.ts 와 claimSplatUploadCommit 이 함께 쓴다)
 *  · committing 이고 commit_started_at 이 STALE(180s) 안이면 살아 있음 → 다른 요청은 409
 *  · 오래됐거나(끊긴 commit) commit_started_at 이 비어 있으면 끊긴 잠금 → 다시 잡을 수 있다
 *  타임스탬프는 항상 ms(Date.now()) 기준 — 저장된 commit_started_at 도 ms 다.
 */
export function isSplatUploadCommitActive(
  upload: { state: string; commit_started_at: number | null },
  now: number,
): boolean {
  if (upload.state !== 'committing') return false;
  const startedAt = Number(upload.commit_started_at ?? 0);
  return startedAt > 0 && now - startedAt < SPLAT_UPLOAD_COMMIT_STALE_MS;
}

/** 이 시각보다 먼저 시작된 committing 잠금은 되찾을 수 있다 */
export function splatUploadCommitStaleBefore(now: number): number {
  return now - SPLAT_UPLOAD_COMMIT_STALE_MS;
}

/**
 * commit 시작 잠금 — 동시에 두 번 commit 되지 않게. 성공하면 true
 *  · open 인 업로드, 또는 오래된(>STALE) committing 잠금(중간에 끊긴 commit)을 되찾는다.
 */
export async function claimSplatUploadCommit(db: D1Database, uploadId: string, now: number): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE splat_uploads SET state = 'committing', commit_started_at = ?, updated_at = ?
       WHERE upload_id = ?
         AND (state = 'open'
              OR (state = 'committing' AND (commit_started_at IS NULL OR commit_started_at < ?)))`,
    )
    .bind(now, now, uploadId, splatUploadCommitStaleBefore(now))
    .run();
  return Number(res.meta?.changes ?? 0) === 1;
}

/** commit 이 실패했지만 다시 시도할 수 있게 잠금만 푼다 (예: GPU 가 다시 잠들어 waking — 스테이징 유지) */
export async function releaseSplatUploadCommit(db: D1Database, uploadId: string, now: number): Promise<void> {
  await db
    .prepare("UPDATE splat_uploads SET state = 'open', commit_started_at = NULL, updated_at = ?, expires_at = ? WHERE upload_id = ? AND state = 'committing'")
    .bind(now, now + SPLAT_UPLOAD_TTL_MS, uploadId)
    .run();
}
