/**
 * GET /api/splat/server — 걷며 3D 스캔 GPU 서버 상태 (앱이 기동 대기 중 폴링)
 *
 * 응답: { ok, configured, autoPower, state: ready|starting|stopping|stopped|failed|unknown|unavailable,
 *         elapsedSec, etaMinSec, etaMaxSec, leaseUntil, leaseLeftSec, activeJobId, storage, checkedAt }
 *
 *  · state=ready 는 게이트웨이 /health OK 일 때만 — 앱은 이때 자동으로 업로드를 시작한다.
 *  · 이 조회는 켜지 않는다(POST /api/splat/server/wake 가 켠다). 다만 게이트웨이가 떠 있는데
 *    임대(lease)가 끝난 유휴 서버라면 그 자리에서 내려 준다.
 */
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import { splatConfig } from '../../../_lib/splat';
import {
  emptyServerView,
  getServerView,
  SPLAT_ETA_MAX_SEC,
  SPLAT_ETA_MIN_SEC,
  stopServerIfIdle,
} from '../../../_lib/splatPower';

export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) {
    return json({
      ok: true,
      configured: false,
      ...emptyServerView({
        state: 'unavailable',
        etaMinSec: SPLAT_ETA_MIN_SEC,
        etaMaxSec: SPLAT_ETA_MAX_SEC,
      }),
    });
  }

  let view = await getServerView(env, cfg);
  // 지연 정리 — 떠 있는데 임대가 끝난 유휴 서버면 여기서 내린다 (cron 이 밀려도 잡기 위해)
  if (view.state === 'ready' && !view.activeJobId && view.leaseLeftSec <= 0) {
    const res = await stopServerIfIdle(env, cfg, 'lease_expired');
    if (res.ok) view = { ...view, state: 'stopping', leaseLeftSec: 0 };
  }
  return json({ ok: true, configured: true, ...view });
};
