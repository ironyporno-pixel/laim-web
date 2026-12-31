import { requireUser } from '../../../_lib/auth';
import { json, notFound } from '../../../_lib/http';
import { getRoomDto } from '../../../_lib/repo';
import { roomContext } from '../../../_lib/room';
import { ensurePlatformSchema } from '../../../_lib/schema';
import type { PagesContext } from '../../../_lib/types';

/** GET /api/rooms/:roomId — 채팅방 하나 (참여자만) */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const { room } = await roomContext(env.DB, params.roomId, user.id);
  const dto = await getRoomDto(env.DB, room.id, user.id);
  if (!dto) throw notFound('채팅방을 찾을 수 없어요.');
  return json({ ok: true, room: dto });
};
