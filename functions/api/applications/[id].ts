import { requireUser } from '../../_lib/auth';
import { ApiError, badRequest, forbidden, json, notFound, readJson } from '../../_lib/http';
import { getApplicationDtoForApplicant } from '../../_lib/repo';
import type { ApplicationRow, JobRow, PagesContext } from '../../_lib/types';

/**
 * PATCH /api/applications/:id — 발주자가 지원자를 '다음에'로 넘기거나(되돌리기 포함),
 * 지원자가 지원을 거둔다(status: '다음에'). 지원완료로 되돌리기도 허용.
 */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const body = await readJson(request);
  const status = body.status;
  if (status !== '다음에' && status !== '지원완료') {
    throw badRequest("바꿀 수 있는 상태는 '다음에' 또는 되돌리기 '지원완료' 뿐이에요.");
  }

  const app = await env.DB.prepare('SELECT * FROM applications WHERE id = ?').bind(params.id).first<ApplicationRow>();
  if (!app) throw notFound('지원 내역을 찾을 수 없어요.');
  const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(app.job_id).first<JobRow>();
  if (!job) throw notFound('공고를 찾을 수 없어요.');

  const isOwner = job.owner_id === user.id;
  const isApplicant = app.applicant_id === user.id;
  if (!isOwner && !isApplicant) throw forbidden('이 지원 내역을 바꿀 권한이 없어요.');
  if (app.status === '작업확정' || app.status === '작업완료') {
    throw new ApiError(409, 'conflict', '작업이 확정된 지원은 바꿀 수 없어요.');
  }

  await env.DB.prepare('UPDATE applications SET status = ? WHERE id = ?').bind(status, app.id).run();
  const updated = await getApplicationDtoForApplicant(env.DB, app.id);
  return json({ ok: true, application: updated });
};
