/**
 * POST /api/splat/server/reap — 3D GPU 유휴 자동 끄기 (laim-ws Worker cron 이 1분마다 호출)
 *
 *  · 잡(queued/running)이 있으면 절대 끄지 않는다
 *  · 잡이 없고 임대(lease)가 끝났으면 Salad stop
 *  · 기동 중인데 임대(12분)가 지났으면 stop (start_timeout)
 *  · 완료된 잡이 아직 보관 전이면 여기서 결과를 보관(R2/D1)한 뒤 stop
 *
 * 로그인 없이 부를 수 있다 — 유휴일 때만 내리므로 누가 불러도 손해가 없고, 잡이 도는 중에는 아무 일도 하지 않는다.
 */
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import { reapSplatServer } from '../../../_lib/splatPower';
import { purgeDueWithdrawals } from '../../../_lib/withdraw';

export const onRequestPost = async ({ env }: PagesContext): Promise<Response> => {
  // 기존 cron(laim-ws Worker · 매분)이 이 주소를 부른다 — 탈퇴 유예(30일)가 끝난 회원 자동 파기도 여기서 함께 처리한다.
  const purgedWithdrawals = await purgeDueWithdrawals(env.DB).catch(() => 0);
  const res = await reapSplatServer(env);
  return json({ ...res, purgedWithdrawals });
};
