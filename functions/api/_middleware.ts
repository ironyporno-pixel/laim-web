/** /api/* 공통 미들웨어: CORS(프리플라이트 포함) · 오류를 JSON 으로 통일 */

import { ApiError, corsHeaders, errorResponse } from '../_lib/http';
import type { PagesContext } from '../_lib/types';

export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, next } = context;
  const origin = request.headers.get('Origin');
  const cors = corsHeaders(origin);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  try {
    const res = await next();
    const headers = new Headers(res.headers);
    for (const [key, value] of Object.entries(cors)) headers.set(key, value);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  } catch (err) {
    if (err instanceof ApiError) return errorResponse(err, cors);
    console.error('[api] unhandled error:', err);
    return errorResponse(
      new ApiError(500, 'internal_error', '서버에서 문제가 생겼어요. 잠시 후 다시 시도해 주세요.'),
      cors,
    );
  }
}
