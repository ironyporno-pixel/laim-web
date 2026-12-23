import { requireAdmin } from '../../../_lib/admin';
import { badRequest, json, notFound, readJson } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

const STATUSES = ['접수', '검토중', '처리완료', '기각'] as const;

/** PATCH /api/admin/reports/:id — 신고 처리 상태 변경 (관리자 전용) */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  const row = await env.DB.prepare('SELECT * FROM reports WHERE id = ?').bind(params.id).first<{ id: string }>();
  if (!row) throw notFound('신고를 찾을 수 없어요.');

  const body = await readJson(request);
  const status = body.status;
  if (typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) {
    throw badRequest('상태는 접수 · 검토중 · 처리완료 · 기각 중 하나여야 해요.');
  }
  await env.DB.prepare('UPDATE reports SET status = ? WHERE id = ?').bind(status, row.id).run();
  return json({ ok: true, id: row.id, status });
};
