/**
 * 실시간(WebSocket) 푸시 도우미 — Durable Object(`laim-ws` Worker 의 RoomHub) 로 이벤트 전송
 *
 * 사용자 1명당 DO 인스턴스 1개(`user:<userId>`)를 쓰고, 그 사용자의 앱 연결(여러 기기·탭)에
 * 채팅방 DTO·알림 목록을 즉시 밀어 준다. ROOM_HUB 바인딩이 없으면(로컬 단위 테스트 등)
 * 조용히 건너뛰고 앱은 기존 폴링으로 동작한다.
 */

import { getRoomDto, loadNotices } from './repo';
import type { Env } from './types';

export type RoomEventName = 'message' | 'read' | 'confirm' | 'complete' | 'review' | 'room';

export interface RoomEventPayload {
  type: 'room';
  event: RoomEventName;
  /** 받는 사람(viewer) 관점으로 계산한 채팅방 DTO — app 의 ChatRoom 모양 그대로 */
  room: unknown;
  /** 받는 사람의 알림 목록(새 메시지·지원·확정 등으로 알림이 생겼을 때) */
  notices?: unknown[];
  messageId?: string;
}

export async function pushToUser(env: Env, userId: string, payload: unknown): Promise<void> {
  const hub = env.ROOM_HUB;
  if (!hub) return;
  try {
    const stub = hub.get(hub.idFromName(`user:${userId}`));
    await stub.fetch('https://room-hub/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.warn('[realtime] notify failed:', err instanceof Error ? err.message : err);
  }
}

export interface PushRoomOptions {
  /** 받는 사람의 알림 목록도 함께 보낼지 */
  notices?: boolean;
  messageId?: string;
}

/** 채팅방 하나를 그 사용자 관점의 DTO 로 만들어 실시간 전송 */
export async function pushRoomEvent(
  env: Env,
  roomId: string,
  userId: string,
  event: RoomEventName,
  opts: PushRoomOptions = {},
): Promise<void> {
  if (!env.ROOM_HUB) return;
  try {
    const room = await getRoomDto(env.DB, roomId, userId);
    if (!room) return;
    const payload: RoomEventPayload = { type: 'room', event, room };
    if (opts.notices) payload.notices = await loadNotices(env.DB, userId, 100);
    if (opts.messageId) payload.messageId = opts.messageId;
    await pushToUser(env, userId, payload);
  } catch (err) {
    console.warn('[realtime] room event failed:', err instanceof Error ? err.message : err);
  }
}

/** 채팅방과 무관한 "화면 상태를 다시 불러와 주세요" 신호 */
export async function pushSync(env: Env, userId: string): Promise<void> {
  await pushToUser(env, userId, { type: 'sync' });
}
