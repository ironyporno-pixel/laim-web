import { optionalUser, requireUser } from '../../_lib/auth';
import {
  DONG_NAMES,
  PAY_TYPES,
  PROCESSES,
  PROCESS_IMAGE,
  ROLES,
  dateStringFromToday,
  findDong,
} from '../../_lib/domain';
import { badRequest, json, readJson, vBool, vEnum, vInt, vStr } from '../../_lib/http';
import { notifyAlertRulesForJob } from '../../_lib/alertMatch';
import { getJobDto, loadJobs, noticeStmt } from '../../_lib/repo';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { D1PreparedStatement, PagesContext } from '../../_lib/types';

/** GET /api/jobs — 모집 중인 공고 목록 (로그인하면 내 공고는 마감·완료까지 포함) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const url = new URL(request.url);
  const user = await optionalUser(request, env.DB);

  const process = url.searchParams.get('process') ?? undefined;
  const role = url.searchParams.get('role') ?? undefined;
  const q = (url.searchParams.get('q') ?? '').trim() || undefined;
  const urgent = url.searchParams.get('urgent') === '1' || url.searchParams.get('urgent') === 'true';
  const status = url.searchParams.get('status') ?? undefined;
  const mine = url.searchParams.get('mine') === '1';
  const limit = Number(url.searchParams.get('limit') ?? '100');
  const offset = Number(url.searchParams.get('offset') ?? '0');

  if (mine && !user) {
    return json({ ok: false, code: 'unauthorized', error: '로그인이 필요해요.' }, 401);
  }

  const jobs = await loadJobs(env.DB, user?.id ?? null, {
    process: process && (PROCESSES as readonly string[]).includes(process) ? process : undefined,
    role: role && (ROLES as readonly string[]).includes(role) ? role : undefined,
    urgent,
    q: q ? q.slice(0, 50) : undefined,
    status: status && ['모집중', '마감', '완료'].includes(status) ? status : undefined,
    ownerId: mine ? user?.id : undefined,
    limit: Number.isFinite(limit) ? limit : 100,
    offset: Number.isFinite(offset) ? offset : 0,
  });

  return json({ ok: true, jobs, count: jobs.length });
};

/** POST /api/jobs — 구인 공고 등록 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const { user } = await requireUser(request, env.DB);
  const body = await readJson(request);

  const process = vEnum(body.process, '공정', PROCESSES);
  // 모집 역할은 여러 개일 수 있다 — 쉼표로 이어 보내면 하나씩 검사해 정규화한다
  const rawRole = typeof body.role === 'string' ? body.role : '';
  const roleList = Array.from(new Set(rawRole.split(',').map((r) => r.trim()).filter(Boolean)));
  if (roleList.length === 0 || roleList.some((r) => !(ROLES as readonly string[]).includes(r))) {
    throw badRequest(`모집 역할은 ${ROLES.join(' · ')} 중에서 골라 주세요.`);
  }
  const role = roleList.join(',');
  const title = vStr(body.title, '제목', { min: 2, max: 50 });
  const payType = vEnum(body.payType, '지급 방식', PAY_TYPES);
  const payAmount = payType === '협의' ? 0 : vInt(body.payAmount ?? 0, '금액', { min: 10000, max: 100_000_000 });
  const dongName = vEnum(body.dongName, '동네', DONG_NAMES);
  const startInDays = body.startInDays === undefined ? 0 : vInt(body.startInDays, '시작일', { min: 0, max: 365 });
  const urgent = vBool(body.urgent);
  const site = vStr(body.site, '현장명', { min: 0, max: 60, optional: true });
  const memo = vStr(body.memo, '작업 내용', { min: 0, max: 1000, optional: true }) || '작업 내용은 채팅으로 협의해 주세요.';
  const periodDays = body.periodDays === undefined ? 1 : vInt(body.periodDays, '기간', { min: 1, max: 90 });
  const timeRange = vStr(body.timeRange, '작업 시간', { min: 0, max: 30, optional: true }) || '08:00~17:00';

  let photos: string[] = [];
  if (body.photos !== undefined) {
    if (!Array.isArray(body.photos)) throw badRequest('사진은 배열로 보내 주세요.');
    if (body.photos.length > 10) throw badRequest('현장 사진은 최대 10장까지 올릴 수 있어요.');
    let total = 0;
    for (const p of body.photos) {
      if (typeof p !== 'string' || (!p.startsWith('data:image/') && !p.startsWith('https://'))) {
        throw badRequest('사진 형식이 올바르지 않아요.');
      }
      if (p.length > 1_400_000) throw badRequest('사진 한 장이 너무 커요. 조금 작게 줄여 주세요.');
      total += p.length;
      if (total > 4_000_000) throw badRequest('사진 전체 용량이 너무 커요. 장수를 줄여 주세요.');
      photos.push(p);
    }
  }

  const dong = findDong(dongName);
  if (!dong) throw badRequest('동네를 찾을 수 없어요.');
  const jitterLat = (Math.random() - 0.5) * 0.004;
  const jitterLng = (Math.random() - 0.5) * 0.004;

  const now = Date.now();
  const id = `job_${crypto.randomUUID()}`;
  const imageKey = photos.length ? null : PROCESS_IMAGE[process] ?? null;
  const startDate = dateStringFromToday(startInDays, now);

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO jobs (id, owner_id, urgent, process, role, title, short_title, site, dong, lat, lng,
                         start_date, period_days, time_range, pay_type, pay_amount, memo, image_key, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '모집중', ?)`,
    ).bind(
      id,
      user.id,
      urgent ? 1 : 0,
      process,
      role,
      title,
      title,
      site,
      dongName,
      dong.lat + jitterLat,
      dong.lng + jitterLng,
      startDate,
      periodDays,
      timeRange,
      payType,
      payAmount,
      memo,
      imageKey,
      now,
    ),
    ...photos.map((dataUrl, index) =>
      env.DB.prepare(
        'INSERT INTO job_photos (id, job_id, position, data_url, created_at) VALUES (?, ?, ?, ?, ?)',
      ).bind(`photo_${crypto.randomUUID()}`, id, index, dataUrl, now),
    ),
    noticeStmt(env.DB, user.id, 'job', '구인을 등록했어요', `${dongName} · ${title}`, now, `/job/${id}`),
  ];
  await env.DB.batch(statements);

  // 키워드·공정 알림 기준에 맞는 사람들에게 알림함 + 푸시 (서버 매칭 · 실패해도 등록은 유지)
  await notifyAlertRulesForJob(
    env,
    {
      id,
      owner_id: user.id,
      title,
      memo,
      process,
      dong: dongName,
      lat: dong.lat + jitterLat,
      lng: dong.lng + jitterLng,
      start_date: startDate,
    },
    now,
  );

  const job = await getJobDto(env.DB, id, user.id);
  return json({ ok: true, job }, 201);
};
