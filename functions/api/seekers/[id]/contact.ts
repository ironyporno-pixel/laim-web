import { requireUser } from '../../../_lib/auth';
import { findDong, formatNumber } from '../../../_lib/domain';
import { badRequest, json, notFound, readJson, vInt, vStr } from '../../../_lib/http';
import { sendPushToUser } from '../../../_lib/push';
import { pushRoomEvent } from '../../../_lib/realtime';
import { getRoomDto, noticeStmt } from '../../../_lib/repo';
import { ensurePlatformSchema } from '../../../_lib/schema';
import type { D1PreparedStatement, PagesContext, RoomRow } from '../../../_lib/types';

interface SeekerContactRow {
  id: string;
  user_id: string;
  process: string;
  role: string;
  title: string;
  body: string;
  pay_type: string;
  pay_amount: number;
  available: string;
  u_name: string;
  u_dong: string;
}

/**
 * POST /api/seekers/:id/contact — 구직자에게 채팅으로 일 제안하기
 *  body: { message?, proposedPay?, payType?, available? }
 *  · 제안 전용 채팅방(rooms.kind = 'proposal', rooms.seeker_post_id = 구직글)을 만든다.
 *  · 이미 같은 구직글에 제안한 방이 있으면 그 방에 제안 메시지를 이어 보낸다.
 *  · 방 제목·급여 표시는 숨김 공고(jobs.kind = 'proposal', deleted_at = 생성 시각)를 재사용한다 —
 *    공고 목록·내 지원 목록에는 나타나지 않는다.
 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);

  const post = await env.DB.prepare(
    `SELECT s.*, u.name AS u_name, u.dong AS u_dong
       FROM seeker_posts s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.hidden_at IS NULL`,
  )
    .bind(params.id)
    .first<SeekerContactRow>();
  if (!post) throw notFound('구직글을 찾을 수 없어요.');
  if (post.user_id === user.id) throw badRequest('내 구직글에는 제안할 수 없어요.');

  const body = await readJson(request);
  const message = vStr(body.message, '제안 메시지', { min: 0, max: 300, optional: true });
  const available =
    vStr(body.available, '가능일', { min: 0, max: 40, optional: true }) || post.available || '날짜 협의';

  let proposedPay: number | null = null;
  if (body.proposedPay !== undefined && body.proposedPay !== null && body.proposedPay !== '') {
    proposedPay = vInt(body.proposedPay, '제안 급여', { min: 10000, max: 100_000_000 });
  }
  const payType = proposedPay ? (body.payType === '도급' ? '도급' : '일당') : post.pay_type || '협의';
  const payAmount = proposedPay ?? (payType === '협의' ? 0 : post.pay_amount || 0);

  const intro = message.trim() || `안녕하세요, 「${post.title}」 구직글 보고 연락드렸어요.`;
  const parts = [intro];
  if (proposedPay) parts.push(`제안 급여 · ${formatNumber(proposedPay)}원`);
  parts.push(`가능일 · ${available}`);
  const firstMessageText = parts.join('\n\n');

  const now = Date.now();
  const existing = await env.DB.prepare(
    "SELECT * FROM rooms WHERE kind = 'proposal' AND seeker_post_id = ? AND contractor_id = ? ORDER BY created_at DESC LIMIT 1",
  )
    .bind(post.id, user.id)
    .first<RoomRow>();

  const roomId = existing?.id ?? `room_${crypto.randomUUID()}`;
  const statements: D1PreparedStatement[] = [];

  if (existing) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO messages (id, room_id, sender_id, kind, text, created_at) VALUES (?, ?, ?, 'text', ?, ?)",
      ).bind(`msg_${crypto.randomUUID()}`, roomId, user.id, firstMessageText, now),
      env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').bind(now, roomId),
    );
  } else {
    const jobId = `job_prop_${crypto.randomUUID()}`;
    const appId = `app_${crypto.randomUUID()}`;
    const dong = findDong(post.u_dong) ?? { lat: 37.5088, lng: 127.0631 };
    const startDate = new Date(now + 9 * 3600 * 1000).toISOString().slice(0, 10);
    statements.push(
      env.DB.prepare(
        `INSERT INTO jobs (id, owner_id, urgent, process, role, title, short_title, site, dong, lat, lng,
                           start_date, period_days, time_range, pay_type, pay_amount, memo, image_key,
                           status, created_at, deleted_at, kind)
         VALUES (?, ?, 0, ?, ?, ?, ?, '구직 제안', ?, ?, ?, ?, 1, '08:00~17:00', ?, ?, ?, NULL, '마감', ?, ?, 'proposal')`,
      ).bind(
        jobId,
        user.id,
        post.process || '기타',
        post.role || '기공',
        post.title,
        post.title,
        post.u_dong || '',
        dong.lat,
        dong.lng,
        startDate,
        payType,
        payAmount,
        String(post.body ?? '').slice(0, 300),
        now,
        now,
      ),
      env.DB.prepare(
        `INSERT INTO applications (id, job_id, applicant_id, message, available, proposed_pay, status, created_at, source)
         VALUES (?, ?, ?, ?, ?, ?, '채팅중', ?, 'proposal')`,
      ).bind(appId, jobId, post.user_id, intro, available, proposedPay, now),
      env.DB.prepare(
        `INSERT INTO rooms (id, job_id, application_id, contractor_id, applicant_id, status, kind, seeker_post_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '채팅중', 'proposal', ?, ?, ?)`,
      ).bind(roomId, jobId, appId, user.id, post.user_id, post.id, now, now),
      env.DB.prepare(
        "INSERT INTO messages (id, room_id, sender_id, kind, text, created_at) VALUES (?, ?, ?, 'text', ?, ?)",
      ).bind(`msg_${crypto.randomUUID()}`, roomId, user.id, firstMessageText, now),
    );
  }
  statements.push(
    env.DB.prepare(
      `INSERT INTO room_reads (room_id, user_id, last_read_at) VALUES (?, ?, ?)
       ON CONFLICT(room_id, user_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
    ).bind(roomId, user.id, now),
    noticeStmt(
      env.DB,
      post.user_id,
      'apply',
      '구직 제안이 왔어요',
      `${post.title} · ${user.name}`,
      now,
      `/room/${roomId}`,
    ),
  );
  await env.DB.batch(statements);

  await Promise.all([
    pushRoomEvent(env, roomId, post.user_id, 'room', { notices: true }),
    pushRoomEvent(env, roomId, user.id, 'room', { notices: true }),
    sendPushToUser(env, post.user_id, {
      title: '구직 제안이 왔어요',
      body: `${post.title} · ${user.name}`,
      data: { type: 'proposal', roomId, seekerPostId: post.id },
    }),
  ]);

  const dto = await getRoomDto(env.DB, roomId, user.id);
  return json({ ok: true, roomId, reused: !!existing, room: dto }, existing ? 200 : 201);
};
