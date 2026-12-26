/**
 * 홈 화면 구성(home_config) — laim.co.kr 첫 화면 · 라임 앱 홈의
 * 섹션 순서 · 보이기 · 개수 + 생동감 모션 · 히어로 배너 · 메뉴 비주얼 · 도구별 이미지 설정.
 *
 *  저장 위치: app_settings(key = 'home_config', value = JSON)   ※ 기존 설정 테이블 재사용
 *  저장 값:
 *  {
 *    "sections": [ { "key": "info"|"tools"|"jobs"|"community", "visible": true|false, "count": 1~10 } ],
 *    "motionEnabled": true|false,                 // 기본 true — 앱 홈·메뉴의 등장/눌림/은은한 모션
 *    "heroBanner": {
 *      "enabled": true|false,                     // 기본 true
 *      "badge": "LIVE · 현장 플랫폼",
 *      "title": "오늘의 현장,\n라임 하나로 끝.",
 *      "subtitle": "3D 스캔부터 AI 매핑·구인구직까지",
 *      "imageUrl": "" | "https://…",             // 빈 문자열이면 앱 기본 일러스트
 *      "ctaLabel": "도구 열기",
 *      "ctaRoute": "/(tabs)/tools" | "https://…" | ""
 *    },
 *    "menuVisuals": { "showImages": true|false, "style": "lime-glow"|"minimal"|"photo" },
 *    "toolImages": { "scan": "https://…", … }     // 도구별 이미지 URL override (빈 값 = 기본 그림)
 *  }
 *
 *  · 키 순서는 배열 순서 그대로 = 화면에 보이는 순서
 *  · 알 수 없는 key 는 버리고, 빠진 key 는 기본 순서대로 뒤에 채운다
 *  · 예전 저장 레코드(sections 만 있는 값)에 새 필드가 없어도 기본값으로 자동 병합한다
 *  · 설정이 없거나 깨져 있으면 기본값: info 3 · tools 3 · jobs 3 · community 2 (모두 보임)
 */

import type { D1Database } from './types';

export const HOME_SECTION_KEYS = ['info', 'tools', 'jobs', 'community'] as const;
export type HomeSectionKey = (typeof HOME_SECTION_KEYS)[number];

export const HOME_SECTION_LABELS: Record<HomeSectionKey, string> = {
  info: '오늘의 현장 정보',
  tools: '도구 추천',
  jobs: '구인구직 한눈에',
  community: '커뮤니티 최신',
};

export const HOME_COUNT_MIN = 1;
export const HOME_COUNT_MAX = 10;

/* ───────────── 메뉴 비주얼 스타일 ───────────── */

export const HOME_VISUAL_STYLES = ['lime-glow', 'minimal', 'photo'] as const;
export type HomeVisualStyle = (typeof HOME_VISUAL_STYLES)[number];

export const HOME_VISUAL_STYLE_LABELS: Record<HomeVisualStyle, string> = {
  'lime-glow': '라임 글로우',
  minimal: '미니멀',
  photo: '사진 강조',
};

export function isHomeVisualStyle(value: unknown): value is HomeVisualStyle {
  return typeof value === 'string' && (HOME_VISUAL_STYLES as readonly string[]).includes(value);
}

/* ───────────── 히어로 배너 · 이미지 URL 규칙 ───────────── */

export const HOME_HERO_LIMITS = {
  badge: 40,
  title: 120,
  subtitle: 200,
  imageUrl: 500,
  ctaLabel: 30,
  ctaRoute: 200,
} as const;

export const HOME_TOOL_IMAGES_MAX = 30;
/** 도구 이미지 키: 영문 소문자·숫자로 시작, 소문자·숫자·-·_ 1~24자 (예: scan, mapping, pay) */
export const HOME_TOOL_IMAGE_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;

/** 앱·웹에 있는 도구 키(콘솔 안내용 · API 는 위 패턴에 맞는 새 키도 받는다) */
export const HOME_TOOL_IMAGE_KEYS = [
  'scan',
  'mapping',
  'pay',
  'unit',
  'stair',
  'tile',
  'calc',
  'area',
  'wmcam',
  'dict',
  'mat',
  'level',
  'color',
] as const;

export const HOME_TOOL_IMAGE_LABELS: Record<string, string> = {
  scan: '3D 스캔',
  mapping: '매핑',
  pay: '일당 · 정산',
  unit: '평 · 헤베 · 루베',
  stair: '계단 · 경사',
  tile: '타일 분할',
  calc: '물량 계산',
  area: '면적 계산',
  wmcam: '현장 워터마크 캠',
  dict: '현장 용어 사전',
  mat: '자재 규격 사전',
  level: '레이저 수평 · 각도기',
  color: '컬러 스포이드',
};

export interface HeroBanner {
  enabled: boolean;
  badge: string;
  title: string;
  subtitle: string;
  imageUrl: string;
  ctaLabel: string;
  ctaRoute: string;
}

export interface MenuVisuals {
  showImages: boolean;
  style: HomeVisualStyle;
}

export interface HomeSection {
  key: HomeSectionKey;
  visible: boolean;
  count: number;
}

export interface HomeConfig {
  sections: HomeSection[];
  motionEnabled: boolean;
  heroBanner: HeroBanner;
  menuVisuals: MenuVisuals;
  toolImages: Record<string, string>;
}

const DEFAULT_COUNTS: Record<HomeSectionKey, number> = {
  info: 3,
  tools: 3,
  jobs: 3,
  community: 2,
};

export const HOME_CONFIG_SETTING_KEY = 'home_config';

export function defaultHeroBanner(): HeroBanner {
  return {
    enabled: true,
    badge: 'LIVE · 현장 플랫폼',
    title: '오늘의 현장,\n라임 하나로 끝.',
    subtitle: '3D 스캔부터 AI 매핑·구인구직까지',
    imageUrl: '',
    ctaLabel: '도구 열기',
    ctaRoute: '/(tabs)/tools',
  };
}

export function defaultMenuVisuals(): MenuVisuals {
  return { showImages: true, style: 'lime-glow' };
}

export function defaultHomeConfig(): HomeConfig {
  return {
    sections: HOME_SECTION_KEYS.map((key) => ({ key, visible: true, count: DEFAULT_COUNTS[key] })),
    motionEnabled: true,
    heroBanner: defaultHeroBanner(),
    menuVisuals: defaultMenuVisuals(),
    toolImages: {},
  };
}

export function isHomeSectionKey(value: unknown): value is HomeSectionKey {
  return typeof value === 'string' && (HOME_SECTION_KEYS as readonly string[]).includes(value);
}

/**
 * 이미지 주소는 빈 문자열이거나 https:// URL 만 허용한다.
 *   · javascript: · data: · http: 등 다른 스킴은 전부 거부
 *   · 공백 · 따옴표 · 꺾쇠 · 백슬래시 같은 제어 문자가 들어간 주소도 거부
 */
export function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > HOME_HERO_LIMITS.imageUrl) return false;
  if (!/^https:\/\//i.test(value)) return false;
  if (/[\s"'<>\\^`{|}]/.test(value)) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !!u.hostname && u.hostname.includes('.');
  } catch {
    return false;
  }
}

/** https URL 을 정리한다 — 스킴만 소문자 https:// 로 맞추고, 허용되지 않으면 빈 문자열 */
export function normalizeHttpsUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const url = value.trim();
  if (!isHttpsUrl(url)) return '';
  return url.replace(/^https:\/\//i, 'https://');
}

/** 버튼 이동 경로: 빈 문자열 · '/' 로 시작하는 앱 내부 경로 · https:// 주소만 허용 */
export function isSafeCtaRoute(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value === '') return true;
  if (value.length > HOME_HERO_LIMITS.ctaRoute) return false;
  if (/[\s"'<>\\^`{|}]/.test(value)) return false;
  if (/^https:\/\//i.test(value)) return isHttpsUrl(value);
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  if (/^\/[^/]*:/.test(value)) return false;
  return true;
}

function toVisible(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return !(value === 'false' || value === '0' || value === 'off' || value === '');
  return !!value;
}

/** 새 불리언 필드용 — 값이 없으면 fallback, 'false'·'0'·'off' 는 false 로 읽는다 */
function toBool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (s === 'false' || s === '0' || s === 'off' || s === 'no') return false;
    if (s === 'true' || s === '1' || s === 'on' || s === 'yes') return true;
  }
  return fallback;
}

/** 텍스트 정리 — 문자열이 아니면 fallback, 제어문자 제거, 앞뒤 공백 제거, 길이 상한 */
export function cleanHomeText(value: unknown, fallback: string, max: number): string {
  if (typeof value !== 'string') return fallback;
  const s = value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  return s.length > max ? s.slice(0, max) : s;
}

function clampCount(value: unknown, key: HomeSectionKey): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_COUNTS[key];
  return Math.min(Math.max(Math.floor(n), HOME_COUNT_MIN), HOME_COUNT_MAX);
}

export function normalizeHeroBanner(raw: unknown): HeroBanner {
  const def = defaultHeroBanner();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return def;
  const o = raw as Record<string, unknown>;
  const imageUrl = normalizeHttpsUrl(o.imageUrl);
  const ctaRouteRaw = typeof o.ctaRoute === 'string' ? o.ctaRoute.trim() : def.ctaRoute;
  return {
    enabled: toBool(o.enabled, def.enabled),
    badge: cleanHomeText(o.badge, def.badge, HOME_HERO_LIMITS.badge),
    title: cleanHomeText(o.title, def.title, HOME_HERO_LIMITS.title),
    subtitle: cleanHomeText(o.subtitle, def.subtitle, HOME_HERO_LIMITS.subtitle),
    imageUrl,
    ctaLabel: cleanHomeText(o.ctaLabel, def.ctaLabel, HOME_HERO_LIMITS.ctaLabel),
    ctaRoute: isSafeCtaRoute(ctaRouteRaw) ? ctaRouteRaw : def.ctaRoute,
  };
}

export function normalizeMenuVisuals(raw: unknown): MenuVisuals {
  const def = defaultMenuVisuals();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return def;
  const o = raw as Record<string, unknown>;
  return {
    showImages: toBool(o.showImages, def.showImages),
    style: isHomeVisualStyle(o.style) ? o.style : def.style,
  };
}

export function normalizeToolImages(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= HOME_TOOL_IMAGES_MAX) break;
    if (!HOME_TOOL_IMAGE_KEY_RE.test(key)) continue;
    const url = normalizeHttpsUrl(value);
    if (!url) continue;
    out[key] = url;
    count += 1;
  }
  return out;
}

/**
 * 저장된 값(또는 요청 본문)을 안전한 설정으로 정리한다.
 *   · 알 수 없는 key · 중복 key 는 버림
 *   · count 는 1~10 으로 자름(clamp)
 *   · 빠진 key 는 기본 순서대로 뒤에 붙임
 *   · 배열 순서는 그대로 유지
 *   · 새 필드(motionEnabled · heroBanner · menuVisuals · toolImages)가 없어도 기본값으로 병합
 */
export function normalizeHomeConfig(raw: unknown): HomeConfig {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const source: unknown[] = Array.isArray(raw)
    ? (raw as unknown[])
    : obj && Array.isArray(obj.sections)
      ? (obj.sections as unknown[])
      : [];

  const seen = new Set<HomeSectionKey>();
  const sections: HomeSection[] = [];
  for (const entry of source) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const s = entry as Record<string, unknown>;
    const key = s.key;
    if (!isHomeSectionKey(key) || seen.has(key)) continue;
    seen.add(key);
    sections.push({
      key,
      visible: toVisible(s.visible),
      count: clampCount(s.count, key),
    });
  }
  for (const key of HOME_SECTION_KEYS) {
    if (seen.has(key)) continue;
    sections.push({ key, visible: true, count: DEFAULT_COUNTS[key] });
  }
  return {
    sections,
    motionEnabled: toBool(obj?.motionEnabled, true),
    heroBanner: normalizeHeroBanner(obj?.heroBanner),
    menuVisuals: normalizeMenuVisuals(obj?.menuVisuals),
    toolImages: normalizeToolImages(obj?.toolImages),
  };
}

/** 저장된 홈 화면 구성을 읽는다. 없거나 깨져 있으면 기본값 */
export async function getHomeConfig(db: D1Database): Promise<HomeConfig> {
  try {
    const row = await db
      .prepare('SELECT value FROM app_settings WHERE key = ?')
      .bind(HOME_CONFIG_SETTING_KEY)
      .first<{ value: string }>();
    if (!row || !row.value) return defaultHomeConfig();
    const parsed: unknown = JSON.parse(row.value);
    if (!parsed || typeof parsed !== 'object') return defaultHomeConfig();
    return normalizeHomeConfig(parsed);
  } catch {
    return defaultHomeConfig();
  }
}

/** 홈 화면 구성을 저장한다 (app_settings upsert) */
export async function setHomeConfig(db: D1Database, config: HomeConfig, now = Date.now()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(HOME_CONFIG_SETTING_KEY, JSON.stringify(config), now)
    .run();
}
