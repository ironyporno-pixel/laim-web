/**
 * 키워드·공정 알림 기준 매칭 (2026-12-30 — 서버로 옮김)
 *  · 예전에는 앱이 켜져 있을 때만 기기 안에서 맞춰 봤다. 이제 서버가 새 구인글·커뮤니티 글이
 *    올라오는 순간 알림 기준(alert_rules)과 맞춰 보고 알림함 기록(notices) + 푸시를 보낸다.
 *  · 매칭 규칙은 앱의 기존 로컬 규칙과 같다 — 공정(전체면 무시) · 키워드(제목·내용·동네 등) ·
 *    반경(구인글, 글쓴이 동네 기준) · 시작일 N일 안(구인글).
 */

import { findDong, haversineKm, startInDaysFromDate } from './domain';
import { sendPushToUser } from './push';
import { pushSync } from './realtime';
import { noticeStmt } from './repo';
import type { Env } from './types';

export interface AlertRuleRow {
  id: string;
  user_id: string;
  scope: string;
  keyword: string;
  process: string;
  radius_km: number;
  within_days: number;
  enabled: number;
  created_at: number;
  u_dong?: string | null;
}

export interface AlertJobInput {
  id: string;
  owner_id: string;
  title: string;
  memo: string;
  process: string;
  dong: string;
  lat: number;
  lng: number;
  start_date: string;
}

export interface AlertCommunityInput {
  id: string;
  author_id: string;
  cat: string;
  title: string;
  body: string;
  process: string;
  market_category?: string | null;
  author_name?: string | null;
}

/** 구인글 알림 기준 매칭 — center 는 기준 주인의 동네 좌표(없으면 반경 조건은 건너뛴다) */
export function alertRuleMatchesJob(
  rule: Pick<AlertRuleRow, 'keyword' | 'process' | 'radius_km' | 'within_days'>,
  job: AlertJobInput,
  center: { lat: number; lng: number } | null,
  now: number = Date.now(),
): boolean {
  if (rule.process && rule.process !== '전체' && job.process !== rule.process) return false;
  const kw = (rule.keyword ?? '').trim().toLowerCase();
  if (kw) {
    const hay = [job.title, job.memo, job.process, job.dong].join(' ').toLowerCase();
    if (!hay.includes(kw)) return false;
  }
  if (rule.radius_km > 0 && center) {
    const d = haversineKm(center.lat, center.lng, job.lat, job.lng);
    if (d > rule.radius_km) return false;
  }
  if (rule.within_days > 0) {
    const startInDays = startInDaysFromDate(job.start_date, now);
    if (startInDays > rule.within_days) return false;
  }
  return true;
}

/** 커뮤니티 글 알림 기준 매칭 */
export function alertRuleMatchesCommunity(
  rule: Pick<AlertRuleRow, 'keyword' | 'process'>,
  post: AlertCommunityInput,
): boolean {
  if (rule.process && rule.process !== '전체' && (post.process || '') !== rule.process) return false;
  const kw = (rule.keyword ?? '').trim().toLowerCase();
  if (kw) {
    const hay = [post.title, post.body, post.process || '', post.market_category || '', post.author_name || '']
      .join(' ')
      .toLowerCase();
    if (!hay.includes(kw)) return false;
  }
  return true;
}

/**
 * 새 구인글이 올라오면 켜 둔 '구인글' 알림 기준과 맞춰 알림함 + 푸시를 보낸다.
 *  · 글쓴이 본인 기준은 건너뛴다. 같은 사람에게 여러 기준이 맞아도 알림은 한 번.
 *  · 실패해도 공고 등록은 막지 않는다.
 */
export async function notifyAlertRulesForJob(env: Env, job: AlertJobInput, now: number = Date.now()): Promise<number> {
  try {
    const { results } = await env.DB.prepare(
      `SELECT r.*, u.dong AS u_dong FROM alert_rules r JOIN users u ON u.id = r.user_id
        WHERE r.enabled = 1 AND r.scope = 'jobs' AND r.user_id != ? LIMIT 500`,
    )
      .bind(job.owner_id)
      .all<AlertRuleRow>();
    const rules = results ?? [];
    if (rules.length === 0) return 0;
    const title = '알림 기준에 맞는 구인글이 올라왔어요';
    const body = `${job.title} · ${job.dong}`;
    const seen = new Set<string>();
    const targets: string[] = [];
    const stmts = [];
    for (const rule of rules) {
      if (seen.has(rule.user_id)) continue;
      const dong = rule.u_dong ? findDong(rule.u_dong) : null;
      if (!alertRuleMatchesJob(rule, job, dong, now)) continue;
      seen.add(rule.user_id);
      targets.push(rule.user_id);
      stmts.push(noticeStmt(env.DB, rule.user_id, 'job', title, body, now, `/job/${job.id}`));
    }
    if (stmts.length === 0) return 0;
    await env.DB.batch(stmts);
    await Promise.all(
      targets.map((uid) =>
        Promise.all([
          pushSync(env, uid).catch(() => {}),
          sendPushToUser(env, uid, { title, body, data: { type: 'jobAlert', jobId: job.id } }).catch(() => {}),
        ]),
      ),
    );
    return targets.length;
  } catch (err) {
    console.warn('[alerts] job match failed:', err instanceof Error ? err.message : err);
    return 0;
  }
}

/** 새 커뮤니티 글이 올라오면 켜 둔 '커뮤니티' 알림 기준과 맞춰 알림함 + 푸시를 보낸다. */
export async function notifyAlertRulesForCommunity(
  env: Env,
  post: AlertCommunityInput,
  now: number = Date.now(),
): Promise<number> {
  try {
    const { results } = await env.DB.prepare(
      `SELECT r.* FROM alert_rules r WHERE r.enabled = 1 AND r.scope = 'community' AND r.user_id != ? LIMIT 500`,
    )
      .bind(post.author_id)
      .all<AlertRuleRow>();
    const rules = results ?? [];
    if (rules.length === 0) return 0;
    const title = '알림 기준에 맞는 글이 올라왔어요';
    const body = post.title;
    const seen = new Set<string>();
    const targets: string[] = [];
    const stmts = [];
    for (const rule of rules) {
      if (seen.has(rule.user_id)) continue;
      if (!alertRuleMatchesCommunity(rule, post)) continue;
      seen.add(rule.user_id);
      targets.push(rule.user_id);
      stmts.push(noticeStmt(env.DB, rule.user_id, 'community', title, body, now, `/post/${post.id}`));
    }
    if (stmts.length === 0) return 0;
    await env.DB.batch(stmts);
    await Promise.all(
      targets.map((uid) =>
        Promise.all([
          pushSync(env, uid).catch(() => {}),
          sendPushToUser(env, uid, { title, body, data: { type: 'communityAlert', postId: post.id } }).catch(() => {}),
        ]),
      ),
    );
    return targets.length;
  } catch (err) {
    console.warn('[alerts] community match failed:', err instanceof Error ? err.message : err);
    return 0;
  }
}
