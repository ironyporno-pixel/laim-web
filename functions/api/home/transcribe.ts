/**
 * POST /api/home/transcribe — 라임 홈 커맨드 바 음성 입력(받아쓰기)
 *
 *   본문(둘 중 하나):
 *     · JSON { "audioBase64": "<base64 또는 data:audio/...;base64,...>", "mimeType": "audio/mp4" }
 *     · 원시 오디오 바이트 (Content-Type: audio/mp4 · audio/mpeg · audio/wav · audio/webm …)  최대 12MB
 *
 *   처리 순서:
 *     1) Cloudflare Workers AI `env.AI` 바인딩이 있으면 @cf/openai/whisper-large-v3-turbo 로 받아쓰기
 *     2) 바인딩이 없거나 호출이 실패하면 GEMINI_API_KEY 기반 Gemini 오디오 전사(gemini-3.5-flash-lite)로 폴백
 *     3) 둘 다 안 되면 503 { ok:false, code:'transcribe_unavailable', error }
 *
 *   응답 200:
 *     { ok:true, transcript, engine: "workers-ai" | "gemini", model, latencyMs }
 *     (아무 말도 안 들리면 transcript:"" — 앱이 "다시 말해 주세요" 로 안내한다)
 *
 *   오류:
 *     400 bad_request (빈 오디오 · 잘못된 본문)
 *     413 payload_too_large (12MB 초과)
 *     429 too_many_requests
 *     502 gemini_failed / gemini_timeout / gemini_unreachable
 *     503 transcribe_unavailable (Workers AI 실패 + GEMINI_API_KEY 없음/실패)
 *
 *   · GEMINI_API_KEY 는 Cloudflare Pages `laim-web` production Secret. 키는 로그·응답에 남기지 않는다.
 */

import { ApiError, badRequest, json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_JSON_CHARS = Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 4096;
const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';
const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
const GEMINI_TIMEOUT_MS = 25_000;

const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX_CALLS = 30;
const RATE_MAX_KEYS = 2000;
const rateBuckets = new Map<string, number[]>();

const TRANSCRIBE_PROMPT =
  '너는 한국어 음성 전사기(STT)다. 아래 오디오에서 실제로 들리는 말만 받아 적어 출력하라. 설명·인사·지시문 반복·따옴표·접두어는 절대 쓰지 마라. 아무 말도 안 들리면 빈 문자열만 출력하라.';

interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

/** 앱이 보내는 MIME 을 Gemini 가 아는 형식으로 맞춘다 (m4a 컨테이너는 audio/mp4) */
function normalizeMime(raw: string): string {
  const v = raw.split(';')[0].trim().toLowerCase();
  if (!v) return 'audio/mp4';
  if (v === 'audio/m4a' || v === 'audio/x-m4a' || v === 'audio/mp4a' || v === 'audio/aac') return 'audio/mp4';
  if (v === 'audio/mp3' || v === 'audio/mpeg3' || v === 'audio/x-mp3') return 'audio/mpeg';
  if (v === 'audio/x-wav' || v === 'audio/wave') return 'audio/wav';
  if (v === 'audio/ogg' || v === 'audio/opus') return 'audio/ogg';
  if (v === 'audio/webm' || v === 'audio/x-webm') return 'audio/webm';
  if (v === 'audio/flac' || v === 'audio/x-flac') return 'audio/flac';
  if (v === 'audio/aiff' || v === 'audio/x-aiff') return 'audio/aiff';
  if (/^audio\/[a-z0-9.+-]+$/.test(v)) return v;
  return 'audio/mp4';
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x4000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    let part = '';
    for (let j = 0; j < slice.length; j++) part += String.fromCharCode(slice[j]);
    binary += part;
  }
  return btoa(binary);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function clientIp(request: Request): string {
  const cf = request.headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return 'unknown';
}

function checkRateLimit(ip: string): void {
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;
  const hits = (rateBuckets.get(ip) ?? []).filter((t) => t > cutoff);
  if (hits.length >= RATE_MAX_CALLS) {
    rateBuckets.set(ip, hits);
    throw new ApiError(429, 'too_many_requests', '음성 요청이 너무 잦아요. 잠시 후 다시 시도해 주세요.');
  }
  hits.push(now);
  rateBuckets.set(ip, hits);
  if (rateBuckets.size > RATE_MAX_KEYS) {
    const first = rateBuckets.keys().next().value;
    if (first !== undefined && first !== ip) rateBuckets.delete(first);
  }
}

function scrubKey(text: string, key: string): string {
  if (!key) return text;
  return text.split(key).join('[redacted]');
}

/** 모델이 오디오 대신 지시문에 답하거나 메타 설명을 뱉은 경우 — 들리지 않은 것으로 본다 */
function looksLikeMeta(text: string): boolean {
  return /(받아\s*적(겠|어|어\s*드|기)|전사(하|해\s*드|결과)|알겠습니다|들리는\s*(한국어\s*)?말씀|아무\s*말도\s*안\s*들|오디오[를에]?\s*(대한|관한)\s*설명)/.test(text);
}

/** 받아쓴 글 정리 — 앞뒤 따옴표·백틱·'받아쓰기:' 같은 접두어 제거, 지시문 반복은 빈 문자열 */
function cleanTranscript(raw: string): string {
  const cleaned = raw
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/```\s*$/, '')
    .replace(/^(받아쓰기|받아쓴\s*글|전사|음성\s*인식|텍스트|transcript)\s*[:：]\s*/i, '')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim()
    .slice(0, 300);
  return looksLikeMeta(cleaned) ? '' : cleaned;
}

/** Workers AI whisper 응답(문자열 · {text} · {result:{text}}) → 글. 형식이 낯설면 null(→ Gemini 폴백) */
function extractWhisperText(res: unknown): string | null {
  if (typeof res === 'string') return res;
  const rec = asRecord(res);
  if (!rec) return null;
  if (typeof rec.text === 'string') return rec.text;
  const result = asRecord(rec.result);
  if (result && typeof result.text === 'string') return result.text;
  return null;
}

function extractGeminiText(data: unknown): { text: string | null; blockReason: string | null; finishReason: string | null } {
  const rec = asRecord(data);
  if (!rec) return { text: null, blockReason: null, finishReason: null };
  const feedback = asRecord(rec.promptFeedback);
  const blockReason = typeof feedback?.blockReason === 'string' ? feedback.blockReason : null;
  if (blockReason) return { text: null, blockReason, finishReason: null };
  const candidates = Array.isArray(rec.candidates) ? rec.candidates : [];
  const first = asRecord(candidates[0]);
  const finishReason = typeof first?.finishReason === 'string' ? first.finishReason : null;
  const content = asRecord(first?.content);
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const texts: string[] = [];
  for (const p of parts) {
    const part = asRecord(p);
    if (!part) continue;
    if (part.thought === true) continue;
    if (typeof part.text === 'string' && part.text) texts.push(part.text);
  }
  return { text: texts.length ? texts.join('') : null, blockReason: null, finishReason };
}

async function transcribeWithGemini(apiKey: string, mimeType: string, base64: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  const url = `${GEMINI_ENDPOINT}?key=${encodeURIComponent(apiKey)}`;
  const payload = {
    contents: [
      {
        role: 'user',
        parts: [{ inlineData: { mimeType, data: base64 } }, { text: TRANSCRIBE_PROMPT }],
      },
    ],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 1024,
    },
  };

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    const aborted = (err as { name?: string })?.name === 'AbortError';
    console.error('[home/transcribe] gemini fetch failed:', aborted ? 'timeout' : scrubKey(String(err instanceof Error ? err.message : err), apiKey).slice(0, 200));
    if (aborted) throw new ApiError(502, 'gemini_timeout', '음성 인식이 시간 안에 끝나지 않았어요.');
    throw new ApiError(502, 'gemini_unreachable', '음성 인식 서버에 연결하지 못했어요.');
  } finally {
    clearTimeout(timer);
  }

  const rawBody = await res.text().catch(() => '');
  if (!res.ok) {
    console.error('[home/transcribe] gemini http error:', res.status, scrubKey(rawBody, apiKey).slice(0, 300));
    if (res.status === 429) throw new ApiError(502, 'gemini_rate_limited', '음성 인식 사용량이 잠시 한도에 닿았어요.');
    throw new ApiError(502, 'gemini_failed', '음을 글로 바꾸지 못했어요.');
  }

  let data: unknown;
  try {
    data = JSON.parse(rawBody);
  } catch {
    throw new ApiError(502, 'gemini_failed', '음성 인식 응답을 해석하지 못했어요.');
  }
  const { text, blockReason, finishReason } = extractGeminiText(data);
  if (blockReason || finishReason === 'SAFETY' || finishReason === 'PROHIBITED_CONTENT') {
    throw new ApiError(502, 'gemini_failed', '이 음성은 받아쓸 수 없어요.');
  }
  return text ? cleanTranscript(text) : '';
}

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const started = Date.now();
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();

  let base64 = '';
  let mimeType = 'audio/mp4';

  if (contentType.includes('application/json')) {
    const raw = await request.text();
    if (raw.length > MAX_JSON_CHARS) {
      throw new ApiError(413, 'payload_too_large', '녹음이 너무 길어요. 12MB 이하로 다시 녹음해 주세요.');
    }
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      const rec = asRecord(parsed);
      if (!rec) throw new Error('not object');
      body = rec;
    } catch {
      throw badRequest('요청 본문(JSON)을 읽을 수 없어요.');
    }
    if (typeof body.audioBase64 !== 'string' || !body.audioBase64.trim()) {
      throw badRequest('audioBase64(녹음 데이터)를 보내 주세요.', { audioBase64: 'required' });
    }
    let s = body.audioBase64.trim();
    if (/^data:/i.test(s)) {
      const comma = s.indexOf(',');
      if (comma < 0) throw badRequest('audioBase64 data URL 형식이 올바르지 않아요.');
      const header = s.slice(5, comma);
      const mimePart = header.split(';')[0];
      if (mimePart) mimeType = normalizeMime(mimePart);
      s = s.slice(comma + 1);
    }
    base64 = s.replace(/\s+/g, '');
    if (typeof body.mimeType === 'string' && body.mimeType.trim()) mimeType = normalizeMime(body.mimeType);
    if (base64.length > Math.ceil((MAX_AUDIO_BYTES * 4) / 3)) {
      throw new ApiError(413, 'payload_too_large', '녹음이 너무 길어요. 12MB 이하로 다시 녹음해 주세요.');
    }
    if (base64.length < 256 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1) {
      throw badRequest('녹음 데이터가 비어 있거나 올바른 base64 가 아니에요.', { audioBase64: 'invalid' });
    }
  } else {
    const buf = await request.arrayBuffer();
    if (!buf || buf.byteLength < 128) {
      throw badRequest('녹음 데이터가 비어 있어요.', { audio: 'required' });
    }
    if (buf.byteLength > MAX_AUDIO_BYTES) {
      throw new ApiError(413, 'payload_too_large', '녹음이 너무 길어요. 12MB 이하로 다시 녹음해 주세요.');
    }
    base64 = toBase64(new Uint8Array(buf));
    mimeType = normalizeMime(contentType);
  }

  checkRateLimit(clientIp(request));

  /* 1단계 — Cloudflare Workers AI Whisper (있으면) */
  const ai = (env as unknown as { AI?: AiBinding }).AI;
  if (ai && typeof ai.run === 'function') {
    try {
      const res = await ai.run(WHISPER_MODEL, { audio: base64, task: 'transcribe', language: 'ko' });
      const heard = extractWhisperText(res);
      if (heard !== null) {
        const transcript = cleanTranscript(heard);
        console.log(`[home/transcribe] ok engine=workers-ai latencyMs=${Date.now() - started} chars=${transcript.length}`);
        return json({
          ok: true,
          transcript,
          engine: 'workers-ai',
          model: WHISPER_MODEL,
          latencyMs: Date.now() - started,
        });
      }
      console.error('[home/transcribe] workers-ai unexpected response shape — Gemini 폴백');
    } catch (err) {
      console.error('[home/transcribe] workers-ai failed — Gemini 폴백:', String(err instanceof Error ? err.message : err).slice(0, 200));
    }
  }

  /* 2단계 — GEMINI_API_KEY 오디오 전사 폴백 */
  const apiKey = ((env as { GEMINI_API_KEY?: string }).GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    return json(
      { ok: false, code: 'transcribe_unavailable', error: '음성 인식을 지금 쓸 수 없어요. 잠시 후 다시 시도해 주세요.' },
      503,
    );
  }
  try {
    const transcript = await transcribeWithGemini(apiKey, mimeType, base64);
    console.log(`[home/transcribe] ok engine=gemini latencyMs=${Date.now() - started} chars=${transcript.length} mime=${mimeType}`);
    return json({
      ok: true,
      transcript,
      engine: 'gemini',
      model: GEMINI_MODEL,
      latencyMs: Date.now() - started,
    });
  } catch (err) {
    console.error('[home/transcribe] gemini failed:', err instanceof Error ? err.message : String(err));
    return json(
      { ok: false, code: 'transcribe_unavailable', error: '음을 글로 바꾸지 못했어요. 잠시 후 다시 시도해 주세요.' },
      503,
    );
  }
};

/** POST 이외의 메서드는 JSON 405 로 안내 */
export const onRequest = async (context: PagesContext): Promise<Response> => {
  if (context.request.method === 'POST') return onRequestPost(context);
  return json(
    { ok: false, code: 'method_not_allowed', error: `지원하지 않는 메서드예요: ${context.request.method}` },
    405,
    { Allow: 'POST, OPTIONS' },
  );
};
