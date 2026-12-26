/**
 * 현장 정보 헤드라인(info_items) 공통 도우미 — 입력 검증 · 분류 정리 · 중복(url) 걸러 넣기.
 *
 *  · 공개 목록   GET  /api/info
 *  · 자동 수집   POST /api/info/ingest          (x-ingest-token ↔ env.INFO_INGEST_TOKEN)
 *  · 관리자      GET/POST /api/admin/info, PATCH/DELETE /api/admin/info/:id, POST /api/admin/info/cleanup
 */

import { randomHex } from './auth';
import type { D1Database } from './types';

/** 공개 화면에서 쓰는 분류 5가지 — 안전교육 · 직업학교(훈련기관)는 '교육'/'훈련'으로 정리한다 */
export const INFO_CATEGORIES = ['자격증', '교육', '훈련', '채용', '정책'] as const;
export type InfoCategory = (typeof INFO_CATEGORIES)[number];

/** 자동 수집기가 보내는 여러 표현을 정식 분류로 바꾼다 */
const CATEGORY_ALIASES: Record<string, InfoCategory> = {
  자격증: '자격증',
  자격: '자격증',
  시험: '자격증',
  cert: '자격증',
  certificate: '자격증',
  교육: '교육',
  안전교육: '교육',
  안전: '교육',
  직업학교: '교육',
  훈련기관: '교육',
  학교: '교육',
  edu: '교육',
  education: '교육',
  훈련: '훈련',
  직업훈련: '훈련',
  training: '훈련',
  채용: '채용',
  구인: '채용',
  일자리: '채용',
  job: '채용',
  jobs: '채용',
  정책: '정책',
  지원: '정책',
  지원금: '정책',
  제도: '정책',
  policy: '정책',
};

export function normalizeCategory(raw: unknown): InfoCategory | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (!key) return null;
  return CATEGORY_ALIASES[key] ?? CATEGORY_ALIASES[raw.trim()] ?? null;
}

export interface InfoItemRow {
  id: string;
  title: string;
  summary: string;
  category: string;
  source: string;
  url: string;
  published_at: string;
  pinned: number;
  hidden: number;
  created_at: number;
}

export interface InfoItemInput {
  title: string;
  summary: string;
  category: InfoCategory;
  source: string;
  url: string;
  publishedAt: string;
  pinned: boolean;
  hidden: boolean;
}

/** 항목 하나가 규칙에 맞지 않을 때 — reason 은 짧은 코드, message 는 사람이 읽는 이유 */
export class InfoItemError extends Error {
  reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.name = 'InfoItemError';
    this.reason = reason;
  }
}

function cleanText(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 게시일을 비교하기 좋은 문자열(YYYY-MM-DD 또는 ISO 8601)로 정리한다. 해석할 수 없으면 빈 문자열 */
export function normalizePublishedAt(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  const s = cleanText(raw);
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dotted = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})\.?$/.exec(s);
  if (dotted) {
    const y = dotted[1];
    const m = dotted[2].padStart(2, '0');
    const d = dotted[3].padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const t = Date.parse(s);
  if (Number.isNaN(t)) return '';
  return new Date(t).toISOString();
}

function truthy(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

/** 항목 하나를 검증·정리한다. 잘못되면 InfoItemError 를 던진다 */
export function parseInfoItem(raw: unknown): InfoItemInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InfoItemError('not_object', '항목이 JSON 객체가 아니에요.');
  }
  const obj = raw as Record<string, unknown>;

  const title = cleanText(obj.title);
  if (!title) throw new InfoItemError('title_required', '제목(title)이 비어 있어요.');
  if (title.length > 120) throw new InfoItemError('title_too_long', '제목(title)은 120자 이하로 보내 주세요.');

  const summary = cleanText(obj.summary ?? obj.description ?? '');
  if (summary.length > 400) throw new InfoItemError('summary_too_long', '요약(summary)은 400자 이하로 보내 주세요.');

  const category = normalizeCategory(obj.category);
  if (!category) {
    throw new InfoItemError(
      'category_invalid',
      `분류(category)는 ${INFO_CATEGORIES.join(' · ')} 중 하나여야 해요. (안전교육·직업학교·직업훈련·훈련기관은 자동 변환됩니다)`,
    );
  }

  const source = cleanText(obj.source ?? '');
  if (source.length > 80) throw new InfoItemError('source_too_long', '출처(source)는 80자 이하로 보내 주세요.');

  const rawUrl = typeof obj.url === 'string' ? obj.url.trim() : '';
  if (!rawUrl) throw new InfoItemError('url_required', '원문 링크(url)가 비어 있어요.');
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new InfoItemError('url_invalid', '원문 링크(url)가 올바른 주소가 아니에요.');
  }
  if (parsed.protocol !== 'https:') throw new InfoItemError('url_not_https', '원문 링크(url)는 https 주소여야 해요.');
  const url = parsed.toString();
  if (url.length > 600) throw new InfoItemError('url_too_long', '원문 링크(url)가 너무 길어요.');

  const publishedAt = normalizePublishedAt(obj.publishedAt ?? obj.published_at);

  return {
    title,
    summary,
    category,
    source,
    url,
    publishedAt,
    pinned: truthy(obj.pinned),
    hidden: truthy(obj.hidden),
  };
}

/** 공개 API 응답 항목 (camelCase) */
export function infoRowToPublic(row: InfoItemRow) {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    category: row.category,
    source: row.source,
    url: row.url,
    publishedAt: row.published_at || '',
    createdAt: row.created_at,
    pinned: Number(row.pinned) === 1,
  };
}

/** 관리자 콘솔 응답 항목 (camelCase, 숨김 여부 포함) */
export function infoRowToAdmin(row: InfoItemRow) {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    category: row.category,
    source: row.source,
    url: row.url,
    publishedAt: row.published_at || '',
    pinned: Number(row.pinned) === 1,
    hidden: Number(row.hidden) === 1,
    createdAt: row.created_at,
  };
}

export interface InfoInsertResultItem {
  index: number;
  status: 'inserted' | 'skipped' | 'invalid';
  id?: string;
  title?: string;
  url?: string;
  reason?: string;
  message?: string;
}

export interface InfoInsertResult {
  inserted: number;
  skipped: number;
  invalid: number;
  ids: string[];
  results: InfoInsertResultItem[];
}

export interface InsertInfoOptions {
  /** 자동 수집(ingest)에서는 고정·숨김을 무시하고 항상 공개로 넣는다 */
  allowPinnedAndHidden?: boolean;
  now?: number;
}

/** 여러 항목을 검증해 하나씩 넣는다. 같은 url 이 이미 있으면 건너뛴다 */
export async function insertInfoItems(
  db: D1Database,
  items: unknown[],
  opts: InsertInfoOptions = {},
): Promise<InfoInsertResult> {
  const now = opts.now ?? Date.now();
  const results: InfoInsertResultItem[] = [];
  const ids: string[] = [];
  let inserted = 0;
  let skipped = 0;
  let invalid = 0;

  for (let index = 0; index < items.length; index += 1) {
    let item: InfoItemInput;
    try {
      item = parseInfoItem(items[index]);
    } catch (err) {
      invalid += 1;
      if (err instanceof InfoItemError) {
        results.push({ index, status: 'invalid', reason: err.reason, message: err.message });
      } else {
        results.push({ index, status: 'invalid', reason: 'invalid', message: '항목을 읽을 수 없어요.' });
      }
      continue;
    }
    if (!opts.allowPinnedAndHidden) {
      item.pinned = false;
      item.hidden = false;
    }

    const dup = await db
      .prepare('SELECT id FROM info_items WHERE url = ? LIMIT 1')
      .bind(item.url)
      .first<{ id: string }>();
    if (dup) {
      skipped += 1;
      results.push({ index, status: 'skipped', reason: 'duplicate_url', title: item.title, url: item.url, id: dup.id });
      continue;
    }

    const id = `info_${randomHex(8)}`;
    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO info_items
           (id, title, summary, category, source, url, published_at, pinned, hidden, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        item.title,
        item.summary,
        item.category,
        item.source,
        item.url,
        item.publishedAt,
        item.pinned ? 1 : 0,
        item.hidden ? 1 : 0,
        now,
      )
      .run();

    const changes = Number(res?.meta?.changes ?? 0);
    if (!changes) {
      // 같은 순간에 다른 요청이 같은 url 을 먼저 넣은 경우
      skipped += 1;
      results.push({ index, status: 'skipped', reason: 'duplicate_url', title: item.title, url: item.url });
      continue;
    }
    inserted += 1;
    ids.push(id);
    results.push({ index, status: 'inserted', id, title: item.title, url: item.url });
  }

  return { inserted, skipped, invalid, ids, results };
}

/**
 * 공개 목록 정렬: 고정 먼저 → 게시일(없으면 등록 시각) 최신순 → 등록 최신순.
 * published_at 이 빈 문자열이면 created_at(ms)을 ISO 문자열로 바꿔 비교한다.
 */
export const INFO_ORDER_BY =
  "pinned DESC, (CASE WHEN published_at = '' THEN strftime('%Y-%m-%dT%H:%M:%SZ', created_at / 1000, 'unixepoch') ELSE published_at END) DESC, created_at DESC";
