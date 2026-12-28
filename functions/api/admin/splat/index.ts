/**
 * GET /api/admin/splat — 3D 스캔 작업 · GPU 현황 (관리자 전용)
 *
 * 응답:
 *   server  : GPU 서버 상태 (getServerView 결과 + splat_server 행) — state · autoPower · leaseLeftSec · storage · row
 *   summary : 작업 수(대기 · 진행 · 완료 · 실패) · 보관 결과 용량 합계 · 최근 실패
 *   jobs    : 최근 작업 100건 (소유자 · 알림 여부 · 프레임 수 · 결과 메타 포함)
 *
 *  · owner_user_id · notified_at 컬럼은 마이그레이션(0021) 전 DB 에 없을 수 있어 있는 컬럼만 조회한다.
 */
import { ensureAdminSchema, isAdminUser, requireAdmin } from '../../../_lib/admin';
import { json } from '../../../_lib/http';
import { splatConfig } from '../../../_lib/splat';
import {
  emptyServerView,
  ensureSplatSchema,
  getServerView,
  readServerRow,
  type SplatServerRow,
  type SplatServerView,
} from '../../../_lib/splatPower';
import { splatStoreKind } from '../../../_lib/splatStore';
import type { D1Database, PagesContext } from '../../../_lib/types';

interface AdminSplatJobRow {
  job_id: string;
  status: string;
  quality: string;
  frames: number;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
  stored_at: number | null;
  error: string | null;
  owner_user_id: string | null;
  notified_at: number | null;
  owner_name: string | null;
  owner_phone: string | null;
  owner_is_admin: number | null;
  splat_bytes: number | null;
  ply_bytes: number | null;
  gaussians: number | null;
  storage: string | null;
  splat_chunks: number | null;
  ply_chunks: number | null;
  result_stored_at: number | null;
}

async function splatJobColumns(db: D1Database): Promise<Set<string>> {
  try {
    const res = await db.prepare('PRAGMA table_info(splat_jobs)').all<{ name: string }>();
    return new Set((res.results ?? []).map((c) => c.name));
  } catch {
    return new Set();
  }
}

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  await ensureSplatSchema(env.DB);
  const db = env.DB;
  const now = Date.now();

  // GPU 서버 상태 — 설정이 있으면 게이트웨이 /health + Salad 상태까지 확인한다
  const cfg = splatConfig(env);
  let view: SplatServerView;
  if (cfg) {
    try {
      view = await getServerView(env, cfg, now);
    } catch (err) {
      console.warn('[admin/splat] server view failed:', err instanceof Error ? err.message : err);
      view = emptyServerView({ state: 'unknown', storage: splatStoreKind(env), checkedAt: now });
    }
  } else {
    view = emptyServerView({ state: 'unavailable', autoPower: false, storage: splatStoreKind(env), checkedAt: now });
  }
  const row: SplatServerRow | null = await readServerRow(db);

  const cols = await splatJobColumns(db);
  const hasOwner = cols.has('owner_user_id');
  const hasNotified = cols.has('notified_at');

  let jobRows: AdminSplatJobRow[] = [];
  try {
    const res = await db
      .prepare(
        `SELECT j.job_id, j.status, j.quality, j.frames, j.created_at, j.updated_at, j.finished_at, j.stored_at, j.error,
                ${hasOwner ? 'j.owner_user_id' : 'NULL'} AS owner_user_id,
                ${hasNotified ? 'j.notified_at' : 'NULL'} AS notified_at,
                ${hasOwner ? 'u.name' : 'NULL'} AS owner_name,
                ${hasOwner ? 'u.phone' : 'NULL'} AS owner_phone,
                ${hasOwner ? 'u.is_admin' : 'NULL'} AS owner_is_admin,
                r.splat_bytes, r.ply_bytes, r.gaussians, r.storage, r.splat_chunks, r.ply_chunks,
                r.stored_at AS result_stored_at
           FROM splat_jobs j
           LEFT JOIN splat_results r ON r.job_id = j.job_id
           ${hasOwner ? 'LEFT JOIN users u ON u.id = j.owner_user_id' : ''}
          ORDER BY j.created_at DESC
          LIMIT 100`,
      )
      .all<AdminSplatJobRow>();
    jobRows = res.results ?? [];
  } catch (err) {
    console.warn('[admin/splat] jobs query failed:', err instanceof Error ? err.message : err);
  }

  const jobs = jobRows.map((j) => ({
    jobId: j.job_id,
    status: j.status,
    quality: j.quality || '',
    frames: Number(j.frames ?? 0),
    createdAt: Number(j.created_at ?? 0),
    updatedAt: Number(j.updated_at ?? 0),
    finishedAt: j.finished_at ?? null,
    storedAt: j.stored_at ?? null,
    error: j.error ?? null,
    ownerUserId: j.owner_user_id ?? null,
    ownerName: j.owner_name ?? null,
    ownerIsSeed: !!j.owner_user_id && j.owner_user_id.startsWith('seed-'),
    ownerIsAdmin:
      hasOwner && j.owner_phone
        ? isAdminUser({ phone: j.owner_phone, is_admin: Number(j.owner_is_admin ?? 0) }, env)
        : false,
    notifiedAt: j.notified_at ?? null,
    result:
      j.result_stored_at !== null && j.result_stored_at !== undefined
        ? {
            splatBytes: Number(j.splat_bytes ?? 0),
            plyBytes: Number(j.ply_bytes ?? 0),
            gaussians: j.gaussians ?? null,
            storage: j.storage ?? '',
            splatChunks: Number(j.splat_chunks ?? 0),
            plyChunks: Number(j.ply_chunks ?? 0),
            storedAt: Number(j.result_stored_at),
          }
        : null,
  }));

  // 상태별 개수 · 보관 결과 용량
  let queued = 0;
  let running = 0;
  let done = 0;
  let failed = 0;
  try {
    const stRes = await db.prepare('SELECT status, COUNT(*) AS n FROM splat_jobs GROUP BY status').all<{ status: string; n: number }>();
    for (const r of stRes.results ?? []) {
      const n = Number(r.n ?? 0);
      if (r.status === 'queued') queued = n;
      else if (r.status === 'running') running = n;
      else if (r.status === 'done') done = n;
      else if (r.status === 'failed') failed = n;
    }
  } catch {
    // 무시 — 빈 목록으로 표시
  }

  let resultCount = 0;
  let resultSplatBytes = 0;
  let resultPlyBytes = 0;
  let chunkCount = 0;
  let chunkChars = 0;
  try {
    const r = await db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(splat_bytes), 0) AS splat_bytes, COALESCE(SUM(ply_bytes), 0) AS ply_bytes
           FROM splat_results`,
      )
      .first<{ n: number; splat_bytes: number; ply_bytes: number }>();
    resultCount = Number(r?.n ?? 0);
    resultSplatBytes = Number(r?.splat_bytes ?? 0);
    resultPlyBytes = Number(r?.ply_bytes ?? 0);
  } catch {
    /* 무시 */
  }
  try {
    const c = await db
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(data)), 0) AS chars FROM splat_result_chunks')
      .first<{ n: number; chars: number }>();
    chunkCount = Number(c?.n ?? 0);
    chunkChars = Number(c?.chars ?? 0);
  } catch {
    /* 무시 */
  }

  const activeJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'running');
  const recentFailed = jobs
    .filter((j) => j.status === 'failed')
    .slice(0, 5)
    .map((j) => ({
      jobId: j.jobId,
      error: j.error ?? '',
      frames: j.frames,
      finishedAt: j.finishedAt,
      updatedAt: j.updatedAt,
      createdAt: j.createdAt,
    }));

  return json({
    ok: true,
    generatedAt: now,
    server: {
      configured: !!cfg,
      autoPower: view.autoPower,
      state: view.state,
      elapsedSec: view.elapsedSec,
      etaMinSec: view.etaMinSec,
      etaMaxSec: view.etaMaxSec,
      leaseUntil: view.leaseUntil,
      leaseLeftSec: view.leaseLeftSec,
      activeJobId: view.activeJobId ?? (activeJobs.length ? activeJobs[0].jobId : null),
      storage: view.storage,
      checkedAt: view.checkedAt,
      row: row
        ? {
            state: row.state,
            awakeAt: row.awake_at,
            readyAt: row.ready_at,
            lastActivityAt: row.last_activity_at,
            leaseUntil: row.lease_until,
            stopRequestedAt: row.stop_requested_at,
            stopReason: row.stop_reason,
            updatedAt: row.updated_at,
          }
        : null,
    },
    summary: {
      total: queued + running + done + failed,
      queued,
      running,
      active: queued + running,
      done,
      failed,
      resultCount,
      resultSplatBytes,
      resultPlyBytes,
      chunkCount,
      chunkChars,
      recentFailed,
    },
    jobs,
  });
};
