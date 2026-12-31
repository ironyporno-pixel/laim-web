import { createSession, getUserById, hashPin, randomHex } from '../../_lib/auth';
import { ALL_ROLES, DONG_NAMES, PROCESSES, parseJsonArray } from '../../_lib/domain';
import { ApiError, conflict, json, normPhone, readJson, vEnum, vStr } from '../../_lib/http';
import { isAdminUser } from '../../_lib/admin';
import { toProfile } from '../../_lib/repo';
import { purgePendingByPhone } from '../../_lib/withdraw';
import type { PagesContext, UserRow } from '../../_lib/types';

/** POST /api/auth/register — 휴대폰 번호 + 이름 + 숫자 PIN(4~6자리)으로 가입하고 바로 로그인 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const body = await readJson(request);

  const phone = normPhone(vStr(body.phone, '휴대폰 번호', { min: 10, max: 16 }));
  if (!/^01[016789]\d{7,8}$/.test(phone)) {
    throw new ApiError(400, 'bad_request', '휴대폰 번호를 정확히 입력해 주세요. (예: 010-1234-5678)');
  }
  const name = vStr(body.name, '이름', { min: 1, max: 20 });
  const pin = vStr(body.pin, '비밀번호', { min: 4, max: 6, trim: false });
  if (!/^\d{4,6}$/.test(pin)) {
    throw new ApiError(400, 'bad_request', '비밀번호는 숫자 4~6자리로 정해 주세요.');
  }

  const dong = body.dong !== undefined && body.dong !== '' ? vEnum(body.dong, '동네', DONG_NAMES) : '잠실동';
  const role = body.role !== undefined && body.role !== '' ? vEnum(body.role, '역할', ALL_ROLES) : '기공';
  let processes: string[] = ['목공'];
  if (body.processes !== undefined) {
    if (!Array.isArray(body.processes) || body.processes.length < 1 || body.processes.length > 5) {
      throw new ApiError(400, 'bad_request', '주력 공정은 1~3개를 골라 주세요.');
    }
    processes = Array.from(
      new Set(
        body.processes.map((p) => {
          if (typeof p !== 'string' || !PROCESSES.includes(p as (typeof PROCESSES)[number])) {
            throw new ApiError(400, 'bad_request', '알 수 없는 공정이에요.');
          }
          return p;
        }),
      ),
    );
  }
  const careerYears =
    body.careerYears === undefined ? 0 : Math.max(0, Math.min(60, Math.floor(Number(body.careerYears) || 0)));

  const existing = await env.DB.prepare('SELECT id FROM users WHERE phone = ?').bind(phone).first();
  if (existing) {
    throw conflict('이미 가입된 휴대폰 번호예요. 로그인해 주세요.', 'phone_taken');
  }

  const now = Date.now();
  const id = `u_${crypto.randomUUID()}`;
  const salt = randomHex(16);
  const hash = await hashPin(pin, salt);

  // 같은 번호로 남아 있는 유예 중 탈퇴 건이 있으면 — 새 계정을 만들었으니 바로 파기한다(번호 재사용)
  await purgePendingByPhone(env.DB, phone, '같은 번호로 새 계정 가입', now);

  await env.DB.prepare(
    `INSERT INTO users (id, phone, pin_hash, pin_salt, name, initial, dong, processes, role, career_years, temp, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 36.5, ?, ?)`,
  )
    .bind(id, phone, hash, salt, name, name.charAt(0), dong, JSON.stringify(processes), role, careerYears, now, now)
    .run();

  const token = await createSession(env.DB, id, now);
  const user = (await getUserById(env.DB, id)) as UserRow;
  return json({ ok: true, token, profile: toProfile(user, isAdminUser(user, env)) }, 201);
};
