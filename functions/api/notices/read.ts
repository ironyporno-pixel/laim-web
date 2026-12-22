import { requireUser } from '../../_lib/auth';
import { json, readJson, vBool, vStr } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

/** POST /api/notices/read — 알림 하나(id) 또는 전부(all: true) 읽음 처리 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const body = await readJson(request);
  if (vBool(body.all)) {
    await env.DB.prepare('UPDATE notices SET read = 1 WHERE user_id = ? AND read = 0').bind(user.id).run();
    return json({ ok: true, updated: 'all' });
  }
  const id = vStr(body.id, '알림 id', { min: 1, max: 80 });
  await env.DB.prepare('UPDATE notices SET read = 1 WHERE id = ? AND user_id = ?').bind(id, user.id).run();
  return json({ ok: true, updated: id });
};
