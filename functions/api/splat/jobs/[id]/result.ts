/**
 * GET /api/splat/jobs/{id}/result?format=splat|ply — 완성된 3D 장면 파일 내려받기 (Modal 결과 스트림 프록시)
 *
 *  · viewer.html 의 WebGL2 가우시안 뷰어가 같은 주소(https://laim.co.kr)에서 바로 fetch 한다.
 *  · 아직 끝나지 않았으면 409 splat_not_ready, 없으면 404.
 */
import { ApiError } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import { isSplatJobId, splatConfig, splatNotConfigured } from '../../../../_lib/splat';

export const onRequestGet = async ({ params, request, env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) throw splatNotConfigured();

  const id = String(params.id ?? '');
  if (!isSplatJobId(id)) throw new ApiError(404, 'not_found', '스캔을 찾을 수 없어요.');

  const url = new URL(request.url);
  const format = (url.searchParams.get('format') ?? 'splat').toLowerCase() === 'ply' ? 'ply' : 'splat';

  let upstream: Response;
  try {
    upstream = await fetch(`${cfg.baseUrl}/jobs/${id}/result?format=${format}`);
  } catch {
    throw new ApiError(502, 'splat_unreachable', '3D 복원 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  if (upstream.status === 409) {
    throw new ApiError(409, 'splat_not_ready', '아직 3D 변환이 끝나지 않았어요.');
  }
  if (upstream.status === 404) {
    throw new ApiError(404, 'not_found', '결과 파일을 찾을 수 없어요. 보관 기간(14일)이 지났을 수 있어요.');
  }
  if (!upstream.ok) {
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
