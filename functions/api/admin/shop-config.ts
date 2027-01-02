/**
 * /api/admin/shop-config — 자재 편집샵 설정 (관리자 전용 · 2027-01-02)
 *
 *  · GET : 입금 계좌 설정(shop_settings) + 결제(PG) 상태 — 토스 키가 환경변수에 있는지, 켜졌는지
 *  · PUT : body { bankName, accountNumber, accountHolder?, shippingFeeKrw?, freeShippingThresholdKrw? }
 *          — 입금 계좌 · 배송비 설정 저장 (앱·웹 /api/shop/config 로 바로 반영)
 *          은행명·계좌번호는 함께 비우거나 함께 채운다. 비우면 "주문 접수 후 입금 계좌를 안내해 드려요" 로 돌아간다.
 *          배송비(shippingFeeKrw · freeShippingThresholdKrw)를 보내지 않으면 기존 값(없으면 기본 3,000원 · 100,000원 이상 무료) 유지.
 */

import { logAdminAction, requireAdmin } from '../../_lib/admin';
import { badRequest, json, readJson } from '../../_lib/http';
import { getShopSettings, saveShopSettings, validateShopSettingsInput } from '../../_lib/shop';
import { shopPgStatus } from '../../_lib/shopPayments';
import { shopAligoStatus } from '../../_lib/shopAlimtalk';
import type { PagesContext } from '../../_lib/types';

function configBody(env: PagesContext['env'], s: Awaited<ReturnType<typeof getShopSettings>>) {
  const pg = shopPgStatus(env);
  return {
    ok: true,
    bank: { bankName: s.bankName, accountNumber: s.accountNumber, accountHolder: s.accountHolder, ready: !!(s.bankName && s.accountNumber) },
    shipping: { shippingFeeKrw: s.shippingFeeKrw, freeShippingThresholdKrw: s.freeShippingThresholdKrw },
    updatedAt: s.updatedAt,
    pg: {
      provider: pg.provider,
      enabled: pg.enabled,
      hasSecretKey: pg.hasSecretKey,
      hasClientKey: pg.hasClientKey,
      clientKey: pg.clientKey,
      reason: pg.reason,
      imageStorageReady: !!env.SHOP_IMAGES,
      notifyEmailReady: !!env.RESEND_API_KEY,
    },
    // 카카오 알림톡(알리고) — 키·템플릿이 모두 있어야 발송 (없으면 준비 중 · 3차 골격)
    alimtalk: shopAligoStatus(env),
  };
}

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  const s = await getShopSettings(env.DB);
  return json(configBody(env, s));
};

export const onRequestPut = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  const raw = await readJson(request);
  const existing = await getShopSettings(env.DB);
  const checked = validateShopSettingsInput(raw, {
    shippingFeeKrw: existing.shippingFeeKrw,
    freeShippingThresholdKrw: existing.freeShippingThresholdKrw,
  });
  if (!checked.ok) throw badRequest(checked.error, { [checked.field]: checked.error });
  await saveShopSettings(env.DB, checked.value);
  await logAdminAction(env.DB, admin, {
    action: 'shop_config.bank',
    targetType: 'shop_settings',
    targetId: '1',
    detail:
      (checked.value.bankName ? `${checked.value.bankName} ${checked.value.accountNumber} (${checked.value.accountHolder})` : '계좌 비움') +
      ` · 배송비 ${checked.value.shippingFeeKrw}원 · 무료배송 ${checked.value.freeShippingThresholdKrw}원 이상`,
  });
  const s = await getShopSettings(env.DB);
  return json(configBody(env, s));
};
