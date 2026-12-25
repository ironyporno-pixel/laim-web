import { ensurePlatformSchema, logAdminAction, requireAdmin } from '../../../_lib/admin';
import { badRequest, json, readJson } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

const CONFIRM_PHRASE = 'DELETE_SEED';

async function previewCounts(db: PagesContext['env']['DB']) {
  const count = async (sql: string): Promise<number> => {
    const row = await db.prepare(sql).first<{ n: number }>();
    return Number(row?.n ?? 0);
  };
  const [users, jobs, seekers] = await Promise.all([
    count("SELECT COUNT(*) AS n FROM users WHERE id LIKE 'seed-%'"),
    count("SELECT COUNT(*) AS n FROM jobs WHERE id LIKE 'seed-%' OR owner_id LIKE 'seed-%'"),
    count("SELECT COUNT(*) AS n FROM seeker_posts WHERE id LIKE 'seed-%' OR user_id LIKE 'seed-%'"),
  ]);
  return { users, jobs, seekers };
}

/** GET /api/admin/seed-cleanup — seed- 샘플 데이터 미리보기 개수 (관리자 전용) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const preview = await previewCounts(env.DB);
  return json({ ok: true, preview, confirmPhrase: CONFIRM_PHRASE });
};

/**
 * POST /api/admin/seed-cleanup — seed- 샘플 데이터 일괄 삭제 (관리자 전용)
 *  body: { confirm: 'DELETE_SEED' } 가 정확히 일치할 때만 지운다.
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);
  if (body.confirm !== CONFIRM_PHRASE) {
    throw badRequest(`확인 문구가 맞지 않아요. '${CONFIRM_PHRASE}' 를 정확히 입력해 주세요.`);
  }

  const db = env.DB;
  const results = await db.batch([
    db.prepare("DELETE FROM seeker_posts WHERE id LIKE 'seed-%' OR user_id LIKE 'seed-%'"),
    db.prepare("DELETE FROM jobs WHERE id LIKE 'seed-%' OR owner_id LIKE 'seed-%'"),
    db.prepare("DELETE FROM sessions WHERE user_id LIKE 'seed-%'"),
    db.prepare("DELETE FROM push_tokens WHERE user_id LIKE 'seed-%'"),
    db.prepare("DELETE FROM notices WHERE user_id LIKE 'seed-%'"),
    db.prepare("DELETE FROM verification_requests WHERE user_id LIKE 'seed-%'"),
    db.prepare("DELETE FROM user_blocks WHERE blocker_id LIKE 'seed-%' OR blocked_id LIKE 'seed-%'"),
    db.prepare("DELETE FROM community_posts WHERE author_id LIKE 'seed-%'"),
    db.prepare("DELETE FROM users WHERE id LIKE 'seed-%'"),
  ]);
  const changes = (i: number): number => Number(results[i]?.meta?.changes ?? 0);
  const deleted = { seekers: changes(0), jobs: changes(1), users: changes(8) };

  await logAdminAction(db, admin, {
    action: 'seed.cleanup',
    targetType: 'seed',
    targetId: '',
    detail: `샘플 정리 — 회원 ${deleted.users}명 · 공고 ${deleted.jobs}건 · 구직글 ${deleted.seekers}건`,
  });

  const preview = await previewCounts(db);
  return json({ ok: true, deleted, preview });
};
