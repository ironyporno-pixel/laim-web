import { ensureAdminSchema, isAdminUser, logAdminAction, maskPhone, requireAdmin } from '../../../_lib/admin';
import { isUserBanned } from '../../../_lib/auth';
import { parseJsonArray } from '../../../_lib/domain';
import { badRequest, json, notFound, readJson } from '../../../_lib/http';
import { sendPushToUser } from '../../../_lib/push';
import { applyReportStatusChange } from '../../../_lib/reports';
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

interface CommunityLiteRow {
  id: string;
  author_id: string;
  cat: string;
  title: string;
  body: string;
  images_json: string;
  likes: number;
  created_at: number;
  deleted_at: number | null;
  hidden_at?: number | null;
}

interface CommunityCommentLiteRow {
  id: string;
  post_id: string;
  author_id: string;
  body: string;
  created_at: number;
  deleted_at: number | null;
  hidden_at?: number | null;
}

interface CommunityTargetDto {
  id: string;
  authorId: string;
  authorName: string;
  cat: string;
  title: string;
  body: string;
  images: string[];
  likes: number;
  createdAt: number;
  deleted: boolean;
  hidden: boolean;
}

interface SeekerTargetDto {
  id: string;
  user_id: string;
  authorName: string;
  process: string;
  role: string;
  title: string;
  body: string;
  createdAt: number;
  hidden: boolean;
}

interface CommentTargetDto {
  id: string;
  postId: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: number;
  deleted: boolean;
  hidden: boolean;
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

/** 신고 대상이 커뮤니티 글일 때 — 제목·본문·작성자 */
async function loadCommunityTarget(
  db: PagesContext['env']['DB'],
  id: string,
): Promise<{ dto: CommunityTargetDto; author: UserRow | null } | null> {
  const row = await db
    .prepare(
      'SELECT id, author_id, cat, title, body, images_json, likes, created_at, deleted_at, hidden_at FROM community_posts WHERE id = ?',
    )
    .bind(id)
    .first<CommunityLiteRow>();
  if (!row) return null;
  const author = await loadUser(db, row.author_id);
  return {
    author,
    dto: {
      id: row.id,
      authorId: row.author_id,
      authorName: author?.name ?? '(탈퇴 회원)',
      cat: row.cat,
      title: row.title,
      body: row.body,
      images: parseJsonArray(row.images_json),
      likes: row.likes,
      createdAt: row.created_at,
      deleted: !!row.deleted_at,
      hidden: !!row.hidden_at,
    },
  };
}

/** 신고 대상이 구직글일 때 — 제목·작성자·본문 */
async function loadSeekerTarget(
  db: PagesContext['env']['DB'],
  id: string,
): Promise<{ dto: SeekerTargetDto; author: UserRow | null } | null> {
  const row = await db
    .prepare(
      `SELECT s.id, s.user_id, s.process, s.role, s.title, s.body, s.created_at, s.hidden_at, u.name AS author_name
         FROM seeker_posts s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
    )
    .bind(id)
    .first<SeekerRowLite & { author_name: string | null; hidden_at?: number | null }>();
  if (!row) return null;
  const author = await loadUser(db, row.user_id);
  return {
    author,
    dto: {
      id: row.id,
      user_id: row.user_id,
      authorName: author?.name ?? row.author_name ?? '(탈퇴 회원)',
      process: row.process,
      role: row.role,
      title: row.title,
      body: row.body,
      createdAt: row.created_at,
      hidden: !!row.hidden_at,
    },
  };
}

/** 신고 대상이 댓글일 때 — 댓글 내용·작성자 (원글은 따로 불러온다) */
async function loadCommentTarget(
  db: PagesContext['env']['DB'],
  id: string,
): Promise<{ dto: CommentTargetDto; author: UserRow | null } | null> {
  const row = await db
    .prepare('SELECT id, post_id, author_id, body, created_at, deleted_at, hidden_at FROM community_comments WHERE id = ?')
    .bind(id)
    .first<CommunityCommentLiteRow>();
  if (!row) return null;
  const author = await loadUser(db, row.author_id);
  return {
    author,
    dto: {
      id: row.id,
      postId: row.post_id,
      authorId: row.author_id,
      authorName: author?.name ?? '(탈퇴 회원)',
      body: row.body,
      createdAt: row.created_at,
      deleted: !!row.deleted_at,
      hidden: !!row.hidden_at,
    },
  };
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
  let seeker: SeekerTargetDto | null = null;
  let community: CommunityTargetDto | null = null;
  let comment: CommentTargetDto | null = null;
  let room: RoomRowLite | null = null;

  const type = report.target_type;
  const targetId = report.target_id || '';

  const applyCommunity = async (id: string) => {
    const t = await loadCommunityTarget(db, id);
    if (t) {
      community = t.dto;
      targetUserRow = t.author;
    }
  };
  const applySeeker = async (id: string) => {
    const t = await loadSeekerTarget(db, id);
    if (t) {
      seeker = t.dto;
      targetUserRow = t.author;
    }
  };
  const applyComment = async (id: string) => {
    const t = await loadCommentTarget(db, id);
    if (!t) return;
    comment = t.dto;
    targetUserRow = t.author;
    if (!community) {
      const p = await loadCommunityTarget(db, t.dto.postId);
      if (p) community = p.dto;
    }
  };

  if (type === 'chat' && targetId) {
    room = await db.prepare('SELECT * FROM rooms WHERE id = ?').bind(targetId).first<RoomRowLite>();
  } else if (type === 'job' && targetId) {
    job = await db
      .prepare('SELECT id, owner_id, title, status, site, dong, pay_type, pay_amount, created_at FROM jobs WHERE id = ?')
      .bind(targetId)
      .first<JobRowLite>();
    if (job) targetUserRow = await loadUser(db, job.owner_id);
  } else if (type === 'community' && targetId) {
    await applyCommunity(targetId);
  } else if (type === 'seeker' && targetId) {
    await applySeeker(targetId);
  } else if (type === 'comment' && targetId) {
    await applyComment(targetId);
  } else if (type === 'user') {
    if (targetId) targetUserRow = await loadUser(db, targetId);
  } else if (targetId) {
    // etc — 대상 id 가 회원/채팅방/공고/커뮤니티 글/구직글/댓글 중 무엇인지 추정해 본다
    if (targetId.startsWith('u_')) targetUserRow = await loadUser(db, targetId);
    else if (targetId.startsWith('room_')) {
      room = await db.prepare('SELECT * FROM rooms WHERE id = ?').bind(targetId).first<RoomRowLite>();
    } else if (targetId.startsWith('job_')) {
      job = await db
        .prepare('SELECT id, owner_id, title, status, site, dong, pay_type, pay_amount, created_at FROM jobs WHERE id = ?')
        .bind(targetId)
        .first<JobRowLite>();
      if (job) targetUserRow = await loadUser(db, job.owner_id);
    } else if (targetId.startsWith('cp_')) {
      await applyCommunity(targetId);
    } else if (targetId.startsWith('seek_')) {
      await applySeeker(targetId);
    } else if (targetId.startsWith('cc_')) {
      await applyComment(targetId);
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
    targetCommunity: community,
    targetComment: comment,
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

  // 처리완료 → 대상 글/댓글/구직글을 전체 숨김 · 기각(또는 다른 상태로 되돌림) → 이 신고가 숨긴 경우 원상복구
  const hideEffect = await applyReportStatusChange(env.DB, row, status, now);

  // 상태가 실제로 바뀐 경우에만 신고자에게 알림을 보낸다
  if (row.status !== status) {
    const tpl = STATUS_NOTICE[status];
    if (tpl) {
      const noticeBody = tpl.body(row.reason);
      try {
        await noticeStmt(env.DB, row.reporter_id, 'system', tpl.title, noticeBody, now, '/safety').run();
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
    detail: `${row.reason} · ${row.status} → ${status}${
      hideEffect === 'hidden' ? ' (대상 숨김)' : hideEffect === 'restored' ? ' (대상 복구)' : ''
    }`,
  });

  return json({ ok: true, id: row.id, status, targetEffect: hideEffect });
};
