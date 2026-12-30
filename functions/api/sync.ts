import { isAdminUser } from '../_lib/admin';
import { requireUser } from '../_lib/auth';
import { json } from '../_lib/http';
import { loadApplications, loadJobs, loadNotices, loadRooms, loadSeekers, loadFavorites, loadSeekerFavorites, loadCommunityFavorites, toProfile } from '../_lib/repo';
import { ensurePlatformSchema } from '../_lib/schema';
import type { PagesContext } from '../_lib/types';

/**
 * GET /api/sync — 앱 화면 상태를 한 번에 불러온다.
 * 내 프로필 · 공고(모집중 + 내 공고) · 내 지원/지원자 · 채팅방(+메시지) · 구직글 · 알림 · 찜
 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensurePlatformSchema(db);

  const [jobs, apps, rooms, seekerPosts, notices, favorites, seekerFavorites, communityFavorites] = await Promise.all([
    loadJobs(db, user.id, { limit: 200 }),
    loadApplications(db, user.id),
    loadRooms(db, user.id),
    loadSeekers(db, user.id, 100),
    loadNotices(db, user.id, 100),
    loadFavorites(db, user.id),
    loadSeekerFavorites(db, user.id),
    loadCommunityFavorites(db, user.id),
  ]);

  return json({
    ok: true,
    serverTime: Date.now(),
    profile: toProfile(user, isAdminUser(user, env)),
    jobs,
    myApplications: apps.myApplications,
    applicants: apps.applicants,
    rooms,
    seekerPosts,
    notices,
    favorites,
    seekerFavorites,
    // 찜한 커뮤니티 글 id (최신 찜 먼저) — 앱 내 활동 → 찜 목록
    communityFavorites,
  });
};
