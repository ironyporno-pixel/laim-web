import { requireUser } from '../../_lib/auth';
import { json } from '../../_lib/http';
import { loadNotices } from '../../_lib/repo';
import type { PagesContext } from '../../_lib/types';

/** GET /api/notices — 내 알림 목록 (최신 순) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const notices = await loadNotices(env.DB, user.id, 100);
  return json({ ok: true, notices });
};
