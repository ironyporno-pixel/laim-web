/**
 * POST /api/quote/publish
 *  - 견적 스튜디오에서 만든 견적서를 D1(quote_share)에 저장하고 고객에게 보낼 공유 링크를 만든다.
 *  - body: JSON { quote: {...}, theme?: string, contact?: string, id?: string, editKey?: string }
 *      · id + editKey 를 함께 보내면 기존 링크를 최신 내용으로 덮어쓴다(링크 주소는 그대로).
 *      · id 가 없으면 새 12자리 추측 불가능 id 로 새 링크를 만든다.
 *  - 반환: { ok:true, id, url, editKey, updated }  (새 발행 201 / 갱신 200)
 *  - 실패: { ok:false, code, error } (400/403/404/413/429/5xx)
 */

import { ApiError, badRequest, json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

/** 견적서 JSON 최대 크기 (약 600KB) — AI 공간 이미지(data URL)를 많이 넣으면 넘을 수 있다 */
const MAX_BYTES = 600 * 1024;
/** 같은 IP 에서 한 시간에 새로 만들 수 있는 링크 수 (남용 방지) */
const MAX_NEW_PER_HOUR = 40;
/** 헷갈리는 i·l·o·0·1 을 뺀 31글자 — 12자리면 약 59비트 무작위 */
const ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const ID_LEN = 12;
const EDIT_KEY_LEN = 24;
const THEME_IDS = ['gallery', 'wood', 'concrete', 'linen', 'mono', 'xmasnight'];
const ID_RE = /^[a-z0-9]{12}$/;

interface ShareRow {
  edit_key_hash?: string;
  rev?: number;
}

function randomId(len: number): string {
  let out = '';
  while (out.length < len) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length && out.length < len; i++) {
      /* 31 * 8 = 248 — 248 이상은 버려서 나머지 연산 편향을 없앤다 */
      if (bytes[i] >= 248) continue;
      out += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
    }
  }
  return out;
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let hex = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

function clientIp(request: Request): string {
  const cf = request.headers.get('CF-Connecting-IP');
  if (cf) return cf.trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return 'unknown';
}

function shareUrl(request: Request, id: string): string {
  const origin = new URL(request.url).origin;
  /* 짧은 OG 미리보기 경로 — 열면 /quote/?id=<id> 로 넘어간다 */
  return origin + '/q/' + id;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function bytesOf(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

const TOO_LARGE_MESSAGE =
  '견적서 내용이 너무 커요. 고객 링크로 저장할 수 있는 크기(약 600KB)를 넘었어요. 공간 사진을 줄이거나 빼고 다시 발행해 주세요.';

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const ct = (request.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json')) {
    throw badRequest('Content-Type: application/json 으로 보내 주세요.');
  }

  const raw = await request.text();
  if (bytesOf(raw) > MAX_BYTES) {
    throw new ApiError(413, 'payload_too_large', TOO_LARGE_MESSAGE);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) throw new Error('not object');
    body = parsed;
  } catch (e) {
    throw badRequest('요청 본문(JSON)을 읽을 수 없어요.');
  }

  /* ── 견적서 검증 ── */
  const quote = body.quote;
  if (!isPlainObject(quote)) {
    throw badRequest('견적서 데이터가 비어 있어요. 견적을 다시 확인한 뒤 발행해 주세요.', { quote: 'required' });
  }
  const processes = quote.processes;
  if (!Array.isArray(processes) || processes.length === 0) {
    throw badRequest('견적서에 담긴 공정이 없어 발행할 수 없어요.', { quote: 'invalid' });
  }
  if (processes.length > 80) {
    throw badRequest('공정 항목이 너무 많아 발행할 수 없어요.');
  }
  if (quote.site !== undefined && (typeof quote.site !== 'string' || quote.site.length > 300)) {
    throw badRequest('현장 이름이 너무 길거나 형식이 올바르지 않아요.');
  }
  /* HTML/스크립트성 문구는 저장하지 않는다 (화면에서는 모두 이스케이프해서 표시하지만 이중으로 막는다) */
  if (/<\s*script\b|<\/\s*script\s*>|javascript\s*:/i.test(raw)) {
    throw badRequest('견적서 내용에 허용되지 않는 문구가 들어 있어 저장할 수 없어요. 문구를 확인해 주세요.');
  }

  const theme = typeof body.theme === 'string' && THEME_IDS.includes(body.theme) ? body.theme : 'wood';
  const contact = typeof body.contact === 'string' ? body.contact.replace(/[^0-9+]/g, '').slice(0, 20) : '';

  const payloadText = JSON.stringify({ v: 1, quote, theme, contact });
  if (bytesOf(payloadText) > MAX_BYTES) {
    throw new ApiError(413, 'payload_too_large', TOO_LARGE_MESSAGE);
  }

  const now = Date.now();
  const updId = typeof body.id === 'string' ? body.id.trim().toLowerCase() : '';
  const editKey = typeof body.editKey === 'string' ? body.editKey.trim() : '';

  /* ── 기존 링크 갱신 (id + editKey) ── */
  if (updId) {
    if (!ID_RE.test(updId)) {
      throw new ApiError(404, 'share_not_found', '이전 공유 링크를 찾을 수 없어요. 새 링크로 다시 발행해 주세요.');
    }
    if (!editKey) {
      throw new ApiError(403, 'invalid_key', '이 링크를 수정할 권한이 없어요.');
    }
    const existing = await env.DB.prepare('SELECT edit_key_hash, rev FROM quote_share WHERE id = ?')
      .bind(updId)
      .first<ShareRow>();
    if (!existing) {
      throw new ApiError(404, 'share_not_found', '이전 공유 링크를 찾을 수 없어요. 새 링크로 다시 발행해 주세요.');
    }
    if (existing.edit_key_hash !== (await sha256Hex(editKey))) {
      throw new ApiError(403, 'invalid_key', '이 링크를 수정할 권한이 없어요.');
    }
    await env.DB.prepare('UPDATE quote_share SET payload = ?, updated_at = ?, rev = COALESCE(rev, 1) + 1 WHERE id = ?')
      .bind(payloadText, now, updId)
      .run();
    return json({
      ok: true,
      id: updId,
      url: shareUrl(request, updId),
      editKey,
      updated: true,
      rev: (Number(existing.rev) || 1) + 1,
    });
  }

  /* ── 새 링크: 남용 방지 빈도 제한 (같은 IP 에서 한 시간에 새 링크 40개까지) ── */
  const ipHash = (await sha256Hex(clientIp(request))).slice(0, 24);
  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS c FROM quote_share WHERE ip_hash = ? AND created_at > ?',
  )
    .bind(ipHash, now - 3600_000)
    .first<{ c: number }>();
  if (countRow && Number(countRow.c) >= MAX_NEW_PER_HOUR) {
    throw new ApiError(429, 'rate_limited', '짧은 시간에 발행 요청이 너무 많아요. 한 시간 뒤에 다시 시도해 주세요.');
  }

  const newKey = randomId(EDIT_KEY_LEN);
  const keyHash = await sha256Hex(newKey);
  let id = '';
  for (let attempt = 0; attempt < 5 && !id; attempt++) {
    const cand = randomId(ID_LEN);
    try {
      await env.DB.prepare(
        `INSERT INTO quote_share (id, payload, edit_key_hash, rev, ip_hash, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?)`,
      )
        .bind(cand, payloadText, keyHash, ipHash, now, now)
        .run();
      id = cand;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/unique|constraint/i.test(msg)) throw err;
      /* id 충돌이면 다른 id 로 다시 시도 */
    }
  }
  if (!id) {
    throw new ApiError(500, 'id_failed', '공유 링크를 만들지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  return json(
    {
      ok: true,
      id,
      url: shareUrl(request, id),
      editKey: newKey,
      updated: false,
      rev: 1,
    },
    201,
  );
};
