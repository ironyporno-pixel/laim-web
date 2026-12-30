/**
 * GET /s/:token/model.usdz — 공유된 3D 스캔 USDZ 파일 (2026-12-30 · 빌드 25)
 *
 *  · 로그인 없이 토큰만으로 내려준다 (토큰 = 128비트 추측 불가능한 열쇠).
 *  · ready 상태인 공유만. 없거나 아직 업로드 중이면 404 (내용은 알려 주지 않는다).
 *  · D1 에 base64 조각으로 보관된 파일을 한 조각씩 읽어 스트림으로 내보낸다 (Workers 메모리 보호).
 *  · iOS AR Quick Look · <a rel="ar"> 이 range 요청을 보낼 수 있어 단일 Range(206)를 지원한다.
 *  · 응답 헤더: Content-Type model/vnd.usdz+zip (USDZ 규격 MIME) · no-store · noindex · no-referrer
 */

import type { PagesContext } from '../../_lib/types';
import {
  SCAN_SHARE_MIME,
  ensureScanShareSchema,
  getScanShare,
  isScanShareToken,
  streamScanShareBytes,
} from '../../_lib/scanShare';

function fileHeaders(extra: Record<string, string> = {}): Headers {
  const headers = new Headers();
  headers.set('Content-Type', SCAN_SHARE_MIME);
  headers.set('Content-Disposition', 'inline; filename="laim-3d-scan.usdz"');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return headers;
}

function fileNotFound(): Response {
  return new Response('공유된 3D 스캔 파일을 찾을 수 없어요.', {
    status: 404,
    headers: fileHeaders({ 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'inline' }),
  });
}

interface ByteRange {
  start: number;
  end: number;
}

/** 단일 Range 헤더 해석 — null 이면 Range 없음/무시, 'invalid' 면 416 */
export function parseRangeHeader(raw: string | null, total: number): ByteRange | null | 'invalid' {
  if (!raw || total <= 0) return null;
  const m = /^\s*bytes=(\d*)-(\d*)\s*$/i.exec(raw);
  if (!m) return null; // 다중 Range 등은 무시하고 전체로 답한다
  const [, startRaw, endRaw] = m;
  if (startRaw === '' && endRaw === '') return 'invalid';
  if (startRaw === '') {
    // 접미사 범위: bytes=-N → 마지막 N 바이트
    const n = Number(endRaw);
    if (!Number.isInteger(n) || n <= 0) return 'invalid';
    return { start: Math.max(0, total - n), end: total - 1 };
  }
  const start = Number(startRaw);
  if (!Number.isInteger(start) || start < 0 || start >= total) return 'invalid';
  const end = endRaw === '' ? total - 1 : Math.min(Number(endRaw), total - 1);
  if (!Number.isInteger(end) || end < start) return 'invalid';
  return { start, end };
}

/**
 * 길이를 아는 스트림 응답 — Workers 런타임의 FixedLengthStream 을 쓰면 Content-Length 를 유지한 채
 * 조각을 흘려보낼 수 있다(일반 ReadableStream 은 chunked 가 되어 Content-Length 가 빠진다).
 * FixedLengthStream 이 없는 환경(로컬 구버전 등)에서는 그냥 스트림으로 답한다.
 */
function streamedFileResponse(
  db: PagesContext['env']['DB'],
  token: string,
  start: number,
  end: number,
  status: number,
  headers: Headers,
): Response {
  const length = end - start + 1;
  const FixedLength = (globalThis as unknown as {
    FixedLengthStream?: new (expectedLength: number) => {
      readable: ReadableStream<Uint8Array>;
      writable: WritableStream<Uint8Array>;
    };
  }).FixedLengthStream;
  if (typeof FixedLength === 'function') {
    try {
      const { readable, writable } = new FixedLength(length);
      const source = streamScanShareBytes(db, token, start, end);
      void (async () => {
        const reader = source.getReader();
        const writer = writable.getWriter();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) await writer.write(value);
          }
          await writer.close();
        } catch (err) {
          try {
            await writer.abort(err);
          } catch {
            /* 이미 닫힘 */
          }
        }
      })();
      return new Response(readable, { status, headers });
    } catch {
      // FixedLengthStream 을 못 쓰면 아래 일반 스트림으로
    }
  }
  return new Response(streamScanShareBytes(db, token, start, end), { status, headers });
}

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const token = String(params.token ?? '').toLowerCase();
  const file = String(params.file ?? '');
  if (file !== 'model.usdz' || !isScanShareToken(token)) return fileNotFound();

  await ensureScanShareSchema(env.DB);
  const row = await getScanShare(env.DB, token);
  if (!row || row.state !== 'ready' || row.total_bytes <= 0) return fileNotFound();

  const total = row.total_bytes;
  const range = parseRangeHeader(request.headers.get('range'), total);
  if (range === 'invalid') {
    return new Response('요청한 구간이 파일 범위를 벗어났어요.', {
      status: 416,
      headers: fileHeaders({
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'inline',
        'Content-Range': `bytes */${total}`,
      }),
    });
  }

  const start = range ? range.start : 0;
  const end = range ? range.end : total - 1;
  const length = end - start + 1;
  const headers = fileHeaders({
    'Content-Length': String(length),
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${total}` } : {}),
  });
  return streamedFileResponse(env.DB, token, start, end, range ? 206 : 200, headers);
};

export const onRequestHead = async ({ env, params }: PagesContext): Promise<Response> => {
  const token = String(params.token ?? '').toLowerCase();
  const file = String(params.file ?? '');
  if (file !== 'model.usdz' || !isScanShareToken(token)) return fileNotFound();
  await ensureScanShareSchema(env.DB);
  const row = await getScanShare(env.DB, token);
  if (!row || row.state !== 'ready' || row.total_bytes <= 0) return fileNotFound();
  return new Response(null, {
    status: 200,
    headers: fileHeaders({ 'Content-Length': String(row.total_bytes) }),
  });
};
