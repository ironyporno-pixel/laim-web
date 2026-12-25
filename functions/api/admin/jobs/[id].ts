import { logAdminAction, requireAdmin } from '../../../_lib/admin';
import { badRequest, json, notFound, readJson } from '../../../_lib/http';
import type { PagesContext, JobRow } from '../../../_lib/types';

/** PATCH /api/admin/jobs/:id — 공고 숨김(마감) · 모집중 복구 (관리자 전용) */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  const job = await env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(params.id).first<JobRow>();
  if (!job) throw notFound('공고를 찾을 수 없어요.');

  const body = await readJson(request);
  const status = body.status;
  if (status !== '모집중' && status !== '마감' && status !== '완료') {
    throw badRequest('상태는 모집중 · 마감 · 완료 중 하나여야 해요.');
  }
  await env.DB.prepare('UPDATE jobs SET status = ? WHERE id = ?').bind(status, job.id).run();
  await logAdminAction(env.DB, admin, {
    action: 'job.status',
    targetType: 'job',
    targetId: job.id,
    detail: `${job.title} · ${job.status} → ${status}`,
  });
  return json({ ok: true, id: job.id, status });
};

/** DELETE /api/admin/jobs/:id — 공고 삭제 (지원·채팅방·메시지까지 함께 정리) */
export const onRequestDelete = async ({ env, params, request }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  const job = await env.DB.prepare('SELECT id, title FROM jobs WHERE id = ?').bind(params.id).first<{ id: string; title: string }>();
  if (!job) throw notFound('공고를 찾을 수 없어요.');

  // rooms / applications / job_photos 는 ON DELETE CASCADE
  await env.DB.prepare('DELETE FROM jobs WHERE id = ?').bind(params.id).run();
  await logAdminAction(env.DB, admin, {
    action: 'job.delete',
    targetType: 'job',
    targetId: job.id,
    detail: job.title,
  });
  return json({ ok: true, deleted: params.id });
};
