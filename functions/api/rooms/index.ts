import { requireUser } from '../../_lib/auth';
import { json } from '../../_lib/http';
import { loadRooms } from '../../_lib/repo';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext } from '../../_lib/types';

/** GET /api/rooms — 내가 참여한 채팅방 + 메시지 + 안읽음 수 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const rooms = await loadRooms(env.DB, user.id);
  return json({ ok: true, rooms });
};
