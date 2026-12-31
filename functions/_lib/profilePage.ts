/**
 * 개인 프로필 페이지 v2 (2026-12-31 시안 3종 반영) — 서버 공용 규칙 한곳
 *
 *  · user_profile_meta     : 커버 사진(cover_url) · 한 줄 소개(headline) · 시공 분야(specialties_json) ·
 *                            셀프 공사 기록(self_project_json: 계획·기간·예산·참여 작업자)
 *  · user_portfolio_items  : 포트폴리오 항목(작업자·업체 시공 사례 · 셀프 결과 사진)
 *
 *  이미지는 기존 컨벤션(커뮤니티 글 · 채팅 사진 · 프로필 사진과 같다)대로
 *  data:image/…;base64 data URL 또는 https:// 주소를 그대로 저장한다 — 별도 R2 버킷은 쓰지 않는다.
 */
import { parseJsonArray, round1, TEMP_START } from './domain';
import { badRequest } from './http';
import type { D1Database } from './types';

export const COVER_MAX_CHARS = 800_000;
export const PORTFOLIO_IMAGE_MAX_CHARS = 600_000;
export const HEADLINE_MAX = 60;
export const SPECIALTIES_MAX = 8;
export const SPECIALTY_MAX_LEN = 12;
export const PORTFOLIO_MAX = 24;
export const PORTFOLIO_TEXT_MAX = 40;
export const PORTFOLIO_CATEGORY_MAX = 20;
export const SELF_FIELD_MAX = 30;
export const PORTFOLIO_PAGE_SIZE = 12;

const IMAGE_RE = /^(data:image\/[a-z0-9.+-]+;base64,|https:\/\/)/i;

export interface ProfileMetaRow {
  user_id: string;
  cover_url: string | null;
  headline: string;
  specialties_json: string;
  self_project_json: string;
  updated_at: number;
}

export interface PortfolioRow {
  id: string;
  user_id: string;
  title: string;
  caption: string;
  category: string;
  image_url: string;
  sort_order: number;
  created_at: number;
  deleted_at: number | null;
}

export interface SelfProject {
  /** 계획 — 예: 2026.04 시작 */
  plan: string;
  /** 기간 — 예: 6주 */
  period: string;
  /** 예산 — 예: 1,850만원 */
  budget: string;
  /** 참여 작업자 — 예: 4명 */
  workers: string;
}

export const EMPTY_SELF_PROJECT: SelfProject = { plan: '', period: '', budget: '', workers: '' };

export interface PortfolioItemDto {
  id: string;
  title: string;
  caption: string;
  category: string;
  imageUrl: string;
  sortOrder: number;
  createdAt: number;
}

/** 이미지 주소 검증 — data:image/… data URL 또는 https 주소만, 길이 상한 포함 */
export function validateImageUrl(raw: unknown, name: string, maxChars: number): string {
  if (typeof raw !== 'string') throw badRequest(`${name} 형식이 올바르지 않아요.`);
  const s = raw.trim();
  if (!s) throw badRequest(`${name}을(를) 비워 둘 수 없어요.`);
  if (s.length > maxChars) throw badRequest(`${name}이(를) 너무 커요. 사진을 조금 작게 줄여 주세요.`);
  if (!IMAGE_RE.test(s)) throw badRequest(`${name}은(는) 이미지(data:image/…) 또는 https 주소만 올릴 수 있어요.`);
  return s;
}

/** 시공 분야 — 문자열 배열, 앞뒤 공백 제거, 빈 값·중복 제거, 최대 8개 */
export function normalizeSpecialties(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) throw badRequest('시공 분야는 배열로 보내 주세요.');
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw badRequest('시공 분야 형식이 올바르지 않아요.');
    const s = item.trim();
    if (!s) continue;
    if (s.length > SPECIALTY_MAX_LEN) throw badRequest(`시공 분야는 ${SPECIALTY_MAX_LEN}자 이하로 입력해 주세요.`);
    if (!out.includes(s)) out.push(s);
  }
  if (out.length > SPECIALTIES_MAX) throw badRequest(`시공 분야는 최대 ${SPECIALTIES_MAX}개까지 넣을 수 있어요.`);
  return out;
}

function selfField(raw: unknown, name: string): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw !== 'string') throw badRequest(`${name} 형식이 올바르지 않아요.`);
  const s = raw.trim();
  if (s.length > SELF_FIELD_MAX) throw badRequest(`${name}은(는) ${SELF_FIELD_MAX}자 이하로 입력해 주세요.`);
  return s;
}

/** 셀프 공사 기록 4칸 — 계획·기간·예산·참여 작업자 */
export function normalizeSelfProject(raw: unknown): SelfProject {
  if (raw === null || raw === undefined) return { ...EMPTY_SELF_PROJECT };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('공사 기록 형식이 올바르지 않아요.');
  const o = raw as Record<string, unknown>;
  return {
    plan: selfField(o.plan, '계획'),
    period: selfField(o.period, '기간'),
    budget: selfField(o.budget, '예산'),
    workers: selfField(o.workers, '참여 작업자'),
  };
}

export function parseSelfProjectJson(raw: string | null | undefined): SelfProject {
  if (!raw) return { ...EMPTY_SELF_PROJECT };
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || typeof v !== 'object') return { ...EMPTY_SELF_PROJECT };
    const str = (x: unknown) => (typeof x === 'string' ? x : '');
    return { plan: str(v.plan), period: str(v.period), budget: str(v.budget), workers: str(v.workers) };
  } catch {
    return { ...EMPTY_SELF_PROJECT };
  }
}

export function toPortfolioDto(row: PortfolioRow): PortfolioItemDto {
  return {
    id: row.id,
    title: row.title ?? '',
    caption: row.caption ?? '',
    category: row.category ?? '',
    imageUrl: row.image_url,
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: row.created_at,
  };
}

export async function getProfileMeta(db: D1Database, userId: string): Promise<ProfileMetaRow | null> {
  return db.prepare('SELECT * FROM user_profile_meta WHERE user_id = ?').bind(userId).first<ProfileMetaRow>();
}

/** 받은 평판 별점 — 후기가 없으면 null. 신뢰도(36.5 시작)를 3.5~5.0 별점으로 옮기고 노쇼마다 0.3 감점 */
export function ratingFromProfile(temp: number, reviewCount: number, noShows: number): number | null {
  if (reviewCount <= 0) return null;
  const base = 3.5 + (Number(temp || TEMP_START) - TEMP_START) * 0.03;
  const score = Math.min(5, Math.max(0, base - Math.max(0, Number(noShows || 0)) * 0.3));
  return round1(score);
}

/** 받은 후기 태그 집계 — 많은 순(같으면 이름순) */
export function countReviewTags(tagLists: string[][]): Array<{ tag: string; count: number }> {
  const map = new Map<string, number>();
  for (const tags of tagLists) {
    for (const t of tags) {
      const s = String(t ?? '').trim();
      if (!s) continue;
      map.set(s, (map.get(s) ?? 0) + 1);
    }
  }
  return Array.from(map.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'ko'));
}

export function parseSpecialties(raw: string | null | undefined): string[] {
  return parseJsonArray(raw).map((s) => s.trim()).filter(Boolean);
}
