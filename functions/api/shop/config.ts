/**
 * GET /api/shop/config — 자재 편집샵 공개 설정 (2027-01-02)
 *
 *  · bank: 입금 계좌 — 관리자 콘솔에서 저장한 값 (비어 있으면 ready:false → 앱·웹은 "주문 접수 후 입금 계좌를 안내해 드려요")
 *  · payment: 계좌이체는 항상 켜짐, 카드(PG)는 토스 키가 환경변수에 있을 때만 enabled (기본 비활성 · 준비 중)
 *  · shipping: 기본 배송비 · 무료배송 기준 금액 (2027-01-02 · 0043 — 앱 장바구니·주문 폼이 그대로 계산에 쓴다)
 */

import { json } from '../../_lib/http';
import { getShopSettings } from '../../_lib/shop';
import { shopPgStatus } from '../../_lib/shopPayments';
import type { PagesContext } from '../../_lib/types';

export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  const s = await getShopSettings(env.DB);
  const ready = !!(s.bankName && s.accountNumber);
  const pg = shopPgStatus(env);
  return json(
    {
      ok: true,
      bank: {
        bankName: s.bankName,
        accountNumber: s.accountNumber,
        accountHolder: s.accountHolder,
        ready,
      },
      payment: {
        bankTransfer: true,
        card: pg.enabled,
        pgProvider: pg.provider,
        pgEnabled: pg.enabled,
        clientKey: pg.clientKey,
        pgReason: pg.reason,
      },
      shipping: {
        shippingFeeKrw: s.shippingFeeKrw,
        freeShippingThresholdKrw: s.freeShippingThresholdKrw,
      },
      updatedAt: s.updatedAt,
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
};
