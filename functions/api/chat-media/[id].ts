import { CHAT_MEDIA_ID_RE } from '../../_lib/chatMedia';
import type { ChatMediaRow } from '../../_lib/chatMedia';
import { json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

/**
 * GET /api/chat-media/:id — 채팅 영상 재생 (R2 CHAT_MEDIA 버킷에서 스트리밍)
 *
 *  · 주소의 id(`cm_<무작위 UUID>`)를 아는 사람에게만 열리는 링크다.
 *    (앱의 <video>/expo-video 는 웹에서 헤더를 못 붙여서 Authorization 대신 추측할 수 없는 id 로 막는다)
 *  · iOS AVPlayer 가 Range 요청(bytes=0-1 등)을 보내므로 206 · Content-Range · Accept-Ranges 를 지원한다.
 *  · 보관 30일(expires_at)이 지난 영상은 R2 객체·행을 지우고 404 media_expired 로 답한다.
 *  · 바인딩(CHAT_MEDIA)이 없으면 503 media_not_configured.
 */

function buildHeaders(row: ChatMediaRow, extra: Record<string, string> = {}): Headers {
  const headers = new Headers({
    'Content-Type': row.mime || 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=86400',
    'Content-Disposition': 'inline',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  });
  return headers;
}

async function loadRow(env: PagesContext['env'], id: string): Promise<ChatMediaRow | null> {
  try {
    return await env.DB.prepare('SELECT * FROM chat_media WHERE id = ?').bind(id).first<ChatMediaRow>();
  } catch {
    // chat_media 테이블이 아직 없으면(업로드가 한 번도 없었으면) 찾을 수 없는 영상이다
    return null;
  }
}

async function purgeExpired(env: PagesContext['env'], row: ChatMediaRow): Promise<void> {
  try {
    if (env.CHAT_MEDIA) await env.CHAT_MEDIA.delete(row.r2_key);
  } catch {
    /* 무시 — cron 이 다시 지운다 */
  }
  try {
    await env.DB.prepare('DELETE FROM chat_media WHERE id = ?').bind(row.id).run();
  } catch {
    /* 무시 */
  }
}

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const id = String(params.id ?? '');
  if (!CHAT_MEDIA_ID_RE.test(id)) {
    return json({ ok: false, code: 'not_found', error: '영상을 찾을 수 없어요.' }, 404);
  }
  if (!env.CHAT_MEDIA) {
    return json({ ok: false, code: 'media_not_configured', error: '영상 보기는 아직 준비 중이에요.' }, 503);
  }
  const row = await loadRow(env, id);
  if (!row) return json({ ok: false, code: 'not_found', error: '영상을 찾을 수 없어요.' }, 404);
  if (row.expires_at <= Date.now()) {
    await purgeExpired(env, row);
    return json({ ok: false, code: 'media_expired', error: '보관 기간이 지나 삭제된 영상이에요.' }, 404);
  }

  const total = row.size || 0;
  const rangeHeader = request.headers.get('range');
  let range: { offset: number; length?: number } | undefined;
  let status = 200;
  let contentRange: string | null = null;
  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!m || (m[1] === '' && m[2] === '')) {
      return new Response(null, { status: 416, headers: buildHeaders(row, { 'Content-Range': `bytes */${total}` }) });
    }
    let start: number;
    let end: number;
    if (m[1] === '') {
      // 접미사 범위: bytes=-500 → 마지막 500바이트
      const suffix = Number(m[2]);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === '' ? total - 1 : Math.min(total - 1, Number(m[2]));
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
      return new Response(null, { status: 416, headers: buildHeaders(row, { 'Content-Range': `bytes */${total}` }) });
    }
    range = { offset: start, length: end - start + 1 };
    status = 206;
    contentRange = `bytes ${start}-${end}/${total}`;
  }

  const obj = await env.CHAT_MEDIA.get(row.r2_key, range ? { range } : undefined);
  if (!obj) {
    // 메타데이터만 남고 객체가 사라졌으면 행도 정리한다
    try {
      await env.DB.prepare('DELETE FROM chat_media WHERE id = ?').bind(row.id).run();
    } catch {
      /* 무시 */
    }
    return json({ ok: false, code: 'not_found', error: '영상을 찾을 수 없어요.' }, 404);
  }

  const headers = buildHeaders(row, {
    'Content-Length': String(range ? range.length : obj.size ?? total),
  });
  if (contentRange) headers.set('Content-Range', contentRange);
  if (obj.etag) headers.set('ETag', obj.etag);
  return new Response(obj.body, { status, headers });
};

/** HEAD — 길이·형식만 확인 (expo-video · AVPlayer 가 먼저 물어볼 때) */
export const onRequestHead = async ({ env, params }: PagesContext): Promise<Response> => {
  const id = String(params.id ?? '');
  if (!CHAT_MEDIA_ID_RE.test(id)) return new Response(null, { status: 404 });
  if (!env.CHAT_MEDIA) return new Response(null, { status: 503 });
  const row = await loadRow(env, id);
  if (!row || row.expires_at <= Date.now()) return new Response(null, { status: 404 });
  const head = await env.CHAT_MEDIA.head(row.r2_key);
  if (!head) return new Response(null, { status: 404 });
  const headers = buildHeaders(row, { 'Content-Length': String(head.size ?? row.size ?? 0) });
  if (head.etag) headers.set('ETag', head.etag);
  return new Response(null, { status: 200, headers });
};
