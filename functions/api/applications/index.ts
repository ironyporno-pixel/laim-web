import { requireUser } from '../../_lib/auth';
import { json } from '../../_lib/http';
import { loadApplications } from '../../_lib/repo';
import type { PagesContext } from '../../_lib/types';

/** GET /api/applications — 내가 보낸 지원(myApplications) + 내 공고에 들어온 지원자(applicants) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const { myApplications, applicants } = await loadApplications(env.DB, user.id);
  return json({ ok: true, myApplications, applicants });
};
