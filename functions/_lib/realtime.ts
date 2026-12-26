/**
 * 실시간(WebSocket) 푸시 도우미 — Durable Object(`laim-ws` Worker 의 RoomHub) 로 이벤트 전송
 *
 * 사용자 1명당 DO 인스턴스 1개(`user:<userId>`)를 쓰고, 그 사용자의 앱 연결(여러 기기·탭)에
 * 채팅방 DTO·알림 목록을 즉시 밀어 준다. ROOM_HUB 바인딩이 없으면(로컬 단위 테스트 등)
 * 조용히 건너뛰고 앱은 기존 폴링으로 동작한다.
 */

import { levelOf, parseJsonArray, round1 } from './domain';
import { getRoomDto, loadNotices } from './repo';
import type { Env, UserRow } from './types';

export type RoomEventName = 'message' | 'read' | 'confirm' | 'complete' | 'review' | 'cancel' | 'room';

export interface RoomEventPayload {
  type: 'room';
  event: RoomEventName;
  /** 받는 사람(viewer) 관점으로 계산한 채팅방 DTO — app 의 ChatRoom 모양 그대로 */
  room: unknown;
  /** 받는 사람의 알림 목록(새 메시지·지원·확정 등으로 알림이 생겼을 때) */
  notices?: unknown[];
  messageId?: string;
}

export interface PushRoomOptions {
  /** 받는 사람의 알림 목록도 함께 보낼지 */
  notices?: boolean;
  messageId?: string;
}

interface DtoMessage {
  id: string;
  from: 'me' | 'them' | 'system';
  kind: string;
  text: string;
  time: string;
  createdAt: number;
  confirm?: unknown;
  review?: { tags?: string[]; delta?: number; note?: string; direction?: string };
  /** 사진 메시지의 data URL 배열 (0017_chat_media.sql) */
  images?: string[];
  /** 영상 메시지 참조 { id, url, durationMs, width, height, size, mime } */
  video?: unknown;
}

export interface RoomDtoShape {
  id: string;
  jobId: string;
  peerName: string;
  peerInitial: string;
  peerTemp: number;
  peerLevel?: string;
  peerRole: 'contractor' | 'applicant';
  jobTitle: string;
  payLabel: string;
  status: string;
  unread: number;
  /** 받는 사람(viewer) 기준 상대가 마지막으로 읽은 시각 — 내 메시지 '읽음' 표시용 */
  peerLastReadAt?: number;
  messages: DtoMessage[];
  updatedAt: number;
  myApplicationId?: string;
  applicantId?: string;
  reviewedByMe?: boolean;
  reviewedByThem?: boolean;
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

/** 이미 계산해 둔 채팅방 DTO 를 그대로 실시간 전송 (추가 D1 조회 없음) */
export async function pushRoomDto(
  env: Env,
  userId: string,
  room: unknown,
  event: RoomEventName,
  opts: PushRoomOptions = {},
): Promise<void> {
  if (!env.ROOM_HUB) return;
  try {
    const payload: RoomEventPayload = { type: 'room', event, room };
    if (opts.notices) payload.notices = await loadNotices(env.DB, userId, 100);
    if (opts.messageId) payload.messageId = opts.messageId;
    await pushToUser(env, userId, payload);
  } catch (err) {
    console.warn('[realtime] room dto push failed:', err instanceof Error ? err.message : err);
  }
}

/** 채팅방 하나를 그 사용자 관점의 DTO 로 새로 계산해 실시간 전송 (새 방 생성 등 드문 경우용) */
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
    await pushRoomDto(env, userId, room, event, opts);
  } catch (err) {
    console.warn('[realtime] room event failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * 발신자 관점의 채팅방 DTO(`senderDto`)를 받는 사람(peer) 관점으로 뒤집어 빠르게 푸시한다.
 * getRoomDto 를 한 번 더 돌리지 않고(쿼리 왕복 2회 절약) 안읽음 계산에 필요한 상대의
 * last_read_at 과 알림 목록만 병렬로 읽는다.
 */
export async function pushPeerRoomEvent(
  env: Env,
  roomId: string,
  peerId: string,
  senderDto: RoomDtoShape,
  sender: UserRow,
  senderIsContractor: boolean,
  event: RoomEventName,
  opts: PushRoomOptions = {},
): Promise<void> {
  if (!env.ROOM_HUB) return;
  try {
    const [readRows, notices] = await Promise.all([
      env.DB.prepare('SELECT user_id, last_read_at FROM room_reads WHERE room_id = ? AND user_id IN (?, ?)')
        .bind(roomId, peerId, sender.id)
        .all<{ user_id: string; last_read_at: number }>(),
      opts.notices ? loadNotices(env.DB, peerId, 100) : Promise.resolve(undefined),
    ]);

    const readRowsList = readRows.results ?? [];
    const lastRead = readRowsList.find((r) => r.user_id === peerId)?.last_read_at ?? 0;
    const senderRead = readRowsList.find((r) => r.user_id === sender.id)?.last_read_at ?? 0;
    const messages = senderDto.messages.map((m) => {
      const out: DtoMessage = {
        ...m,
        from: m.from === 'me' ? 'them' : m.from === 'them' ? 'me' : 'system',
      };
      if (m.kind === 'review' && m.review) {
        out.review = {
          ...m.review,
          direction: m.review.direction === 'to-them' ? 'to-me' : 'to-them',
        };
      }
      return out;
    });

    const unread = messages.filter((m) => m.kind === 'text' && m.from === 'them' && m.createdAt > lastRead).length;
    const peerRole: 'contractor' | 'applicant' = senderIsContractor ? 'contractor' : 'applicant';
    const peerLevel =
      peerRole === 'applicant'
        ? levelOf({
            temp: sender.temp,
            completedJobs: sender.completed_jobs,
            rehires: sender.rehires,
            tagsCount: parseJsonArray(sender.tags_received).length,
            noShows: sender.no_shows,
          })
        : undefined;

    const room: RoomDtoShape = {
      id: senderDto.id,
      jobId: senderDto.jobId,
      peerName: sender.name,
      peerInitial: sender.initial,
      peerTemp: round1(sender.temp),
      peerLevel,
      peerRole,
      jobTitle: senderDto.jobTitle,
      payLabel: senderDto.payLabel,
      status: senderDto.status,
      unread,
      // 받는 사람(peer)의 상대는 발신자(sender) → 발신자가 마지막으로 읽은 시각
      peerLastReadAt: senderRead,
      messages,
      updatedAt: senderDto.updatedAt,
      myApplicationId: senderDto.applicantId,
      applicantId: senderDto.myApplicationId,
      reviewedByMe: senderDto.reviewedByThem,
      reviewedByThem: senderDto.reviewedByMe,
    };

    const payload: RoomEventPayload = { type: 'room', event, room };
    if (notices) payload.notices = notices;
    if (opts.messageId) payload.messageId = opts.messageId;
    await pushToUser(env, peerId, payload);
  } catch (err) {
    console.warn('[realtime] peer room event failed:', err instanceof Error ? err.message : err);
  }
}

/** 채팅방과 무관한 "화면 상태를 다시 불러와 주세요" 신호 */
export async function pushSync(env: Env, userId: string): Promise<void> {
  await pushToUser(env, userId, { type: 'sync' });
}
