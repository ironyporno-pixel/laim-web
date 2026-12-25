import { ensureAdminSchema, isAdminUser, logAdminAction, maskPhone, requireAdmin } from '../../../_lib/admin';
import { isUserBanned } from '../../../_lib/auth';
import { badRequest, json, notFound, readJson } from '../../../_lib/http';
import { sendPushToUser } from '../../../_lib/push';
import { noticeStmt } from '../../../_lib/repo';
import type { PagesContext, UserRow } from '../../../_lib/types';

const STATUSES = ['접수', '검토중', '처리완료', '기각'] as const;

interface ReportRow {
  id: string;
  reporter_id: string;
  target_type: string;
  target_id: string;
  reason: string;
  detail: string;
  status: string;
  created_at: number;
  evidence_url?: string | null;
}

interface RoomRowLite {
  id: string;
  job_id: string;
  application_id: string;
  contractor_id: string;
  applicant_id: string;
  status: string;
  created_at: number;
  updated_at: number;
  cancelled_at?: number | null;
  cancel_kind?: string | null;
  cancel_reason?: string | null;
}

interface JobRowLite {
  id: string;
  owner_id: string;
  title: string;
  status: string;
  site: string;
  dong: string;
  pay_type: string;
  pay_amount: number;
  created_at: number;
}

interface SeekerRowLite {
  id: string;
  user_id: string;
  process: string;
  role: string;
  title: string;
  body: string;
  created_at: number;
}

interface MessageLite {
  id: string;
  sender_id: string | null;
  kind: string;
  text: string;
  created_at: number;
  sender_name: string | null;
}

function userBrief(u: UserRow | null, env: PagesContext['env']) {
  if (!u) return null;
  const banned = isUserBanned(u);
  return {
    id: u.id,
    name: u.name,
    phoneMasked: maskPhone(u.phone),
    role: u.role,
    dong: u.dong,
    temp: u.temp,
    completedJobs: u.completed_jobs,
    verifiedPhone: !!u.verified_phone,
    verifiedBiz: !!u.verified_biz,
    isAdmin: isAdminUser(u, env),
    banned,
    bannedAt: banned ? (u.banned_at ?? null) : null,
    bannedUntil: banned ? (u.banned_until ?? null) : null,
    bannedReason: banned ? (u.banned_reason ?? '') : '',
    createdAt: u.created_at,
  };
}

async function loadUser(db: PagesContext['env']['DB'], id: string | null | undefined): Promise<UserRow | null> {
  if (!id) return null;
  const u = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
  return u ?? null;
}

/**
 * GET /api/admin/reports/:id — 신고 상세 (대상 회원 · 공고 · 구직글 · 채팅방/최근 메시지)
 *  · 채팅 메시지는 이 신고 상세를 통해서만 열린다(전체 채팅방을 훑는 별도 API 없음).
 *  · 메시지를 함께 보여 주면 admin_logs 에 report.view_chat 으로 반드시 기록한다.
 */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  const db = env.DB;

  const report = await db.prepare('SELECT * FROM reports WHERE id = ?').bind(params.id).first<ReportRow>();
  if (!report) throw notFound('신고를 찾을 수 없어요.');

  const reporterRow = await loadUser(db, report.reporter_id);

  let targetUserRow: UserRow | null = null;
  let job: JobRowLite | null = null;
  let seeker: SeekerRowLite | null = null;
  let room: RoomRowLite | null = null;

  const type = report.target_type;
  const targetId = report.target_id || '';

  if (type === 'chat' && targetId) {
    room = await db.prepare('SELECT * FROM rooms WHERE id = ?').bind(targetId).first<RoomRowLite>();
  } else if (type === 'job' && targetId) {
    job = await db
      .prepare('SELECT id, owner_id, title, status, site, dong, pay_type, pay_amount, created_at FROM jobs WHERE id = ?')
      .bind(targetId)
      .first<JobRowLite>();
    if (job) targetUserRow = await loadUser(db, job.owner_id);
  } else if (type === 'community' && targetId) {
    seeker = await db
      .prepare('SELECT id, user_id, process, role, title, body, created_at FROM seeker_posts WHERE id = ?')
      .bind(targetId)
      .first<SeekerRowLite>();
    if (seeker) targetUserRow = await loadUser(db, seeker.user_id);
  } else if (type === 'user') {
    if (targetId) targetUserRow = await loadUser(db, targetId);
  } else if (targetId) {
    // etc — 대상 id 가 회원/채팅방/공고 중 무엇인지 추정해 본다
    if (targetId.startsWith('u_')) targetUserRow = await loadUser(db, targetId);
    else if (targetId.startsWith('room_')) {
      room = await db.prepare('SELECT * FROM rooms WHERE id = ?').bind(targetId).first<RoomRowLite>();
    } else if (targetId.startsWith('job_')) {
      job = await db
        .prepare('SELECT id, owner_id, title, status, site, dong, pay_type, pay_amount, created_at FROM jobs WHERE id = ?')
        .bind(targetId)
        .first<JobRowLite>();
      if (job) targetUserRow = await loadUser(db, job.owner_id);
    }
  }

  // 채팅방 연결: 채팅 신고이거나, 신고자와 대상 회원(짝) 사이의 최근 방이 있으면 함께 본다
  if (!room && reporterRow) {
    if (job) {
      room = await db
        .prepare(
          `SELECT * FROM rooms WHERE job_id = ? AND (contractor_id = ? OR applicant_id = ?)
           ORDER BY updated_at DESC LIMIT 1`,
        )
        .bind(job.id, reporterRow.id, reporterRow.id)
        .first<RoomRowLite>();
    } else if (targetUserRow && targetUserRow.id !== reporterRow.id) {
      room = await db
        .prepare(
          `SELECT * FROM rooms
            WHERE (contractor_id = ? AND applicant_id = ?) OR (contractor_id = ? AND applicant_id = ?)
            ORDER BY updated_at DESC LIMIT 1`,
        )
        .bind(reporterRow.id, targetUserRow.id, targetUserRow.id, reporterRow.id)
        .first<RoomRowLite>();
    }
  }

  // 채팅방 상세 + 최근 메시지 (열람 시 작업 로그 기록)
  let roomDto: Record<string, unknown> | null = null;
  let messages: Record<string, unknown>[] = [];
  if (room) {
    const contractor = await loadUser(db, room.contractor_id);
    const applicant = await loadUser(db, room.applicant_id);
    const jobRow = await db
      .prepare('SELECT title FROM jobs WHERE id = ?')
      .bind(room.job_id)
      .first<{ title: string }>();

    const msgRes = await db
      .prepare(
        `SELECT m.id, m.sender_id, m.kind, m.text, m.created_at, u.name AS sender_name
           FROM messages m LEFT JOIN users u ON u.id = m.sender_id
          WHERE m.room_id = ?
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 50`,
      )
      .bind(room.id)
      .all<MessageLite>();
    messages = (msgRes.results ?? []).slice().reverse().map((m) => ({
      id: m.id,
      senderId: m.sender_id,
      senderName: m.sender_id === null ? '시스템' : (m.sender_name ?? '(탈퇴 회원)'),
      kind: m.kind,
      text: m.text,
      createdAt: m.created_at,
    }));

    roomDto = {
      id: room.id,
      jobId: room.job_id,
      jobTitle: jobRow?.title ?? '공고',
      contractorId: room.contractor_id,
      contractorName: contractor?.name ?? '(탈퇴 회원)',
      applicantId: room.applicant_id,
      applicantName: applicant?.name ?? '(탈퇴 회원)',
      status: room.cancelled_at ? '취소' : room.status,
      cancelled: !!room.cancelled_at,
      cancelKind: room.cancel_kind ?? null,
      cancelReason: room.cancel_reason ?? null,
      createdAt: room.created_at,
      updatedAt: room.updated_at,
    };

    if (!targetUserRow) {
      // 채팅 신고 — 신고자의 상대방을 대상 회원으로 보여 준다
      const peerId = reporterRow
        ? room.contractor_id === reporterRow.id
          ? room.applicant_id
          : room.contractor_id
        : room.applicant_id;
      targetUserRow = await loadUser(db, peerId);
    }

    await logAdminAction(db, admin, {
      action: 'report.view_chat',
      targetType: 'report',
      targetId: report.id,
      detail: room.id,
    });
  }

  // 대상 회원이 없는 신고(예: 안전센터에서 대상 없이 접수한 회원 신고) — 신고자의 최근 채팅방 목록만 참고로 보여 준다
  let relatedRooms: { id: string; jobTitle: string; peerName: string; status: string; updatedAt: number }[] = [];
  if (!room && reporterRow && !targetUserRow) {
    const rr = await db
      .prepare(
        `SELECT r.id, r.updated_at, r.cancelled_at, r.status, j.title AS job_title,
                CASE WHEN r.contractor_id = ? THEN ua.name ELSE uc.name END AS peer_name
           FROM rooms r
           LEFT JOIN jobs j ON j.id = r.job_id
           LEFT JOIN users uc ON uc.id = r.contractor_id
           LEFT JOIN users ua ON ua.id = r.applicant_id
          WHERE r.contractor_id = ? OR r.applicant_id = ?
          ORDER BY r.updated_at DESC LIMIT 5`,
      )
      .bind(reporterRow.id, reporterRow.id, reporterRow.id)
      .all<{ id: string; updated_at: number; cancelled_at?: number | null; status: string; job_title: string | null; peer_name: string | null }>();
    relatedRooms = (rr.results ?? []).map((r) => ({
      id: r.id,
      jobTitle: r.job_title ?? '공고',
      peerName: r.peer_name ?? '(탈퇴 회원)',
      status: r.cancelled_at ? '취소' : r.status,
      updatedAt: r.updated_at,
    }));
  }

  return json({
    ok: true,
    report: {
      id: report.id,
      reporterId: report.reporter_id,
      reporterName: reporterRow?.name ?? '(탈퇴 회원)',
      targetType: report.target_type,
      targetId: report.target_id,
      reason: report.reason,
      detail: report.detail,
      status: report.status,
      createdAt: report.created_at,
      evidenceUrl: report.evidence_url ?? '',
    },
    reporter: userBrief(reporterRow, env),
    targetUser: userBrief(targetUserRow, env),
    targetJob: job,
    targetSeeker: seeker,
    room: roomDto,
    messages,
    messagesIncluded: messages.length > 0,
    relatedRooms,
  });
};

const STATUS_NOTICE: Record<string, { title: string; body: (reason: string) => string }> = {
  검토중: { title: '신고가 검토 중이에요', body: (reason) => `${reason} 신고를 운영진이 확인하고 있어요.` },
  처리완료: { title: '신고 처리가 완료됐어요', body: (reason) => `${reason} 신고에 대한 조치가 완료됐어요.` },
  기각: { title: '신고가 기각됐어요', body: (reason) => `${reason} 신고는 기각됐어요. 자세한 내용은 운영진에게 문의해 주세요.` },
};

/**
 * PATCH /api/admin/reports/:id — 신고 처리 상태 변경 + 신고자에게 결과 알림(앱 알림 + 푸시)
 */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  const row = await env.DB.prepare('SELECT * FROM reports WHERE id = ?').bind(params.id).first<ReportRow>();
  if (!row) throw notFound('신고를 찾을 수 없어요.');

  const body = await readJson(request);
  const status = body.status;
  if (typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) {
    throw badRequest('상태는 접수 · 검토중 · 처리완료 · 기각 중 하나여야 해요.');
  }

  const now = Date.now();
  await env.DB.prepare('UPDATE reports SET status = ? WHERE id = ?').bind(status, row.id).run();

  // 상태가 실제로 바뀐 경우에만 신고자에게 알림을 보낸다
  if (row.status !== status) {
    const tpl = STATUS_NOTICE[status];
    if (tpl) {
      const noticeBody = tpl.body(row.reason);
      try {
        await noticeStmt(env.DB, row.reporter_id, 'system', tpl.title, noticeBody, now).run();
      } catch {
        // 신고자가 탈퇴했거나 알림 기록 실패 — 상태 변경은 유지
      }
      await sendPushToUser(env, row.reporter_id, {
        title: tpl.title,
        body: noticeBody,
        data: { type: 'report', reportId: row.id, status },
      });
    }
  }

  await logAdminAction(env.DB, admin, {
    action: 'report.status',
    targetType: 'report',
    targetId: row.id,
    detail: `${row.reason} · ${row.status} → ${status}`,
  });

  return json({ ok: true, id: row.id, status });
};
