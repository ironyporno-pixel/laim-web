import { requireUser } from '../../../_lib/auth';
import { json } from '../../../_lib/http';
import { getRoomDto } from '../../../_lib/repo';
import { markRoomRead, roomContext } from '../../../_lib/room';
import type { PagesContext } from '../../../_lib/types';

/** POST /api/rooms/:roomId/read — 이 방을 지금까지 읽었다고 표시 (안읽음 0) */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room } = await roomContext(env.DB, params.roomId, user.id);
  await markRoomRead(env.DB, room.id, user.id, Date.now());
  const dto = await getRoomDto(env.DB, room.id, user.id);
  return json({ ok: true, room: dto });
};
