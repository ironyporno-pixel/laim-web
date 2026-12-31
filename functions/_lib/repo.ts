/** D1 조회 + 앱(laim-app)이 쓰는 DTO 모양으로 변환 */

import { parseChatImages, parseChatVideo } from './chatMedia';
import {
  DONG_LIST,
  clockLabel,
  findDong,
  formatPay,
  haversineKm,
  levelOf,
  parseJsonArray,
  round1,
  startInDaysFromDate,
} from './domain';
import type {
  ApplicationRow,
  D1Database,
  D1PreparedStatement,
  JobRow,
  MessageRow,
  NoticeRow,
  ReviewRow,
  RoomRow,
  SeekerPostRow,
  UserRow,
} from './types';

/* ───────────── 프로필 ───────────── */

export function toProfile(user: UserRow, isAdmin = false) {
  const tagsReceived = parseJsonArray(user.tags_received);
  const processes = parseJsonArray(user.processes);
  return {
    name: user.name,
    initial: user.initial,
    dong: user.dong,
    processes: processes.length ? processes : ['목공'],
    role: user.role,
    accountType: user.account_type || '작업자',
    careerYears: user.career_years,
    bio: user.bio,
    equipment: user.equipment,
    temp: round1(user.temp),
    completedJobs: user.completed_jobs,
    rehires: user.rehires,
    tagsCount: tagsReceived.length,
    tagsReceived,
    noShows: user.no_shows,
    verifiedBiz: !!user.verified_biz,
    verifiedPhone: !!user.verified_phone,
    responseRate: user.response_rate,
    photoUri: user.photo_uri ?? null,
    isAdmin: !!isAdmin,
  };
}

export function userMetrics(user: UserRow) {
  return {
    temp: user.temp,
    completedJobs: user.completed_jobs,
    rehires: user.rehires,
    tagsCount: parseJsonArray(user.tags_received).length,
    noShows: user.no_shows,
  };
}

/* ───────────── 공고 ───────────── */

interface JobJoinRow extends JobRow {
  owner_name: string;
  owner_temp: number;
  owner_biz: number;
  owner_response: number;
  applicants_count: number;
}

export interface LoadJobsOpts {
  process?: string;
  role?: string;
  urgent?: boolean;
  q?: string;
  status?: string;
  ownerId?: string;
  limit?: number;
  offset?: number;
}

export async function loadJobs(db: D1Database, viewerId: string | null, opts: LoadJobsOpts = {}) {
  const now = Date.now();
  const where: string[] = ['j.deleted_at IS NULL', "j.kind = 'job'"];
  const bind: unknown[] = [];

  if (viewerId) {
    // 모집 중인 공고 + 내가 올린 공고(마감·완료 포함) + 내가 지원한 공고
    where.push(
      `(j.status = ? OR j.owner_id = ? OR EXISTS (SELECT 1 FROM applications a2 WHERE a2.job_id = j.id AND a2.applicant_id = ?))`,
    );
    bind.push('모집중', viewerId, viewerId);
    // 차단(양방향)된 사람이 올린 공고는 목록에서 숨긴다 — 내 공고는 그대로 보인다
    where.push(
      `(j.owner_id = ? OR NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = ? AND b.blocked_id = j.owner_id) OR (b.blocked_id = ? AND b.blocker_id = j.owner_id)))`,
    );
    bind.push(viewerId, viewerId, viewerId);
  } else {
    where.push('j.status = ?');
    bind.push('모집중');
  }
  if (opts.process) {
    where.push('j.process = ?');
    bind.push(opts.process);
  }
  if (opts.role) {
    // 역할이 여러 개 저장돼 있을 수 있어(쉼표로 이음) 포함 여부로 거른다
    where.push("(',' || j.role || ',') LIKE ?");
    bind.push(`%,${opts.role},%`);
  }
  if (opts.urgent) where.push('j.urgent = 1');
  if (opts.status) {
    where.push('j.status = ?');
    bind.push(opts.status);
  }
  if (opts.ownerId) {
    where.push('j.owner_id = ?');
    bind.push(opts.ownerId);
  }
  if (opts.q) {
    where.push('(j.title LIKE ? OR j.site LIKE ? OR j.dong LIKE ? OR j.process LIKE ? OR u.name LIKE ?)');
    const like = `%${opts.q}%`;
    bind.push(like, like, like, like, like);
  }

  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  bind.push(limit, offset);

  const sql = `
    SELECT j.*,
           u.name AS owner_name,
           u.temp AS owner_temp,
           u.verified_biz AS owner_biz,
           u.response_rate AS owner_response,
           (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id AND a.status != '다음에') AS applicants_count
    FROM jobs j
    JOIN users u ON u.id = j.owner_id
    WHERE ${where.join(' AND ')}
    ORDER BY j.created_at DESC
    LIMIT ? OFFSET ?
  `;
  const { results } = await db.prepare(sql).bind(...bind).all<JobJoinRow>();
  const rows = results ?? [];
  if (rows.length === 0) return [];

  const photosByJob = new Map<string, string[]>();
  // D1 쿼리당 바인딩 100개 한도 — 공고가 많아도 한 번에 90개씩 나눠 조회해 합친다
  const PHOTO_CHUNK = 90;
  for (let i = 0; i < rows.length; i += PHOTO_CHUNK) {
    const ids = rows.slice(i, i + PHOTO_CHUNK).map((r) => r.id);
    const placeholders = ids.map(() => '?').join(',');
    const photoRes = await db
      .prepare(`SELECT job_id, data_url FROM job_photos WHERE job_id IN (${placeholders}) ORDER BY position ASC`)
      .bind(...ids)
      .all<{ job_id: string; data_url: string }>();
    for (const p of photoRes.results ?? []) {
      const list = photosByJob.get(p.job_id) ?? [];
      list.push(p.data_url);
      photosByJob.set(p.job_id, list);
    }
  }

  return rows.map((r) => toJobDto(r, viewerId, now, photosByJob.get(r.id) ?? []));
}

function toJobDto(r: JobJoinRow, viewerId: string | null, now: number, photos: string[]) {
  return {
    id: r.id,
    ownerId: r.owner_id,
    urgent: !!r.urgent,
    process: r.process,
    role: r.role,
    title: r.title,
    shortTitle: r.short_title,
    site: r.site,
    dong: r.dong,
    lat: r.lat,
    lng: r.lng,
    startInDays: startInDaysFromDate(r.start_date, now),
    periodDays: r.period_days,
    timeRange: r.time_range,
    payType: r.pay_type,
    payAmount: r.pay_amount,
    contractor: r.owner_name,
    contractorTemp: round1(r.owner_temp),
    contractorBiz: !!r.owner_biz,
    contractorResponseRate: r.owner_response,
    applicants: r.applicants_count,
    minsAgo: Math.max(0, Math.round((now - r.created_at) / 60000)),
    imageKey: r.image_key || null,
    photos: photos.length ? photos : undefined,
    memo: r.memo,
    mine: viewerId ? r.owner_id === viewerId : false,
    status: r.status,
    justCreated: false,
    confirmedWith: r.confirmed_with || undefined,
    createdAt: r.created_at,
  };
}

export async function getJobDto(db: D1Database, jobId: string, viewerId: string | null) {
  const row = await db
    .prepare(
      `SELECT j.*,
              u.name AS owner_name,
              u.temp AS owner_temp,
              u.verified_biz AS owner_biz,
              u.response_rate AS owner_response,
              (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id AND a.status != '다음에') AS applicants_count
       FROM jobs j JOIN users u ON u.id = j.owner_id
       WHERE j.id = ? AND j.deleted_at IS NULL`,
    )
    .bind(jobId)
    .first<JobJoinRow>();
  if (!row) return null;
  const photos = await db
    .prepare('SELECT data_url FROM job_photos WHERE job_id = ? ORDER BY position ASC')
    .bind(jobId)
    .all<{ data_url: string }>();
  return toJobDto(row, viewerId, Date.now(), (photos.results ?? []).map((p) => p.data_url));
}

/* ───────────── 지원 · 지원자 ───────────── */

export function toApplicationDto(row: ApplicationRow, roomId: string | null) {
  return {
    id: row.id,
    jobId: row.job_id,
    roomId: roomId ?? '',
    status: row.cancelled_at ? '취소' : row.status,
    message: row.message,
    available: row.available,
    proposedPay: row.proposed_pay ?? undefined,
    createdAt: row.created_at,
  };
}

interface ApplicantJoinRow extends ApplicationRow {
  room_id: string | null;
  u_name: string;
  u_initial: string;
  u_dong: string;
  u_processes: string;
  u_role: string;
  u_career_years: number;
  u_temp: number;
  u_completed_jobs: number;
  u_rehires: number;
  u_tags_received: string;
  u_no_shows: number;
  job_dong: string;
  job_lat: number;
  job_lng: number;
}

export async function loadApplications(db: D1Database, userId: string) {
  const myRes = await db
    .prepare(
      `SELECT a.*, r.id AS room_id
       FROM applications a LEFT JOIN rooms r ON r.application_id = a.id
       WHERE a.applicant_id = ? AND a.source = 'apply' ORDER BY a.created_at DESC`,
    )
    .bind(userId)
    .all<ApplicationRow & { room_id: string | null }>();
  const myApplications = (myRes.results ?? []).map((r) => toApplicationDto(r, r.room_id));

  const appRes = await db
    .prepare(
      `SELECT a.*, r.id AS room_id,
              u.name AS u_name, u.initial AS u_initial, u.dong AS u_dong, u.processes AS u_processes,
              u.role AS u_role, u.career_years AS u_career_years, u.temp AS u_temp,
              u.completed_jobs AS u_completed_jobs, u.rehires AS u_rehires,
              u.tags_received AS u_tags_received, u.no_shows AS u_no_shows,
              j.dong AS job_dong, j.lat AS job_lat, j.lng AS job_lng
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       JOIN users u ON u.id = a.applicant_id
       LEFT JOIN rooms r ON r.application_id = a.id
       WHERE j.owner_id = ? AND j.deleted_at IS NULL AND a.source = 'apply'
       ORDER BY a.created_at DESC`,
    )
    .bind(userId)
    .all<ApplicantJoinRow>();

  const applicants = (appRes.results ?? []).map((r) => {
    const processes = parseJsonArray(r.u_processes);
    const tags = parseJsonArray(r.u_tags_received);
    const dong = findDong(r.u_dong);
    const distanceKm = dong ? round1(haversineKm(dong.lat, dong.lng, r.job_lat, r.job_lng)) : 0;
    return {
      id: r.id,
      userId: r.applicant_id,
      jobId: r.job_id,
      name: r.u_name,
      initial: r.u_initial,
      processLabel: processes[0] ?? '기공',
      role: r.u_role,
      careerYears: r.u_career_years,
      yearsLabel: `경력 ${r.u_career_years}년`,
      distanceKm,
      temp: round1(r.u_temp),
      completedJobs: r.u_completed_jobs,
      rehires: r.u_rehires,
      tagsCount: tags.length,
      noShows: r.u_no_shows,
      tags: tags.slice(0, 3),
      message: r.message,
      available: r.available,
      proposedPay: r.proposed_pay ?? undefined,
      status: r.cancelled_at ? '취소' : r.status,
      roomId: r.room_id ?? undefined,
    };
  });

  return { myApplications, applicants };
}

export async function getApplicationRow(db: D1Database, applicationId: string) {
  return db.prepare('SELECT * FROM applications WHERE id = ?').bind(applicationId).first<ApplicationRow>();
}

export async function getApplicationDtoForApplicant(db: D1Database, applicationId: string) {
  const row = await db
    .prepare(
      `SELECT a.*, r.id AS room_id FROM applications a LEFT JOIN rooms r ON r.application_id = a.id
       WHERE a.id = ? AND a.applicant_id = (SELECT applicant_id FROM applications WHERE id = ?)`,
    )
    .bind(applicationId, applicationId)
    .first<ApplicationRow & { room_id: string | null }>();
  return row ? toApplicationDto(row, row.room_id) : null;
}

/* ───────────── 채팅방 · 메시지 ───────────── */

/**
 * 두 회원 사이에 차단(user_blocks)이 어느 방향으로든 있는지 — 채팅·공고 필터에 쓴다
 */
export async function isBlockedBetween(db: D1Database, a: string, b: string): Promise<boolean> {
  if (!a || !b || a === b) return false;
  const row = await db
    .prepare(
      'SELECT 1 AS x FROM user_blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1',
    )
    .bind(a, b, b, a)
    .first<{ x: number }>();
  return !!row;
}

export async function loadRooms(db: D1Database, viewerId: string, roomId?: string) {
  // 차단(양방향)된 상대와의 채팅방은 목록·단건 모두 숨긴다 — 상대 계정은 내가 발주자면 applicant_id, 아니면 contractor_id
  const notBlocked = `NOT EXISTS (
    SELECT 1 FROM user_blocks b
     WHERE (b.blocker_id = ? AND b.blocked_id = CASE WHEN rooms.contractor_id = ? THEN rooms.applicant_id ELSE rooms.contractor_id END)
        OR (b.blocked_id = ? AND b.blocker_id = CASE WHEN rooms.contractor_id = ? THEN rooms.applicant_id ELSE rooms.contractor_id END)
  )`;
  const sql = roomId
    ? `SELECT * FROM rooms WHERE id = ? AND (contractor_id = ? OR applicant_id = ?) AND ${notBlocked}`
    : `SELECT * FROM rooms WHERE (contractor_id = ? OR applicant_id = ?) AND ${notBlocked} ORDER BY updated_at DESC`;
  const bind = roomId
    ? [roomId, viewerId, viewerId, viewerId, viewerId, viewerId, viewerId]
    : [viewerId, viewerId, viewerId, viewerId, viewerId, viewerId];
  const { results } = await db.prepare(sql).bind(...bind).all<RoomRow>();
  const rooms = results ?? [];
  if (rooms.length === 0) return [];

  const ids = rooms.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');

  const [appsRes, msgsRes, reviewsRes, readsRes] = await Promise.all([
    db.prepare(`SELECT * FROM applications WHERE id IN (${rooms.map(() => '?').join(',')})`).bind(...rooms.map((r) => r.application_id)).all<ApplicationRow>(),
    db.prepare(`SELECT * FROM messages WHERE room_id IN (${ph}) ORDER BY created_at ASC, id ASC`).bind(...ids).all<MessageRow>(),
    db.prepare(`SELECT * FROM reviews WHERE room_id IN (${ph}) ORDER BY created_at ASC`).bind(...ids).all<ReviewRow>(),
    // 양쪽 참여자의 마지막 읽은 시각 — 내 안읽음 계산 + 내 메시지 '읽음' 표시(peerLastReadAt)에 쓴다
    db.prepare(`SELECT room_id, user_id, last_read_at FROM room_reads WHERE room_id IN (${ph})`).bind(...ids).all<{ room_id: string; user_id: string; last_read_at: number }>(),
  ]);

  const appById = new Map((appsRes.results ?? []).map((a) => [a.id, a]));
  const jobIds = Array.from(new Set(rooms.map((r) => r.job_id)));
  const jobPh = jobIds.map(() => '?').join(',');
  const jobsRes = await db
    .prepare(`SELECT id, owner_id, title, pay_type, pay_amount FROM jobs WHERE id IN (${jobPh})`)
    .bind(...jobIds)
    .all<Pick<JobRow, 'id' | 'owner_id' | 'title' | 'pay_type' | 'pay_amount'>>();
  const jobById = new Map((jobsRes.results ?? []).map((j) => [j.id, j]));

  const userIds = Array.from(new Set(rooms.flatMap((r) => [r.contractor_id, r.applicant_id])));
  const userPh = userIds.map(() => '?').join(',');
  const usersRes = await db
    .prepare(`SELECT id, name, initial, photo_uri, temp, completed_jobs, rehires, tags_received, no_shows FROM users WHERE id IN (${userPh})`)
    .bind(...userIds)
    .all<Pick<UserRow, 'id' | 'name' | 'initial' | 'photo_uri' | 'temp' | 'completed_jobs' | 'rehires' | 'tags_received' | 'no_shows'>>();
  const userById = new Map((usersRes.results ?? []).map((u) => [u.id, u]));

  const messagesByRoom = groupBy((msgsRes.results ?? []), (m) => m.room_id);
  const reviewsByMessage = new Map((reviewsRes.results ?? []).filter((r) => r.message_id).map((r) => [r.message_id as string, r]));
  const readsByRoomUser = new Map<string, number>();
  for (const r of readsRes.results ?? []) {
    readsByRoomUser.set(`${r.room_id}:${r.user_id}`, r.last_read_at);
  }

  const dtos = rooms.map((room) => {
    const app = appById.get(room.application_id);
    const job = jobById.get(room.job_id);
    const iAmContractor = room.contractor_id === viewerId;
    const peerId = iAmContractor ? room.applicant_id : room.contractor_id;
    const peer = userById.get(peerId);
    const peerRole: 'contractor' | 'applicant' = iAmContractor ? 'applicant' : 'contractor';
    const lastRead = readsByRoomUser.get(`${room.id}:${viewerId}`) ?? 0;
    const peerLastReadAt = readsByRoomUser.get(`${room.id}:${peerId}`) ?? 0;
    const rawMessages = messagesByRoom.get(room.id) ?? [];

    const messages = rawMessages.map((m) => {
      const mine = m.sender_id === viewerId;
      const from = m.sender_id === null ? 'system' : mine ? 'me' : 'them';
      const base: Record<string, unknown> = {
        id: m.id,
        from,
        kind: m.kind,
        text: m.text,
        time: clockLabel(m.created_at),
        createdAt: m.created_at,
      };
      // 사진·영상 첨부 (0017_chat_media.sql — 커뮤니티 글처럼 data URL 사진 + R2 영상 참조)
      const images = parseChatImages(m.images_json);
      if (images) base.images = images;
      const video = parseChatVideo(m.video_json);
      if (video) base.video = video;
      if (m.kind === 'confirm' && m.confirm_json) {
        try {
          base.confirm = JSON.parse(m.confirm_json);
        } catch {
          /* 무시 */
        }
      }
      if (m.kind === 'review') {
        let parsed: { tags?: string[]; delta?: number; note?: string } = {};
        try {
          parsed = m.review_json ? JSON.parse(m.review_json) : {};
        } catch {
          parsed = {};
        }
        const reviewRow = reviewsByMessage.get(m.id);
        const direction = reviewRow && reviewRow.reviewer_id === viewerId ? 'to-them' : 'to-me';
        base.review = {
          tags: parsed.tags ?? [],
          delta: parsed.delta ?? 0,
          note: parsed.note,
          direction,
        };
      }
      return base;
    });

    const unread = rawMessages.filter(
      (m) => m.kind === 'text' && m.sender_id !== null && m.sender_id !== viewerId && m.created_at > lastRead,
    ).length;

    const reviewedByMe = iAmContractor ? !!room.reviewed_by_contractor : !!room.reviewed_by_applicant;
    const reviewedByThem = iAmContractor ? !!room.reviewed_by_applicant : !!room.reviewed_by_contractor;

    return {
      id: room.id,
      jobId: room.job_id,
      kind: room.kind === 'proposal' ? 'proposal' : 'job',
      seekerPostId: room.seeker_post_id ?? null,
      peerId,
      peerName: peer?.name ?? '알 수 없음',
      peerInitial: peer?.initial ?? '?',
      peerPhoto: peer?.photo_uri ?? null,
      peerTemp: round1(peer?.temp ?? 36.5),
      peerLevel:
        peerRole === 'applicant' && peer
          ? levelOf({
              temp: peer.temp,
              completedJobs: peer.completed_jobs,
              rehires: peer.rehires,
              tagsCount: parseJsonArray(peer.tags_received).length,
              noShows: peer.no_shows,
            })
          : undefined,
      peerRole,
      jobTitle: job?.title ?? '공고',
      payLabel: job ? formatPay(job.pay_type, job.pay_amount) : '',
      status: room.cancelled_at ? '취소' : room.status,
      cancelled: !!room.cancelled_at,
      cancelKind: room.cancel_kind ?? null,
      cancelReason: room.cancel_reason ?? null,
      unread,
      peerLastReadAt,
      messages,
      updatedAt: room.updated_at,
      myApplicationId: iAmContractor ? undefined : app?.id,
      applicantId: iAmContractor ? app?.id : undefined,
      reviewedByMe,
      reviewedByThem,
    };
  });

  return dtos;
}

export async function getRoomDto(db: D1Database, roomId: string, viewerId: string) {
  const list = await loadRooms(db, viewerId, roomId);
  return list[0] ?? null;
}

function groupBy<T>(list: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of list) {
    const k = keyOf(item);
    const arr = map.get(k) ?? [];
    arr.push(item);
    map.set(k, arr);
  }
  return map;
}

/* ───────────── 구직글 · 알림 ───────────── */

type SeekerJoinRow = SeekerPostRow & {
  u_name: string;
  u_initial: string;
  u_dong: string;
  u_career_years: number;
  u_temp: number;
  u_tags_received: string;
};

function toSeekerDto(r: SeekerJoinRow, viewerId: string | null) {
  return {
    id: r.id,
    // 작성자 계정 id — 구직자 카드·상세에서 공개 프로필(/user/:id)로 들어갈 때 쓴다
    userId: r.user_id,
    name: r.u_name,
    initial: r.u_initial,
    dong: r.u_dong,
    careerYears: r.u_career_years,
    process: r.process,
    role: r.role,
    title: r.title,
    body: r.body,
    payType: r.pay_type,
    payAmount: r.pay_amount,
    available: r.available,
    // 작성자 신뢰도·받은 추천 태그 수 — 구직 카드의 '신뢰도 42.8 · 추천 태그 12' 줄과 추천순 정렬에 쓴다
    temp: round1(r.u_temp),
    tagsCount: parseJsonArray(r.u_tags_received).length,
    createdAt: r.created_at,
    mine: viewerId ? r.user_id === viewerId : false,
  };
}

/** 구직글 목록 — 처리완료로 숨김된 글(hidden_at)과 내가 신고한 글(기각 전)은 뺀다 */
export async function loadSeekers(db: D1Database, viewerId: string | null, limit = 100) {
  const where: string[] = ['s.hidden_at IS NULL'];
  const bind: unknown[] = [];
  if (viewerId) {
    where.push(
      "s.id NOT IN (SELECT target_id FROM reports WHERE reporter_id = ? AND target_type = 'seeker' AND status != '기각')",
    );
    bind.push(viewerId);
  }
  bind.push(limit);
  const { results } = await db
    .prepare(
      `SELECT s.*, u.name AS u_name, u.initial AS u_initial, u.dong AS u_dong, u.career_years AS u_career_years,
              u.temp AS u_temp, u.tags_received AS u_tags_received
       FROM seeker_posts s JOIN users u ON u.id = s.user_id
       WHERE ${where.join(' AND ')}
       ORDER BY s.created_at DESC LIMIT ?`,
    )
    .bind(...bind)
    .all<SeekerJoinRow>();
  return (results ?? []).map((r) => toSeekerDto(r, viewerId));
}

/** 구직글 하나 — 없거나 숨김이면 null */
export async function loadSeekerById(db: D1Database, id: string, viewerId: string | null) {
  const row = await db
    .prepare(
      `SELECT s.*, u.name AS u_name, u.initial AS u_initial, u.dong AS u_dong, u.career_years AS u_career_years,
              u.temp AS u_temp, u.tags_received AS u_tags_received, s.hidden_at AS s_hidden_at
       FROM seeker_posts s JOIN users u ON u.id = s.user_id
       WHERE s.id = ? AND s.hidden_at IS NULL`,
    )
    .bind(id)
    .first<SeekerJoinRow>();
  if (!row) return null;
  return toSeekerDto(row, viewerId);
}

export async function loadNotices(db: D1Database, userId: string, limit = 100) {
  const { results } = await db
    .prepare('SELECT * FROM notices WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .bind(userId, limit)
    .all<NoticeRow>();
  return (results ?? []).map((n) => ({
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body,
    // 알림을 누르면 열 앱 화면 경로 (예: /room/room_xxx · /job/job_xxx · /post/cp_xxx)
    link: n.link ?? null,
    createdAt: n.created_at,
    read: !!n.read,
  }));
}

export function noticeStmt(
  db: D1Database,
  userId: string,
  kind: string,
  title: string,
  body: string,
  now: number,
  /** 알림을 눌렀을 때 열 앱 화면 경로 (없으면 알림함에 머문다) */
  link?: string | null,
): D1PreparedStatement {
  return db
    .prepare('INSERT INTO notices (id, user_id, kind, title, body, link, read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)')
    .bind(`notice_${crypto.randomUUID()}`, userId, kind, title, body, link ?? null, now);
}

/** 구직글 찜 — 내가 찜한 구직글 id (최신 순) */
export async function loadSeekerFavorites(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT seeker_id FROM seeker_favorites WHERE user_id = ? ORDER BY created_at DESC')
    .bind(userId)
    .all<{ seeker_id: string }>();
  return (results ?? []).map((r) => r.seeker_id);
}

/** 커뮤니티 글 찜 — 내가 찜한 글 id (최신 순) */
export async function loadCommunityFavorites(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT post_id FROM community_favorites WHERE user_id = ? ORDER BY created_at DESC')
    .bind(userId)
    .all<{ post_id: string }>();
  return (results ?? []).map((r) => r.post_id);
}

export async function loadFavorites(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT job_id FROM favorites WHERE user_id = ? ORDER BY created_at DESC')
    .bind(userId)
    .all<{ job_id: string }>();
  return (results ?? []).map((r) => r.job_id);
}

export { DONG_LIST };
