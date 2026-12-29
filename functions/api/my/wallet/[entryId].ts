/**
 * /api/my/wallet/:entryId — 내 지갑에서 입금 완료/대기 토글 (현장 노트 3단계 · 2026-12-29)
 *
 *  PATCH JSON { paid: true | false }
 *        → { ok, id, paid }
 *        · 관리자(자기 현장) 또는 그 내역의 명의자(user_id = 나)만 바꿀 수 있다
 *        · 현장 사람이 아니면 404
 */
import { requireUser } from '../../../_lib/auth';
import { forbidden, json, notFound, readJson } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import { ensureSitesSchema } from '../../../_lib/sites';
import { toggleWalletPaid } from '../../../_lib/site-money';

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);

  const body = await readJson(request);
  const entryId = String(params.entryId ?? '');
  let result: { entry: { id: string }; paid: boolean } | null = null;
  try {
    result = await toggleWalletPaid(db, user.id, entryId, body.paid);
  } catch (err) {
    if ((err as { code?: string }).code === 'forbidden') {
      throw forbidden('이 내역의 입금 상태는 관리자나 본인만 바꿀 수 있어요.');
    }
    throw err;
  }
  if (!result) throw notFound('내역을 찾을 수 없어요.');
  return json({ ok: true, id: result.entry.id, paid: result.paid });
};
