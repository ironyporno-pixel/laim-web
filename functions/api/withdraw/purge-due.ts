/**
 * POST /api/withdraw/purge-due — 탈퇴 유예(30일)가 끝난 회원 자동 파기 (cron 용 · 로그인 없이 부를 수 있다)
 *
 *  · 유예가 끝난 건만 지우므로 누가 불러도 손해가 없다(여러 번 불러도 안전).
 *  · 자동 실행 경로: /api/* 미들웨어(5분에 한 번) · 기존 cron 이 매분 부르는 /api/splat/server/reap · 이 주소.
 */
import { json } from '../../_lib/http';
import { purgeDueWithdrawals } from '../../_lib/withdraw';
import type { PagesContext } from '../../_lib/types';

export const onRequestPost = async ({ env }: PagesContext): Promise<Response> => {
  const purged = await purgeDueWithdrawals(env.DB);
  return json({ ok: true, purged });
};
