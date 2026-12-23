import { sha256Hex } from '../../../_lib/auth';
import { ApiError, json, normPhone, readJson, vStr } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_COOL_MS = 20 * 1000;

/**
 * 문자 발송. 알리고 승인 전이라 지금은 아무것도 보내지 않고 false 를 돌려준다.
 * 승인되면 env.ALIGO_API_KEY · ALIGO_USER_ID · ALIGO_SENDER 세팅만으로 여기서 발송하도록 붙인다.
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

  const smsSent = await sendSms(env, phone, code).catch(() => false);
  // 문자 발송이 아직 연결되지 않은 동안에는 화면에서 확인할 수 있게 인증번호를 함께 돌려준다.
  // 알리고 승인이 끝나 smsSent 가 true 가 되면 이 값은 자동으로 빠진다.
  return json({ ok: true, smsSent, ...(smsSent ? {} : { devCode: code }) });
};
