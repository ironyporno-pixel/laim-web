/**
 * GET /api/splat/jobs/{id}/result?format=splat|ply — 완성된 3D 장면 파일 내려받기
 *
 *  · viewer.html 의 WebGL2 가우시안 뷰어가 같은 주소(https://laim.co.kr)에서 바로 fetch 한다.
 *  · 보관된 결과(R2 SPLAT_RESULTS 또는 D1 대체 보관)를 먼저 서빙 — GPU(SaladCloud)가 꺼진 뒤에도 동작한다.
 *  · 보관본이 없으면 GPU 에서 그대로 스트림 프록시(기존 동작).
 *  · 아직 끝나지 않았으면 409 splat_not_ready, 없으면 404.
 */
import { ApiError } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import { isSplatJobId, splatConfig, splatNotConfigured } from '../../../../_lib/splat';
import { ensureSplatSchema, getJobRow, gpuJobIdOf } from '../../../../_lib/splatPower';
import { getStoredResultMeta, readStoredResult } from '../../../../_lib/splatStore';

export const onRequestGet = async ({ params, request, env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) throw splatNotConfigured();

  const id = String(params.id ?? '');
  if (!isSplatJobId(id)) throw new ApiError(404, 'not_found', '스캔을 찾을 수 없어요.');

  const url = new URL(request.url);
  const format = (url.searchParams.get('format') ?? 'splat').toLowerCase() === 'ply' ? 'ply' : 'splat';

  if (env.DB) await ensureSplatSchema(env.DB);

  // 1) 보관된 결과 먼저 (R2 → D1 대체 보관)
  const storedBody = await readStoredResult(env, id, format);
  if (storedBody) {
    const headers = new Headers();
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Cache-Control', 'private, max-age=86400');
    headers.set('Content-Length', String(storedBody.size));
    headers.set('Content-Disposition', `attachment; filename="laim-${id}.${format}"`);
    return new Response(storedBody.body, { status: 200, headers });
  }

  // 2) 보관본이 없으면 GPU 에서 (기존 동작)
  const meta = await getStoredResultMeta(env, id);
  // D1 대체 보관은 .splat 만 — .ply 는 GPU 가 살아 있을 때만 받을 수 있다
  const plyNotStored = !!meta && format === 'ply' && Number(meta.ply_bytes) === 0;
  const plyNotStoredError = () =>
    new ApiError(404, 'not_found', '이 결과는 .splat 만 보관돼 있어요(.ply 는 없어요).');

  // 보관본이 없으면 GPU 에서 (기존 동작).
  // 2026-12-29: 컨테이너가 바뀐 뒤 같은 잡을 다시 맡겼으면 GPU 쪽 잡 id(gpu_job_id) 로 내려받는다.
  const jobRow = env.DB ? await getJobRow(env.DB, id) : null;
  const gpuId = gpuJobIdOf(jobRow, id);
  let upstream: Response;
  try {
    upstream = await fetch(`${cfg.baseUrl}/jobs/${gpuId}/result?format=${format}`);
  } catch {
    if (plyNotStored) throw plyNotStoredError();
    throw new ApiError(502, 'splat_unreachable', '3D 복원 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  if (upstream.status === 409) {
    throw new ApiError(409, 'splat_not_ready', '아직 3D 변환이 끝나지 않았어요.');
  }
  if (upstream.status === 404) {
    if (plyNotStored) throw plyNotStoredError();
    throw new ApiError(404, 'not_found', '결과 파일을 찾을 수 없어요. 보관 기간(14일)이 지났을 수 있어요.');
  }
  if (!upstream.ok) {
    if (plyNotStored) throw plyNotStoredError();
    throw new ApiError(502, 'splat_upstream_error', '3D 복원 서버가 잠시 문제가 있어요. 잠시 후 다시 시도해 주세요.');
  }

  const headers = new Headers();
  headers.set('Content-Type', 'application/octet-stream');
  headers.set('Cache-Control', 'private, max-age=3600');
  const len = upstream.headers.get('content-length');
  if (len) headers.set('Content-Length', len);
  headers.set('Content-Disposition', `attachment; filename="laim-${id}.${format}"`);
  return new Response(upstream.body, { status: 200, headers });
};
