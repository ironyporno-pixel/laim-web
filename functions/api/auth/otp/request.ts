import { sha256Hex } from '../../../_lib/auth';
import { ApiError, json, normPhone, readJson, vStr } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_COOL_MS = 20 * 1000;

/** 알리고 SMS 자격증명이 설정돼 있는지 */
function smsConfigured(env: PagesContext['env']): boolean {
  const cfg = env as unknown as Record<string, string | undefined>;
  return !!(cfg.ALIGO_API_KEY && cfg.ALIGO_USER_ID && cfg.ALIGO_SENDER);
}

/**
 * 문자 발송. 알리고 자격증명이 없으면 아무것도 보내지 않고 false 를 돌려준다.
 * env.ALIGO_API_KEY · ALIGO_USER_ID · ALIGO_SENDER 가 세팅되면 실제 발송한다.
 */
async function sendSms(env: PagesContext['env'], phone: string, code: string): Promise<boolean> {
  const cfg = env as unknown as Record<string, string | undefined>;
  if (!cfg.ALIGO_API_KEY || !cfg.ALIGO_USER_ID || !cfg.ALIGO_SENDER) return false;
  const params = new URLSearchParams({
    key: cfg.ALIGO_API_KEY,
    user_id: cfg.ALIGO_USER_ID,
    sender: cfg.ALIGO_SENDER,
    receiver: phone,
    msg: `[라임] 인증번호 ${code} (5분 안에 입력해 주세요)`,
    msg_type: 'SMS',
  });
  const res = await fetch('https://apis.aligo.in/send/', { method: 'POST', body: params });
  const data = (await res.json().catch(() => ({}))) as { result_code?: string };
  return res.ok && data.result_code === '1';
}

/** POST /api/auth/otp/request — 휴대폰 번호로 6자리 인증번호를 보낸다 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const body = await readJson(request);
  const phone = normPhone(vStr(body.phone, '휴대폰 번호', { min: 10, max: 16 }));
  if (!/^01[016789]\d{7,8}$/.test(phone)) {
    throw new ApiError(400, 'bad_request', '휴대폰 번호를 정확히 입력해 주세요. (예: 010-1234-5678)');
  }

  const now = Date.now();
  const prev = await env.DB.prepare('SELECT sent_at FROM phone_otps WHERE phone = ?').bind(phone).first<{ sent_at: number }>();
  if (prev && now - prev.sent_at < RESEND_COOL_MS) {
    const wait = Math.ceil((RESEND_COOL_MS - (now - prev.sent_at)) / 1000);
    throw new ApiError(429, 'too_fast', `잠시 후에 다시 요청해 주세요. (${wait}초)`);
  }

  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const code = String(100000 + (buf[0] % 900000));
  const codeHash = await sha256Hex(`${phone}:${code}`);

  await env.DB.prepare(
    `INSERT INTO phone_otps (phone, code_hash, expires_at, attempts, sent_at) VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(phone) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, sent_at = excluded.sent_at`,
  )
    .bind(phone, codeHash, now + OTP_TTL_MS, now)
    .run();

  // devCode 안전 스위치:
  //  · 알리고 자격증명이 없을 때만(!smsConfigured) 화면에서 확인할 수 있게 인증번호를 함께 돌려준다.
  //  · 자격증명이 설정되면 실제 발송 결과와 무관하게 devCode 를 절대 내려주지 않는다.
  //    (발송에 실패하면 방금 저장한 인증번호를 지우고 오류를 돌려준다)
  const configured = smsConfigured(env);
  if (!configured) {
    return json({ ok: true, smsSent: false, devCode: code });
  }

  const smsSent = await sendSms(env, phone, code).catch(() => false);
  if (!smsSent) {
    await env.DB.prepare('DELETE FROM phone_otps WHERE phone = ?').bind(phone).run().catch(() => undefined);
    throw new ApiError(502, 'sms_failed', '인증번호 문자를 보내지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  return json({ ok: true, smsSent: true });
};
