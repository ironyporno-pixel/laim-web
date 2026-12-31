/**
 * POST /api/visit — 자체 방문 분석 수집 (로그인 불필요 · 익명)
 *
 *  body(JSON):
 *   ① 페이지뷰  { t: 'pv', sid, vid, path, title?, ref?, utm?: { source?, medium?, campaign? }, platform? }
 *        → { ok: true, recorded: true, id }  (id = 체류 시간을 채울 행 번호)
 *        · 그 세션(sid)의 첫 페이지뷰면 is_entry=1 로 두고 referrer 호스트 · UTM 을 저장한다.
 *        · 같은 IP 해시로 1분에 120 페이지뷰까지 (초과 시 429 visit_rate_limited).
 *   ② 체류       { t: 'dwell', id, sid, d }   d = 그 화면에 머문 밀리초(누적, 30분 상한)
 *        → { ok: true }  · 같은 sid 의 그 행에만 반영하고 지금 값보다 클 때만 바꾼다.
 *
 *  · 원본 IP 는 저장하지 않는다 (남용 방지용 해시 ip_hash 만).
 *  · Authorization 토큰 · 회원 정보는 읽지 않는다 (개인과 연결하지 않는다).
 *  · 봇 · 크롤러 · 헤드리스 UA 는 기록하지 않고 { ok: true, recorded: false } 로 답한다.
 */
import { sha256Hex } from '../_lib/auth';
import { ApiError, badRequest, json } from '../_lib/http';
import { clientIp } from '../_lib/quote-admin';
import {
  classifyRefHost,
  cleanVisitHost,
  cleanVisitId,
  cleanVisitText,
  ensureVisitSchema,
  isBotUserAgent,
  normalizeVisitPath,
  visitPlatformOf,
  VISIT_DWELL_CAP_MS,
  VISIT_KEEP_MS,
  VISIT_RATE_LIMIT,
  VISIT_RATE_WINDOW_MS,
} from '../_lib/visits';
import type { D1Meta, PagesContext } from '../_lib/types';

const MAX_VISIT_BODY_CHARS = 4096;

async function readVisitBody(request: Request): Promise<Record<string, unknown>> {
  // sendBeacon 은 text/plain 으로도 오고, fetch 는 application/json 으로 보낸다 — 둘 다 받는다
  const text = await request.text();
  if (text.length > MAX_VISIT_BODY_CHARS) throw badRequest('요청이 너무 커요.');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw badRequest('요청 본문(JSON)을 읽을 수 없어요.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('요청 본문이 올바르지 않아요.');
  return value as Record<string, unknown>;
}

function utmOf(body: Record<string, unknown>): { source: string; medium: string; campaign: string } {
  const raw = (body.utm && typeof body.utm === 'object' && !Array.isArray(body.utm) ? body.utm : {}) as Record<string, unknown>;
  return {
    source: cleanVisitText(raw.source ?? body.utm_source, 80),
    medium: cleanVisitText(raw.medium ?? body.utm_medium, 80),
    campaign: cleanVisitText(raw.campaign ?? body.utm_campaign, 80),
  };
}

export const onRequestPost = async ({ request, env, waitUntil }: PagesContext): Promise<Response> => {
  const body = await readVisitBody(request);
  const db = env.DB;
  await ensureVisitSchema(db);
  const now = Date.now();

  /* ② 체류 시간 채우기 */
  if (body.t === 'dwell') {
    const id = Number(body.id);
    const sid = cleanVisitId(body.sid);
    const d = Math.round(Number(body.d));
    if (!Number.isInteger(id) || id <= 0 || !sid) throw badRequest('체류 기록 대상이 올바르지 않아요.');
    if (!Number.isFinite(d) || d <= 0) return json({ ok: true, updated: false });
    const ms = Math.min(d, VISIT_DWELL_CAP_MS);
    await db
      .prepare(
        `UPDATE visit_visits SET duration_ms = CASE WHEN duration_ms < ? THEN ? ELSE duration_ms END
          WHERE id = ? AND session_id = ?`,
      )
      .bind(ms, ms, id, sid)
      .run();
    return json({ ok: true, updated: true });
  }

  /* ① 페이지뷰 */
  const sid = cleanVisitId(body.sid);
  const vid = cleanVisitId(body.vid);
  if (!sid) throw badRequest('세션 ID(sid)가 올바르지 않아요.');
  if (!vid) throw badRequest('방문자 ID(vid)가 올바르지 않아요.');
  const path = normalizeVisitPath(body.path);
  if (!path) throw badRequest('경로(path)가 필요해요.');
  const title = cleanVisitText(body.title, 80);
  const platform = visitPlatformOf(body.platform, path);
  const refHost = cleanVisitHost(body.ref);
  const utm = utmOf(body);

  if (isBotUserAgent(request.headers.get('user-agent'))) {
    return json({ ok: true, recorded: false });
  }

  const ipHash = (await sha256Hex('visit:' + clientIp(request))).slice(0, 40);
  const recent = await db
    .prepare('SELECT COUNT(*) AS c FROM visit_visits WHERE ip_hash = ? AND created_at > ?')
    .bind(ipHash, now - VISIT_RATE_WINDOW_MS)
    .first<{ c: number }>();
  if (Number(recent?.c ?? 0) >= VISIT_RATE_LIMIT) {
    throw new ApiError(429, 'visit_rate_limited', '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
  }

  // 그 세션의 첫 페이지뷰인가 — 첫 페이지뷰에만 유입 경로 · UTM 을 남긴다
  const prior = await db.prepare('SELECT 1 AS x FROM visit_visits WHERE session_id = ? LIMIT 1').bind(sid).first<{ x: number }>();
  const isEntry = prior ? 0 : 1;
  const refKind = isEntry ? classifyRefHost(refHost) : 'internal';

  const res = await db
    .prepare(
      `INSERT INTO visit_visits
        (session_id, visitor_id, path, title, platform, is_entry, ref_kind, ref_host, utm_source, utm_medium, utm_campaign, duration_ms, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .bind(
      sid,
      vid,
      path,
      title,
      platform,
      isEntry,
      refKind,
      isEntry ? refHost : '',
      isEntry ? utm.source : '',
      isEntry ? utm.medium : '',
      isEntry ? utm.campaign : '',
      ipHash,
      now,
    )
    .run();
  const meta = res.meta as D1Meta | undefined;
  const id = Number(meta?.last_row_id ?? 0);

  // 아주 가끔 오래된 기록(180일 초과)을 정리한다 — 응답을 기다리지 않는다
  if (Math.random() < 0.01) {
    const prune = db.prepare('DELETE FROM visit_visits WHERE created_at < ?').bind(now - VISIT_KEEP_MS).run();
    if (typeof waitUntil === 'function') waitUntil(prune.catch(() => undefined));
    else await prune.catch(() => undefined);
  }

  return json({ ok: true, recorded: true, id });
};
