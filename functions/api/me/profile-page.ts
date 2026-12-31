/**
 * PATCH /api/me/profile-page — 내 프로필 페이지 꾸미기 (로그인 필수 · 본인만)
 *
 *  본문(모두 선택 — 보낸 항목만 바꾼다):
 *    coverUrl    : string | null   커버 사진 (data:image/… 또는 https, 80만 자 이하 · null/'' 이면 기본 배경)
 *    headline    : string          한 줄 소개 (60자 이하 · '' 이면 기본 문구)
 *    specialties : string[]        시공 분야 (최대 8개 · 각 12자 이하)
 *    selfProject : { plan, period, budget, workers } | null   셀프 공사 기록 4칸 (각 30자 이하)
 *
 *  응답: { ok: true, profilePage: { coverUrl, headline, specialties, selfProject } }
 */
import { requireUser } from '../../_lib/auth';
import { badRequest, json, readJson, vStr } from '../../_lib/http';
import {
  COVER_MAX_CHARS,
  EMPTY_SELF_PROJECT,
  HEADLINE_MAX,
  getProfileMeta,
  normalizeSelfProject,
  normalizeSpecialties,
  parseSelfProjectJson,
  parseSpecialties,
  validateImageUrl,
  type SelfProject,
} from '../../_lib/profilePage';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext } from '../../_lib/types';

export const onRequestPatch = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);

  const meta = await getProfileMeta(env.DB, user.id);
  let coverUrl: string | null = meta?.cover_url ?? null;
  let headline = meta?.headline ?? '';
  let specialties = parseSpecialties(meta?.specialties_json);
  let selfProject: SelfProject = parseSelfProjectJson(meta?.self_project_json);

  if (body.coverUrl !== undefined) {
    if (body.coverUrl === null || body.coverUrl === '') coverUrl = null;
    else coverUrl = validateImageUrl(body.coverUrl, '커버 사진', COVER_MAX_CHARS);
  }
  if (body.headline !== undefined) {
    headline = vStr(body.headline, '한 줄 소개', { min: 0, max: HEADLINE_MAX, optional: true });
  }
  if (body.specialties !== undefined) {
    specialties = normalizeSpecialties(body.specialties);
  }
  if (body.selfProject !== undefined) {
    selfProject = body.selfProject === null ? { ...EMPTY_SELF_PROJECT } : normalizeSelfProject(body.selfProject);
  }

  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO user_profile_meta (user_id, cover_url, headline, specialties_json, self_project_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       cover_url = excluded.cover_url,
       headline = excluded.headline,
       specialties_json = excluded.specialties_json,
       self_project_json = excluded.self_project_json,
       updated_at = excluded.updated_at`,
  )
    .bind(user.id, coverUrl, headline, JSON.stringify(specialties), JSON.stringify(selfProject), now)
    .run();

  if (coverUrl && coverUrl.length > COVER_MAX_CHARS) throw badRequest('커버 사진이 너무 커요.');
  return json({ ok: true, profilePage: { coverUrl, headline, specialties, selfProject } });
};
