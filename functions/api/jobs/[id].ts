import { optionalUser } from '../../_lib/auth';
import { json, notFound } from '../../_lib/http';
import { getJobDto, toApplicationDto } from '../../_lib/repo';
import type { ApplicationRow, JobRow, PagesContext } from '../../_lib/types';

/** GET /api/jobs/:id — 공고 상세 (로그인하면 내 지원 상태도 함께) */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const jobId = params.id;
  const user = await optionalUser(request, env.DB);
  const job = await getJobDto(env.DB, jobId, user?.id ?? null);
  if (!job) throw notFound('공고를 찾을 수 없어요.');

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

/** PATCH /api/jobs/:id — 올린 사람이 공고 상태를 마감/모집중으로 바꾼다 */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const user = await optionalUser(request, env.DB);
  if (!user) return json({ ok: false, code: 'unauthorized', error: '로그인이 필요해요.' }, 401);
  const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(params.id).first<JobRow>();
  if (!job) throw notFound('공고를 찾을 수 없어요.');
  if (job.owner_id !== user.id) return json({ ok: false, code: 'forbidden', error: '권한이 없어요.' }, 403);

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const status = body.status;
  if (status !== '모집중' && status !== '마감') {
    return json({ ok: false, code: 'bad_request', error: '상태는 모집중 또는 마감만 바꿀 수 있어요.' }, 400);
  }
  // 작업 완료된 공고는 되돌리지 않는다
  if (job.status === '완료') {
    return json({ ok: false, code: 'conflict', error: '작업이 완료된 공고는 상태를 바꿀 수 없어요.' }, 409);
  }
  await env.DB.prepare('UPDATE jobs SET status = ? WHERE id = ?').bind(status, job.id).run();
  const updated = await getJobDto(env.DB, job.id, user.id);
  return json({ ok: true, job: updated });
};
