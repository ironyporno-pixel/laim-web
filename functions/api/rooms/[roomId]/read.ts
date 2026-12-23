import { requireUser } from '../../../_lib/auth';
import { json } from '../../../_lib/http';
import { pushPeerRoomEvent, pushRoomDto } from '../../../_lib/realtime';
import type { RoomDtoShape } from '../../../_lib/realtime';
import { getRoomDto } from '../../../_lib/repo';
import { markRoomRead, roomContext } from '../../../_lib/room';
import type { PagesContext } from '../../../_lib/types';

/** POST /api/rooms/:roomId/read — 이 방을 지금까지 읽었다고 표시 (안읽음 0) */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { room, peerId } = await roomContext(env.DB, params.roomId, user.id);
  await markRoomRead(env.DB, room.id, user.id, Date.now());
  const dto = await getRoomDto(env.DB, room.id, user.id);
  // 실시간: 같은 계정의 다른 기기·탭에도 안읽음 0 반영 (이미 계산한 DTO 재사용)
  await pushRoomDto(env, user.id, dto, 'read');
  if (dto) {
    // 실시간: 상대 화면의 내 메시지 '읽음' 표시도 즉시 바뀌게 읽은 시각을 푸시
    await pushPeerRoomEvent(
      env,
      room.id,
      peerId,
      dto as unknown as RoomDtoShape,
      user,
      room.contractor_id === user.id,
      'read',
    );
  }
  return json({ ok: true, room: dto });
};
