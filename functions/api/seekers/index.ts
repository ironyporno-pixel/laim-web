import { optionalUser, requireUser } from '../../_lib/auth';
import { PAY_TYPES, PROCESSES, ROLES, parseJsonArray, round1 } from '../../_lib/domain';
import { json, readJson, vEnum, vInt, vStr } from '../../_lib/http';
import { loadSeekers, noticeStmt } from '../../_lib/repo';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext, UserRow } from '../../_lib/types';

/** GET /api/seekers — 구직글 목록 (숨김 글 · 내가 신고한 글은 뺀다) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const user = await optionalUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const seekerPosts = await loadSeekers(env.DB, user?.id ?? null, 100);
  return json({ ok: true, seekerPosts });
};

/** POST /api/seekers — 구직글 쓰기 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);

  const process = vEnum(body.process, '공정', PROCESSES);
  const role = vEnum(body.role, '역할', ROLES);
  const title = vStr(body.title, '한 줄 소개', { min: 1, max: 40 });
  const bodyText = vStr(body.body, '소개·희망 조건', { min: 1, max: 300 });
  const payType = vEnum(body.payType, '희망 급여 방식', PAY_TYPES);
  const payAmount = payType === '협의' ? 0 : vInt(body.payAmount ?? 0, '희망 급여', { min: 10000, max: 100_000_000 });
  const available = vStr(body.available, '가능 날짜', { min: 0, max: 40, optional: true }) || '날짜 협의';

  const now = Date.now();
  const id = `seek_${crypto.randomUUID()}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO seeker_posts (id, user_id, process, role, title, body, pay_type, pay_amount, available, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, user.id, process, role, title, bodyText, payType, payAmount, available, now),
    noticeStmt(env.DB, user.id, 'community', '구직글을 올렸어요', title, now, `/seeker-detail/${id}`),
  ]);

  const owner = user as UserRow;
  return json(
    {
      ok: true,
      post: {
        id,
        name: owner.name,
        initial: owner.initial,
        dong: owner.dong,
        careerYears: owner.career_years,
        process,
        role,
        title,
        body: bodyText,
        payType,
        payAmount,
        available,
        temp: round1(owner.temp),
        tagsCount: parseJsonArray(owner.tags_received).length,
        createdAt: now,
        mine: true,
      },
    },
    201,
  );
};
