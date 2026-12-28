/**
 * GET /api/admin/usage — 도구별 사용 횟수 통계 (관리자 전용)
 *
 * 응답:
 *   summary: { total, today, last7, last30 }   — 전체 · 오늘(KST) · 최근 7일 · 최근 30일
 *   byTool : [{ toolId, label, count, today, last7 }]   — 전체 기간 도구별 (많은 순)
 *   daily  : [{ date: 'YYYY-MM-DD', count }]            — 최근 30일 일별 (KST · 빈 날은 0)
 *   recent : [{ toolId, label, userId, userName, source, createdAt }] — 최근 20건
 */
import { ensurePlatformSchema, requireAdmin } from '../../../_lib/admin';
import { json } from '../../../_lib/http';
import {
  DAY_MS,
  ensureToolUsageSchema,
  kstDayKey,
  kstDayStart,
  toolLabel,
} from '../../../_lib/toolUsage';
import type { PagesContext } from '../../../_lib/types';

interface ToolCountRow {
  tool_id: string;
  c: number;
  today: number;
  last7: number;
}

interface DailyRow {
  day: string;
  c: number;
}

interface RecentRow {
  tool_id: string;
  source: string;
  created_at: number;
  user_id: string | null;
  user_name: string | null;
}

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  await ensureToolUsageSchema(env.DB);
  const db = env.DB;
  const now = Date.now();
  const todayStart = kstDayStart(now);
  const last7Start = todayStart - 6 * DAY_MS;
  const last30Start = todayStart - 29 * DAY_MS;

  try {
    const [totalRow, byToolRes, dailyRes, recentRes] = await Promise.all([
      db.prepare('SELECT COUNT(*) AS c FROM tool_usage').first<{ c: number }>(),
      db
        .prepare(
          `SELECT tool_id, COUNT(*) AS c,
                  SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today,
                  SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS last7
             FROM tool_usage GROUP BY tool_id ORDER BY c DESC, tool_id ASC`,
        )
        .bind(todayStart, last7Start)
        .all<ToolCountRow>(),
      db
        .prepare(
          `SELECT strftime('%Y-%m-%d', (created_at + 32400000) / 1000, 'unixepoch') AS day, COUNT(*) AS c
             FROM tool_usage WHERE created_at >= ? GROUP BY day ORDER BY day ASC`,
        )
        .bind(last30Start)
        .all<DailyRow>(),
      db
        .prepare(
          `SELECT t.tool_id, t.source, t.created_at, t.user_id, u.name AS user_name
             FROM tool_usage t LEFT JOIN users u ON u.id = t.user_id
            ORDER BY t.created_at DESC, t.id DESC LIMIT 20`,
        )
        .all<RecentRow>(),
    ]);

    const total = Number(totalRow?.c ?? 0);
    const dailyMap = new Map<string, number>();
    for (const d of dailyRes.results ?? []) dailyMap.set(String(d.day), Number(d.c ?? 0));
    const daily: { date: string; count: number }[] = [];
    let last30 = 0;
    for (let i = 0; i < 30; i += 1) {
      const date = kstDayKey(last30Start + i * DAY_MS);
      const count = dailyMap.get(date) ?? 0;
      last30 += count;
      daily.push({ date, count });
    }

    const byTool = (byToolRes.results ?? []).map((r) => ({
      toolId: r.tool_id,
      label: toolLabel(r.tool_id),
      count: Number(r.c ?? 0),
      today: Number(r.today ?? 0),
      last7: Number(r.last7 ?? 0),
    }));
    const today = byTool.reduce((sum, t) => sum + t.today, 0);
    const last7 = byTool.reduce((sum, t) => sum + t.last7, 0);

    const recent = (recentRes.results ?? []).map((r) => ({
      toolId: r.tool_id,
      label: toolLabel(r.tool_id),
      userId: r.user_id ?? null,
      userName: r.user_id ? (r.user_name ?? '(탈퇴 회원)') : '익명',
      source: r.source ?? '',
      createdAt: r.created_at,
    }));

    return json({
      ok: true,
      available: true,
      generatedAt: now,
      summary: { total, today, last7, last30 },
      byTool,
      daily,
      recent,
    });
  } catch (err) {
    console.warn('[admin/usage] query failed:', err instanceof Error ? err.message : err);
    return json({
      ok: true,
      available: false,
      generatedAt: now,
      summary: { total: 0, today: 0, last7: 0, last30: 0 },
      byTool: [],
      daily: [],
      recent: [],
    });
  }
};
