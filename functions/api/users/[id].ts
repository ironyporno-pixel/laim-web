import { optionalUser } from '../../_lib/auth';
import { COMMUNITY_SELECT, toCommunityDto, favoritedPostIds, type CommunityRow } from '../../_lib/community';
import { clockLabel, parseJsonArray, round1 } from '../../_lib/domain';
import { json, notFound } from '../../_lib/http';
import { loadJobs, toProfile } from '../../_lib/repo';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext, ReviewRow, SeekerPostRow, UserRow } from '../../_lib/types';

interface SeekerJoinRow extends SeekerPostRow {
  u_name: string;
  u_initial: string;
  u_dong: string;
  u_career_years: number;
  u_temp: number;
  u_tags_received: string;
}

/**
 * GET /api/users/:id — 공개 프로필 (2026-12-30 상대 공개 프로필)
 *  · :id = 'me' 면 로그인한 본인 (마이 카드 → 내 프로필 미리 보기)
 *  · 프로필(신뢰도·등급 지표·인증 배지) + 받은 후기 + 올린 공고·구직글·커뮤니티 글
 */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const viewer = await optionalUser(request, env.DB);
  const rawId = params.id;
  const userId = rawId === 'me' ? viewer?.id : rawId;
  if (!userId) return json({ ok: false, code: 'unauthorized', error: '로그인이 필요해요.' }, 401);

  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<UserRow>();
  if (!user) throw notFound('프로필을 찾을 수 없어요.');
  // 탈퇴 유예 중인 계정은 공개 프로필을 보여 주지 않는다(본인이어도 세션이 이미 끊겨 있다)
  if (user.withdraw_status) throw notFound('프로필을 찾을 수 없어요.');
  const banned = !!user.banned_at && (!user.banned_until || user.banned_until > Date.now());
  if (banned) throw notFound('프로필을 찾을 수 없어요.');

  const mine = viewer?.id === user.id;

  // 받은 후기 (최신 20건) — /api/me/reviews 와 같은 모양
  const reviewsRes = await env.DB.prepare(
    `SELECT rv.*, ru.name AS reviewer_name, ru.initial AS reviewer_initial, j.title AS job_title
     FROM reviews rv
     JOIN users ru ON ru.id = rv.reviewer_id
     LEFT JOIN rooms r ON r.id = rv.room_id
     LEFT JOIN jobs j ON j.id = r.job_id
     WHERE rv.reviewee_id = ?
     ORDER BY rv.created_at DESC LIMIT 20`,
  )
    .bind(user.id)
    .all<ReviewRow & { reviewer_name: string; reviewer_initial: string; job_title: string | null }>();
  const reviews = (reviewsRes.results ?? []).map((r) => ({
    id: r.id,
    roomId: r.room_id,
    peerName: r.reviewer_name,
    peerInitial: r.reviewer_initial,
    jobTitle: r.job_title ?? '공고',
    tags: parseJsonArray(r.tags),
    note: r.note ?? undefined,
    delta: r.delta,
    createdAt: r.created_at,
    time: clockLabel(r.created_at),
  }));

  // 올린 공고 (남에게는 모집 중인 공고만, 본인은 마감·완료까지)
  const jobs = await loadJobs(env.DB, viewer?.id ?? null, { ownerId: user.id, limit: 20 });

  // 올린 구직글
  const seekerRes = await env.DB.prepare(
    `SELECT s.*, u.name AS u_name, u.initial AS u_initial, u.dong AS u_dong, u.career_years AS u_career_years,
            u.temp AS u_temp, u.tags_received AS u_tags_received
     FROM seeker_posts s JOIN users u ON u.id = s.user_id
     WHERE s.user_id = ? AND s.hidden_at IS NULL
     ORDER BY s.created_at DESC LIMIT 20`,
  )
    .bind(user.id)
    .all<SeekerJoinRow>();
  const seekerPosts = (seekerRes.results ?? []).map((r) => ({
    id: r.id,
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
    temp: round1(r.u_temp),
    tagsCount: parseJsonArray(r.u_tags_received).length,
    createdAt: r.created_at,
    mine,
  }));

  // 올린 커뮤니티 글 (남에게는 익명 글을 뺀다)
  const communityWhere = ["p.author_id = ?", 'p.deleted_at IS NULL', 'p.hidden_at IS NULL'];
  if (!mine) communityWhere.push('COALESCE(p.anon, 0) = 0');
  const communityRes = await env.DB.prepare(
    `${COMMUNITY_SELECT}
      WHERE ${communityWhere.join(' AND ')}
      ORDER BY p.created_at DESC LIMIT 20`,
  )
    .bind(user.id)
    .all<CommunityRow>();
  const postRows = communityRes.results ?? [];
  const favorited = await favoritedPostIds(env.DB, viewer?.id ?? null, postRows.map((r) => r.id));
  const posts = postRows.map((r) => toCommunityDto(r, viewer?.id ?? null, false, favorited.has(r.id)));

  // 요약 카운트 — 목록은 최신 20건씩만 내리므로 '전체 몇 건인지'는 따로 센다 (같은 공개 범위로)
  const countOf = async (sql: string, binds: unknown[]): Promise<number> => {
    const row = await env.DB.prepare(sql).bind(...binds).first<{ n: number }>();
    return Number(row?.n ?? 0);
  };
  const jobWhere = ["j.owner_id = ?", 'j.deleted_at IS NULL', "j.kind = 'job'"];
  const jobBinds: unknown[] = [user.id];
  if (!mine) {
    jobWhere.push(
      viewer
        ? "(j.status = '모집중' OR EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id AND a.applicant_id = ?))"
        : "j.status = '모집중'",
    );
    if (viewer) jobBinds.push(viewer.id);
  }
  const [reviewCount, jobCount, seekerCount, postCount] = await Promise.all([
    countOf('SELECT COUNT(*) AS n FROM reviews WHERE reviewee_id = ?', [user.id]),
    countOf(`SELECT COUNT(*) AS n FROM jobs j WHERE ${jobWhere.join(' AND ')}`, jobBinds),
    countOf('SELECT COUNT(*) AS n FROM seeker_posts WHERE user_id = ? AND hidden_at IS NULL', [user.id]),
    countOf(
      `SELECT COUNT(*) AS n FROM community_posts p
        WHERE ${communityWhere.join(' AND ')}`,
      [user.id],
    ),
  ]);

  return json({
    ok: true,
    mine,
    profile: { ...toProfile(user, false), userId: user.id, createdAt: user.created_at },
    counts: { reviews: reviewCount, jobs: jobCount, seekerPosts: seekerCount, posts: postCount },
    reviews,
    jobs,
    seekerPosts,
    posts,
  });
};
