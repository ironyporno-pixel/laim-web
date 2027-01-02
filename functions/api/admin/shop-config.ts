/**
 * /api/admin/shop-config — 자재 편집샵 설정 (관리자 전용 · 2027-01-02)
 *
 *  · GET : 입금 계좌 설정(shop_settings) + 결제(PG) 상태 — 토스 키가 환경변수에 있는지, 켜졌는지
 *  · PUT : body { bankName, accountNumber, accountHolder? } — 입금 계좌 저장 (앱·웹 /api/shop/config 로 바로 반영)
 *          은행명·계좌번호는 함께 비우거나 함께 채운다. 비우면 "주문 접수 후 입금 계좌를 안내해 드려요" 로 돌아간다.
 */

import { logAdminAction, requireAdmin } from '../../_lib/admin';
import { badRequest, json, readJson } from '../../_lib/http';
import { getShopSettings, saveShopSettings, validateShopSettingsInput } from '../../_lib/shop';
import { shopPgStatus } from '../../_lib/shopPayments';
import type { PagesContext } from '../../_lib/types';

function configBody(env: PagesContext['env'], s: Awaited<ReturnType<typeof getShopSettings>>) {
  const pg = shopPgStatus(env);
  return {
    ok: true,
    bank: { bankName: s.bankName, accountNumber: s.accountNumber, accountHolder: s.accountHolder, ready: !!(s.bankName && s.accountNumber) },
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
  const checked = validateShopSettingsInput(raw);
  if (!checked.ok) throw badRequest(checked.error, { [checked.field]: checked.error });
  await saveShopSettings(env.DB, checked.value);
  await logAdminAction(env.DB, admin, {
    action: 'shop_config.bank',
    targetType: 'shop_settings',
    targetId: '1',
    detail: checked.value.bankName ? `${checked.value.bankName} ${checked.value.accountNumber} (${checked.value.accountHolder})` : '계좌 비움',
  });
  const s = await getShopSettings(env.DB);
  return json(configBody(env, s));
};
