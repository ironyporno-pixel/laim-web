import { ensurePlatformSchema } from '../_lib/admin';
import { json } from '../_lib/http';
import { getHomeConfig } from '../_lib/home-config';
import type { PagesContext } from '../_lib/types';

/**
 * GET /api/home-config — laim.co.kr 첫 화면 · 라임 앱 홈 구성 (로그인 없이 부른다)
 *   → { ok: true, config: {
 *       sections: [ { key, visible, count }, ... ],   // 배열 순서 = 화면 섹션 순서
 *       motionEnabled: boolean,                        // 앱 홈·메뉴 모션 ON/OFF
 *       heroBanner: { enabled, badge, title, subtitle, imageUrl, ctaLabel, ctaRoute },
 *       menuVisuals: { showImages, style },            // style: lime-glow | minimal | photo
 *       toolImages: Record<string, string>             // 도구별 이미지 URL override
 *     } }
 *   설정이 없거나 깨져 있으면 기본값(info 3 · tools 3 · jobs 3 · community 2, 모두 보임 · 모션 ON · 기본 배너)을 돌려준다.
 *   예전 저장 레코드(sections 만 있는 값)에는 새 필드를 기본값으로 채워 돌려준다.
 */
export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const config = await getHomeConfig(env.DB);
  return json({ ok: true, config });
};
