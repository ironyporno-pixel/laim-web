/**
 * 자재 편집샵 카카오 알림톡 (알리고 Aligo) 발송 골격 (2027-01-02 · 3차)
 *
 *  · 실제 발송은 환경변수가 **모두** 있을 때만 한다:
 *      ALIGO_API_KEY · ALIGO_USER_ID · ALIGO_SENDER_KEY · ALIGO_SENDER_PHONE + 그 알림의 템플릿 코드
 *      (ALIGO_TPL_ORDERED 주문 접수 · ALIGO_TPL_PAID 입금 확인 · ALIGO_TPL_SHIPPING 배송 시작 · ALIGO_TPL_CLAIM 취소·반품·교환 요청)
 *  · 하나라도 없으면 조용히 건너뛴다({ sent:false, reason:'not_configured' }) — 가짜 발송 성공을 만들지 않는다.
 *  · 어떤 실패도 던지지 않는다. 부르는 쪽이 waitUntil 로 띄워 주문·상태 변경 응답을 막지 않는다.
 *  · 기존 Resend 이메일 알림(shopPayments.ts notifyShopOrder · notifyShopClaim)과 따로 — 함께 동작한다.
 *  · 발신번호(SHOP_SENDER_PHONE)는 알리고에 등록된 발신번호, SENDER_KEY 는 카카오 채널(발신프로필) 키다.
 */

import type { Env } from './types';

export type ShopAlimtalkKind = 'ordered' | 'paid' | 'shipping' | 'claim';

export const SHOP_ALIMTALK_KINDS: ShopAlimtalkKind[] = ['ordered', 'paid', 'shipping', 'claim'];

export interface ShopAligoStatus {
  provider: 'aligo';
  /** 실제 발송 가능 — 키·발신번호·발신프로필 + 템플릿이 모두 있는가 */
  enabled: boolean;
  hasApiKey: boolean;
  hasUserId: boolean;
  hasSenderKey: boolean;
  hasSenderPhone: boolean;
  /** 종류별 템플릿 코드가 있는가 */
  templates: Record<ShopAlimtalkKind, boolean>;
  /** 빠진 것들 — 관리자 콘솔 연결 상태에 그대로 보여 준다 */
  missing: string[];
  reason: string;
}

function str(v: unknown): string {
  return String(v ?? '').trim();
}

const TPL_ENV: Record<ShopAlimtalkKind, keyof Env> = {
  ordered: 'ALIGO_TPL_ORDERED',
  paid: 'ALIGO_TPL_PAID',
  shipping: 'ALIGO_TPL_SHIPPING',
  claim: 'ALIGO_TPL_CLAIM',
};

/** 알림톡 연결 상태 — 키가 없으면 enabled:false 와 '준비 중' 안내 */
export function shopAligoStatus(env: Env): ShopAligoStatus {
  const hasApiKey = !!str(env.ALIGO_API_KEY);
  const hasUserId = !!str(env.ALIGO_USER_ID);
  const hasSenderKey = !!str(env.ALIGO_SENDER_KEY);
  const hasSenderPhone = !!str(env.ALIGO_SENDER_PHONE);
  const templates: Record<ShopAlimtalkKind, boolean> = {
    ordered: !!str(env[TPL_ENV.ordered]),
    paid: !!str(env[TPL_ENV.paid]),
    shipping: !!str(env[TPL_ENV.shipping]),
    claim: !!str(env[TPL_ENV.claim]),
  };
  const missing: string[] = [];
  if (!hasApiKey) missing.push('ALIGO_API_KEY');
  if (!hasUserId) missing.push('ALIGO_USER_ID');
  if (!hasSenderKey) missing.push('ALIGO_SENDER_KEY');
  if (!hasSenderPhone) missing.push('ALIGO_SENDER_PHONE');
  for (const k of SHOP_ALIMTALK_KINDS) {
    if (!templates[k]) missing.push(String(TPL_ENV[k]));
  }
  const enabled =
    hasApiKey && hasUserId && hasSenderKey && hasSenderPhone && SHOP_ALIMTALK_KINDS.every((k) => templates[k]);
  return {
    provider: 'aligo',
    enabled,
    hasApiKey,
    hasUserId,
    hasSenderKey,
    hasSenderPhone,
    templates,
    missing,
    reason: enabled ? '발송 준비됨 (알리고 카카오 알림톡)' : '준비 중 (키·템플릿 설정 필요)',
  };
}

export interface ShopAlimtalkInput {
  kind: ShopAlimtalkKind;
  orderNo: string;
  /** 받는 사람 휴대폰 번호 — 숫자만 남겨 보낸다 */
  phone: string;
  customerName?: string;
  /** 메시지에 들어가는 값 — carrierName · trackingNo · claimLabel 등 */
  variables?: Record<string, string>;
}

/** 알림 종류별 기본 문구 — 알림톡 승인 템플릿 문구와 별개로, 발송 본문(message_1)에 쓴다 */
export function buildShopAlimtalkMessage(input: Pick<ShopAlimtalkInput, 'kind' | 'orderNo' | 'variables'>): string {
  const v = input.variables || {};
  const no = input.orderNo;
  if (input.kind === 'ordered') return `[라임 자재 편집샵] 주문/견적 요청이 접수됐어요. 주문번호 ${no}`;
  if (input.kind === 'paid') return `[라임 자재 편집샵] 입금이 확인됐어요. 주문번호 ${no}`;
  if (input.kind === 'shipping') {
    const ship = [v.carrierName, v.trackingNo].filter(Boolean).join(' ');
    return `[라임 자재 편집샵] 상품이 발송됐어요. 주문번호 ${no}${ship ? ` · ${ship}` : ''}`;
  }
  const label = v.claimLabel || '취소·반품·교환';
  return `[라임 자재 편집샵] ${label} 요청이 접수됐어요. 주문번호 ${no}`;
}

export interface ShopAlimtalkResult {
  sent: boolean;
  /** ok · not_configured · template_missing · bad_phone · aligo_<코드> · network_error · already_sent */
  reason: string;
}

const ALIGO_API_BASE_DEFAULT = 'https://kakaoapi.aligo.in';

/**
 * 카카오 알림톡 한 통 발송 (알리고 /akv10/alimtalk/send/).
 *  · 필요한 환경변수나 그 종류의 템플릿 코드가 없으면 보내지 않고 { sent:false, reason:'not_configured' | 'template_missing' }.
 *  · 절대 던지지 않는다 — 주문 접수·상태 변경은 알림 성공 여부와 무관하게 끝난다.
 *  · 같은 프로세스 안에서 같은 (종류·주문번호·전화번호) 를 두 번 보내지 않는다(재시도 중복 방지).
 */
export async function sendShopAlimtalk(env: Env, input: ShopAlimtalkInput): Promise<ShopAlimtalkResult> {
  const status = shopAligoStatus(env);
  if (!status.enabled) {
    return { sent: false, reason: status.templates[input.kind] === false && status.missing.length <= 4 ? 'template_missing' : 'not_configured' };
  }
  const tplCode = str(env[TPL_ENV[input.kind]]);
  if (!tplCode) return { sent: false, reason: 'template_missing' };

  const receiver = String(input.phone ?? '').replace(/[^0-9]/g, '');
  if (receiver.length < 9 || receiver.length > 11) return { sent: false, reason: 'bad_phone' };

  const dedupeKey = `${input.kind}|${input.orderNo}|${receiver}`;
  if (sentKeys.has(dedupeKey)) return { sent: false, reason: 'already_sent' };
  sentKeys.add(dedupeKey);

  const message = buildShopAlimtalkMessage(input);
  const subject = message.split(']')[0] ? `${message.split(']')[0]}]` : '[라임 자재 편집샵]';
  const form = new URLSearchParams();
  form.set('apikey', str(env.ALIGO_API_KEY));
  form.set('userid', str(env.ALIGO_USER_ID));
  form.set('senderkey', str(env.ALIGO_SENDER_KEY));
  form.set('tpl_code', tplCode);
  form.set('sender', str(env.ALIGO_SENDER_PHONE).replace(/[^0-9]/g, ''));
  form.set('receiver_1', receiver);
  form.set('subject_1', subject.slice(0, 60));
  form.set('message_1', message.slice(0, 1000));
  form.set('failover', 'N');
  form.set('testmode_yn', 'N');

  const base = str(env.ALIGO_API_BASE) || ALIGO_API_BASE_DEFAULT;
  try {
    const res = await fetch(`${base.replace(/\/+$/, '')}/akv10/alimtalk/send/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: form.toString(),
    });
    const text = await res.text().catch(() => '');
    let code = '';
    try {
      const js = JSON.parse(text) as { code?: unknown; result_code?: unknown };
      code = String(js.code ?? js.result_code ?? '');
    } catch {
      code = '';
    }
    // 알리고 성공 코드: '0' (또는 200 계열)
    if (res.ok && (code === '0' || code === '00' || code === '200')) return { sent: true, reason: 'ok' };
    sentKeys.delete(dedupeKey);
    return { sent: false, reason: code ? `aligo_${code}` : `aligo_${res.status}` };
  } catch {
    sentKeys.delete(dedupeKey);
    return { sent: false, reason: 'network_error' };
  }
}

/** 같은 요청을 프로세스 안에서 두 번 보내지 않기 위한 기록 (성공·진행 중만 — 실패는 지워 재시도 가능) */
const sentKeys = new Set<string>();

/** 테스트용 — 중복 방지 기록 비우기 */
export function resetShopAlimtalkDedupe(): void {
  sentKeys.clear();
}

/** 응답을 막지 않게 뒤로 띄운다 — waitUntil 이 있으면 waitUntil, 없으면 그냥 진행(실패해도 조용히) */
export function queueShopAlimtalk(
  waitUntil: ((p: Promise<unknown>) => void) | undefined,
  promise: Promise<ShopAlimtalkResult>,
): void {
  const safe = promise.catch((): ShopAlimtalkResult => ({ sent: false, reason: 'error' }));
  try {
    if (typeof waitUntil === 'function') waitUntil(safe);
    else void safe;
  } catch {
    /* 무시 */
  }
}
