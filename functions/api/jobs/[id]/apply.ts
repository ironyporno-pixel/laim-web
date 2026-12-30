import { requireUser } from '../../../_lib/auth';
import { formatNumber } from '../../../_lib/domain';
import { badRequest, conflict, json, notFound, readJson, vInt, vStr } from '../../../_lib/http';
import { sendPushToUser } from '../../../_lib/push';
import { pushRoomEvent } from '../../../_lib/realtime';
import { noticeStmt } from '../../../_lib/repo';
import type { ApplicationRow, D1PreparedStatement, JobRow, PagesContext, UserRow } from '../../../_lib/types';

/** POST /api/jobs/:id/apply — 공고에 지원하고 발주자와의 채팅방을 연다 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const jobId = params.id;
  const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(jobId).first<JobRow>();
  if (!job) throw notFound('공고를 찾을 수 없어요.');
  if (job.owner_id === user.id) throw badRequest('내가 올린 공고에는 지원할 수 없어요.');
  if (job.status !== '모집중') throw conflict('이미 마감된 공고예요.');

  const existing = await env.DB.prepare(
    `SELECT a.*, r.id AS room_id FROM applications a LEFT JOIN rooms r ON r.application_id = a.id
     WHERE a.job_id = ? AND a.applicant_id = ?`,
  )
    .bind(jobId, user.id)
    .first<ApplicationRow & { room_id: string | null }>();
  if (existing) {
    return json({ ok: true, alreadyApplied: true, applicationId: existing.id, roomId: existing.room_id });
  }

  const body = await readJson(request);
  const message = vStr(body.message, '한마디', { min: 1, max: 300 });
  const available = vStr(body.available, '가능 날짜', { min: 0, max: 40, optional: true }) || '날짜 협의';
  let proposedPay: number | null = null;
  if (body.proposedPay !== undefined && body.proposedPay !== null && body.proposedPay !== '') {
    proposedPay = vInt(body.proposedPay, '제시 급여', { min: 10000, max: 100_000_000 });
  }

  const owner = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(job.owner_id).first<UserRow>();
  if (!owner) throw notFound('공고 작성자를 찾을 수 없어요.');

  const now = Date.now();
  const applicationId = `app_${crypto.randomUUID()}`;
  const roomId = `room_${crypto.randomUUID()}`;
  const firstMessageText = proposedPay
    ? `${message}\n\n제시 급여 · ${formatNumber(proposedPay)}원`
    : message;

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO applications (id, job_id, applicant_id, message, available, proposed_pay, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '지원완료', ?)`,
    ).bind(applicationId, jobId, user.id, message, available, proposedPay, now),
    env.DB.prepare(
      `INSERT INTO rooms (id, job_id, application_id, contractor_id, applicant_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '지원완료', ?, ?)`,
    ).bind(roomId, jobId, applicationId, job.owner_id, user.id, now, now),
    env.DB.prepare(
      `INSERT INTO messages (id, room_id, sender_id, kind, text, created_at) VALUES (?, ?, ?, 'text', ?, ?)`,
    ).bind(`msg_${crypto.randomUUID()}`, roomId, user.id, firstMessageText, now),
    env.DB.prepare(
      `INSERT INTO room_reads (room_id, user_id, last_read_at) VALUES (?, ?, ?)
       ON CONFLICT(room_id, user_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
    ).bind(roomId, user.id, now),
    noticeStmt(env.DB, job.owner_id, 'apply', '새 지원자가 왔어요', `${job.title} · ${user.name}`, now, `/room/${roomId}`),
    noticeStmt(env.DB, user.id, 'apply', '지원을 보냈어요', `${job.title} · ${owner.name}`, now, `/room/${roomId}`),
  ];
  await env.DB.batch(statements);

  // 실시간: 발주자 채팅 목록·알림에 새 지원(새 채팅방)을 즉시 반영, 지원자 다른 기기에도 반영
  await Promise.all([
    pushRoomEvent(env, roomId, job.owner_id, 'room', { notices: true }),
    pushRoomEvent(env, roomId, user.id, 'room', { notices: true }),
    sendPushToUser(env, job.owner_id, {
      title: '새 지원자가 왔어요',
      body: `${job.title} · ${user.name}`,
      data: { type: 'apply', roomId, jobId },
    }),
  ]);

  return json(
    {
      ok: true,
      applicationId,
      roomId,
      application: {
        id: applicationId,
        jobId,
        roomId,
        status: '지원완료',
        message,
        available,
        proposedPay: proposedPay ?? undefined,
        createdAt: now,
      },
    },
    201,
  );
};
