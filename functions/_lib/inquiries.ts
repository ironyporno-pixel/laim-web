/**
 * 라임(LAIM) 1:1 문의함 — 공통 상수 · 검증 · DTO · 지연 스키마 (2026-12-30)
 *
 *  · 사용자: 앱 마이 → '1:1 문의하기' (POST /api/inquiries · GET /api/inquiries/mine)
 *  · 관리자: 운영 콘솔 '1:1 문의함' (GET /api/admin/inquiries · POST /api/admin/inquiries/:id/reply · PATCH /api/admin/inquiries/:id)
 *  · 이 파일은 타입 전용 import 만 둔다 — 순수 함수라 단위 테스트(tests/inquiries-unit.test.mjs)에서 그대로 불러 쓴다.
 */

import type { D1Database } from './types';

/** 문의 유형 — 앱의 유형 선택 칩 4종과 같은 순서 · 같은 글자 */
export const INQUIRY_CATEGORIES = ['계정/로그인', '공고/지원', '오류/버그', '제안/기타'] as const;
export type InquiryCategory = (typeof INQUIRY_CATEGORIES)[number];

/** 문의 상태 — open(답변 대기) · answered(답변 완료) · closed(종료) */
export const INQUIRY_STATUSES = ['open', 'answered', 'closed'] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];

export const INQUIRY_STATUS_LABEL: Record<InquiryStatus, string> = {
  open: '답변 대기',
  answered: '답변 완료',
  closed: '종료',
};

export const INQUIRY_TITLE_MIN = 2;
export const INQUIRY_TITLE_MAX = 100;
export const INQUIRY_BODY_MIN = 2;
export const INQUIRY_BODY_MAX = 2000;
export const INQUIRY_CONTACT_MAX = 200;
export const INQUIRY_REPLY_MIN = 2;
export const INQUIRY_REPLY_MAX = 3000;

const DDL = [
  `CREATE TABLE IF NOT EXISTS inquiries (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    contact_note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    admin_reply TEXT NOT NULL DEFAULT '',
    replied_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_inquiries_user ON inquiries(user_id, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_inquiries_status ON inquiries(status, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_inquiries_created ON inquiries(created_at DESC)',
];

export interface InquiryRow {
  id: string;
  user_id: string;
  category: string;
  title: string;
  body: string;
  contact_note: string;
  status: string;
  admin_reply: string;
  replied_at: number | null;
  created_at: number;
  updated_at: number;
}

/** 관리자 목록에 함께 보여 줄 회원 정보 (users 조인 결과) */
export interface InquiryAdminRow extends InquiryRow {
  user_name?: string | null;
  user_phone?: string | null;
}

let ensured = false;

/** inquiries 테이블 보강 (격리 프로세스당 한 번 · 멱등) */
export async function ensureInquiriesSchema(db: D1Database): Promise<void> {
  if (ensured) return;
  try {
    for (const sql of DDL) {
      try {
        await db.prepare(sql).run();
      } catch {
        // 하나가 실패해도 나머지는 진행
      }
    }
    ensured = true;
  } catch {
    // 다음 요청에서 다시 시도
  }
}

export function isInquiryCategory(v: unknown): v is InquiryCategory {
  return typeof v === 'string' && (INQUIRY_CATEGORIES as readonly string[]).includes(v);
}

export function isInquiryStatus(v: unknown): v is InquiryStatus {
  return typeof v === 'string' && (INQUIRY_STATUSES as readonly string[]).includes(v);
}

/** 상태 글자 — 모르는 값이면 그대로 돌려준다 */
export function inquiryStatusLabel(status: string): string {
  return isInquiryStatus(status) ? INQUIRY_STATUS_LABEL[status] : status;
}

/** 문의 id — inq_ + 16자리 hex */
export function newInquiryId(): string {
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += b.toString(16).padStart(2, '0');
  return `inq_${out}`;
}

/** 여러 줄 입력 정리 — 클라이언트가 보낸 \r\n 을 \n 으로, 앞뒤 공백 제거 */
export function cleanInquiryText(v: unknown): string {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n?/g, '\n').trim();
}

/** 사용자 본인 화면에 내려 주는 문의 DTO (회원 id · 연락처 메모는 내려주지 않는다) */
export function toInquiryDto(row: InquiryRow) {
  return {
    id: row.id,
    category: row.category,
    title: row.title,
    body: row.body,
    status: row.status,
    statusLabel: inquiryStatusLabel(row.status),
    answered: row.status === 'answered',
    adminReply: row.admin_reply ?? '',
    repliedAt: row.replied_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 운영 콘솔 문의 DTO (작성 회원 정보 포함) */
export function toAdminInquiryDto(row: InquiryAdminRow) {
  return {
    id: row.id,
    userId: row.user_id,
    userName: row.user_name ?? '(탈퇴 회원)',
    userPhone: row.user_phone ?? '',
    category: row.category,
    title: row.title,
    body: row.body,
    contactNote: row.contact_note ?? '',
    status: row.status,
    statusLabel: inquiryStatusLabel(row.status),
    adminReply: row.admin_reply ?? '',
    repliedAt: row.replied_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface InquiryCounts {
  open: number;
  answered: number;
  closed: number;
  total: number;
}

/** 상태별 건수 — 운영 콘솔 필터 칩 · 탭 미답변 배지에 쓴다 */
export async function countInquiries(db: D1Database): Promise<InquiryCounts> {
  const counts: InquiryCounts = { open: 0, answered: 0, closed: 0, total: 0 };
  try {
    const { results } = await db
      .prepare('SELECT status, COUNT(*) AS n FROM inquiries GROUP BY status')
      .all<{ status: string; n: number }>();
    for (const r of results ?? []) {
      const n = Number(r.n ?? 0);
      counts.total += n;
      if (r.status === 'open') counts.open += n;
      else if (r.status === 'answered') counts.answered += n;
      else if (r.status === 'closed') counts.closed += n;
    }
  } catch {
    // 테이블이 아직 없으면 0 건으로 본다
  }
  return counts;
}
