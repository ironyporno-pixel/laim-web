/**
 * 채용(작업 확정 · 완료)된 공고의 '다른 지원자' 알림 도우미
 *
 *  · 공고가 마감(작업 확정)되거나 완료되면, 그 공고에 지원했던 사람들 중
 *    확정된 작업자와 공고주를 뺀 나머지 지원자에게 '채용이 완료됐어요' 알림을 넣는다.
 *  · 알림 목록 아이콘은 앱의 알림 화면(laim-app src/app/notifications.tsx)에 매핑된 kind 중
 *    'hired'(checkmark-circle-outline)를 쓴다 — 새 kind 를 만들지 않는다.
 *  · 중복 금지: jobs.closed_notified_at 을 표시로 두어 한 공고에 대해서는 한 번만 나간다.
 *    (작업 확정에서 보냈으면 작업 완료에서 또 보내지 않는다. 작업 확정이 취소돼 다시 모집중이 된 뒤
 *     다시 확정해도 이미 보낸 공고면 다시 보내지 않는다.)
 *  · 실시간: pushSync() 로 그 사용자의 앱에 sync 이벤트를 보내 열려 있으면 /api/sync 재조회로
 *    알림 배지·목록이 바로 갱신된다.
 *  · 앱 푸시: sendPushToUser() — Expo 푸시 토큰이 없는 사용자는 조용히 건너뛴다.
 */

import { sendPushToUser } from './push';
import { pushSync } from './realtime';
import { noticeStmt } from './repo';
import { ensurePlatformSchema } from './schema';
import type { Env, JobRow } from './types';

export const JOB_CLOSED_NOTICE_TITLE = '채용이 완료됐어요';

/**
 * 채용이 끝난 공고의 다른 지원자들에게 알림을 보낸다.
 * @param excludeUserIds 알림에서 뺄 사람 — 공고주 · 확정된 지원자(채팅방 당사자 둘)
 * @returns 알림을 받은 지원자 user id 목록 (이미 보냈거나 대상이 없으면 빈 배열)
 */
export async function notifyOtherApplicantsJobClosed(
  env: Env,
  job: JobRow,
  excludeUserIds: string[],
  now: number,
): Promise<string[]> {
  // jobs.closed_notified_at 컬럼이 없을 수 있어 먼저 지연 보강한다(ensurePlatformSchema 는 격리 프로세스당 1회).
  await ensurePlatformSchema(env.DB);

  const { results } = await env.DB
    .prepare('SELECT DISTINCT applicant_id FROM applications WHERE job_id = ?')
    .bind(job.id)
    .all<{ applicant_id: string }>();
  const excluded = new Set(excludeUserIds.filter(Boolean));
  const targets = Array.from(new Set((results ?? []).map((r) => r.applicant_id))).filter(
    (id) => !!id && !excluded.has(id),
  );
  // 다른 지원자가 없으면 표시를 남기지 않는다 — 나중에 지원자가 생겨 다시 확정되면 그때 알릴 수 있게.
  if (targets.length === 0) return [];

  // 공고당 한 번만: 아직 알리지 않은 공고일 때만 표시를 선점한다.
  const claim = await env.DB.prepare(
    'UPDATE jobs SET closed_notified_at = ? WHERE id = ? AND closed_notified_at IS NULL',
  )
    .bind(now, job.id)
    .run();
  if (!(claim.meta?.changes ?? 0)) return [];

  const body = `${job.title} · ${job.dong}`;
  await env.DB.batch(
    targets.map((uid) => noticeStmt(env.DB, uid, 'hired', JOB_CLOSED_NOTICE_TITLE, body, now, `/job/${job.id}`)),
  );

  await Promise.all(
    targets.map((uid) =>
      Promise.all([
        pushSync(env, uid),
        sendPushToUser(env, uid, {
          title: JOB_CLOSED_NOTICE_TITLE,
          body,
          data: { type: 'jobClosed', jobId: job.id },
        }),
      ]),
    ),
  );

  return targets;
}
