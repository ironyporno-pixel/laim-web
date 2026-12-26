import { ensurePlatformSchema } from '../_lib/admin';
import { json } from '../_lib/http';
import { getHomeConfig } from '../_lib/home-config';
import type { PagesContext } from '../_lib/types';

/**
 * GET /api/home-config — laim.co.kr 첫 화면 섹션 구성 (로그인 없이 부른다)
 *   → { ok: true, config: { sections: [ { key, visible, count }, ... ] } }
 *   설정이 없거나 깨져 있으면 기본값(info 3 · tools 3 · jobs 3 · community 2, 모두 보임)을 돌려준다.
 *   sections 배열 순서가 곧 화면에 보이는 순서다.
 */
export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const config = await getHomeConfig(env.DB);
  return json({ ok: true, config });
};
