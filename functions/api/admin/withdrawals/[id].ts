import { ensureAdminSchema, logAdminAction, requireAdmin } from '../../../_lib/admin';
import { ApiError, badRequest, conflict, json, notFound, readJson } from '../../../_lib/http';
import { purgeWithdrawal, restoreWithdrawal, type WithdrawalRow } from '../../../_lib/withdraw';
import type { PagesContext } from '../../../_lib/types';

async function loadWithdrawal(env: PagesContext['env'], id: string): Promise<WithdrawalRow> {
  const wd = await env.DB.prepare('SELECT * FROM member_withdrawals WHERE id = ?').bind(id).first<WithdrawalRow>();
  if (!wd) throw notFound('탈퇴 기록을 찾을 수 없어요.');
  return wd;
}

/**
 * PATCH /api/admin/withdrawals/:id — 유예 중인 탈퇴 회원 복구
 *   body: { action: 'restore' }
 *   · 유예 기간이 지났으면 지금 파기하고 410
 *   · 같은 번호로 새 계정이 이미 있으면 409 phone_taken
 */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  const wd = await loadWithdrawal(env, params.id);

  const body = await readJson(request);
  if (body.action !== 'restore') throw badRequest("바꿀 값이 없어요. (action: 'restore')");
  if (wd.status !== 'pending') throw conflict('이미 처리된 탈퇴 기록이에요.');

  const now = Date.now();
  if (wd.purge_at <= now) {
    await purgeWithdrawal(env.DB, wd, { now });
    await logAdminAction(env.DB, admin, {
      action: 'user.withdraw.purge',
      targetType: 'user',
      targetId: wd.user_id,
      detail: `${wd.name_masked}(${wd.phone_masked}) 유예 만료로 자동 파기`,
    });
    throw new ApiError(410, 'withdraw_expired', '유예 기간이 지나 계정을 파기했어요.');
  }

  const out = await restoreWithdrawal(env.DB, wd, { byAdminId: admin.id, now });
  if (!out.ok) {
    if (out.code === 'phone_taken') throw conflict(out.message, 'phone_taken');
    if (out.code === 'not_pending') throw conflict(out.message, 'not_pending');
    if (out.code === 'expired') throw new ApiError(410, 'withdraw_expired', out.message);
    throw notFound(out.message);
  }

  await logAdminAction(env.DB, admin, {
    action: 'user.withdraw.restore',
    targetType: 'user',
    targetId: wd.user_id,
    detail: `${wd.name_masked}(${wd.phone_masked}) 탈퇴 복구`,
  });

  return json({ ok: true, restored: true, userId: wd.user_id, withdrawalId: wd.id });
};

/**
 * DELETE /api/admin/withdrawals/:id — 유예를 건너뛰고 즉시 파기
 *   · users 행 삭제 → 공고 · 지원 · 채팅 · 후기 · 글 · 사진까지 CASCADE 삭제
 *   · 탈퇴 기록은 status='purged' 로 남고 복구용 원본 이름 · 전화는 지운다
 */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  const wd = await loadWithdrawal(env, params.id);
  if (wd.status !== 'pending') throw conflict('이미 처리된 탈퇴 기록이에요. (복구 또는 파기 완료)');

  const now = Date.now();
  await purgeWithdrawal(env.DB, wd, { now, note: wd.note || '관리자 즉시 파기' });

  await logAdminAction(env.DB, admin, {
    action: 'user.withdraw.purge',
    targetType: 'user',
    targetId: wd.user_id,
    detail: `${wd.name_masked}(${wd.phone_masked}) 유예 건너뛰고 즉시 파기`,
  });

  return json({ ok: true, purged: wd.id, userId: wd.user_id });
};
