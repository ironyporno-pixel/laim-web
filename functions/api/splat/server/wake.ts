/**
 * POST /api/splat/server/wake — 3D 서버 자동 켜기 (앱 [3D로 만들기] 첫 단계)
 *
 *  · 게이트웨이 /health OK → 200 { state: 'ready' } — 앱은 바로 업로드
 *  · 꺼져 있으면 SaladCloud `POST …/containers/laim-splat-gpu/start` → 200 { state: 'starting', elapsedSec, etaMinSec, etaMaxSec }
 *  · 이미 기동 중이면 그대로 starting — 임대를 새로 잡지 않는다(연타로 과금 시간이 늘지 않게)
 *
 * 오류: 503 splat_not_configured (SPLAT_API_URL/TOKEN 없음)
 *       503 splat_power_unavailable (SALAD_API_KEY 없음 — 자동 전원 못 씀)
 *       502 splat_wake_failed (Salad API 오류)
 */
import { ApiError, json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import { splatConfig, splatNotConfigured } from '../../../_lib/splat';
import { ensureAwake } from '../../../_lib/splatPower';

export const onRequestPost = async ({ env }: PagesContext): Promise<Response> => {
  const cfg = splatConfig(env);
  if (!cfg) throw splatNotConfigured();

  const view = await ensureAwake(env, cfg);
  if (view.state === 'unavailable') {
    throw new ApiError(
      503,
      'splat_power_unavailable',
      '3D 서버가 꺼져 있고 자동으로 켤 수 없어요. 잠시 후 다시 시도해 주세요.',
    );
  }
  if (view.state === 'failed') {
    throw new ApiError(502, 'splat_wake_failed', '3D 서버를 켜지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  return json({ ok: true, configured: true, ...view });
};
