import { ensurePlatformSchema, logAdminAction, requireAdmin } from '../../../_lib/admin';
import { conflict, json, notFound, readJson, vEnum, vStr } from '../../../_lib/http';
import { verifyKindLabel } from '../../../_lib/verificationKinds';
import { sendPushToUser } from '../../../_lib/push';
import { noticeStmt } from '../../../_lib/repo';
import type { PagesContext } from '../../../_lib/types';

const DECISIONS = ['승인', '반려'] as const;
// 인증 종류 라벨 — biz · license · safety (2027-01-02 · 4차)

interface VerificationRow {
  id: string;
  user_id: string;
  kind: string;
  status: string;
  admin_note: string;
  created_at: number;
  reviewed_at: number | null;
}

interface UserLite {
  id: string;
  name: string;
}

/**
 * PATCH /api/admin/verifications/:id — 인증 서류 심사 (승인 · 반려)
 *  body: { status: '승인' | '반려', adminNote? }
 *   · 승인 시 users.verified_biz = 1 로 표시하고, 승인/반려 모두 신청자에게 앱 알림 + 푸시를 보낸다.
 */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare(
    'SELECT id, user_id, kind, status, admin_note, created_at, reviewed_at FROM verification_requests WHERE id = ?',
  )
    .bind(params.id)
    .first<VerificationRow>();
  if (!row) throw notFound('인증 신청을 찾을 수 없어요.');
  if (row.status !== '대기') throw conflict('이미 처리된 인증 신청이에요.');

  const body = await readJson(request);
  const status = vEnum(body.status, '심사 결과', DECISIONS);
  const adminNote = body.adminNote === undefined ? '' : vStr(body.adminNote, '심사 메모', { min: 0, max: 300, optional: true });

  const now = Date.now();
  const user = await env.DB.prepare('SELECT id, name FROM users WHERE id = ?').bind(row.user_id).first<UserLite>();
  const kindLabel = verifyKindLabel(row.kind);

  const statements = [
    env.DB.prepare(
      'UPDATE verification_requests SET status = ?, admin_note = ?, reviewed_at = ? WHERE id = ?',
    ).bind(status, adminNote, now, row.id),
  ];
  if (status === '승인') {
    statements.push(env.DB.prepare('UPDATE users SET verified_biz = 1 WHERE id = ?').bind(row.user_id));
  }

  const title = status === '승인' ? '인증이 승인됐어요' : '인증 서류가 반려됐어요';
  const noticeBody =
    status === '승인'
      ? `${kindLabel} 인증이 승인됐어요.${adminNote ? ` · ${adminNote}` : ''}`
      : (adminNote ? `${kindLabel} 서류가 반려됐어요. ${adminNote}` : `${kindLabel} 서류가 반려됐어요. 서류를 다시 확인해 신청해 주세요.`);
  try {
    statements.push(noticeStmt(env.DB, row.user_id, 'system', title, noticeBody, now, '/verify'));
  } catch {
    // 알림 기록이 실패해도 심사 결과는 저장
  }
  await env.DB.batch(statements);

  await sendPushToUser(env, row.user_id, {
    title,
    body: noticeBody,
    data: { type: 'verification', requestId: row.id, status },
  });

  await logAdminAction(env.DB, admin, {
    action: status === '승인' ? 'verification.approve' : 'verification.reject',
    targetType: 'verification',
    targetId: row.id,
    detail: `${user?.name ?? '(탈퇴 회원)'} · ${kindLabel}${adminNote ? ` · ${adminNote}` : ''}`,
  });

  return json({ ok: true, id: row.id, status, adminNote, verifiedBiz: status === '승인' });
};
