import { ensurePlatformSchema, logAdminAction, requireAdmin } from '../../_lib/admin';
import { badRequest, json, readJson } from '../../_lib/http';
import {
  HOME_COUNT_MAX,
  HOME_COUNT_MIN,
  HOME_HERO_LIMITS,
  HOME_SECTION_KEYS,
  HOME_TOOL_IMAGES_MAX,
  HOME_TOOL_IMAGE_KEY_RE,
  HOME_VISUAL_STYLES,
  cleanHomeText,
  getHomeConfig,
  isHomeSectionKey,
  isHomeVisualStyle,
  isHttpsUrl,
  isSafeCtaRoute,
  normalizeHomeConfig,
  setHomeConfig,
} from '../../_lib/home-config';
import type { HeroBanner, HomeSection, HomeSectionKey, MenuVisuals } from '../../_lib/home-config';
import type { PagesContext } from '../../_lib/types';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 관리자 입력 텍스트 — 문자열 확인 · 제어문자 제거 · 길이 상한 초과는 400 */
function readText(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string') throw badRequest(`${label}은(는) 문자열이어야 해요.`);
  const cleaned = cleanHomeText(value, '', Number.MAX_SAFE_INTEGER);
  if (cleaned.length > max) throw badRequest(`${label}은(는) ${max}자 이하로 입력해 주세요.`);
  return cleaned;
}

/** GET /api/admin/home-config — 현재 홈 화면 구성 (관리자 전용, 저장값이 없으면 기본값) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const config = await getHomeConfig(env.DB);
  return json({ ok: true, config });
};

/**
 * PUT /api/admin/home-config — 홈 화면 구성 저장 (관리자 전용)
 *   본문: {
 *     sections: [ { key: 'info'|'tools'|'jobs'|'community', visible: boolean, count: 1~10 }, ... ],
 *     motionEnabled?: boolean,
 *     heroBanner?: { enabled?, badge?, title?, subtitle?, imageUrl?, ctaLabel?, ctaRoute? },
 *     menuVisuals?: { showImages?, style?: 'lime-glow'|'minimal'|'photo' },
 *     toolImages?: { [toolKey]: 'https://…' | '' }
 *   }
 *   · sections 배열 순서 = 화면 섹션 순서 (기존 계약 그대로)
 *   · 모르는 key · 중복 key · 범위를 벗어난 count 는 400 으로 돌려보낸다
 *   · 빠진 섹션 key 는 기본값(보임 · 기본 개수)으로 뒤에 채워 저장한다
 *   · 새 필드는 보낸 것만 바꾼다 — 예전 콘솔처럼 sections 만 보내면 나머지 설정은 그대로 유지
 *   · 이미지 주소(imageUrl · toolImages)는 빈 문자열이거나 https:// URL 만 허용 (javascript: 등 차단)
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

  // 예전 저장값을 바탕으로 — 보내지 않은 새 필드는 지금 저장된 값을 유지한다
  const current = await getHomeConfig(env.DB);

  /* ── motionEnabled ── */
  let motionEnabled = current.motionEnabled;
  if (body.motionEnabled !== undefined) {
    if (typeof body.motionEnabled !== 'boolean') throw badRequest('motionEnabled 는 true 또는 false 여야 해요.');
    motionEnabled = body.motionEnabled;
  }

  /* ── heroBanner ── */
  const hero: HeroBanner = { ...current.heroBanner };
  if (body.heroBanner !== undefined) {
    if (!isPlainObject(body.heroBanner)) throw badRequest('heroBanner 형식이 올바르지 않아요.');
    const h = body.heroBanner;
    if (h.enabled !== undefined) {
      if (typeof h.enabled !== 'boolean') throw badRequest('heroBanner.enabled 는 true 또는 false 여야 해요.');
      hero.enabled = h.enabled;
    }
    if (h.badge !== undefined) hero.badge = readText(h.badge, HOME_HERO_LIMITS.badge, '배지 문구');
    if (h.title !== undefined) hero.title = readText(h.title, HOME_HERO_LIMITS.title, '제목');
    if (h.subtitle !== undefined) hero.subtitle = readText(h.subtitle, HOME_HERO_LIMITS.subtitle, '부제');
    if (h.ctaLabel !== undefined) hero.ctaLabel = readText(h.ctaLabel, HOME_HERO_LIMITS.ctaLabel, '버튼 문구');
    if (h.imageUrl !== undefined) {
      if (typeof h.imageUrl !== 'string') throw badRequest('이미지 주소는 문자열이어야 해요.');
      const url = h.imageUrl.trim();
      if (url && !isHttpsUrl(url)) {
        throw badRequest('이미지 주소는 비워 두거나 https:// 로 시작하는 주소만 넣을 수 있어요.');
      }
      hero.imageUrl = url;
    }
    if (h.ctaRoute !== undefined) {
      if (typeof h.ctaRoute !== 'string') throw badRequest('이동 경로는 문자열이어야 해요.');
      const route = h.ctaRoute.trim();
      if (route && !isSafeCtaRoute(route)) {
        throw badRequest('이동 경로는 / 로 시작하는 앱 경로(예: /(tabs)/tools) 또는 https:// 주소만 넣을 수 있어요.');
      }
      hero.ctaRoute = route;
    }
  }

  /* ── menuVisuals ── */
  const menuVisuals: MenuVisuals = { ...current.menuVisuals };
  if (body.menuVisuals !== undefined) {
    if (!isPlainObject(body.menuVisuals)) throw badRequest('menuVisuals 형식이 올바르지 않아요.');
    const m = body.menuVisuals;
    if (m.showImages !== undefined) {
      if (typeof m.showImages !== 'boolean') throw badRequest('menuVisuals.showImages 는 true 또는 false 여야 해요.');
      menuVisuals.showImages = m.showImages;
    }
    if (m.style !== undefined) {
      if (!isHomeVisualStyle(m.style)) {
        throw badRequest(`비주얼 스타일은 ${HOME_VISUAL_STYLES.join(' · ')} 중 하나여야 해요.`);
      }
      menuVisuals.style = m.style;
    }
  }

  /* ── toolImages (보내면 그 내용으로 전체 교체, 빈 문자열은 해제) ── */
  let toolImages: Record<string, string> = { ...current.toolImages };
  if (body.toolImages !== undefined) {
    if (!isPlainObject(body.toolImages)) throw badRequest('toolImages 형식이 올바르지 않아요.');
    const next: Record<string, string> = {};
    let count = 0;
    for (const [key, value] of Object.entries(body.toolImages)) {
      if (!HOME_TOOL_IMAGE_KEY_RE.test(key)) {
        throw badRequest(`도구 이미지 키(${key})는 영문 소문자·숫자로 시작하는 24자 이하의 소문자·숫자·-·_ 여야 해요.`);
      }
      if (typeof value !== 'string') throw badRequest(`도구 이미지(${key}) 주소는 문자열이어야 해요.`);
      const url = value.trim();
      if (!url) continue;
      if (!isHttpsUrl(url)) {
        throw badRequest(`도구 이미지(${key}) 주소는 비워 두거나 https:// 로 시작하는 주소만 넣을 수 있어요.`);
      }
      count += 1;
      if (count > HOME_TOOL_IMAGES_MAX) {
        throw badRequest(`도구 이미지는 최대 ${HOME_TOOL_IMAGES_MAX}개까지 넣을 수 있어요.`);
      }
      next[key] = url;
    }
    toolImages = next;
  }

  const config = normalizeHomeConfig({ sections, motionEnabled, heroBanner: hero, menuVisuals, toolImages });
  await setHomeConfig(env.DB, config);
  await logAdminAction(env.DB, admin, {
    action: 'home_config.update',
    targetType: 'app_settings',
    targetId: 'home_config',
    detail: [
      config.sections.map((s) => `${s.key}${s.visible ? '' : '(숨김)'}×${s.count}`).join(' → '),
      `모션 ${config.motionEnabled ? 'ON' : 'OFF'}`,
      `배너 ${config.heroBanner.enabled ? 'ON' : 'OFF'}(${config.heroBanner.title.split('\n')[0].slice(0, 30)})`,
      `비주얼 ${config.menuVisuals.style}${config.menuVisuals.showImages ? '' : '·이미지숨김'}`,
      `도구 이미지 ${Object.keys(config.toolImages).length}종`,
    ].join(' · '),
  });
  return json({ ok: true, config });
};
