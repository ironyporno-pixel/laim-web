/**
 * 걷며 3D 스캔 GPU(SaladCloud Container Group `laim-splat-gpu`) 자동 켜기 · 자동 끄기
 *
 *  1) 자동 켜기 — 앱이 [3D로 만들기] 를 누르면 POST /api/splat/server/wake
 *       · 게이트웨이 /health 가 OK 면 그대로 ready
 *       · 꺼져 있으면 SaladCloud Public API `POST …/containers/laim-splat-gpu/start` (202 Accepted)
 *       · 4~7분(할당·이미지 pull·컨테이너 생성) 뒤 게이트웨이 /health 가 OK 되면 ready → 앱이 자동으로 업로드
 *  2) 자동 끄기 — 복원(done) 결과를 영구 보관소에 올린 것이 확인된 뒤, 다른 잡이 없을 때만 `POST …/stop`
 *       · 잡이 실행 중(queued/running)이면 절대 끄지 않는다
 *       · 앱이 사라지거나 기동이 오래걸리면 '임대(lease)' 만료로 Worker cron(POST /api/splat/server/reap)이 끈다
 *  3) 안전장치 — 잡이 실패하면 잠깐(5분)만 유지하고, 보관에 실패하면 15분만 유지한 뒤 끈다
 *  4) 2026-12-29 — GPU 가 ready 면 활성 잡이 없어도 splat_server 에 ready · ready_at 를 적고,
 *     앱이 백그라운드라 commit 하지 못한 업로드 세션(state='open' · 사진 있음 · 만료 전)은 서버(reap cron)가 대신 commit 한다
 *
 *  상태 저장은 D1 `splat_server`(1행) · `splat_jobs` · `splat_results` · `splat_result_chunks` (ensureSplatSchema 가 첫 요청에 생성).
 */
import { ApiError } from './http';
import { sendPushToUser } from './push';
import { noticeStmt } from './repo';
import { SPLAT_ERROR_MAX_CHARS, normalizeSplatQuality, splatConfig, submitSplatJobToGpu, type SplatConfig } from './splat';
import { archiveJobResult, getStoredResultMeta, splatStoreKind, SPLAT_ARCHIVE_LOCK_MS, type SplatStoreKind } from './splatStore';
import {
  abortSplatUpload,
  buildStagedUploadForm,
  claimSplatUploadCommit,
  extendCommittedUpload,
  getCommittedUploadForJob,
  listOpenSplatUploadsForCommit,
  listSplatUploadFrames,
  markSplatUploadCommitted,
  releaseSplatUploadCommit,
  releaseStagingForJob,
  renewOpenSplatUploadsForWake,
} from './splatUpload';
import type { D1Database, Env } from './types';

/* ───────────────────────── 상수 ───────────────────────── */

/**
 * 기동 요청 후 업로드까지 기다려 주는 임대 시간 — 앱 기동 대기 한도(15분)와 맞춘다.
 * 2026-12-29: 사진을 먼저 올려 두고 서버를 기다리는 흐름으로 바뀌어, 10분 45초 기동이 끝나기 전에
 *   임대가 만료돼(reap start_timeout) 서버가 꺼지는 일이 없도록 12분 → 15분으로 늘렸다.
 */
export const SPLAT_WAKE_LEASE_MS = 15 * 60 * 1000;
/** 업로드 요청이 들어온 뒤 임대 연장 */
export const SPLAT_UPLOAD_LEASE_MS = 5 * 60 * 1000;
/** 잡이 등록된 뒤 임대 연장 (잡이 활성이면 임대와 무관하게 끄지 않는다) */
export const SPLAT_JOB_LEASE_MS = 20 * 60 * 1000;
/** 잡 실패 뒤 재시도 여유 */
export const SPLAT_FAILURE_GRACE_MS = 5 * 60 * 1000;
/** 결과 보관 실패 뒤 앱이 결과를 볼 수 있게 남겨 두는 시간 */
export const SPLAT_ARCHIVE_FAIL_GRACE_MS = 15 * 60 * 1000;
/** 잡 행이 이 시간 넘게 갱신되지 않으면 '활성 잡'으로 보지 않는다 (서버 JOB_TIMEOUT 35분 + 여유) */
export const SPLAT_ACTIVE_JOB_STALE_MS = 50 * 60 * 1000;
/**
 * 2026-12-29(컨테이너 재시작 생존 — 잡 465bac7d… 유실 사고):
 *  · 활성 잡이 이만큼(5분) 넘게 진전(updated_at 갱신)이 없으면 진행이 멈춘 것으로 보고 failed 로 넘긴다.
 *    (reap 이 1분마다 활성 잡의 updated_at 을 갱신하므로, 5분 미갱신 = GPU 확인이 5분 내내 안 됐다는 뜻)
 *  · GPU 가 새 인스턴스를 띄우는 중(pending/deploying/running 인데 /health 전)이면 자동 재시작 기회를 위해
 *    이만큼(20분)까지는 기다린다. 새 인스턴스가 ready 가 되는 순간 GPU 에 그 잡이 없으면
 *    D1 에 남겨 둔 원본 사진으로 같은 잡을 자동으로 다시 맡긴다(recoverLostJob).
 *  · 잡 생성 뒤 이만큼(45분)이 지났거나 자동 재시작을 SPLAT_JOB_RECOVER_MAX 번 했으면 failed.
 */
export const SPLAT_JOB_STALL_MS = 5 * 60 * 1000;
/** GPU 가 기동하는 동안 열려 있는 업로드 세션의 만료를 기동 임대 끝 + 이 여유까지 늘려 둔다 (2026-12-29) */
export const SPLAT_UPLOAD_WAKE_GRACE_MS = 5 * 60 * 1000;
/** reap 한 번에 서버가 대신 commit 하는 업로드 최대 건수 (GPU 는 한 번에 한 잡) */
export const SPLAT_AUTO_COMMIT_PER_REAP = 1;
export const SPLAT_JOB_BOOT_WAIT_MS = 20 * 60 * 1000;
export const SPLAT_JOB_RECOVER_MAX_AGE_MS = 45 * 60 * 1000;
export const SPLAT_JOB_RECOVER_MAX = 2;
/** 자동 재시작 제출 잠금 — GPU 업로드 타임아웃(120s) 보다 넉넉히 */
export const SPLAT_RECOVER_LOCK_MS = 150 * 1000;
/** 방금 등록한 잡이 GPU 목록에 아직 안 보일 수 있는 틈 — 이 안에는 not_found 여도 실패로 보지 않는다 */
export const SPLAT_JOB_NEW_GRACE_MS = 20 * 1000;

/** 잡 실패 error 문구 — D1 splat_jobs.error 에 남기고 앱·관리자 화면이 사람 말로 읽는다 */
export const SPLAT_ERROR_LOST =
  '3D 복원 서버가 다시 시작되면서 하던 작업이 사라졌어요. 다시 시도해 주세요.';
export const SPLAT_ERROR_RECOVER_LIMIT =
  '3D 복원 서버가 여러 번 다시 시작돼 작업을 이어 가지 못했어요. 다시 시도해 주세요.';
export const SPLAT_ERROR_LOST_OLD =
  '3D 복원 서버가 오래 응답하지 않아 작업을 멈췄어요. 다시 시도해 주세요.';
export const SPLAT_ERROR_STALLED =
  '3D 복원 서버가 5분 넘게 응답하지 않아 작업을 멈췄어요. 다시 시도해 주세요.';
export const SPLAT_ERROR_RECOVER_SUBMIT =
  '3D 복원 서버가 다시 시작된 뒤 작업을 다시 보내지 못했어요. 다시 시도해 주세요.';
/** start 요청 직후 Salad 상태 반영 지연으로 'stopped' 로 보일 때 'starting' 으로 간주하는 시간 */
export const SPLAT_START_PROPAGATION_MS = 60 * 1000;
/** stop 요청 뒤 stopping 으로 보여 주는 시간 */
export const SPLAT_STOPPING_GRACE_MS = 120 * 1000;
/** 예상 기동 시간 (4~7분) — UI 표시용 */
export const SPLAT_ETA_MIN_SEC = 240;
export const SPLAT_ETA_MAX_SEC = 420;
export const SPLAT_HEALTH_TIMEOUT_MS = 2500;
export const SPLAT_SALAD_TIMEOUT_MS = 8000;

/* ───────────────────────── SaladCloud API ───────────────────────── */

export interface SaladConfig {
  apiKey: string;
  base: string;
  org: string;
  project: string;
  group: string;
}

/** SaladCloud Public API 설정 — SALAD_API_KEY 가 없으면 null (자동 전원 기능만 꺼진다) */
export function saladConfig(env: Env): SaladConfig | null {
  const apiKey = String(env.SALAD_API_KEY ?? '').trim();
  if (!apiKey) return null;
  const base = String(env.SALAD_API_BASE ?? 'https://api.salad.com/api/public').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+/i.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(base)) return null;
  return {
    apiKey,
    base,
    org: String(env.SALAD_ORG ?? 'laim').trim() || 'laim',
    project: String(env.SALAD_PROJECT ?? 'default').trim() || 'default',
    group: String(env.SALAD_GROUP ?? 'laim-splat-gpu').trim() || 'laim-splat-gpu',
  };
}

export function saladGroupUrl(cfg: SaladConfig, suffix = ''): string {
  return `${cfg.base}/organizations/${encodeURIComponent(cfg.org)}/projects/${encodeURIComponent(cfg.project)}/containers/${encodeURIComponent(cfg.group)}${suffix}`;
}

interface SaladResponse {
  ok: boolean;
  status: number;
  body: Record<string, unknown> | null;
}

async function saladRequest(cfg: SaladConfig, method: 'GET' | 'POST', suffix = ''): Promise<SaladResponse> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), SPLAT_SALAD_TIMEOUT_MS) : null;
  try {
    const res = await fetch(saladGroupUrl(cfg, suffix), {
      method,
      headers: { 'Salad-Api-Key': cfg.apiKey, Accept: 'application/json' },
      signal: controller?.signal,
    });
    let body: Record<string, unknown> | null = null;
    if (method === 'GET') {
      try {
        body = (await res.json()) as Record<string, unknown>;
      } catch {
        body = null;
      }
    }
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Salad 컨테이너 그룹 상태 문자열 (pending · deploying · running · stopped · succeeded · failed) */
export async function saladGroupStatus(cfg: SaladConfig): Promise<{ ok: boolean; status: string | null; httpStatus: number }> {
  const res = await saladRequest(cfg, 'GET');
  if (!res.ok || !res.body) return { ok: false, status: null, httpStatus: res.status };
  const cs = (res.body.current_state ?? {}) as Record<string, unknown>;
  const status = typeof cs.status === 'string' ? cs.status : null;
  return { ok: true, status, httpStatus: res.status };
}

/* ───────────────────────── GPU 게이트웨이 헬스 · 업로드 준비 확인 ───────────────────────── */

/**
 * 업로드·commit 전에 GPU 가 떠 있는지 확인하고, 꺼져 있으면 자동으로 켠다.
 *  · ready  → { ready: true }
 *  · 기동 중 → { ready: false } — 호출 쪽이 503 splat_waking 응답(앱이 폴링하며 이어서 올림)을 만든다
 *  · 자동 전원 불가·기동 실패 → ApiError throw (기존 POST /api/splat/jobs 와 같은 상태·코드)
 */
export async function ensureGpuReadyForUpload(env: Env, cfg: SplatConfig): Promise<{ ready: true } | { ready: false; view: SplatServerView }> {
  const health = await checkGatewayHealth(cfg);
  if (health.ok) return { ready: true };
  const view = await ensureAwake(env, cfg);
  if (view.state === 'ready') return { ready: true };
  if (view.state === 'unavailable') {
    throw new ApiError(503, 'splat_power_unavailable', '3D 서버가 꺼져 있고 자동으로 켤 수 없어요. 잠시 후 다시 시도해 주세요.');
  }
  if (view.state === 'failed') {
    throw new ApiError(502, 'splat_wake_failed', '3D 서버를 켜지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  return { ready: false, view };
}

/** GPU 가 기동 중일 때 돌려주는 503 splat_waking 본문 (기존 jobs 프록시와 같은 모양) */
export function splatWakingBody(view: SplatServerView): Record<string, unknown> {
  return {
    ok: false,
    code: 'splat_waking',
    error: '3D 서버를 켜고 있어요. 보통 4~7분 걸려요. 준비되면 자동으로 이어서 올려요.',
    state: view.state,
    elapsed_sec: view.elapsedSec,
    eta_min_sec: view.etaMinSec,
    eta_max_sec: view.etaMaxSec,
    retry_after_sec: 5,
  };
}

export async function checkGatewayHealth(cfg: SplatConfig): Promise<{ ok: boolean; checkedAt: number }> {
  const checkedAt = Date.now();
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), SPLAT_HEALTH_TIMEOUT_MS) : null;
    try {
      const res = await fetch(`${cfg.baseUrl}/health`, {
        headers: { Accept: 'application/json' },
        signal: controller?.signal,
      });
      if (!res.ok) return { ok: false, checkedAt };
      const data = (await res.json().catch(() => null)) as { ok?: unknown } | null;
      return { ok: !!data && data.ok === true, checkedAt };
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return { ok: false, checkedAt };
  }
}

export type UpstreamJobResult =
  | { kind: 'ok'; data: Record<string, unknown> }
  | { kind: 'not_found' }
  | { kind: 'error'; status: number };

/** GPU 서버의 잡 상태 (GET {base}/jobs/{id}) */
export async function fetchUpstreamJobStatus(cfg: SplatConfig, jobId: string): Promise<UpstreamJobResult> {
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    try {
      const res = await fetch(`${cfg.baseUrl}/jobs/${jobId}`, {
        headers: { Accept: 'application/json' },
        signal: controller?.signal,
      });
      if (res.status === 404) return { kind: 'not_found' };
      if (!res.ok) return { kind: 'error', status: res.status };
      const data = (await res.json()) as Record<string, unknown>;
      return { kind: 'ok', data };
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return { kind: 'error', status: 0 };
  }
}

/* ───────────────────────── D1 스키마 (lazy) ───────────────────────── */

let ensured = false;

export async function ensureSplatSchema(db: D1Database): Promise<void> {
  if (ensured || !db) return;
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS splat_server (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          state TEXT NOT NULL DEFAULT 'stopped',
          awake_at INTEGER,
          ready_at INTEGER,
          last_activity_at INTEGER,
          lease_until INTEGER NOT NULL DEFAULT 0,
          stop_requested_at INTEGER,
          stop_reason TEXT,
          updated_at INTEGER NOT NULL
        )`,
      )
      .run();
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS splat_jobs (
          job_id TEXT PRIMARY KEY,
          status TEXT NOT NULL DEFAULT 'queued',
          quality TEXT NOT NULL DEFAULT '',
          frames INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          finished_at INTEGER,
          stored_at INTEGER,
          archive_started_at INTEGER,
          error TEXT,
          owner_user_id TEXT,
          notified_at INTEGER
        )`,
      )
      .run();
    // 이미 만들어진 splat_jobs 에도 소유자 · 완성 알림 표시 컬럼을 보강한다 (2026-12-28 · migrations/0021)
    await ensureSplatJobColumns(db);
    try {
      await db.prepare('CREATE INDEX IF NOT EXISTS idx_splat_jobs_owner ON splat_jobs(owner_user_id, created_at DESC)').run();
    } catch {
      /* 인덱스는 있으면 좋은 정도 */
    }
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_splat_jobs_status ON splat_jobs(status, updated_at)').run();
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS splat_results (
          job_id TEXT PRIMARY KEY,
          splat_bytes INTEGER NOT NULL DEFAULT 0,
          ply_bytes INTEGER NOT NULL DEFAULT 0,
          gaussians INTEGER,
          storage TEXT NOT NULL DEFAULT '',
          splat_chunks INTEGER NOT NULL DEFAULT 0,
          ply_chunks INTEGER NOT NULL DEFAULT 0,
          stored_at INTEGER NOT NULL
        )`,
      )
      .run();
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS splat_result_chunks (
          job_id TEXT NOT NULL,
          format TEXT NOT NULL,
          seq INTEGER NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (job_id, format, seq)
        )`,
      )
      .run();
    // 나눠 올리기(chunked upload) 스테이징 — 2026-12-28 (functions/_lib/splatUpload.ts)
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS splat_uploads (
          upload_id TEXT PRIMARY KEY,
          quality TEXT NOT NULL DEFAULT 'standard',
          state TEXT NOT NULL DEFAULT 'open',
          frame_count INTEGER NOT NULL DEFAULT 0,
          total_bytes INTEGER NOT NULL DEFAULT 0,
          job_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          commit_started_at INTEGER,
          owner_user_id TEXT
        )`,
      )
      .run();
    // 이미 만들어진 splat_uploads 에도 세션 주인 컬럼을 보강한다 (2026-12-29 · 서버 자동 commit 완성 푸시용 · migrations/0025)
    await ensureSplatUploadColumns(db);
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS splat_upload_frames (
          upload_id TEXT NOT NULL,
          frame_index INTEGER NOT NULL,
          name TEXT NOT NULL DEFAULT '',
          mime TEXT NOT NULL DEFAULT 'image/jpeg',
          bytes INTEGER NOT NULL DEFAULT 0,
          parts INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (upload_id, frame_index)
        )`,
      )
      .run();
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS splat_upload_parts (
          upload_id TEXT NOT NULL,
          frame_index INTEGER NOT NULL,
          seq INTEGER NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (upload_id, frame_index, seq)
        )`,
      )
      .run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_splat_uploads_updated ON splat_uploads(updated_at)').run();
    ensured = true;
  } catch (err) {
    console.warn('[splatPower] ensure schema failed:', err instanceof Error ? err.message : err);
  }
}

/* ───────────────────────── D1 행 도우미 ───────────────────────── */

export interface SplatServerRow {
  id: number;
  state: string;
  awake_at: number | null;
  ready_at: number | null;
  last_activity_at: number | null;
  lease_until: number;
  stop_requested_at: number | null;
  stop_reason: string | null;
  updated_at: number;
}

export interface SplatJobRow {
  job_id: string;
  status: string;
  quality: string;
  frames: number;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
  stored_at: number | null;
  archive_started_at: number | null;
  error: string | null;
  /** 로그인 토큰이 있던 잡 생성·커밋 요청의 회원 id (익명이면 null) */
  owner_user_id?: string | null;
  /** 완성 푸시를 보낸 시각 — 한 번만 보내기 위한 표시 */
  notified_at?: number | null;
  /** GPU 서버 쪽 잡 id — 컨테이너가 바뀌어 같은 잡을 다시 맡겼을 때 app job_id 와 달라진다 (NULL 이면 job_id 와 같다) */
  gpu_job_id?: string | null;
  /** 자동 재시작(재제출) 횟수 */
  recover_count?: number | null;
  /** 자동 재시작 제출 잠금 시각 (동시 제출 방지) */
  recover_started_at?: number | null;
}

/** splat_jobs 에 소유자 · 완성 알림 표시 컬럼을 안전하게 보강한다 */
async function ensureSplatJobColumns(db: D1Database): Promise<void> {
  try {
    const res = await db.prepare('PRAGMA table_info(splat_jobs)').all<{ name: string }>();
    const names = new Set((res.results ?? []).map((c) => c.name));
    for (const [name, def] of [
      ['owner_user_id', 'TEXT'],
      ['notified_at', 'INTEGER'],
      ['gpu_job_id', 'TEXT'],
      ['recover_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['recover_started_at', 'INTEGER'],
    ] as [string, string][]) {
      if (names.has(name)) continue;
      try {
        await db.prepare(`ALTER TABLE splat_jobs ADD COLUMN ${name} ${def}`).run();
      } catch {
        /* 다른 요청이 먼저 추가했을 수 있다 */
      }
    }
  } catch {
    /* 테이블이 없으면 지금 막 만든 뒤라 무시 */
  }
}

/** splat_uploads 에 세션 주인(owner_user_id) 컬럼을 안전하게 보강한다 — 이미 있는 테이블은 그대로 둔다 */
async function ensureSplatUploadColumns(db: D1Database): Promise<void> {
  try {
    const res = await db.prepare('PRAGMA table_info(splat_uploads)').all<{ name: string }>();
    const names = new Set((res.results ?? []).map((c) => c.name));
    if (names.has('owner_user_id')) return;
    try {
      await db.prepare('ALTER TABLE splat_uploads ADD COLUMN owner_user_id TEXT').run();
    } catch {
      /* 다른 요청이 먼저 추가했을 수 있다 */
    }
  } catch {
    /* 테이블이 없으면 지금 막 만든 뒤라 무시 */
  }
}

function newServerRow(now: number): SplatServerRow {
  return {
    id: 1,
    state: 'stopped',
    awake_at: null,
    ready_at: null,
    last_activity_at: null,
    lease_until: 0,
    stop_requested_at: null,
    stop_reason: null,
    updated_at: now,
  };
}

export async function readServerRow(db: D1Database): Promise<SplatServerRow | null> {
  try {
    const row = await db.prepare('SELECT * FROM splat_server WHERE id = 1').first<SplatServerRow>();
    return row ?? null;
  } catch {
    return null;
  }
}

async function saveServerRow(db: D1Database, row: SplatServerRow): Promise<void> {
  row.updated_at = row.updated_at || Date.now();
  await db
    .prepare(
      `INSERT INTO splat_server (id, state, awake_at, ready_at, last_activity_at, lease_until, stop_requested_at, stop_reason, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         state = excluded.state, awake_at = excluded.awake_at, ready_at = excluded.ready_at,
         last_activity_at = excluded.last_activity_at, lease_until = excluded.lease_until,
         stop_requested_at = excluded.stop_requested_at, stop_reason = excluded.stop_reason,
         updated_at = excluded.updated_at`,
    )
    .bind(
      row.state,
      row.awake_at,
      row.ready_at,
      row.last_activity_at,
      row.lease_until,
      row.stop_requested_at,
      row.stop_reason,
      row.updated_at,
    )
    .run();
}

export async function getJobRow(db: D1Database, jobId: string): Promise<SplatJobRow | null> {
  try {
    const row = await db.prepare('SELECT * FROM splat_jobs WHERE job_id = ?').bind(jobId).first<SplatJobRow>();
    return row ?? null;
  } catch {
    return null;
  }
}

export async function ensureJobRow(db: D1Database, jobId: string, now: number): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT OR IGNORE INTO splat_jobs (job_id, status, quality, frames, created_at, updated_at) VALUES (?, 'running', '', 0, ?, ?)`,
      )
      .bind(jobId, now, now)
      .run();
  } catch {
    /* schema 미생성 등 — 무시 */
  }
}

/** GPU 서버에 물을 때 쓰는 잡 id — 자동 재시작으로 다시 맡긴 잡이면 gpu_job_id, 아니면 앱이 아는 job_id */
export function gpuJobIdOf(job: SplatJobRow | null | undefined, jobId: string): string {
  const g = job?.gpu_job_id;
  return typeof g === 'string' && /^[0-9a-f]{24}$/.test(g) ? g : jobId;
}

export interface JobPatch {
  status?: string;
  updated_at?: number;
  finished_at?: number | null;
  stored_at?: number | null;
  error?: string | null;
}

export async function updateJobRow(db: D1Database, jobId: string, patch: JobPatch): Promise<void> {
  try {
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (patch.status !== undefined) {
      sets.push('status = ?');
      vals.push(patch.status);
    }
    if (patch.updated_at !== undefined) {
      sets.push('updated_at = ?');
      vals.push(patch.updated_at);
    }
    if (patch.finished_at !== undefined) {
      sets.push('finished_at = ?');
      vals.push(patch.finished_at);
    }
    if (patch.stored_at !== undefined) {
      sets.push('stored_at = ?');
      vals.push(patch.stored_at);
    }
    if (patch.error !== undefined) {
      sets.push('error = ?');
      vals.push(patch.error);
    }
    if (!sets.length) return;
    vals.push(jobId);
    await db.prepare(`UPDATE splat_jobs SET ${sets.join(', ')} WHERE job_id = ?`).bind(...vals).run();
  } catch {
    /* 무시 */
  }
}

/** 잡 등록 — POST /api/splat/jobs · /api/splat/uploads/:id/commit 성공 시
 *  ownerUserId: Authorization 토큰으로 확인한 회원 id (없으면 null — 익명 잡은 완성 푸시를 보내지 않는다) */
export async function recordJob(
  env: Env,
  input: { jobId: string; quality: string; frames: number; ownerUserId?: string | null; now?: number },
): Promise<void> {
  const now = input.now ?? Date.now();
  const db = env.DB;
  await ensureSplatSchema(db);
  try {
    await db
      .prepare(
        `INSERT INTO splat_jobs (job_id, status, quality, frames, owner_user_id, created_at, updated_at)
         VALUES (?, 'queued', ?, ?, ?, ?, ?)
         ON CONFLICT(job_id) DO UPDATE SET status = 'queued', quality = excluded.quality, frames = excluded.frames,
           owner_user_id = COALESCE(splat_jobs.owner_user_id, excluded.owner_user_id),
           updated_at = excluded.updated_at`,
      )
      .bind(input.jobId, input.quality, input.frames, input.ownerUserId ?? null, now, now)
      .run();
  } catch {
    /* 무시 */
  }
  const row = (await readServerRow(db)) ?? newServerRow(now);
  row.lease_until = Math.max(row.lease_until, now + SPLAT_JOB_LEASE_MS);
  row.last_activity_at = now;
  row.stop_requested_at = null;
  await saveServerRow(db, row);
}

/** 업로드가 들어온 순간 임대 연장 — 업로드 도중 reaper 가 끄지 않게 */
export async function touchUploadLease(env: Env, now: number = Date.now()): Promise<void> {
  const db = env.DB;
  await ensureSplatSchema(db);
  const row = (await readServerRow(db)) ?? newServerRow(now);
  row.lease_until = Math.max(row.lease_until, now + SPLAT_UPLOAD_LEASE_MS);
  row.last_activity_at = now;
  row.stop_requested_at = null;
  await saveServerRow(db, row);
}

/** 잡 실패 뒤 재시도 여유만 남기고 임대를 줄인다 */
export async function expireLeaseSoon(env: Env, until: number, now: number = Date.now()): Promise<void> {
  const db = env.DB;
  const row = (await readServerRow(db)) ?? newServerRow(now);
  row.lease_until = Math.max(now, Math.min(row.lease_until || until, until));
  row.last_activity_at = now;
  await saveServerRow(db, row);
}

export async function extendLease(env: Env, until: number, now: number = Date.now()): Promise<void> {
  const db = env.DB;
  const row = (await readServerRow(db)) ?? newServerRow(now);
  row.lease_until = Math.max(row.lease_until, until);
  await saveServerRow(db, row);
}

/** 활성(queued/running)이고 아직 신선한 잡 목록 */
export async function listActiveJobs(db: D1Database, now: number): Promise<SplatJobRow[]> {
  try {
    const res = await db
      .prepare("SELECT * FROM splat_jobs WHERE status IN ('queued','running') ORDER BY created_at ASC")
      .all<SplatJobRow>();
    return (res.results ?? []).filter((j) => now - Number(j.updated_at || 0) <= SPLAT_ACTIVE_JOB_STALE_MS);
  } catch {
    return [];
  }
}

/** 상태가 queued/running 인 모든 잡 (오래돼도 포함 — reap 이 정리한다) */
async function listOpenJobs(db: D1Database): Promise<SplatJobRow[]> {
  try {
    const res = await db
      .prepare("SELECT * FROM splat_jobs WHERE status IN ('queued','running') ORDER BY created_at ASC")
      .all<SplatJobRow>();
    return res.results ?? [];
  } catch {
    return [];
  }
}

/* ───────────────────────── 상태 보기 ───────────────────────── */

export type SplatServerState = 'ready' | 'starting' | 'stopping' | 'stopped' | 'failed' | 'unknown' | 'unavailable';

export interface SplatServerView {
  state: SplatServerState;
  autoPower: boolean;
  /** starting 일 때 기동 요청 이후 경과(초), 아니면 null */
  elapsedSec: number | null;
  etaMinSec: number;
  etaMaxSec: number;
  leaseUntil: number;
  leaseLeftSec: number;
  activeJobId: string | null;
  storage: SplatStoreKind;
  checkedAt: number;
}

export function emptyServerView(overrides: Partial<SplatServerView> = {}): SplatServerView {
  return {
    state: 'unavailable',
    autoPower: false,
    elapsedSec: null,
    etaMinSec: SPLAT_ETA_MIN_SEC,
    etaMaxSec: SPLAT_ETA_MAX_SEC,
    leaseUntil: 0,
    leaseLeftSec: 0,
    activeJobId: null,
    storage: 'none',
    checkedAt: Date.now(),
    ...overrides,
  };
}

function isStartishStatus(status: string | null): boolean {
  return status === 'pending' || status === 'deploying' || status === 'running';
}

/**
 * 지금 상태를 읽는다 (부수효과: 상태가 바뀌었으면 splat_server 행을 맞춰 둔다).
 *  · ready      : 게이트웨이 /health OK
 *  · starting   : Salad 그룹이 pending/deploying/running 이지만 아직 /health 전 (또는 start 직후 반영 지연)
 *  · stopping   : stop 요청 직후 내려가는 중
 *  · stopped    : 꺼져 있음
 *  · failed     : Salad 그룹이 failed
 *  · unknown    : Salad API 확인 실패
 *  · unavailable: 자동 전원(SALAD_API_KEY) 없음 + 안 떠 있음
 */
export async function getServerView(env: Env, cfg: SplatConfig, now: number = Date.now()): Promise<SplatServerView> {
  const db = env.DB;
  await ensureSplatSchema(db);
  const health = await checkGatewayHealth(cfg);
  const salad = saladConfig(env);
  let row = await readServerRow(db);
  let state: SplatServerState;

  if (health.ok) {
    state = 'ready';
    if (!row) {
      row = newServerRow(now);
      row.state = 'ready';
      row.ready_at = now;
      row.updated_at = now;
      await saveServerRow(db, row);
    } else if (row.state !== 'ready' || !row.ready_at || row.stop_requested_at !== null) {
      row.state = 'ready';
      row.ready_at = row.ready_at ?? now;
      row.stop_requested_at = null;
      row.updated_at = now;
      await saveServerRow(db, row);
    }
  } else if (!salad) {
    state = 'unavailable';
  } else {
    const g = await saladGroupStatus(salad);
    if (!g.ok) {
      state = 'unknown';
    } else if (isStartishStatus(g.status)) {
      if (row && row.stop_requested_at && now - row.stop_requested_at < SPLAT_STOPPING_GRACE_MS) state = 'stopping';
      else state = 'starting';
    } else if (g.status === 'stopped' || g.status === 'succeeded') {
      const justAsked =
        !!row &&
        row.state === 'starting' &&
        !!row.awake_at &&
        now - row.awake_at < SPLAT_START_PROPAGATION_MS &&
        !(row.stop_requested_at && row.stop_requested_at >= row.awake_at);
      state = justAsked ? 'starting' : 'stopped';
      if (state === 'stopped' && row && (row.state !== 'stopped' || row.lease_until !== 0)) {
        row.state = 'stopped';
        row.lease_until = 0;
        row.updated_at = now;
        await saveServerRow(db, row);
      }
    } else if (g.status === 'failed') {
      state = 'failed';
    } else {
      state = 'unknown';
    }
  }

  const active = await listActiveJobs(db, now);
  const leaseUntil = row?.lease_until ?? 0;
  const elapsedSec =
    state === 'starting' && row?.awake_at ? Math.max(0, Math.floor((now - row.awake_at) / 1000)) : null;

  return {
    state,
    autoPower: !!salad,
    elapsedSec,
    etaMinSec: SPLAT_ETA_MIN_SEC,
    etaMaxSec: SPLAT_ETA_MAX_SEC,
    leaseUntil,
    leaseLeftSec: Math.max(0, Math.ceil((leaseUntil - now) / 1000)),
    activeJobId: active.length ? active[0].job_id : null,
    storage: splatStoreKind(env),
    checkedAt: now,
  };
}

/* ───────────────────────── 켜기 ───────────────────────── */

/**
 * 필요하면 Salad start 를 걸고 현재 상태를 돌려준다 (idempotent).
 *  · 게이트웨이가 이미 OK → ready
 *  · 이미 기동 중(pending/deploying/running) → starting (임대는 비어 있을 때만 새로 잡는다 — 연타로 과금 시간이 늘지 않게)
 *  · 꺼져 있으면 start 호출 → starting (임대 = 지금 + 12분)
 */
export async function ensureAwake(env: Env, cfg: SplatConfig, now: number = Date.now()): Promise<SplatServerView> {
  const db = env.DB;
  await ensureSplatSchema(db);
  let row = (await readServerRow(db)) ?? newServerRow(now);

  const health = await checkGatewayHealth(cfg);
  if (health.ok) {
    row.state = 'ready';
    row.ready_at = row.ready_at ?? now;
    row.stop_requested_at = null;
    row.last_activity_at = now;
    if (row.lease_until < now) row.lease_until = now + SPLAT_WAKE_LEASE_MS;
    row.updated_at = now;
    await saveServerRow(db, row);
    return getServerView(env, cfg, now);
  }

  const salad = saladConfig(env);
  if (!salad) {
    return emptyServerView({ state: 'unavailable', autoPower: false, storage: splatStoreKind(env), checkedAt: now });
  }

  const g = await saladGroupStatus(salad);
  if (!g.ok) {
    throw new ApiError(502, 'splat_wake_failed', '3D 서버 상태를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  if (isStartishStatus(g.status)) {
    // 이미 켜지는 중 — 임대가 비어 있을 때만 새로 잡는다
    if (!row.awake_at || row.lease_until < now) {
      row.awake_at = row.awake_at ?? now;
      row.lease_until = now + SPLAT_WAKE_LEASE_MS;
    }
    row.state = 'starting';
    row.stop_requested_at = null;
    row.stop_reason = null;
    row.last_activity_at = now;
    row.updated_at = now;
    await saveServerRow(db, row);
    return getServerView(env, cfg, now);
  }

  if (g.status === 'failed') {
    row.state = 'failed';
    row.lease_until = 0;
    row.updated_at = now;
    await saveServerRow(db, row);
    return {
      ...emptyServerView({ state: 'failed', autoPower: true, storage: splatStoreKind(env), checkedAt: now }),
    };
  }

  // stopped / succeeded → start
  const startRes = await saladRequest(salad, 'POST', '/start');
  if (!startRes.ok) {
    // 동시에 다른 요청이 켰을 수 있다 — 한 번 더 상태를 본다
    const again = await saladGroupStatus(salad);
    if (!(again.ok && isStartishStatus(again.status))) {
      throw new ApiError(502, 'splat_wake_failed', '3D 서버를 켜지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
  }
  row.state = 'starting';
  row.awake_at = now;
  row.ready_at = null;
  row.lease_until = now + SPLAT_WAKE_LEASE_MS;
  row.stop_requested_at = null;
  row.stop_reason = null;
  row.last_activity_at = now;
  row.updated_at = now;
  await saveServerRow(db, row);
  return getServerView(env, cfg, now);
}

/* ───────────────────────── 끄기 ───────────────────────── */

export async function stopServer(
  env: Env,
  cfg: SplatConfig,
  reason: string,
  now: number = Date.now(),
): Promise<{ ok: boolean; reason: string; error?: string }> {
  const salad = saladConfig(env);
  if (!salad) return { ok: false, reason: 'no_power', error: 'salad_not_configured' };
  const res = await saladRequest(salad, 'POST', '/stop');
  const db = env.DB;
  const row = (await readServerRow(db)) ?? newServerRow(now);
  if (res.ok) {
    row.state = 'stopping';
    row.stop_requested_at = now;
    row.stop_reason = reason;
    row.lease_until = 0;
    row.updated_at = now;
    await saveServerRow(db, row);
    return { ok: true, reason };
  }
  return { ok: false, reason: 'salad_error', error: `salad_stop_${res.status}` };
}

export interface StopIdleResult {
  ok: boolean;
  reason: string;
  activeJobId?: string | null;
  error?: string;
}

/** 활성 잡이 하나도 없을 때만 끈다 — 잡이 실행 중이면 절대 끄지 않는다 */
export async function stopServerIfIdle(
  env: Env,
  cfg: SplatConfig,
  reason: string,
  now: number = Date.now(),
): Promise<StopIdleResult> {
  const db = env.DB;
  await ensureSplatSchema(db);
  const active = await listActiveJobs(db, now);
  if (active.length > 0) return { ok: false, reason: 'job_active', activeJobId: active[0].job_id };
  return stopServer(env, cfg, reason, now);
}

/* ───────────────────────── 완료된 잡 마무리 (보관 → 끄기) ───────────────────────── */

export interface FinalizeResult {
  stored: boolean;
  storage: SplatStoreKind;
  gaussians: number | null;
  stopped: boolean;
  error?: string;
}

export function extractGaussians(upstream: Record<string, unknown>): number | null {
  const result = (upstream.result && typeof upstream.result === 'object' ? upstream.result : null) as Record<
    string,
    unknown
  > | null;
  if (result && typeof result.gaussians === 'number') return result.gaussians as number;
  const meta = (upstream.meta && typeof upstream.meta === 'object' ? upstream.meta : null) as Record<
    string,
    unknown
  > | null;
  if (meta && typeof meta.gaussians === 'number') return meta.gaussians as number;
  return null;
}

/**
 * 복원이 끝난 잡의 마무리:
 *   1) 결과를 영구 보관소(R2 또는 D1 대체)에 올린다 — 동시 요청은 D1 잠금으로 한 번만
 *   2) 잡 행을 done 으로 표시
 *   3) 다른 활성 잡이 없으면 GPU 를 끈다 (보관에 성공했을 때만)
 *   4) 보관에 실패하면 15분만 남겨 두고 다시 시도/종료되게 한다
 */
export async function finalizeDoneJob(
  env: Env,
  cfg: SplatConfig,
  jobId: string,
  upstream: Record<string, unknown>,
  now: number = Date.now(),
  gpuJobId?: string,
): Promise<FinalizeResult> {
  const db = env.DB;
  await ensureSplatSchema(db);
  const gaussians = extractGaussians(upstream);
  const kind = splatStoreKind(env);
  const upstreamId = gpuJobIdOf({ gpu_job_id: gpuJobId ?? null } as SplatJobRow, jobId);

  let meta = await getStoredResultMeta(env, jobId);
  let archiveError: string | undefined;

  if (!meta && kind !== 'none') {
    await ensureJobRow(db, jobId, now);
    const existingRow = await getJobRow(db, jobId);
    const lockOk = !!(existingRow && existingRow.stored_at === null);
    let won = false;
    if (lockOk) {
      const lock = await db
        .prepare(
          `UPDATE splat_jobs SET archive_started_at = ?, updated_at = ?
           WHERE job_id = ? AND stored_at IS NULL AND (archive_started_at IS NULL OR archive_started_at < ?)`,
        )
        .bind(now, now, jobId, now - SPLAT_ARCHIVE_LOCK_MS)
        .run();
      won = (lock.meta?.changes ?? 0) > 0;
    }
    if (won) {
      const res = await archiveJobResult(env, cfg, jobId, gaussians, now, upstreamId);
      if (res.ok) {
        meta = await getStoredResultMeta(env, jobId);
      } else {
        archiveError = res.error ?? 'archive_failed';
        await db
          .prepare('UPDATE splat_jobs SET archive_started_at = NULL, updated_at = ? WHERE job_id = ?')
          .bind(now, jobId)
          .run();
      }
    } else {
      // 다른 요청이 보관 중 — 지금까지 끝난 게 있으면 집어 간다
      meta = await getStoredResultMeta(env, jobId);
    }
  }

  const stored = !!meta;
  // 보관에 성공했을 때만 stored_at 을 적는다 (다른 요청이 막 보관을 끝낸 순간 stored_at 을 지우지 않게)
  const donePatch: JobPatch = {
    status: 'done',
    finished_at: now,
    updated_at: now,
    error: archiveError ? `archive:${archiveError}` : null,
  };
  if (stored) donePatch.stored_at = now;
  await updateJobRow(db, jobId, donePatch);

  if (!stored) {
    // 보관하지 못했다 — 앱이 결과를 바로 볼 수 있게 잠시만 유지한 뒤 정리하게 둔다
    // (원본 사진도 아직 지우지 않는다 — 다시 받아 볼 기회가 남았다)
    await extendLease(env, now + SPLAT_ARCHIVE_FAIL_GRACE_MS, now);
    return { stored: false, storage: meta?.storage ?? kind, gaussians, stopped: false, error: archiveError };
  }

  // 보관 성공 — 이제서야 원본 사진(D1 스테이징)을 지운다 (2026-12-29 · 결과 보관 뒤에만 입력을 지운다)
  await releaseStagingForJob(db, jobId, now);

  // 보관 성공 — 이 잡을 만든 로그인 회원에게 완성 푸시·알림을 한 번만 보낸다 (폴링·cron 동시 진입 대비 원자적 선점)
  await notifySplatDoneOnce(env, jobId, now);

  const stopRes = await stopServerIfIdle(env, cfg, 'job_done', now);
  return { stored: true, storage: meta?.storage ?? kind, gaussians, stopped: stopRes.ok };
}

/**
 * 3D 스캔 완성 알림 — 앱이 닫혀 있어도 cron 이 잡을 마무리하면 푸시가 간다.
 *  · notified_at 이 아직 NULL 일 때만 원자적으로 선점해 기록한다 → 두 번 울리지 않는다
 *  · owner_user_id 가 없는 익명 잡은 보내지 않는다
 *  · 푸시·알림 실패는 잡 완성 처리를 막지 않는다
 */
export async function notifySplatDoneOnce(env: Env, jobId: string, now: number = Date.now()): Promise<boolean> {
  try {
    const db = env.DB;
    const row = await getJobRow(db, jobId);
    if (!row || !row.owner_user_id || row.notified_at) return false;
    const claim = await db
      .prepare('UPDATE splat_jobs SET notified_at = ? WHERE job_id = ? AND notified_at IS NULL AND owner_user_id IS NOT NULL')
      .bind(now, jobId)
      .run();
    if ((claim.meta?.changes ?? 0) <= 0) return false;
    const ownerId = row.owner_user_id;
    const title = '3D 스캔이 완성됐어요';
    const bodyText = '지금 열어 확인해 보세요';
    try {
      await noticeStmt(db, ownerId, 'system', title, bodyText, now, `/tools?tool=scan&t=${jobId}`).run();
    } catch {
      /* 알림함 기록 실패 — 푸시는 계속 */
    }
    await sendPushToUser(env, ownerId, {
      title,
      body: bodyText,
      data: { type: 'splat', jobId },
    });
    return true;
  } catch {
    return false;
  }
}

/* ───────────────────── 실패 처리 · 잡 유실 자동 재시작 (2026-12-29) ───────────────────── */

/**
 * 잡을 실패로 끝내고 원본 사진(D1 스테이징)을 지운다.
 *  · error 는 SPLAT_ERROR_MAX_CHARS 로 잘라 D1 splat_jobs.error 에 남긴다.
 */
export async function failSplatJob(db: D1Database, jobId: string, now: number, error: string): Promise<void> {
  await updateJobRow(db, jobId, {
    status: 'failed',
    finished_at: now,
    updated_at: now,
    error: String(error || 'failed').slice(0, SPLAT_ERROR_MAX_CHARS),
  });
  await releaseStagingForJob(db, jobId, now);
}

export interface RecoverResult {
  /** resumed: 같은 잡을 새 GPU 잡으로 다시 맡김 · wait: 다른 요청이 제출 중(또는 일시 오류 — 다음 주기) · failed: 복구 불가 */
  action: 'resumed' | 'wait' | 'failed';
  error?: string;
  gpuJobId?: string;
}

/**
 * GPU 컨테이너가 바뀌어 잡이 사라졌을 때(ready 인데 GPU 가 404) D1 에 남겨 둔 원본 사진으로
 * 같은 잡을 다시 맡긴다 — 앱이 보고 있는 job_id 는 그대로 두고, GPU 쪽 새 잡 id 를 gpu_job_id 에 적는다.
 *  · 잡마다 최대 SPLAT_JOB_RECOVER_MAX 번 · 생성 뒤 SPLAT_JOB_RECOVER_MAX_AGE_MS 안에서만
 *  · 원본이 없거나(구버전 commit · 통째 업로드 경로 · 이미 지움) 한도를 넘으면 failed
 *  · 동시 호출(앱 폴링 + cron)은 splat_jobs.recover_started_at 잠금으로 하나만 제출한다
 */
export async function recoverLostJob(
  env: Env,
  cfg: SplatConfig,
  job: SplatJobRow,
  now: number = Date.now(),
): Promise<RecoverResult> {
  const db = env.DB;
  const jobId = job.job_id;
  const age = now - Number(job.created_at || 0);
  const recoverCount = Number(job.recover_count || 0);

  if (recoverCount >= SPLAT_JOB_RECOVER_MAX) return { action: 'failed', error: SPLAT_ERROR_RECOVER_LIMIT };
  if (age > SPLAT_JOB_RECOVER_MAX_AGE_MS) return { action: 'failed', error: SPLAT_ERROR_LOST_OLD };

  const upload = await getCommittedUploadForJob(db, jobId);
  if (!upload) return { action: 'failed', error: SPLAT_ERROR_LOST };
  const frames = await listSplatUploadFrames(db, upload.upload_id).catch(() => []);
  if (!frames.length) return { action: 'failed', error: SPLAT_ERROR_LOST };

  // 제출 잠금 + 시도 횟수 증가 (한 번 잡은 뒤 실패해도 차감하지 않아 무한 반복을 막는다)
  let won = false;
  try {
    const lock = await db
      .prepare(
        `UPDATE splat_jobs SET recover_started_at = ?, recover_count = COALESCE(recover_count, 0) + 1, updated_at = ?
         WHERE job_id = ? AND COALESCE(recover_count, 0) < ?
           AND (recover_started_at IS NULL OR recover_started_at < ?)`,
      )
      .bind(now, now, jobId, SPLAT_JOB_RECOVER_MAX, now - SPLAT_RECOVER_LOCK_MS)
      .run();
    won = Number(lock.meta?.changes ?? 0) > 0;
  } catch {
    won = false;
  }
  if (!won) {
    const cur = await getJobRow(db, jobId);
    const curCount = Number(cur?.recover_count || 0);
    const locked = !!cur?.recover_started_at && now - Number(cur.recover_started_at) < SPLAT_RECOVER_LOCK_MS;
    if (curCount >= SPLAT_JOB_RECOVER_MAX && !locked) return { action: 'failed', error: SPLAT_ERROR_RECOVER_LIMIT };
    return { action: 'wait' };
  }

  try {
    const quality = normalizeSplatQuality(upload.quality || job.quality);
    const out = await buildStagedUploadForm(db, upload.upload_id, frames, quality);
    const submitted = await submitSplatJobToGpu(cfg, out);
    const t = Date.now();
    await db
      .prepare(
        `UPDATE splat_jobs SET gpu_job_id = ?, status = 'queued', updated_at = ?, finished_at = NULL, error = NULL, recover_started_at = NULL
         WHERE job_id = ?`,
      )
      .bind(submitted.jobId, t, jobId)
      .run();
    try {
      await extendCommittedUpload(db, upload.upload_id, t);
    } catch {
      /* 기한 연장 실패는 복구를 막지 않는다 */
    }
    await extendLease(env, t + SPLAT_JOB_LEASE_MS, t);
    return { action: 'resumed', gpuJobId: submitted.jobId };
  } catch (err) {
    // 제출 실패 — 잠금만 풀어 다음 주기에 다시 시도 (시도 횟수는 이미 올라가 한도 안에서만)
    try {
      await db.prepare('UPDATE splat_jobs SET recover_started_at = NULL WHERE job_id = ?').bind(jobId).run();
    } catch {
      /* 무시 */
    }
    const code = err instanceof ApiError ? err.code : '';
    if (code === 'splat_busy' || code === 'splat_unreachable' || code === 'splat_upstream_error') {
      return { action: 'wait' };
    }
    return { action: 'failed', error: SPLAT_ERROR_RECOVER_SUBMIT };
  }
}

/* ───────────────────── 서버 자동 commit (2026-12-29 · GPU ready 뒤 앱이 백그라운드여서 잡이 안 만들어진 사고) ───────────────────── */

export interface AutoCommitResult {
  /** submitted: 잡을 보냈다 · none: 올려 둔 업로드 없음 · wait: 다른 요청이 잠김(또는 일시 오류 — 다음 주기) · failed: 보내지 못해 스테이징을 버렸다 */
  action: 'submitted' | 'none' | 'wait' | 'failed';
  uploadId?: string;
  jobId?: string;
  error?: string;
}

/**
 * GPU 가 ready 인데 앱 폴링이 멈춰(백그라운드) 아무도 commit 하지 못한 업로드 세션을, 서버(reap cron)가 대신 commit 한다.
 *  · 앱의 commit(POST /api/splat/uploads/:id/commit)과 같은 경로 — claimSplatUploadCommit 으로 동시 제출을 막고,
 *    buildStagedUploadForm → submitSplatJobToGpu → recordJob → markSplatUploadCommitted.
 *  · 잡 주인은 업로드 세션에 기억해 둔 owner_user_id 를 그대로 물려준다 (완성 푸시·알림이 앱이 열려 있든 아니든 가도록).
 *  · GPU 에 닿지 못했거나( splat_unreachable) 바빠( splat_busy) 거절되면 잠금만 풀고 스테이징을 남긴다 — 다음 주기 재시도.
 *  · 그 밖의 실패(조각이 비거나 GPU 가 4xx/5xx 로 거절)는 commit.ts 와 같은 규칙으로 스테이징을 버린다 —
 *    앱이 나중에 commit 하면 404 upload_not_found 를 받고 기기 프레임으로 다시 올린다.
 */
export async function autoCommitStagedUploads(env: Env, cfg: SplatConfig, now: number = Date.now()): Promise<AutoCommitResult> {
  const db = env.DB;
  const uploads = await listOpenSplatUploadsForCommit(db, now, SPLAT_AUTO_COMMIT_PER_REAP);
  if (!uploads.length) return { action: 'none' };
  const upload = uploads[0];
  const uploadId = upload.upload_id;
  const frames = await listSplatUploadFrames(db, uploadId).catch(() => []);
  if (!frames.length) return { action: 'none' };

  if (!(await claimSplatUploadCommit(db, uploadId, now))) return { action: 'wait', uploadId };

  try {
    const quality = normalizeSplatQuality(upload.quality);
    const out = await buildStagedUploadForm(db, uploadId, frames, quality);
    const submitted = await submitSplatJobToGpu(cfg, out);
    const t = Date.now();
    await recordJob(env, {
      jobId: submitted.jobId,
      quality,
      frames: frames.length,
      ownerUserId: upload.owner_user_id ?? null,
      now: t,
    });
    await markSplatUploadCommitted(db, uploadId, submitted.jobId, t, upload.owner_user_id ?? null);
    return { action: 'submitted', uploadId, jobId: submitted.jobId };
  } catch (err) {
    const code = err instanceof ApiError ? err.code : '';
    if (code === 'splat_unreachable' || code === 'splat_busy') {
      // 일시 오류 — 잠금만 풀고 스테이징은 남긴다 (다음 reap 에서 다시)
      await releaseSplatUploadCommit(db, uploadId, Date.now());
      return { action: 'wait', uploadId, error: code };
    }
    // 조각이 비거나 GPU 가 4xx/5xx 로 거절 — commit.ts 와 같은 규칙으로 스테이징을 버린다
    await abortSplatUpload(db, uploadId);
    return { action: 'failed', uploadId, error: code || 'auto_commit_failed' };
  }
}

/* ───────────────────────── 유휴 자동 끄기 (reap) ───────────────────────── */

export interface ReapResult {
  ok: boolean;
  action: 'stopped' | 'kept' | 'skipped';
  reason: string;
  state: SplatServerState;
  activeJobId?: string | null;
  archived?: string[];
  /** 서버가 대신 commit 한 잡 id — 이번 reap 이 올려 둔 업로드 세션을 GPU 로 보냈다 */
  autoCommitted?: string | null;
  error?: string;
}

/**
 * Worker(laim-ws) cron 이 1분마다 부르는 유휴 정리.
 *  · 활성 잡이 있고 GPU 가 응답하면 잡 상태를 최신으로 맞추고(완료면 보관) 절대 끄지 않는다
 *  · GPU 가 ready 면 활성 잡이 없어도 splat_server 에 ready · ready_at 를 남긴다 (2026-12-29 — 전에는 starting 으로 남았다)
 *  · GPU 가 ready 이고 활성 잡이 없을 때, 열려 있는 업로드 세션(state='open' · frame_count>0 · 만료 전)이 있으면
 *    앱 폴링을 기다리지 않고 서버가 대신 commit 한다 (autoCommitStagedUploads) — 앱이 백그라운드라 잡이 안 만들어지는 사고 방지
 *  · GPU 가 기동하는 동안에는 열려 있는 업로드 세션의 만료를 기동 임대 끝 + 여유까지 늘려 둔다
 *  · 활성 잡이 없고 임대가 만료됐으면 stop
 *  · 기동 중인데 임대(15분)가 지났으면 stop (start_timeout)
 */
export async function reapSplatServer(env: Env, now: number = Date.now()): Promise<ReapResult> {
  const cfg = splatConfig(env);
  if (!cfg) return { ok: false, action: 'skipped', reason: 'not_configured', state: 'unknown' };
  const db = env.DB;
  await ensureSplatSchema(db);

  const health = await checkGatewayHealth(cfg);
  const ready = health.ok;
  const archived: string[] = [];
  let activeJobId: string | null = null;
  let row = await readServerRow(db);

  // GPU 가 지금 새 인스턴스를 띄우는 중인지 (잡 유실 자동 복구를 기다려 줄지 판단)
  let booting = false;
  if (!ready) {
    const salad = saladConfig(env);
    if (salad) {
      const g = await saladGroupStatus(salad);
      booting = !!(g.ok && isStartishStatus(g.status));
    }
  }

  const openJobs = await listOpenJobs(db);
  for (const job of openJobs) {
    const gpuId = gpuJobIdOf(job, job.job_id);
    const jobAge = now - Number(job.created_at || 0);
    const idleMs = now - Number(job.updated_at || 0);
    if (ready) {
      const st = await fetchUpstreamJobStatus(cfg, gpuId);
      if (st.kind === 'ok') {
        const status = typeof st.data.status === 'string' ? st.data.status : '';
        if (status === 'done') {
          const fin = await finalizeDoneJob(env, cfg, job.job_id, st.data, now, gpuId);
          if (fin.stored) archived.push(job.job_id);
          else if (!activeJobId) activeJobId = job.job_id; // 보관 실패 — 아직 끝난 게 아니라 지켜 본다
        } else if (status === 'failed') {
          await failSplatJob(
            db,
            job.job_id,
            now,
            typeof st.data.error === 'string' ? st.data.error : 'failed',
          );
        } else {
          // queued · running — 잡 실행 중이면 절대 끄지 않는다
          activeJobId = activeJobId ?? job.job_id;
          if (job.status !== status || now - Number(job.updated_at || 0) > 60_000) {
            await updateJobRow(db, job.job_id, {
              status: status === 'running' ? 'running' : 'queued',
              updated_at: now,
            });
          }
        }
      } else if (st.kind === 'not_found') {
        // GPU 에 이 잡이 없다 — 컨테이너가 바뀌었거나 잡이 사라졌다.
        if (jobAge < SPLAT_JOB_NEW_GRACE_MS) {
          activeJobId = activeJobId ?? job.job_id; // 방금 보낸 잡 — 잠시 기다린다
        } else {
          const rec = await recoverLostJob(env, cfg, job, now);
          if (rec.action === 'failed') {
            await failSplatJob(db, job.job_id, now, rec.error ?? SPLAT_ERROR_LOST);
          } else {
            // resumed(새 GPU 잡으로 다시 맡김) 또는 wait(다른 요청이 제출 중)
            activeJobId = activeJobId ?? job.job_id;
          }
        }
      } else if (idleMs > SPLAT_JOB_STALL_MS) {
        // GPU 가 ready 인데 잡 상태를 5분 넘게 받지 못했다
        await failSplatJob(db, job.job_id, now, SPLAT_ERROR_STALLED);
      } else {
        activeJobId = activeJobId ?? job.job_id;
      }
    } else if (booting && jobAge <= SPLAT_JOB_BOOT_WAIT_MS) {
      // 새 인스턴스가 뜨는 중 — ready 가 되는 순간 not_found 를 보고 자동으로 다시 맡긴다
      activeJobId = activeJobId ?? job.job_id;
    } else if (idleMs > SPLAT_JOB_STALL_MS) {
      // 게이트웨이가 응답하지 않고(기동 중도 아님) 5분 넘게 진전이 없다
      await failSplatJob(db, job.job_id, now, SPLAT_ERROR_STALLED);
    } else {
      activeJobId = activeJobId ?? job.job_id;
    }
  }

  row = await readServerRow(db);

  if (activeJobId) {
    if (ready && row && (row.state !== 'ready' || !row.ready_at)) {
      row.state = 'ready';
      row.ready_at = row.ready_at ?? now;
      row.updated_at = now;
      await saveServerRow(db, row);
    }
    return {
      ok: true,
      action: 'kept',
      reason: 'job_active',
      state: ready ? 'ready' : 'starting',
      activeJobId,
      archived,
    };
  }

  // 방금 다른 경로(폴링·이전 reap)가 stop 을 걸었으면 두 번 부르지 않는다
  if (row && row.stop_requested_at && now - row.stop_requested_at < SPLAT_STOPPING_GRACE_MS) {
    return { ok: true, action: 'kept', reason: 'stopping', state: 'stopping', archived };
  }

  if (ready) {
    // 활성 잡이 없어도 /health 가 OK 면 ready · ready_at 를 D1 에 남긴다 (전에는 starting · ready_at null 로 남았다)
    if (!row) row = newServerRow(now);
    if (row.state !== 'ready' || !row.ready_at || row.stop_requested_at !== null) {
      row.state = 'ready';
      row.ready_at = row.ready_at ?? now;
      row.stop_requested_at = null;
      row.updated_at = now;
      await saveServerRow(db, row);
    }

    // 서버 자동 commit — 앱이 백그라운드여도 올려 둔 업로드 세션을 서버가 대신 GPU 로 보낸다
    const auto = await autoCommitStagedUploads(env, cfg, now);
    if (auto.action === 'submitted' && auto.jobId) {
      return {
        ok: true,
        action: 'kept',
        reason: 'auto_commit',
        state: 'ready',
        activeJobId: auto.jobId,
        archived,
        autoCommitted: auto.jobId,
      };
    }
    if (auto.action === 'wait' && !auto.error) {
      // 다른 요청(앱 commit 포함)이 그 업로드의 잠금을 잡고 진행 중이다 — 이 순간 stop 하면 제출 도중 서버가 꺼진다
      return { ok: true, action: 'kept', reason: 'auto_commit_busy', state: 'ready', archived };
    }

    if (row && row.lease_until > now) {
      return { ok: true, action: 'kept', reason: 'lease_active', state: 'ready', archived };
    }
    const res = await stopServer(env, cfg, 'lease_expired', now);
    if (res.ok) return { ok: true, action: 'stopped', reason: 'lease_expired', state: 'stopping', archived };
    return { ok: false, action: 'kept', reason: 'stop_failed', state: 'ready', error: res.error, archived };
  }

  // GPU 가 기동 중이고 임대가 살아 있으면, 열려 있는 업로드 세션의 만료를 기동 임대 끝 + 여유까지 늘려 둔다
  //  (기동이 늦어져 세션이 먼저 만료되면 ready 직후 자동 commit 이 404 upload_not_found 로 빗나간다)
  if (row && row.lease_until > now) {
    await renewOpenSplatUploadsForWake(db, row.lease_until + SPLAT_UPLOAD_WAKE_GRACE_MS, now);
  }

  const salad = saladConfig(env);
  if (!salad) return { ok: true, action: 'skipped', reason: 'no_power', state: 'unavailable', archived };

  const g = await saladGroupStatus(salad);
  if (!g.ok) return { ok: false, action: 'kept', reason: 'salad_unreachable', state: 'unknown', archived };

  if (isStartishStatus(g.status)) {
    const stopping = !!(row && row.stop_requested_at && now - row.stop_requested_at < SPLAT_STOPPING_GRACE_MS);
    if (stopping) return { ok: true, action: 'kept', reason: 'stopping', state: 'stopping', archived };
    if (row && row.lease_until > now) return { ok: true, action: 'kept', reason: 'starting', state: 'starting', archived };
    const res = await stopServer(env, cfg, 'start_timeout', now);
    if (res.ok) return { ok: true, action: 'stopped', reason: 'start_timeout', state: 'stopping', archived };
    return { ok: false, action: 'kept', reason: 'stop_failed', state: 'starting', error: res.error, archived };
  }

  if (g.status === 'failed') {
    if (row && (row.state !== 'failed' || row.lease_until !== 0)) {
      row.state = 'failed';
      row.lease_until = 0;
      row.updated_at = now;
      await saveServerRow(db, row);
    }
    return { ok: true, action: 'kept', reason: 'group_failed', state: 'failed', archived };
  }

  // stopped · succeeded — 상태만 맞춰 둔다
  if (row && (row.state !== 'stopped' || row.lease_until !== 0)) {
    row.state = 'stopped';
    row.lease_until = 0;
    row.updated_at = now;
    await saveServerRow(db, row);
  }
  return { ok: true, action: 'kept', reason: 'stopped', state: 'stopped', archived };
}
