/**
 * 걷며 3D 스캔 결과(.splat · .ply) 영구 보관소
 *
 *  · R2 바인딩(SPLAT_RESULTS)이 있으면 R2 에 보관한다.
 *      키 `splat/<jobId>/room.splat` · `splat/<jobId>/room.ply` · `splat/<jobId>/meta.json`
 *      → GPU(SaladCloud) 컨테이너를 Stop 한 뒤에도 앱 뷰어(/splat/viewer?job=…)와 결과 내려받기가 그대로 동작한다.
 *  · R2 가 아직 없으면(카드 등록 전) 같은 Cloudflare D1(DB)에 `.splat` 만 조각(1.2M 글자 base64)으로 나눠 임시 보관한다.
 *      · 무료 D1 DB 한도(500MB)를 지키려 최근 SPLAT_D1_KEEP_RESULTS(6)건만 남기고 오래된 것은 지운다.
 *      · `.ply`(수십 MB) 와 SPLAT_D1_MAX_SPLAT_BYTES(12MB) 넘는 `.splat` 은 대체 보관하지 않는다.
 *      · R2 를 켜면 자동으로 R2 경로가 쓰인다(코드 변경 없음).
 */

import type { D1Database, Env, R2BucketLike } from './types';

/** D1 분할 한 조각의 최대 글자 수(base64) — D1 행 한도 2,000,000바이트 아래로 안전하게 */
export const SPLAT_D1_CHUNK_CHARS = 1_200_000;
/** D1 대체 보관에 올리는 .splat 최대 크기(원본 바이트) */
export const SPLAT_D1_MAX_SPLAT_BYTES = 12 * 1024 * 1024;
/** D1 대체 보관을 남겨 두는 최근 건수 */
export const SPLAT_D1_KEEP_RESULTS = 6;
/** 보관 잠금 유효 시간 — 보관 중 요청이 죽었을 때 이 뒤에 다시 시도 */
export const SPLAT_ARCHIVE_LOCK_MS = 180_000;

export type SplatStoreKind = 'r2' | 'd1' | 'none';

export function splatStoreKind(env: Env): SplatStoreKind {
  if (String(env.SPLAT_DISABLE_ARCHIVE ?? '') === '1') return 'none';
  if (env.SPLAT_RESULTS) return 'r2';
  if (env.DB) return 'd1';
  return 'none';
}

export function splatResultObjectKey(jobId: string, format: 'splat' | 'ply'): string {
  return `splat/${jobId}/room.${format}`;
}

export interface StoredResultMeta {
  job_id: string;
  splat_bytes: number;
  ply_bytes: number;
  gaussians: number | null;
  storage: SplatStoreKind;
  splat_chunks: number;
  ply_chunks: number;
  stored_at: number;
}

export async function getStoredResultMeta(env: Env, jobId: string): Promise<StoredResultMeta | null> {
  if (!env.DB) return null;
  try {
    const row = await env.DB.prepare(
      'SELECT job_id, splat_bytes, ply_bytes, gaussians, storage, splat_chunks, ply_chunks, stored_at FROM splat_results WHERE job_id = ?',
    )
      .bind(jobId)
      .first<StoredResultMeta>();
    return row ?? null;
  } catch {
    return null;
  }
}

export interface ArchiveResult {
  ok: boolean;
  storage: SplatStoreKind;
  splatBytes: number;
  plyBytes: number;
  error?: string;
}

// base64 변환은 가능하면 V8 내장(Uint8Array.prototype.toBase64 / fromBase64)을 쓴다 —
// Workers Free CPU 한도(10ms/요청)를 조금이라도 아끼려고 (JS 루프는 4.6MB에 ~67ms, 내장은 ~13ms).
// 오래된 런타임처럼 내장이 없으면 JS 루프로 떨어진다.
export function bytesToBase64(bytes: Uint8Array): string {
  const native = (bytes as unknown as { toBase64?: () => string }).toBase64;
  if (typeof native === 'function') return native.call(bytes);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + step));
    binary += String.fromCharCode.apply(null, slice as unknown as number[]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (typeof native === 'function') return native(b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function downloadResult(baseUrl: string, jobId: string, format: 'splat' | 'ply'): Promise<ArrayBuffer | null> {
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 60000) : null;
    try {
      const res = await fetch(`${baseUrl}/jobs/${jobId}/result?format=${format}`, { signal: controller?.signal });
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

async function upsertResultMeta(db: D1Database, meta: StoredResultMeta): Promise<void> {
  await db
    .prepare(
      `INSERT INTO splat_results (job_id, splat_bytes, ply_bytes, gaussians, storage, splat_chunks, ply_chunks, stored_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id) DO UPDATE SET
         splat_bytes = excluded.splat_bytes, ply_bytes = excluded.ply_bytes, gaussians = excluded.gaussians,
         storage = excluded.storage, splat_chunks = excluded.splat_chunks, ply_chunks = excluded.ply_chunks,
         stored_at = excluded.stored_at`,
    )
    .bind(
      meta.job_id,
      meta.splat_bytes,
      meta.ply_bytes,
      meta.gaussians,
      meta.storage,
      meta.splat_chunks,
      meta.ply_chunks,
      meta.stored_at,
    )
    .run();
}

/** D1 대체 보관 중 오래된 결과를 지운다 (최근 keep 건만 유지) */
export async function pruneD1Results(db: D1Database, keep: number = SPLAT_D1_KEEP_RESULTS): Promise<number> {
  const res = await db
    .prepare("SELECT job_id FROM splat_results WHERE storage = 'd1' ORDER BY stored_at DESC")
    .all<{ job_id: string }>();
  const rows = res.results ?? [];
  const drop = rows.slice(keep).map((r) => r.job_id);
  for (const id of drop) {
    await db.prepare('DELETE FROM splat_result_chunks WHERE job_id = ?').bind(id).run();
    await db.prepare('DELETE FROM splat_results WHERE job_id = ?').bind(id).run();
  }
  return drop.length;
}

/**
 * 복원이 끝난 잡의 결과를 영구 보관소에 올린다.
 *  · .splat 은 반드시 성공해야 한다 (실패하면 ok:false → 호출 쪽이 GPU 를 끄지 않는다).
 *  · .ply 는 R2 일 때만 함께 보관한다 (D1 대체 보관에는 수십 MB 라 넣지 않는다).
 *  · gpuJobId: 컨테이너가 바뀐 뒤 같은 잡을 다시 맡겼을 때의 GPU 쪽 잡 ID (없으면 jobId 와 같다).
 *    보관 키(splat/<jobId>/…)와 splat_results 는 앱이 아는 jobId 로 두고, 내려받기만 GPU 쪽 ID 로 한다.
 */
export async function archiveJobResult(
  env: Env,
  cfg: { baseUrl: string },
  jobId: string,
  gaussians: number | null,
  now: number,
  gpuJobId?: string,
): Promise<ArchiveResult> {
  const kind = splatStoreKind(env);
  const db = env.DB;
  if (kind === 'none' || !db) return { ok: false, storage: 'none', splatBytes: 0, plyBytes: 0, error: 'store_unavailable' };
  const upstreamId = gpuJobId && /^[0-9a-f]{24}$/.test(gpuJobId) ? gpuJobId : jobId;

  const splatBuf = await downloadResult(cfg.baseUrl, upstreamId, 'splat');
  if (!splatBuf) return { ok: false, storage: kind, splatBytes: 0, plyBytes: 0, error: 'splat_download_failed' };
  const splatBytes = splatBuf.byteLength;

  if (kind === 'r2') {
    const bucket = env.SPLAT_RESULTS as R2BucketLike;
    await bucket.put(splatResultObjectKey(jobId, 'splat'), splatBuf, {
      httpMetadata: { contentType: 'application/octet-stream' },
    });
    let plyBytes = 0;
    const plyBuf = await downloadResult(cfg.baseUrl, upstreamId, 'ply');
    if (plyBuf) {
      plyBytes = plyBuf.byteLength;
      await bucket.put(splatResultObjectKey(jobId, 'ply'), plyBuf, {
        httpMetadata: { contentType: 'application/octet-stream' },
      });
    }
    await bucket.put(
      `splat/${jobId}/meta.json`,
      JSON.stringify({ job_id: jobId, splat_bytes: splatBytes, ply_bytes: plyBytes, gaussians, stored_at: now }),
      { httpMetadata: { contentType: 'application/json' } },
    );
    await upsertResultMeta(db, {
      job_id: jobId,
      splat_bytes: splatBytes,
      ply_bytes: plyBytes,
      gaussians,
      storage: 'r2',
      splat_chunks: 0,
      ply_chunks: 0,
      stored_at: now,
    });
    return { ok: true, storage: 'r2', splatBytes, plyBytes };
  }

  // D1 대체 보관 — .splat 만, 조각으로 나눠서
  if (splatBytes > SPLAT_D1_MAX_SPLAT_BYTES) {
    return { ok: false, storage: 'd1', splatBytes, plyBytes: 0, error: 'splat_too_large_for_d1' };
  }
  const b64 = bytesToBase64(new Uint8Array(splatBuf));
  const chunks: string[] = [];
  for (let i = 0; i < b64.length; i += SPLAT_D1_CHUNK_CHARS) chunks.push(b64.slice(i, i + SPLAT_D1_CHUNK_CHARS));
  await db.prepare('DELETE FROM splat_result_chunks WHERE job_id = ?').bind(jobId).run();
  for (let seq = 0; seq < chunks.length; seq += 1) {
    await db
      .prepare('INSERT INTO splat_result_chunks (job_id, format, seq, data) VALUES (?, ?, ?, ?)')
      .bind(jobId, 'splat', seq, chunks[seq])
      .run();
  }
  await upsertResultMeta(db, {
    job_id: jobId,
    splat_bytes: splatBytes,
    ply_bytes: 0,
    gaussians,
    storage: 'd1',
    splat_chunks: chunks.length,
    ply_chunks: 0,
    stored_at: now,
  });
  await pruneD1Results(db, SPLAT_D1_KEEP_RESULTS);
  return { ok: true, storage: 'd1', splatBytes, plyBytes: 0 };
}

export interface StoredResultBody {
  body: ArrayBuffer | ReadableStream<Uint8Array> | null;
  size: number;
}

/** 보관된 결과 꾸러미를 읽는다 — 없으면 null (호출 쪽이 GPU 서버로 넘어간다) */
export async function readStoredResult(
  env: Env,
  jobId: string,
  format: 'splat' | 'ply',
): Promise<StoredResultBody | null> {
  const meta = await getStoredResultMeta(env, jobId);
  if (!meta) return null;
  const metaSize = Number(format === 'ply' ? meta.ply_bytes : meta.splat_bytes) || 0;

  if (meta.storage === 'r2') {
    const bucket = env.SPLAT_RESULTS;
    if (!bucket) return null;
    const obj = await bucket.get(splatResultObjectKey(jobId, format));
    if (!obj) return null;
    if (obj.body) return { body: obj.body, size: typeof obj.size === 'number' ? obj.size : metaSize };
    const buf = await obj.arrayBuffer();
    return { body: buf, size: buf.byteLength };
  }

  if (meta.storage === 'd1') {
    if (!env.DB) return null;
    if (format === 'ply' || metaSize <= 0) return null; // D1 대체 보관은 .splat 만
    const res = await env.DB.prepare(
      'SELECT data FROM splat_result_chunks WHERE job_id = ? AND format = ? ORDER BY seq',
    )
      .bind(jobId, format)
      .all<{ data: string }>();
    const chunks = res.results ?? [];
    if (!chunks.length) return null;
    const bytes = base64ToBytes(chunks.map((c) => c.data).join(''));
    const out = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return { body: out, size: bytes.byteLength };
  }

  return null;
}
