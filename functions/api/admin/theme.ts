import { THEME_SKINS, requireAdmin, setThemeSkin } from '../../_lib/admin';
import type { ThemeSkin } from '../../_lib/admin';
import { badRequest, json, readJson, vEnum } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

/** PUT /api/admin/theme — 스킨 전환 (블랙+라임 ↔ 화이트+라임). 관리자 전용 */
export const onRequestPut = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  const body = await readJson(request);
  if (body.themeSkin === undefined) throw badRequest('themeSkin 값을 보내 주세요.');
  const themeSkin = vEnum(body.themeSkin, '스킨', THEME_SKINS) as ThemeSkin;
  await setThemeSkin(env.DB, themeSkin);
  return json({ ok: true, themeSkin, updatedAt: Date.now() });
};
