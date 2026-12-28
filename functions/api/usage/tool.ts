/**
 * POST /api/usage/tool — 도구 사용 한 줄 기록 (인증 선택)
 *
 *  body: { toolId: 'scan' | 'pay' | …, source?: 'app' | 'web' }
 *  · Authorization 토큰이 있으면 user_id 를 남기고, 없으면 익명으로 기록한다.
 *  · 남용 방지 — 같은 IP 해시로 1분에 60회까지 (초과 시 429 tool_usage_rate_limited).
 *  · 기록만 하고 바로 { ok: true } 로 답한다. 실패해도 앱 동작을 막지 않는다.
 */
import { optionalUser, sha256Hex } from '../../_lib/auth';
import { ApiError, badRequest, json, readJson } from '../../_lib/http';
import { clientIp } from '../../_lib/quote-admin';
import {
  ensureToolUsageSchema,
  normalizeToolId,
  TOOL_USAGE_KEEP_MS,
  TOOL_USAGE_RATE_LIMIT,
  TOOL_USAGE_RATE_WINDOW_MS,
} from '../../_lib/toolUsage';
import type { PagesContext } from '../../_lib/types';

export const onRequestPost = async ({ request, env, waitUntil }: PagesContext): Promise<Response> => {
  const body = await readJson(request);
  const toolId = normalizeToolId(body.toolId ?? body.tool_id);
  if (!toolId) throw badRequest('알 수 없는 도구예요. (toolId)');
  const rawSource = typeof body.source === 'string' ? body.source.trim().toLowerCase() : '';
  const source = rawSource.replace(/[^a-z0-9_.-]/g, '').slice(0, 30);

  const db = env.DB;
  await ensureToolUsageSchema(db);
  const now = Date.now();
  const ipHash = (await sha256Hex('tool-usage:' + clientIp(request))).slice(0, 40);

  // IP 해시 기준 분당 상한
  const recent = await db
    .prepare('SELECT COUNT(*) AS c FROM tool_usage WHERE ip_hash = ? AND created_at > ?')
    .bind(ipHash, now - TOOL_USAGE_RATE_WINDOW_MS)
    .first<{ c: number }>();
  if (Number(recent?.c ?? 0) >= TOOL_USAGE_RATE_LIMIT) {
    throw new ApiError(429, 'tool_usage_rate_limited', '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
  }

  const user = await optionalUser(request, db).catch(() => null);
  await db
    .prepare('INSERT INTO tool_usage (user_id, tool_id, source, ip_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(user?.id ?? null, toolId, source, ipHash, now)
    .run();

  // 아주 가끔 오래된 기록(180일 초과)을 정리한다 — 응답을 기다리지 않는다
  if (Math.random() < 0.02) {
    const prune = db.prepare('DELETE FROM tool_usage WHERE created_at < ?').bind(now - TOOL_USAGE_KEEP_MS).run();
    if (typeof waitUntil === 'function') waitUntil(prune.catch(() => undefined));
    else await prune.catch(() => undefined);
  }

  return json({ ok: true, toolId, recorded: true });
};
