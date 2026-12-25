import { requireUser } from '../../_lib/auth';
import { json } from '../../_lib/http';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext } from '../../_lib/types';

/** DELETE /api/blocks/:id — 차단 해제 (:id = 차단한 회원의 user id) */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const res = await env.DB.prepare('DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?')
    .bind(user.id, params.id)
    .run();
  return json({ ok: true, unblocked: params.id, removed: Number(res.meta?.changes ?? 0) });
};
