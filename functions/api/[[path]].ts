import { json } from '../_lib/http';

/** 정의되지 않은 /api/* 경로는 JSON 404 로 답한다 */
export const onRequest = async ({ request }: { request: Request }): Promise<Response> =>
  json(
    {
      ok: false,
      code: 'not_found',
      error: `API 경로를 찾을 수 없어요: ${request.method} ${new URL(request.url).pathname}`,
    },
    404,
  );
