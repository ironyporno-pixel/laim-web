import { optionalUser, requireUser } from '../../_lib/auth';
import { DONG_NAMES, PAY_TYPES, PROCESSES, PROCESS_IMAGE, ROLES, dateStringFromToday, findDong } from '../../_lib/domain';
import { badRequest, forbidden, json, notFound, vBool, vEnum, vInt, vStr } from '../../_lib/http';
import { notifyOtherApplicantsJobClosed } from '../../_lib/jobClose';
import { getJobDto, isBlockedBetween, toApplicationDto } from '../../_lib/repo';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { ApplicationRow, D1PreparedStatement, JobRow, PagesContext } from '../../_lib/types';

/** GET /api/jobs/:id — 공고 상세 (로그인하면 내 지원 상태도 함께) */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const jobId = params.id;
  const user = await optionalUser(request, env.DB);
  const job = await getJobDto(env.DB, jobId, user?.id ?? null);
  if (!job) throw notFound('공고를 찾을 수 없어요.');
  // 차단(양방향)된 사람의 공고는 상세도 보이지 않는다 — 내 공고는 예외
  if (user && !job.mine && job.ownerId && (await isBlockedBetween(env.DB, user.id, job.ownerId))) {
    throw notFound('공고를 찾을 수 없어요.');
  }

  let application: ReturnType<typeof toApplicationDto> | null = null;
  if (user) {
    const app = await env.DB.prepare(
      `SELECT a.*, r.id AS room_id FROM applications a LEFT JOIN rooms r ON r.application_id = a.id
       WHERE a.job_id = ? AND a.applicant_id = ?`,
    )
      .bind(jobId, user.id)
      .first<ApplicationRow & { room_id: string | null }>();
    if (app) application = toApplicationDto(app, app.room_id);

    // 남의 마감 공고는 지원자에게만 보여 준다
    if (job.status !== '모집중' && !job.mine && !application) throw notFound('마감된 공고예요.');
  } else if (job.status !== '모집중') {
    throw notFound('마감된 공고예요.');
  }

  return json({ ok: true, job, application });
};

/** 공고 수정(PATCH)에서 바꿀 수 있는 칸 */
const EDIT_KEYS = [
  'process',
  'role',
  'title',
  'payType',
  'payAmount',
  'dongName',
  'startInDays',
  'urgent',
  'site',
  'memo',
  'periodDays',
  'timeRange',
  'photos',
] as const;

/**
 * PATCH /api/jobs/:id — 올린 사람이 공고를 고치거나 상태를 바꾼다
 *  · 수정: process · role · title · payType · payAmount · dongName · startInDays · urgent · site · memo · periodDays · timeRange · photos
 *  · 상태: status '마감'(조기 마감 · 채용 완료) / '모집중'(다시 모집 — 작업 확정 전 마감한 공고만)
 */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const user = await optionalUser(request, env.DB);
  if (!user) return json({ ok: false, code: 'unauthorized', error: '로그인이 필요해요.' }, 401);
  const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ? AND deleted_at IS NULL')
    .bind(params.id)
    .first<JobRow>();
  if (!job) throw notFound('공고를 찾을 수 없어요.');
  if (job.owner_id !== user.id) return json({ ok: false, code: 'forbidden', error: '권한이 없어요.' }, 403);

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const sets: string[] = [];
  const bind: unknown[] = [];
  const statements: D1PreparedStatement[] = [];
  const now = Date.now();

  // ── 상태 변경 ──
  let nextStatus: '모집중' | '마감' | null = null;
  if (body.status !== undefined) {
    if (body.status !== '모집중' && body.status !== '마감') {
      return json({ ok: false, code: 'bad_request', error: '상태는 모집중 또는 마감만 바꿀 수 있어요.' }, 400);
    }
    // 작업 완료된 공고는 되돌리지 않는다
    if (job.status === '완료') {
      return json({ ok: false, code: 'conflict', error: '작업이 완료된 공고는 상태를 바꿀 수 없어요.' }, 409);
    }
    if (body.status === '모집중' && job.status !== '모집중') {
      // 채팅에서 작업 확정(confirmed_with)된 공고는 다시 모집하지 않는다
      if (job.confirmed_with) {
        return json({ ok: false, code: 'conflict', error: '작업 확정된 공고는 다시 모집할 수 없어요.' }, 409);
      }
    }
    if (body.status !== job.status) nextStatus = body.status;
  }

  // ── 내용 수정 ──
  const hasEdit = EDIT_KEYS.some((k) => body[k] !== undefined);
  if (hasEdit) {
    if (body.process !== undefined) {
      const process = vEnum(body.process, '공정', PROCESSES);
      sets.push('process = ?');
      bind.push(process);
      // 사용자가 올린 사진이 없는 공고는 공정 기본 이미지를 따라간다
      if (job.image_key) {
        sets.push('image_key = ?');
        bind.push(PROCESS_IMAGE[process] ?? null);
      }
    }
    if (body.role !== undefined) {
      const rawRole = typeof body.role === 'string' ? body.role : '';
      const roleList = Array.from(new Set(rawRole.split(',').map((r) => r.trim()).filter(Boolean)));
      if (roleList.length === 0 || roleList.some((r) => !(ROLES as readonly string[]).includes(r))) {
        throw badRequest(`모집 역할은 ${ROLES.join(' · ')} 중에서 골라 주세요.`);
      }
      sets.push('role = ?');
      bind.push(roleList.join(','));
    }
    if (body.title !== undefined) {
      sets.push('title = ?, short_title = ?');
      const title = vStr(body.title, '제목', { min: 2, max: 50 });
      bind.push(title, title);
    }
    if (body.payType !== undefined) {
      const payType = vEnum(body.payType, '지급 방식', PAY_TYPES);
      sets.push('pay_type = ?');
      bind.push(payType);
      if (payType === '협의') {
        sets.push('pay_amount = ?');
        bind.push(0);
      } else if (body.payAmount !== undefined) {
        sets.push('pay_amount = ?');
        bind.push(vInt(body.payAmount, '금액', { min: 10000, max: 100_000_000 }));
      } else if (job.pay_type === '협의') {
        throw badRequest('금액을 입력해 주세요.');
      }
    } else if (body.payAmount !== undefined) {
      if (job.pay_type === '협의') {
        sets.push('pay_amount = ?');
        bind.push(0);
      } else {
        sets.push('pay_amount = ?');
        bind.push(vInt(body.payAmount, '금액', { min: 10000, max: 100_000_000 }));
      }
    }
    if (body.dongName !== undefined) {
      const dongName = vEnum(body.dongName, '동네', DONG_NAMES);
      const dong = findDong(dongName);
      if (!dong) throw badRequest('동네를 찾을 수 없어요.');
      const jitterLat = (Math.random() - 0.5) * 0.004;
      const jitterLng = (Math.random() - 0.5) * 0.004;
      sets.push('dong = ?, lat = ?, lng = ?');
      bind.push(dongName, dong.lat + jitterLat, dong.lng + jitterLng);
    }
    if (body.startInDays !== undefined) {
      const startInDays = vInt(body.startInDays, '시작일', { min: 0, max: 365 });
      sets.push('start_date = ?');
      bind.push(dateStringFromToday(startInDays, now));
    }
    if (body.urgent !== undefined) {
      sets.push('urgent = ?');
      bind.push(vBool(body.urgent) ? 1 : 0);
    }
    if (body.site !== undefined) {
      sets.push('site = ?');
      bind.push(vStr(body.site, '현장명', { min: 0, max: 60, optional: true }) || '');
    }
    if (body.memo !== undefined) {
      sets.push('memo = ?');
      bind.push(vStr(body.memo, '작업 내용', { min: 0, max: 1000, optional: true }) || '작업 내용은 채팅으로 협의해 주세요.');
    }
    if (body.periodDays !== undefined) {
      sets.push('period_days = ?');
      bind.push(vInt(body.periodDays, '기간', { min: 1, max: 90 }));
    }
    if (body.timeRange !== undefined) {
      sets.push('time_range = ?');
      bind.push(vStr(body.timeRange, '작업 시간', { min: 0, max: 30, optional: true }) || '08:00~17:00');
    }
    if (body.photos !== undefined) {
      if (!Array.isArray(body.photos)) throw badRequest('사진은 배열로 보내 주세요.');
      if (body.photos.length > 10) throw badRequest('현장 사진은 최대 10장까지 올릴 수 있어요.');
      const photos: string[] = [];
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
      statements.push(env.DB.prepare('DELETE FROM job_photos WHERE job_id = ?').bind(job.id));
      photos.forEach((dataUrl, index) =>
        statements.push(
          env.DB.prepare('INSERT INTO job_photos (id, job_id, position, data_url, created_at) VALUES (?, ?, ?, ?, ?)').bind(
            `photo_${crypto.randomUUID()}`,
            job.id,
            index,
            dataUrl,
            now,
          ),
        ),
      );
      if (photos.length > 0) {
        sets.push('image_key = ?');
        bind.push(null);
      } else if (body.process === undefined) {
        sets.push('image_key = ?');
        bind.push(PROCESS_IMAGE[job.process as keyof typeof PROCESS_IMAGE] ?? null);
      }
    }
  }

  if (nextStatus) {
    sets.push('status = ?');
    bind.push(nextStatus);
  }
  if (sets.length === 0) {
    const same = await getJobDto(env.DB, job.id, user.id);
    return json({ ok: true, job: same });
  }

  bind.push(job.id);
  statements.unshift(env.DB.prepare(`UPDATE jobs SET ${sets.join(', ')} WHERE id = ?`).bind(...bind));
  await env.DB.batch(statements);

  // 조기 마감 → 지원했던 다른 지원자에게 '채용이 완료됐어요' 알림 (작업 확정 때와 같은 도우미, 공고당 한 번)
  if (nextStatus === '마감' && job.status === '모집중') {
    try {
      const updated = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(job.id).first<JobRow>();
      if (updated) await notifyOtherApplicantsJobClosed(env, updated, [user.id], now);
    } catch {
      /* 알림 실패는 마감 자체를 막지 않는다 */
    }
  }

  const updated = await getJobDto(env.DB, job.id, user.id);
  return json({ ok: true, job: updated });
};

/** DELETE /api/jobs/:id — 올린 사람이 내 공고를 삭제한다 (소프트 삭제: deleted_at 기록) */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const { user } = await requireUser(request, env.DB);
  const job = await env.DB.prepare('SELECT id, owner_id, deleted_at FROM jobs WHERE id = ?')
    .bind(params.id)
    .first<{ id: string; owner_id: string; deleted_at: number | null }>();
  if (!job || job.deleted_at) throw notFound('공고를 찾을 수 없어요.');
  if (job.owner_id !== user.id) throw forbidden('내가 올린 공고만 삭제할 수 있어요.');
  await env.DB.prepare('UPDATE jobs SET deleted_at = ? WHERE id = ?').bind(Date.now(), job.id).run();
  return json({ ok: true, deleted: job.id });
};
