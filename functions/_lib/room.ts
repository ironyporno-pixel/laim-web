/** 채팅방 참여자 확인 도우미 */

import { forbidden, notFound } from './http';
import type { D1Database, JobRow, RoomRow, UserRow } from './types';

export interface RoomContext {
  room: RoomRow;
  job: JobRow;
  iAmContractor: boolean;
  peerId: string;
  peer: UserRow | null;
}

export async function roomContext(db: D1Database, roomId: string, userId: string): Promise<RoomContext> {
  const room = await db.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId).first<RoomRow>();
  if (!room) throw notFound('채팅방을 찾을 수 없어요.');
  if (room.contractor_id !== userId && room.applicant_id !== userId) {
    throw forbidden('이 채팅방을 볼 권한이 없어요.');
  }
  const job = await db.prepare('SELECT * FROM jobs WHERE id = ?').bind(room.job_id).first<JobRow>();
  if (!job) throw notFound('공고를 찾을 수 없어요.');
  const iAmContractor = room.contractor_id === userId;
  const peerId = iAmContractor ? room.applicant_id : room.contractor_id;
  const peer = await db.prepare('SELECT * FROM users WHERE id = ?').bind(peerId).first<UserRow>();
  return { room, job, iAmContractor, peerId, peer };
}

export async function markRoomRead(db: D1Database, roomId: string, userId: string, ts = Date.now()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO room_reads (room_id, user_id, last_read_at) VALUES (?, ?, ?)
       ON CONFLICT(room_id, user_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
    )
    .bind(roomId, userId, ts)
    .run();
}
