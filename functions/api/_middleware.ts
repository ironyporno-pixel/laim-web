/** /api/* 공통 미들웨어: CORS(프리플라이트 포함) · 오류를 JSON 으로 통일 */

import { ApiError, corsHeaders, errorResponse } from '../_lib/http';
import { purgeDueWithdrawals } from '../_lib/withdraw';
import type { PagesContext } from '../_lib/types';

/** 유예가 끝난 탈퇴 회원 자동 파기 — 격리 프로세스당 5분에 한 번만 시도한다 */
const WITHDRAW_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
let lastWithdrawSweep = 0;

export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, next } = context;
  const origin = request.headers.get('Origin');
  const cors = corsHeaders(origin);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  // 탈퇴 유예(30일)가 끝난 회원을 조용히 파기한다(응답을 막지 않게 waitUntil).
  //  · 실패해도 본 요청에는 영향 없다 — 다음 요청이나 /api/admin/withdrawals · cron 에서 다시 시도한다.
  try {
    const now = Date.now();
    if (context.env && context.env.DB && now - lastWithdrawSweep > WITHDRAW_SWEEP_INTERVAL_MS) {
      lastWithdrawSweep = now;
      const sweep = purgeDueWithdrawals(context.env.DB, now).catch(() => 0);
      if (typeof context.waitUntil === 'function') context.waitUntil(sweep);
    }
  } catch {
    // 무시
  }

  try {
    const res = await next();
    // WebSocket 업그레이드(101) 응답은 webSocket 핸들을 유지해야 하므로 새 Response 로 감싸지 않고 그대로 돌려준다.
    if (res.status === 101 || (res as Response & { webSocket?: unknown }).webSocket) return res;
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
