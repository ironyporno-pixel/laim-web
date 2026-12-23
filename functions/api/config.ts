import { getThemeSkin } from '../_lib/admin';
import { json } from '../_lib/http';
import type { PagesContext } from '../_lib/types';

/** GET /api/config — 공개 설정 (현재 스킨). 로그인 없이 부른다 */
export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  const themeSkin = await getThemeSkin(env.DB);
  return json({ ok: true, themeSkin });
};
