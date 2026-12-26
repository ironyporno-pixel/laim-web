/**
 * 홈 화면 구성(home_config) — laim.co.kr 첫 화면의 섹션 순서 · 보이기 · 개수를 관리자 콘솔에서 정한다.
 *
 *  저장 위치: app_settings(key = 'home_config', value = JSON)   ※ 기존 설정 테이블 재사용
 *  저장 값:   { "sections": [ { "key": "info"|"tools"|"jobs"|"community", "visible": true|false, "count": 1~10 } ] }
 *  · 키 순서는 배열 순서 그대로 = 화면에 보이는 순서
 *  · 알 수 없는 key 는 버리고, 빠진 key 는 기본 순서대로 뒤에 채운다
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

export interface HomeSection {
  key: HomeSectionKey;
  visible: boolean;
  count: number;
}

export interface HomeConfig {
  sections: HomeSection[];
}

const DEFAULT_COUNTS: Record<HomeSectionKey, number> = {
  info: 3,
  tools: 3,
  jobs: 3,
  community: 2,
};

export const HOME_CONFIG_SETTING_KEY = 'home_config';

export function isHomeSectionKey(value: unknown): value is HomeSectionKey {
  return typeof value === 'string' && (HOME_SECTION_KEYS as readonly string[]).includes(value);
}

export function defaultHomeConfig(): HomeConfig {
  return {
    sections: HOME_SECTION_KEYS.map((key) => ({ key, visible: true, count: DEFAULT_COUNTS[key] })),
  };
}

function clampCount(value: unknown, key: HomeSectionKey): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_COUNTS[key];
  return Math.min(Math.max(Math.floor(n), HOME_COUNT_MIN), HOME_COUNT_MAX);
}

function toVisible(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return !(value === 'false' || value === '0' || value === 'off' || value === '');
  return !!value;
}

/**
 * 저장된 값(또는 요청 본문)을 안전한 설정으로 정리한다.
 *   · 알 수 없는 key · 중복 key 는 버림
 *   · count 는 1~10 으로 자름(clamp)
 *   · 빠진 key 는 기본 순서대로 뒤에 붙임
 *   · 배열 순서는 그대로 유지
 */
export function normalizeHomeConfig(raw: unknown): HomeConfig {
  const source = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { sections?: unknown }).sections)
      ? ((raw as { sections: unknown[] }).sections)
      : [];

  const seen = new Set<HomeSectionKey>();
  const sections: HomeSection[] = [];
  for (const entry of source as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const key = obj.key;
    if (!isHomeSectionKey(key) || seen.has(key)) continue;
    seen.add(key);
    sections.push({
      key,
      visible: toVisible(obj.visible),
      count: clampCount(obj.count, key),
    });
  }
  for (const key of HOME_SECTION_KEYS) {
    if (seen.has(key)) continue;
    sections.push({ key, visible: true, count: DEFAULT_COUNTS[key] });
  }
  return { sections };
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
    const sections = (parsed as { sections?: unknown })?.sections;
    if (!Array.isArray(sections) || !sections.length) return defaultHomeConfig();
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
