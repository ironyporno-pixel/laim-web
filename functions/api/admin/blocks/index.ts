/**
 * /api/admin/blocks — 정지 · 차단 회원 현황 (관리자 전용)
 *
 * GET  목록:
 *   · bannedUsers  : 회원 정지 중인 사람 (users.banned_at · banned_until · banned_reason)
 *   · blocks       : 회원 간 차단 (user_blocks) — 차단한 사람 · 차단된 사람 · 시각
 *   · reportsDone  : 신고 '처리완료' 기록 (커뮤니티 글 · 구직글 · 댓글 숨김 여부 포함)
 *   · seed- 샘플 회원이 낀 차단 · 정지는 목록에서 빼고 건수만 알려 준다
 * DELETE 차단 해제:
 *   · ?blocker=<id>&blocked=<id>  (또는 JSON body { blockerId, blockedId })
 *   · user_blocks 의 해당 행 하나만 삭제한다 (정지 해제는 기존 PATCH /api/admin/users/:id { banned:false })
 */
import { ensurePlatformSchema, logAdminAction, maskPhone, requireAdmin } from '../../../_lib/admin';
import { isUserBanned } from '../../../_lib/auth';
import { badRequest, json, notFound, readJson } from '../../../_lib/http';
import type { D1Database, PagesContext, UserRow } from '../../../_lib/types';

interface BlockJoinedRow {
  blocker_id: string;
  blocked_id: string;
  created_at: number;
  blocker_name: string | null;
  blocker_role: string | null;
  blocker_dong: string | null;
  blocker_phone: string | null;
  blocked_name: string | null;
  blocked_role: string | null;
  blocked_dong: string | null;
  blocked_phone: string | null;
}

interface ReportDoneRow {
  id: string;
  reporter_name: string | null;
  target_type: string;
  target_id: string;
  reason: string;
  detail: string;
  status: string;
  created_at: number;
  hidden_at: number | null;
  target_title: string | null;
}

function isSeedId(id: string | null | undefined): boolean {
  return !!id && id.startsWith('seed-');
}

async function tableColumns(db: D1Database, table: string): Promise<Set<string>> {
  try {
    const res = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
    return new Set((res.results ?? []).map((c) => c.name));
  } catch {
    return new Set();
  }
}

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const db = env.DB;
  const now = Date.now();

  const [blockRes, bannedRes] = await Promise.all([
    db
      .prepare(
        `SELECT b.blocker_id, b.blocked_id, b.created_at,
                ub.name AS blocker_name, ub.role AS blocker_role, ub.dong AS blocker_dong, ub.phone AS blocker_phone,
                uc.name AS blocked_name, uc.role AS blocked_role, uc.dong AS blocked_dong, uc.phone AS blocked_phone
           FROM user_blocks b
           LEFT JOIN users ub ON ub.id = b.blocker_id
           LEFT JOIN users uc ON uc.id = b.blocked_id
          ORDER BY b.created_at DESC LIMIT 500`,
      )
      .all<BlockJoinedRow>(),
    db.prepare('SELECT * FROM users WHERE banned_at IS NOT NULL ORDER BY banned_at DESC LIMIT 500').all<UserRow>(),
  ]);

  let seedBlockCount = 0;
  const blocks = (blockRes.results ?? [])
    .filter((b) => {
      if (isSeedId(b.blocker_id) || isSeedId(b.blocked_id)) {
        seedBlockCount += 1;
        return false;
      }
      return true;
    })
    .map((b) => ({
      blockerId: b.blocker_id,
      blockerName: b.blocker_name ?? '(탈퇴 회원)',
      blockerRole: b.blocker_role ?? '',
      blockerDong: b.blocker_dong ?? '',
      blockerPhoneMasked: b.blocker_phone ? maskPhone(b.blocker_phone) : '',
      blockedId: b.blocked_id,
      blockedName: b.blocked_name ?? '(탈퇴 회원)',
      blockedRole: b.blocked_role ?? '',
      blockedDong: b.blocked_dong ?? '',
      blockedPhoneMasked: b.blocked_phone ? maskPhone(b.blocked_phone) : '',
      createdAt: b.created_at,
    }));

  let seedBannedCount = 0;
  let expiredBanCount = 0;
  const bannedUsers: Record<string, unknown>[] = [];
  for (const u of bannedRes.results ?? []) {
    if (isSeedId(u.id)) {
      seedBannedCount += 1;
      continue;
    }
    const active = isUserBanned(u, now);
    if (!active) {
      expiredBanCount += 1;
      continue;
    }
    bannedUsers.push({
      id: u.id,
      name: u.name,
      phoneMasked: maskPhone(u.phone),
      role: u.role,
      dong: u.dong,
      temp: u.temp,
      completedJobs: u.completed_jobs,
      bannedAt: u.banned_at ?? null,
      bannedUntil: u.banned_until ?? null,
      bannedReason: u.banned_reason ?? '',
    });
  }

  // 신고 처리완료 기록 — 숨김 컬럼은 마이그레이션(0020) 전 DB 에 없을 수 있어 있는 컬럼만 조회한다
  const [cpCols, spCols, ccCols] = await Promise.all([
    tableColumns(db, 'community_posts'),
    tableColumns(db, 'seeker_posts'),
    tableColumns(db, 'community_comments'),
  ]);
  const cpHiddenExpr =
    cpCols.has('hidden_at') && cpCols.has('hidden_report_id')
      ? '(SELECT p.hidden_at FROM community_posts p WHERE p.id = r.target_id AND p.hidden_report_id = r.id)'
      : 'NULL';
  const spHiddenExpr =
    spCols.has('hidden_at') && spCols.has('hidden_report_id')
      ? '(SELECT s.hidden_at FROM seeker_posts s WHERE s.id = r.target_id AND s.hidden_report_id = r.id)'
      : 'NULL';
  const ccHiddenExpr =
    ccCols.has('hidden_at') && ccCols.has('hidden_report_id')
      ? '(SELECT c.hidden_at FROM community_comments c WHERE c.id = r.target_id AND c.hidden_report_id = r.id)'
      : 'NULL';
  const ccTitleExpr = ccCols.size ? '(SELECT substr(c.body, 1, 80) FROM community_comments c WHERE c.id = r.target_id)' : 'NULL';
  const cpTitleExpr = cpCols.size ? '(SELECT p.title FROM community_posts p WHERE p.id = r.target_id)' : 'NULL';
  const spTitleExpr = spCols.size ? '(SELECT s.title FROM seeker_posts s WHERE s.id = r.target_id)' : 'NULL';

  let reportsDone: Record<string, unknown>[] = [];
  try {
    const repRes = await db
      .prepare(
        `SELECT r.id, u.name AS reporter_name, r.target_type, r.target_id, r.reason, r.detail, r.status, r.created_at,
                CASE r.target_type
                  WHEN 'community' THEN ${cpHiddenExpr}
                  WHEN 'seeker' THEN ${spHiddenExpr}
                  WHEN 'comment' THEN ${ccHiddenExpr}
                  ELSE NULL
                END AS hidden_at,
                CASE r.target_type
                  WHEN 'community' THEN ${cpTitleExpr}
                  WHEN 'seeker' THEN ${spTitleExpr}
                  WHEN 'comment' THEN ${ccTitleExpr}
                  ELSE NULL
                END AS target_title
           FROM reports r LEFT JOIN users u ON u.id = r.reporter_id
          WHERE r.status = '처리완료'
          ORDER BY r.created_at DESC LIMIT 50`,
      )
      .all<ReportDoneRow>();
    reportsDone = (repRes.results ?? []).map((r) => ({
      id: r.id,
      reporterName: r.reporter_name ?? '(탈퇴 회원)',
      targetType: r.target_type,
      targetId: r.target_id,
      targetTitle: r.target_title ?? '',
      reason: r.reason,
      detail: r.detail || '',
      createdAt: r.created_at,
      hidden: !!r.hidden_at,
    }));
  } catch (err) {
    console.warn('[admin/blocks] reportsDone failed:', err instanceof Error ? err.message : err);
  }

  return json({
    ok: true,
    generatedAt: now,
    counts: {
      banned: bannedUsers.length,
      blocks: blocks.length,
      reportsDone: reportsDone.length,
      seedBlocks: seedBlockCount,
      seedBanned: seedBannedCount,
      expiredBans: expiredBanCount,
    },
    bannedUsers,
    blocks,
    reportsDone,
  });
};

/** DELETE /api/admin/blocks — 회원 간 차단 한 건 해제 */
export const onRequestDelete = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const db = env.DB;

  let blockerId = '';
  let blockedId = '';
  const url = new URL(request.url);
  blockerId = (url.searchParams.get('blocker') ?? '').trim();
  blockedId = (url.searchParams.get('blocked') ?? '').trim();
  if ((!blockerId || !blockedId) && (request.headers.get('content-type') ?? '').toLowerCase().includes('application/json')) {
    const body = await readJson(request);
    if (typeof body.blockerId === 'string') blockerId = body.blockerId.trim();
    if (typeof body.blockedId === 'string') blockedId = body.blockedId.trim();
  }
  if (!blockerId || !blockedId) throw badRequest('누가 누구를 차단했는지(blocker · blocked)가 필요해요.');
  if (blockerId.length > 100 || blockedId.length > 100) throw badRequest('회원 id 가 올바르지 않아요.');

  const row = await db
    .prepare(
      `SELECT b.blocker_id, b.blocked_id, ub.name AS blocker_name, uc.name AS blocked_name
         FROM user_blocks b
         LEFT JOIN users ub ON ub.id = b.blocker_id
         LEFT JOIN users uc ON uc.id = b.blocked_id
        WHERE b.blocker_id = ? AND b.blocked_id = ?`,
    )
    .bind(blockerId, blockedId)
    .first<{ blocker_id: string; blocked_id: string; blocker_name: string | null; blocked_name: string | null }>();
  if (!row) throw notFound('차단 기록을 찾을 수 없어요.');

  const res = await db
    .prepare('DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?')
    .bind(blockerId, blockedId)
    .run();
  const removed = Number(res.meta?.changes ?? 0);

  await logAdminAction(db, admin, {
    action: 'block.remove',
    targetType: 'user',
    targetId: blockedId,
    detail: `${row.blocker_name ?? blockerId} → ${row.blocked_name ?? blockedId} 차단 해제`,
  });

  return json({ ok: true, removed, blockerId, blockedId });
};
