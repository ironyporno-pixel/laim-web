/**
 * POST /api/verifications/check-biz — 국세청 사업자등록정보 상태조회 (골격 · 2027-01-02 · 4차)
 *
 *  · 로그인 필수 · 사용자별 10분 10회 제한(429 biz_check_rate_limited · biz_check_events 표 = 0044)
 *  · body: { bizNo: '123-45-67890', ownerName?, openedDate?(YYYYMMDD), address? }
 *      — ownerName·openedDate 를 함께 보내면 진위확인(validate)까지 해서 validate 에 담는다.
 *  · 환경변수 NTS_API_KEY(공공데이터포털)가 없으면 503 nts_not_configured:
 *      "국세청 API 키 설정 전이에요. 서류 사진으로 신청해 주세요." — 가짜 성공(NTS 조회 없이 계속사업자 등)을 만들지 않는다.
 *  · 성공: { ok:true, bizNo, status:'계속사업자'|'휴업자'|'폐업자'|'등록되지 않은 사업자', statusCode:'01'|'02'|'03'|'',
 *           taxType, endDate, active, valid, checkedAt, source:'nts', validate? }
 *  · 국세청 호출 실패 → 502 nts_error.
 */

import { requireUser } from '../../_lib/auth';
import { ApiError, badRequest, json, readJson } from '../../_lib/http';
import {
  NTS_NOT_CONFIGURED_MESSAGE,
  NTS_RATE_LIMIT,
  NTS_UPSTREAM_ERROR_MESSAGE,
  ensureBizCheckSchema,
  isValidBizNo,
  normalizeBizNo,
  ntsCheckStatus,
  ntsConfigured,
  ntsValidateBiz,
} from '../../_lib/ntsBiz';
import type { PagesContext } from '../../_lib/types';

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensureBizCheckSchema(env.DB);

  const body = await readJson(request);
  const bizNo = normalizeBizNo(body.bizNo);
  if (!isValidBizNo(bizNo)) {
    throw badRequest('사업자등록번호 10자리를 입력해 주세요.', { bizNo: '사업자등록번호 10자리를 입력해 주세요.' });
  }

  const now = Date.now();
  // 사용자별 10분 10회 — 국세청 호출 낭비를 막는다
  const since = now - NTS_RATE_LIMIT.windowMs;
  const usedRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM biz_check_events WHERE user_id = ? AND created_at > ?')
    .bind(user.id, since)
    .first<{ n: number }>();
  if (Number(usedRow?.n ?? 0) >= NTS_RATE_LIMIT.max) {
    throw new ApiError(429, 'biz_check_rate_limited', '확인 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
  }

  // 키가 없으면 외부 호출 없이 정직하게 503 — 가짜 성공 금지
  if (!ntsConfigured(env)) {
    throw new ApiError(503, 'nts_not_configured', NTS_NOT_CONFIGURED_MESSAGE);
  }

  // 시도 자체를 기록(실패해도 한도에 센다)
  await env.DB.prepare('INSERT INTO biz_check_events (user_id, biz_no, created_at) VALUES (?, ?, ?)')
    .bind(user.id, bizNo, now)
    .run();

  const checked = await ntsCheckStatus(env, [bizNo]);
  if (!checked.ok) {
    throw new ApiError(502, 'nts_error', NTS_UPSTREAM_ERROR_MESSAGE);
  }
  const result = checked.results[0] ?? {
    bizNo,
    statusCode: '',
    status: '등록되지 않은 사업자',
    taxType: '',
    endDate: '',
    active: false,
  };

  // 대표자명·개업일자를 함께 보낸 경우에만 진위확인까지 (실패해도 상태 결과는 그대로 돌려준다)
  let validate: { valid: boolean; message: string } | undefined;
  const ownerName = String(body.ownerName ?? '').trim().slice(0, 40);
  const openedDate = String(body.openedDate ?? '').replace(/[^0-9]/g, '').slice(0, 8);
  if (ownerName && openedDate.length === 8) {
    const v = await ntsValidateBiz(env, {
      bizNo,
      ownerName,
      openedDate,
      address: String(body.address ?? '').trim().slice(0, 120),
    });
    if (v.ok) validate = { valid: v.result.valid, message: v.result.message };
  }

  return json(
    {
      ok: true,
      bizNo: result.bizNo,
      status: result.status,
      statusCode: result.statusCode,
      taxType: result.taxType,
      endDate: result.endDate,
      active: result.active,
      /** 계속사업자·휴업자면 true (폐업·미등록은 false) */
      valid: result.active,
      checkedAt: now,
      source: 'nts' as const,
      ...(validate ? { validate } : {}),
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
};
