import { ensurePlatformSchema, logAdminAction, requireAdmin } from '../../_lib/admin';
import { badRequest, json, readJson, vBool, vStr } from '../../_lib/http';
import { sendBroadcastPush } from '../../_lib/push';
import { noticeStmt } from '../../_lib/repo';
import type { PagesContext } from '../../_lib/types';

/**
 * POST /api/admin/broadcast — 공지 · 전체 푸시 발송 (관리자 전용)
 *  body: { title, body, sendNotice, sendPush }
 *   · sendNotice: 정지 중이 아닌 모든 회원의 앱 알림함에 공지를 넣는다 (notices.kind = 'system')
 *   · sendPush  : push_tokens 에 등록된 기기로 Expo 푸시를 보낸다 (100건 단위, 정지 회원 제외)
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);

  const title = vStr(body.title, '제목', { min: 1, max: 80 });
  const message = vStr(body.body, '내용', { min: 0, max: 500, optional: true });
  const sendNotice = vBool(body.sendNotice);
  const sendPush = vBool(body.sendPush);
  if (!sendNotice && !sendPush) {
    throw badRequest('앱 내 알림 또는 휴대폰 푸시 중 하나 이상 골라 주세요.');
  }
  if (sendPush && !message.trim()) {
    throw badRequest('휴대폰 푸시에는 내용을 입력해 주세요.');
  }

  const now = Date.now();

  // 1) 앱 내 알림 (notices)
  let noticeCount = 0;
  if (sendNotice) {
    let ids: string[] = [];
    try {
      const { results } = await env.DB.prepare(
        `SELECT id FROM users WHERE banned_at IS NULL OR (banned_until IS NOT NULL AND banned_until <= ?)`,
      )
        .bind(now)
        .all<{ id: string }>();
      ids = (results ?? []).map((r) => r.id);
    } catch {
      const { results } = await env.DB.prepare('SELECT id FROM users').all<{ id: string }>();
      ids = (results ?? []).map((r) => r.id);
    }
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      await env.DB.batch(chunk.map((uid) => noticeStmt(env.DB, uid, 'system', title, message, now)));
    }
    noticeCount = ids.length;
  }

  // 2) 휴대폰 푸시 (Expo)
  let push = { targeted: 0, sent: 0, failed: 0, removed: 0 };
  if (sendPush) {
    push = await sendBroadcastPush(env, {
      title,
      body: message,
      data: { type: 'notice', broadcast: true },
    });
  }

  const detailParts: string[] = [];
  if (sendNotice) detailParts.push(`앱 알림 ${noticeCount}명`);
  if (sendPush) detailParts.push(`푸시 ${push.sent}/${push.targeted}건`);
  await logAdminAction(env.DB, admin, {
    action: 'broadcast.send',
    targetType: 'broadcast',
    targetId: '',
    detail: `${title} — ${detailParts.join(' · ')}`,
  });

  return json({ ok: true, title, noticeCount, push });
};
