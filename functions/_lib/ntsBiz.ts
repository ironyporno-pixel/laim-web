/**
 * 국세청 사업자등록정보 상태조회 · 진위확인 (공공데이터포털) 골격 (2027-01-02 · 4차)
 *
 *  · NTS_API_KEY(공공데이터포털 serviceKey)가 없으면 아무것도 조회하지 않고 503 nts_not_configured 로 정직하게 답한다.
 *    — 가짜 성공(임의 '계속사업자')을 만들지 않는다.
 *  · 상태조회: POST {base}/status?serviceKey=…&returnType=JSON  body { b_no: [사업자번호 10자리…] } (한 번에 100개까지)
 *      → data[].b_stt_cd 01 계속사업자 · 02 휴업자 · 03 폐업자 · '' 등록되지 않은 사업자
 *  · 진위확인: POST {base}/validate?serviceKey=…&returnType=JSON  body { businesses: [{ b_no, p_nm, start_dt, b_adr }] }
 *  · 원문: https://www.data.go.kr/data/15081808/openapi.do (국세청_사업자등록정보 진위확인 및 상태조회 서비스)
 *  · 어떤 실패도 던지지 않고 { ok:false, reason } 으로 돌려준다 — 부르는 쪽이 502 로 바꾼다.
 */
import type { D1Database, Env } from './types';

export const NTS_API_BASE_DEFAULT = 'https://api.odcloud.kr/api/nts-businessman/v1';
export const NTS_NOT_CONFIGURED_MESSAGE = '국세청 API 키 설정 전이에요. 서류 사진으로 신청해 주세요.';
export const NTS_UPSTREAM_ERROR_MESSAGE = '국세청 조회에 실패했어요. 잠시 후 다시 시도해 주세요.';

export function ntsApiKey(env: Env): string {
  return String(env.NTS_API_KEY || '').trim();
}

export function ntsConfigured(env: Env): boolean {
  return !!ntsApiKey(env);
}

function ntsBase(env: Env): string {
  return (String(env.NTS_API_BASE || '').trim() || NTS_API_BASE_DEFAULT).replace(/\/+$/, '');
}

/** 사업자등록번호 숫자만 남긴다 */
export function normalizeBizNo(raw: unknown): string {
  return String(raw ?? '').replace(/[^0-9]/g, '').slice(0, 12);
}

/** 사업자등록번호 10자리인가 */
export function isValidBizNo(raw: unknown): boolean {
  return /^[0-9]{10}$/.test(normalizeBizNo(raw));
}

/** 국세청 상태 코드 → 한글 상태 (01 계속사업자 · 02 휴업자 · 03 폐업자) */
export const NTS_STATUS_BY_CODE: Record<string, string> = {
  '01': '계속사업자',
  '02': '휴업자',
  '03': '폐업자',
};

export interface NtsBizStatus {
  bizNo: string;
  /** 01 · 02 · 03 · '' (등록되지 않은 사업자) */
  statusCode: string;
  /** 계속사업자 · 휴업자 · 폐업자 · 등록되지 않은 사업자 */
  status: string;
  /** 과세 유형 (일반과세자 · 간이과세자 …) — 국세청이 안 주면 '' */
  taxType: string;
  /** 폐업일 (YYYYMMDD) — 없으면 '' */
  endDate: string;
  /** 지금도 사업을 하는가 — 계속사업자·휴업자 */
  active: boolean;
}

interface NtsStatusResponse {
  status_code?: string;
  match_cnt?: number;
  data?: Array<{ b_no?: string; b_stt?: string; b_stt_cd?: string; tax_type?: string; end_dt?: string }>;
}

/**
 * 국세청 사업자 상태조회 — b_no 목록(10자리) → 사업자별 상태.
 *  · 키가 없으면 { ok:false, reason:'not_configured' } (외부 호출 없음)
 *  · 응답에 없는 번호는 '등록되지 않은 사업자'(statusCode '') 로 채운다.
 */
export async function ntsCheckStatus(
  env: Env,
  bizNos: string[],
): Promise<{ ok: true; results: NtsBizStatus[] } | { ok: false; reason: string }> {
  const key = ntsApiKey(env);
  if (!key) return { ok: false, reason: 'not_configured' };
  const nums = Array.from(new Set((bizNos || []).map(normalizeBizNo).filter((n) => /^[0-9]{10}$/.test(n)))).slice(0, 100);
  if (!nums.length) return { ok: true, results: [] };
  try {
    const url = `${ntsBase(env)}/status?serviceKey=${encodeURIComponent(key)}&returnType=JSON`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ b_no: nums }),
    });
    if (!res.ok) return { ok: false, reason: `nts_${res.status}` };
    const body = (await res.json().catch(() => null)) as NtsStatusResponse | null;
    if (!body || typeof body !== 'object') return { ok: false, reason: 'nts_bad_response' };
    const byNo = new Map<string, NtsBizStatus>();
    for (const d of body.data ?? []) {
      const no = normalizeBizNo(d?.b_no);
      if (!no) continue;
      const code = String(d?.b_stt_cd ?? '').trim();
      const status = NTS_STATUS_BY_CODE[code] || String(d?.b_stt ?? '').trim() || '등록되지 않은 사업자';
      byNo.set(no, {
        bizNo: no,
        statusCode: code,
        status,
        taxType: String(d?.tax_type ?? '').trim(),
        endDate: String(d?.end_dt ?? '').trim(),
        active: code === '01' || code === '02',
      });
    }
    const results = nums.map(
      (no) =>
        byNo.get(no) ?? { bizNo: no, statusCode: '', status: '등록되지 않은 사업자', taxType: '', endDate: '', active: false },
    );
    return { ok: true, results };
  } catch {
    return { ok: false, reason: 'network_error' };
  }
}

export interface NtsValidateInput {
  bizNo: string;
  /** 대표자 성명 */
  ownerName: string;
  /** 개업일자 YYYYMMDD */
  openedDate: string;
  /** 사업장 주소 (선택 — 비우면 국세청이 비교하지 않는다) */
  address?: string;
}

export interface NtsValidateResult {
  bizNo: string;
  valid: boolean;
  /** valid_msg — '확인되었습니다.' / '국세청에 등록되지 않은 사업자등록번호입니다.' … */
  message: string;
}

/** 국세청 사업자등록정보 진위확인 — 사업자번호 · 대표자명 · 개업일자(+주소)가 국세청 기록과 맞는지 */
export async function ntsValidateBiz(
  env: Env,
  input: NtsValidateInput,
): Promise<{ ok: true; result: NtsValidateResult } | { ok: false; reason: string }> {
  const key = ntsApiKey(env);
  if (!key) return { ok: false, reason: 'not_configured' };
  const bizNo = normalizeBizNo(input.bizNo);
  const ownerName = String(input.ownerName ?? '').trim();
  const openedDate = String(input.openedDate ?? '').replace(/[^0-9]/g, '');
  if (!/^[0-9]{10}$/.test(bizNo) || !ownerName || !/^[0-9]{8}$/.test(openedDate)) return { ok: false, reason: 'bad_input' };
  try {
    const url = `${ntsBase(env)}/validate?serviceKey=${encodeURIComponent(key)}&returnType=JSON`;
    const business: Record<string, string> = { b_no: bizNo, p_nm: ownerName, start_dt: openedDate };
    if (input.address && String(input.address).trim()) business.b_adr = String(input.address).trim().slice(0, 120);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ businesses: [business] }),
    });
    if (!res.ok) return { ok: false, reason: `nts_${res.status}` };
    const body = (await res.json().catch(() => null)) as
      | { data?: Array<{ b_no?: string; valid?: string; valid_msg?: string }> }
      | null;
    const row = (body?.data ?? [])[0];
    if (!row) return { ok: false, reason: 'nts_bad_response' };
    return {
      ok: true,
      result: {
        bizNo,
        valid: String(row.valid ?? '') === '01',
        message: String(row.valid_msg ?? '').trim(),
      },
    };
  } catch {
    return { ok: false, reason: 'network_error' };
  }
}

/** 국세청 확인 기록 표 — 사용자별 10분 10회 제한의 근거 (마이그레이션 0044) */
export const NTS_CHECK_DDL = [
  `CREATE TABLE IF NOT EXISTS biz_check_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    biz_no TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_biz_check_user_created ON biz_check_events(user_id, created_at)',
];

export const NTS_RATE_LIMIT = { windowMs: 10 * 60 * 1000, max: 10 } as const;

/** 확인 기록 표가 있는지 보장한다(없으면 만든다) */
export async function ensureBizCheckSchema(db: D1Database): Promise<void> {
  for (const sql of NTS_CHECK_DDL) {
    try {
      await db.prepare(sql).run();
    } catch {
      /* 이미 있음 · 무시 */
    }
  }
}
