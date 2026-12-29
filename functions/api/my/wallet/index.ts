/**
 * /api/my/wallet — 내 지갑 (현장 노트 3단계 · 2026-12-29)
 *
 *  GET /api/my/wallet?month=YYYY-MM (로그인 필요)
 *      → { ok, month, summary, sites, entries, by_date }
 *      · 행위(현장에서 나는 역할)에 따라 내역이 다르게 붙는다
 *          - 관리자(owner) 현장: 받을 돈(견적 금액) · 받은 돈(발주자 입금) · 나갈 돈(자재 + 인건비 + 기타)
 *          - 작업자(worker) 현장: 내게 배정된(user_id = 나) 일당 · 정산 내역만 (입금 완료/대기 토글 가능)
 *          - 발주자(client) 현장: 발주자 입금(client_payment) 내역만 (낼 돈 / 입금한 돈)
 *      · month 를 빼면 이번 달(KST) — work_date 가 없으면 만든 시각의 KST 달로 센다
 */
import { requireUser } from '../../../_lib/auth';
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import { ensureSitesSchema, kstMonthKey, validateMonthKey } from '../../../_lib/sites';
import { getMyWallet } from '../../../_lib/site-money';

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);

  const url = new URL(request.url);
  const raw = url.searchParams.get('month');
  const month = raw && raw.trim() !== '' ? validateMonthKey(raw, '월') : kstMonthKey();
  const wallet = await getMyWallet(db, user.id, month);
  return json(wallet);
};
