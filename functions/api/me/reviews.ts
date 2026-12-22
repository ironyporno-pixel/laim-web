import { requireUser } from '../../_lib/auth';
import { clockLabel, parseJsonArray } from '../../_lib/domain';
import { json } from '../../_lib/http';
import type { PagesContext, ReviewRow, RoomRow, UserRow } from '../../_lib/types';

/** GET /api/me/reviews — 내가 받은 후기 목록 (최신 순) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { results } = await env.DB.prepare(
    `SELECT rv.*, ru.name AS reviewer_name, ru.initial AS reviewer_initial, j.title AS job_title
     FROM reviews rv
     JOIN users ru ON ru.id = rv.reviewer_id
     LEFT JOIN rooms r ON r.id = rv.room_id
     LEFT JOIN jobs j ON j.id = r.job_id
     WHERE rv.reviewee_id = ?
     ORDER BY rv.created_at DESC LIMIT 100`,
  )
    .bind(user.id)
    .all<
      ReviewRow & { reviewer_name: string; reviewer_initial: string; job_title: string | null }
    >();

  const reviews = (results ?? []).map((r) => ({
    id: r.id,
    roomId: r.room_id,
    peerName: r.reviewer_name,
    peerInitial: r.reviewer_initial,
    jobTitle: r.job_title ?? '공고',
    tags: parseJsonArray(r.tags),
    note: r.note ?? undefined,
    delta: r.delta,
    createdAt: r.created_at,
    time: clockLabel(r.created_at),
  }));

  return json({ ok: true, reviews });
};
