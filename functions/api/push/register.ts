import { requireUser } from '../../_lib/auth';
import { badRequest, json, readJson, vStr } from '../../_lib/http';
import { deletePushToken, isValidExpoPushToken, savePushToken } from '../../_lib/push';
import type { PagesContext } from '../../_lib/types';

/** POST /api/push/register — 현재 로그인 기기의 Expo Push 토큰 등록 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const body = await readJson(request);
  const token = vStr(body.token, '푸시 토큰', { min: 10, max: 256 });
  if (!isValidExpoPushToken(token)) {
    throw badRequest('유효하지 않은 푸시 토큰 형식이에요.');
  }
  const rawPlatform = vStr(body.platform, '플랫폼', { min: 0, max: 20, optional: true }) || 'ios';
  const platform = rawPlatform === 'android' ? 'android' : 'ios';
  await savePushToken(env.DB, user.id, token, platform);
  return json({ ok: true });
};

/** DELETE /api/push/register — 로그아웃/해제 시 토큰 삭제 */
export const onRequestDelete = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const body = await readJson(request).catch(() => ({} as Record<string, unknown>));
  const token = typeof body.token === 'string' && body.token.trim() ? body.token.trim() : undefined;
  await deletePushToken(env.DB, user.id, token);
  return json({ ok: true });
};
