import { json } from '../_lib/http';
import type { PagesContext } from '../_lib/types';

/** GET /api/health — 앱이 체험 모드/실서버 모드를 가릴 때 부른다 */
export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  let db: 'ok' | 'error' = 'ok';
  try {
    await env.DB.prepare('SELECT 1 AS ok').first();
  } catch (err) {
    console.error('[health] D1 check failed', err);
    db = 'error';
  }
  return json(
    {
      ok: db === 'ok',
      name: 'laim-api',
      version: '1.0.0',
      db,
      time: Date.now(),
    },
    db === 'ok' ? 200 : 503,
  );
};
