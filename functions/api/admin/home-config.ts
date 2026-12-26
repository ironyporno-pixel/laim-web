import { ensurePlatformSchema, logAdminAction, requireAdmin } from '../../_lib/admin';
import { badRequest, json, readJson } from '../../_lib/http';
import {
  HOME_COUNT_MAX,
  HOME_COUNT_MIN,
  HOME_SECTION_KEYS,
  getHomeConfig,
  isHomeSectionKey,
  normalizeHomeConfig,
  setHomeConfig,
} from '../../_lib/home-config';
import type { HomeSection, HomeSectionKey } from '../../_lib/home-config';
import type { PagesContext } from '../../_lib/types';

/** GET /api/admin/home-config — 현재 홈 화면 구성 (관리자 전용, 저장값이 없으면 기본값) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const config = await getHomeConfig(env.DB);
  return json({ ok: true, config });
};

/**
 * PUT /api/admin/home-config — 홈 화면 구성 저장 (관리자 전용)
 *   본문: { sections: [ { key: 'info'|'tools'|'jobs'|'community', visible: boolean, count: 1~10 }, ... ] }
 *   · 배열 순서 = 화면 섹션 순서
 *   · 모르는 key · 중복 key · 범위를 벗어난 count 는 400 으로 돌려보낸다
 *   · 빠진 key 는 기본값(보임 · 기본 개수)으로 뒤에 채워 저장한다
 */
export const onRequestPut = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);
  const rawSections = body.sections;
  if (!Array.isArray(rawSections)) throw badRequest('sections 배열을 보내 주세요.');

  const seen = new Set<HomeSectionKey>();
  const sections: HomeSection[] = [];
  for (let i = 0; i < rawSections.length; i += 1) {
    const entry = rawSections[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw badRequest(`${i + 1}번째 섹션이 올바르지 않아요.`);
    }
    const obj = entry as Record<string, unknown>;
    if (!isHomeSectionKey(obj.key)) {
      throw badRequest(`섹션 key 는 ${HOME_SECTION_KEYS.join(' · ')} 중 하나여야 해요.`);
    }
    if (seen.has(obj.key)) throw badRequest(`같은 섹션(${obj.key})이 두 번 들어 있어요.`);
    seen.add(obj.key);

    if (obj.visible !== undefined && typeof obj.visible !== 'boolean') {
      throw badRequest('visible 은 true 또는 false 여야 해요.');
    }
    const count = Number(obj.count);
    if (!Number.isInteger(count) || count < HOME_COUNT_MIN || count > HOME_COUNT_MAX) {
      throw badRequest(`개수(count)는 ${HOME_COUNT_MIN}~${HOME_COUNT_MAX} 사이 정수여야 해요.`);
    }
    sections.push({ key: obj.key, visible: obj.visible === undefined ? true : obj.visible, count });
  }

  const config = normalizeHomeConfig({ sections });
  await setHomeConfig(env.DB, config);
  await logAdminAction(env.DB, admin, {
    action: 'home_config.update',
    targetType: 'app_settings',
    targetId: 'home_config',
    detail: config.sections.map((s) => `${s.key}${s.visible ? '' : '(숨김)'}×${s.count}`).join(' → '),
  });
  return json({ ok: true, config });
};
