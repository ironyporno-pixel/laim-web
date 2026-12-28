/**
 * 걷기 스캔 3D(가우시안 스플래트) 복원 — Modal GPU 서버(laim-splat-gpu) 프록시 공용 도우미
 *
 *  · Modal 서버의 Bearer 토큰(SPLAT_API_TOKEN)과 주소(SPLAT_API_URL)는 Cloudflare Pages `laim-web`
 *    production 환경변수(Secret/Variable)로 넣는다. 앱에는 토큰이 절대 내려가지 않는다.
 *  · 둘 중 하나라도 없으면 503 splat_not_configured — 앱은 "아직 준비 중" 안내를 띄운다.
 */
import { ApiError } from './http';
import type { Env } from './types';

export const SPLAT_MAX_IMAGES = 120;
export const SPLAT_MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const SPLAT_MAX_UPLOAD_BYTES = 80 * 1024 * 1024;
export const SPLAT_QUALITIES = ['fast', 'standard', 'quality'] as const;
export type SplatQuality = (typeof SPLAT_QUALITIES)[number];
export const SPLAT_JOB_ID_RE = /^[0-9a-f]{24}$/;
export const SPLAT_UPSTREAM_TIMEOUT_MS = 120_000;
/**
 * 잡 실패 에러(D1 splat_jobs.error)에 남기는 최대 글자 수.
 * 2026-12-29 잡 55b97ee6… 에서 300자 제한이 COLMAP 진짜 원인 줄
 * (`No good initial image pair found` · `ERROR: failed to create sparse model`)을 잘라 버렸다
 * → GPU 서버가 넣는 요약+120줄 로그 꼬리를 충분히 담는다 (D1 TEXT 는 길이 제한 없음).
 */
export const SPLAT_ERROR_MAX_CHARS = 2000;

export interface SplatConfig {
  token: string;
  baseUrl: string;
}

/** Modal 복원 서버 설정. 비어 있으면 null */
export function splatConfig(env: Env): SplatConfig | null {
  const token = String(env.SPLAT_API_TOKEN ?? '').trim();
  const rawBase = String(env.SPLAT_API_URL ?? '').trim();
  if (!token || !rawBase) return null;
  const baseUrl = rawBase.replace(/\/+$/, '');
  // 운영은 https 만 — 로컬 목 테스트(wrangler pages dev)에서는 http://127.0.0.1 · localhost 허용
  const isLocalHttp = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(baseUrl);
  if (!/^https:\/\/[a-z0-9.-]+/i.test(baseUrl) && !isLocalHttp) return null;
  return { token, baseUrl };
}

export function splatNotConfigured(): ApiError {
  return new ApiError(
    503,
    'splat_not_configured',
    '3D 공간 복원 서버가 아직 준비 중이에요. 준비가 끝나면 바로 쓸 수 있어요.',
  );
}

export function isSplatJobId(value: string): boolean {
  return SPLAT_JOB_ID_RE.test(value);
}

export function normalizeSplatQuality(value: unknown): SplatQuality {
  const v = String(value ?? '').trim().toLowerCase();
  return (SPLAT_QUALITIES as readonly string[]).includes(v) ? (v as SplatQuality) : 'standard';
}

/** Modal 잡 상태 응답을 앱이 쓰는 형태로 정리 — 결과 주소는 전부 우리 프록시 주소로 바꾼다 */
export function normalizeSplatJob(id: string, src: Record<string, unknown>): Record<string, unknown> {
  const status = typeof src.status === 'string' ? src.status : 'queued';
  const stage = typeof src.stage === 'string' ? src.stage : null;
  const progress = typeof src.progress === 'number' ? src.progress : 0;
  const done = status === 'done';
  const result = (src.result && typeof src.result === 'object' ? src.result : null) as Record<string, unknown> | null;
  const gaussians =
    result && typeof result.gaussians === 'number'
      ? (result.gaussians as number)
      : src.meta && typeof (src.meta as Record<string, unknown>).gaussians === 'number'
        ? ((src.meta as Record<string, unknown>).gaussians as number)
        : null;
  return {
    ok: true,
    job_id: id,
    status,
    stage,
    progress,
    preset: typeof src.preset === 'string' ? src.preset : null,
    error: typeof src.error === 'string' ? src.error.slice(0, SPLAT_ERROR_MAX_CHARS) : null,
    created_at: src.created_at ?? null,
    updated_at: src.updated_at ?? null,
    finished_at: src.finished_at ?? null,
    gaussians,
    result_url: done ? `/api/splat/jobs/${id}/result?format=splat` : null,
    result_url_ply: done ? `/api/splat/jobs/${id}/result?format=ply` : null,
  };
}

/** Modal 오류 응답(JSON {detail} 또는 평문)에서 사람이 읽을 설명만 뽑는다 (토큰·주소는 절대 담지 않는다) */
export interface SplatGpuSubmitResult {
  jobId: string;
  status: string;
  pollIntervalSec: number;
}

/**
 * GPU POST /jobs 로 multipart(quality + images) 를 넘기고 job_id 를 받는다.
 *  · 기존 POST /api/splat/jobs 와 새 POST /api/splat/uploads/:id/commit 이 같이 쓴다.
 *  · 호스트 오류를 앱이 아는 ApiError 코드로 그대로 매핑한다 (429 splat_busy · 400 splat_bad_request · 413 …).
 */
export async function submitSplatJobToGpu(
  cfg: SplatConfig,
  out: FormData,
  timeoutMs: number = SPLAT_UPSTREAM_TIMEOUT_MS,
): Promise<SplatGpuSubmitResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let upstream: Response;
  try {
    upstream = await fetch(`${cfg.baseUrl}/jobs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' },
      body: out,
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timer);
    throw new ApiError(502, 'splat_unreachable', '3D 복원 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  clearTimeout(timer);

  const text = await upstream.text();
  let data: Record<string, unknown> | null = null;
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    data = null;
  }

  if (!upstream.ok) {
    const detail = upstreamDetail(text);
    if (upstream.status === 429) {
      throw new ApiError(429, 'splat_busy', '지금 3D 복원 작업이 많아요. 잠시 후 다시 시도해 주세요.');
    }
    if (upstream.status === 401 || upstream.status === 403) {
      throw new ApiError(502, 'splat_auth', '3D 복원 서버 인증 설정(SPLAT_API_TOKEN)을 확인해 주세요.');
    }
    if (upstream.status === 400) {
      throw new ApiError(400, 'splat_bad_request', detail || '3D 복원 서버가 사진을 받지 못했어요.');
    }
    if (upstream.status === 413) {
      throw new ApiError(413, 'payload_too_large', detail || '사진 용량이 너무 커요.');
    }
    throw new ApiError(502, 'splat_upstream_error', '3D 복원 서버가 잠시 문제가 있어요. 잠시 후 다시 시도해 주세요.');
  }

  const jobId = typeof data?.job_id === 'string' ? data.job_id : '';
  if (!/^[0-9a-f]{24}$/.test(jobId)) {
    throw new ApiError(502, 'splat_invalid_response', '3D 복원 서버 응답을 해석하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  return {
    jobId,
    status: typeof data?.status === 'string' ? data.status : 'queued',
    pollIntervalSec: Number(data?.poll_interval_sec) || 3,
  };
}

export function upstreamDetail(text: string): string {
  try {
    const parsed = JSON.parse(text) as { detail?: unknown };
    if (typeof parsed?.detail === 'string') return parsed.detail.slice(0, 200);
    if (parsed?.detail && typeof parsed.detail === 'object') {
      const d = JSON.stringify(parsed.detail);
      return d.slice(0, 200);
    }
  } catch {
    /* 평문 */
  }
  return '';
}
