/**
 * GET /api/splat/jobs/{id} — 걸으며 스캔 3D 복원 잡 상태 (Modal GET /jobs/{id} 프록시)
 *
 *  응답: { ok, job_id, status: queued|running|done|failed, stage, progress(0~1), preset, error,
 *          created_at, updated_at, finished_at, gaussians, result_url, result_url_ply }
 *
 *  · 잡 ID 는 24자리 hex 난수(96비트)라 주소를 아는 사람만 볼 수 있다 (로그인 없이 결과 보기).
 *  · 결과 꾸러미(.splat/.ply) 주소는 전부 이 프록시 경로로 바꿔 내려 준다 — Modal 주소는 노출하지 않는다.
 */
import { ApiError, json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import { isSplatJobId, normalizeSplatJob, splatConfig, splatNotConfigured } from '../../../_lib/splat';

export const onRequestGet = async ({ params, env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) throw splatNotConfigured();

  const id = String(params.id ?? '');
  if (!isSplatJobId(id)) throw new ApiError(404, 'not_found', '스캔을 찾을 수 없어요.');

  let upstream: Response;
  try {
    upstream = await fetch(`${cfg.baseUrl}/jobs/${id}`, { headers: { Accept: 'application/json' } });
  } catch {
    throw new ApiError(502, 'splat_unreachable', '3D 복원 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  if (upstream.status === 404) throw new ApiError(404, 'not_found', '스캔을 찾을 수 없어요. 보관 기간(14일)이 지났을 수 있어요.');
  if (!upstream.ok) {
    throw new ApiError(502, 'splat_upstream_error', '3D 복원 서버가 잠시 문제가 있어요. 잠시 후 다시 시도해 주세요.');
  }

  let data: Record<string, unknown>;
  try {
    data = (await upstream.json()) as Record<string, unknown>;
  } catch {
    throw new ApiError(502, 'splat_invalid_response', '3D 복원 서버 응답을 해석하지 못했어요.');
  }
  return json(normalizeSplatJob(id, data));
};
