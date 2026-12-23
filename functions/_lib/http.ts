/** HTTP 응답 · 오류 · 입력 검증 도우미 */

export class ApiError extends Error {
  status: number;
  code: string;
  fields?: Record<string, string>;

  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const badRequest = (message: string, fields?: Record<string, string>) =>
  new ApiError(400, 'bad_request', message, fields);
export const unauthorized = (message = '로그인이 필요해요.') =>
  new ApiError(401, 'unauthorized', message);
export const forbidden = (message = '권한이 없어요.') => new ApiError(403, 'forbidden', message);
export const notFound = (message = '찾을 수 없어요.') => new ApiError(404, 'not_found', message);
export const conflict = (message: string, code = 'conflict') => new ApiError(409, code, message);

/* ───────────── CORS ───────────── */

const ALLOWED_HOSTS = new Set(['laim.co.kr', 'www.laim.co.kr', 'laim-web.pages.dev']);

function isAllowedOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (ALLOWED_HOSTS.has(u.hostname)) return true;
    if (u.hostname.endsWith('.laim-web.pages.dev')) return true;
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
    return false;
  } catch {
    return false;
  }
}

export function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  };
  if (origin) {
    if (isAllowedOrigin(origin)) headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  return headers;
}

/* ───────────── JSON 응답 ───────────── */

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

export function errorResponse(err: ApiError, headers: Record<string, string> = {}): Response {
  return json(
    { ok: false, code: err.code, error: err.message, ...(err.fields ? { fields: err.fields } : {}) },
    err.status,
    headers,
  );
}

/* ───────────── 요청 본문 ───────────── */

const MAX_BODY_CHARS = 4_500_000;

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw badRequest('Content-Type: application/json 으로 보내 주세요.');
  }
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) {
    throw new ApiError(413, 'payload_too_large', '요청이 너무 커요. 사진은 5장까지, 장당 조금 작게 줄여 주세요.');
  }
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not object');
    return value as Record<string, unknown>;
  } catch {
    throw badRequest('요청 본문(JSON)을 읽을 수 없어요.');
  }
}

/* ───────────── 입력 검증 ───────────── */

export interface StrOpts {
  min?: number;
  max?: number;
  optional?: boolean;
  trim?: boolean;
}

export function vStr(value: unknown, name: string, opts: StrOpts = {}): string {
  const { min = 1, max = 2000, optional = false, trim = true } = opts;
  if (value === undefined || value === null || value === '') {
    if (optional) return '';
    throw badRequest(`${name}을(를) 입력해 주세요.`, { [name]: 'required' });
  }
  if (typeof value !== 'string') throw badRequest(`${name} 형식이 올바르지 않아요.`);
  const s = trim ? value.trim() : value;
  if (s.length < min) throw badRequest(`${name}은(는) ${min}자 이상 입력해 주세요.`);
  if (s.length > max) throw badRequest(`${name}은(는) ${max}자 이하로 입력해 주세요.`);
  return s;
}

export function vInt(value: unknown, name: string, opts: { min?: number; max?: number; optional?: boolean } = {}): number {
  const { min = -Infinity, max = Infinity, optional = false } = opts;
  if (value === undefined || value === null || value === '') {
    if (optional) return 0;
    throw badRequest(`${name}을(를) 입력해 주세요.`, { [name]: 'required' });
  }
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw badRequest(`${name}은(는) 정수여야 해요.`);
  if (n < min || n > max) throw badRequest(`${name}은(는) ${min}이상 ${max}이하로 입력해 주세요.`);
  return n;
}

export function vEnum<T extends string>(value: unknown, name: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw badRequest(`${name}은(는) ${allowed.join(' · ')} 중 하나여야 해요.`);
  }
  return value as T;
}

export function vBool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

export function normPhone(raw: string): string {
  let digits = raw.replace(/[^0-9]/g, '');
  if (digits.startsWith('82') && digits.length >= 11) digits = `0${digits.slice(2)}`;
  return digits;
}
