/**
 * POST /api/home/command — 라임 홈 커맨드 바의 '복잡한 자연어 의도' 해석 (Gemini · gemini-3.5-flash-lite)
 *
 *   본문(JSON): { "text": "누가 우리 동네 도배 일 좀 있나?" }   // 1~200자
 *
 *   응답 200:
 *     { ok:true, action, query?, dong?, process?, role?, urgent?, toolId?, tab?,
 *       draftTitle?, draftPay?, draftDate?, dateFilter?, reply?, model, latencyMs }
 *     action: "search" | "open_tool" | "filter_jobs" | "draft_job" | "open_tab" | "answer"
 *
 *   · 앱의 '규칙 기반 파서'(domain/homeCommand.ts)가 먼저 처리하는 단순 명령(3D 스캔 · 줄자 ·
 *     물량 계산 · 내일 목수 공고 올려줘 등)은 이 API 를 부르지 않는다 — 여기는 자연어 의도 파악 전용.
 *   · 짧은 프롬프트 · 짧은 출력(JSON 스키마 · maxOutputTokens 600)으로 토큰 비용을 아낀다.
 *   · 안전장치: 앱은 이 API 가 429 · 503 · 타임아웃 · 네트워크 오류를 내도 멈추지 않고
 *     즉시 기존 글자 검색 결과 + 안내 문구로 폴백한다. (서버는 오류를 JSON 으로만 돌려준다)
 *
 *   오류:
 *     400 bad_request (본문·text 형식 오류, 빈 입력)
 *     413 payload_too_large (본문 8KB 초과)
 *     429 too_many_requests (같은 IP 에서 짧은 시간에 너무 많이 호출)
 *     502 ai_failed / ai_unreachable / ai_timeout / ai_invalid_response / ai_blocked
 *     503 ai_not_configured (GEMINI_API_KEY 환경변수 없음)
 *
 *   · GEMINI_API_KEY 는 Cloudflare Pages `laim-web` production Secret 으로 등록한다.
 *   · 키는 URL 쿼리로만 Gemini 서버에 가고, 로그·오류 메시지·응답에 절대 남기지 않는다.
 */

import { ApiError, badRequest, json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const MAX_TEXT_CHARS = 200;
const MAX_BODY_CHARS = 8 * 1024;
const GEMINI_TIMEOUT_MS = 12_000;

/** 같은 IP 기준 메모리 레이트 리밋 (Workers 인스턴스 단위 · 최선 노력) */
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_CALLS = 60;
const RATE_MAX_KEYS = 2000;
const rateBuckets = new Map<string, number[]>();

const ACTIONS = ['search', 'open_tool', 'filter_jobs', 'draft_job', 'open_tab', 'answer'] as const;
type Action = (typeof ACTIONS)[number];

/** 앱 toolsCatalog.ts 의 ToolId 11종과 같아야 한다 */
const TOOL_IDS = ['pay', 'scan', 'ruler', 'level', 'stud', 'mapping', 'docscan', 'unit', 'stair', 'tile', 'calc'] as const;

/** 앱 seed.ts PROCESSES 24종과 같아야 한다 */
const PROCESSES = [
  '목공', '전기', '타일', '도배', '설비', '철거', '필름', '페인트', '마루', '장판', '가구', '창호',
  '금속', '방수', '미장', '에어컨', '양중', '청소', '폐기물', '보양', '유리', '설계', '디자인', '기타',
] as const;

/** 앱 domain/roles.ts WORKER_ROLES 5종 */
const ROLES = ['반장/팀', '기공', '준기공', '조공', '인부'] as const;

/** 앱 homeCommand.ts HOME_TABS 와 같아야 한다 */
const TABS = ['home', 'jobs', 'community', 'tools', 'chats', 'my', 'info', 'notifications', 'profile', 'register', 'ledger'] as const;
const DATE_FILTERS = ['오늘', '내일', '이번 주'] as const;
const DRAFT_DATES = ['오늘', '내일', '2일 후', '3일 후', '1주일 후'] as const;

function buildSystemPrompt(): string {
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  const ymd = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  const wd = ['일', '월', '화', '수', '목', '금', '토'][kst.getUTCDay()];
  const tomorrow = new Date(kst.getTime() + 86400000);
  const after = new Date(kst.getTime() + 2 * 86400000);

  return [
    `너는 인테리어 현장 플랫폼 '라임(LAIM)' 앱의 홈 커맨드 해석기다. 사용자 문장 하나를 아래 JSON 하나로만 바꿔라. 설명·인사 금지.`,
    `오늘(한국시간): ${ymd(kst)} (${wd}). 내일: ${ymd(tomorrow)}, 모레: ${ymd(after)}.`,
    '',
    'action 하나를 고른다:',
    '- open_tool: 현장 도구를 여는 명령. toolId 필수. 도구: scan=3D 스캔, ruler=AR 줄자, level=카메라 레이저 레벨(수평기), stud=벽 속 각재 찾기, mapping=프로젝터 매핑, docscan=문서 스캔(OCR), pay=일당·정산(품셈), unit=평·헤베·루베, stair=계단·경사, tile=타일 분할, calc=물량 계산.',
    '- filter_jobs: 구인 공고를 조건으로 찾거나 보여 달라는 뜻. dong(지역: "송파", "잠실", "성수" 등), process(공정명), role(모집 역할), urgent(급구면 true), dateFilter("오늘"|"내일"|"이번 주"|""), query(나머지 검색어).',
    `  process 허용값: ${PROCESSES.join(', ')}. (목수→목공, 도장→페인트, 배관→설비, 샤시→창호)`,
    `  role 허용값: ${ROLES.join(', ')}.`,
    '- draft_job: 새 구인 공고를 쓰거나 올리자는 뜻("내일 목수 공고 올려줘", "조공 구해"). draftTitle(제목 50자 이내), draftPay(일당 숫자 원: 25만→250000), draftDate("오늘"|"내일"|"2일 후"|"3일 후"|"1주일 후"|"YYYY-MM-DD"), process, role, dong, urgent.',
    '- open_tab: 탭·화면만 여는 명령. tab 필수.',
    `  tab 허용값: ${TABS.join(', ')}. (jobs=구인구직, community=커뮤니티, chats=채팅, my=마이, tools=도구, info=현장 소식)`,
    '- search: 앱 안 구인·구직·커뮤니티 글을 글자 그대로 찾기. query 필수.',
    '- answer: 앱이 직접 할 수 없는 질문·잡담·도움 요청. reply 에 존댓말 한두 문장으로 짧게. 모르는 앱 기능은 지어내지 마라.',
    '',
    '규칙:',
    '1. 도구 이름만 짧게 말하면 open_tool. ("3D 스캔", "수평기", "줄자", "물량 계산")',
    '2. 지역·공정·급구가 섞인 찾기/구하기 말은 filter_jobs. ("송파 도배 급구", "내일 잠실 목공 있나")',
    '3. 올려줘·등록·쓰기·작성 이 있으면 draft_job.',
    '4. 확실하지 않으면 search 또는 answer. 값은 짧게, 없는 필드는 빈 문자열로 둔다.',
  ].join('\n');
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    action: { type: 'STRING', enum: [...ACTIONS] },
    query: { type: 'STRING' },
    dong: { type: 'STRING' },
    process: { type: 'STRING' },
    role: { type: 'STRING' },
    urgent: { type: 'BOOLEAN' },
    toolId: { type: 'STRING' },
    tab: { type: 'STRING' },
    draftTitle: { type: 'STRING' },
    draftPay: { type: 'INTEGER' },
    draftDate: { type: 'STRING' },
    dateFilter: { type: 'STRING' },
    reply: { type: 'STRING' },
  },
  required: ['action'],
};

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
    throw new ApiError(429, 'too_many_requests', '명령 요청이 너무 잦아요. 잠시 후 다시 시도해 주세요.');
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

function parseJsonLoose(text: string): unknown {
  const cleaned = text.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('not json');
  }
}

function clampStr(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').slice(0, max);
}

function inList<T extends string>(value: string, list: readonly T[]): value is T {
  return (list as readonly string[]).includes(value);
}

interface Intent {
  action: Action;
  query?: string;
  dong?: string;
  process?: string;
  role?: string;
  urgent?: boolean;
  toolId?: string;
  tab?: string;
  draftTitle?: string;
  draftPay?: number;
  draftDate?: string;
  dateFilter?: string;
  reply?: string;
}

/** AI 응답(자유 형식)을 앱이 믿고 쓸 수 있는 값만 남긴 의도로 정리한다 */
function normalizeIntent(raw: unknown, userText: string): Intent | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const actionRaw = clampStr(rec.action, 20);
  if (!inList(actionRaw, ACTIONS)) return null;
  const action: Action = actionRaw;
  const fallbackSearch = (): Intent => ({ action: 'search', query: userText.slice(0, 60) });

  const query = clampStr(rec.query, 60);
  const dong = clampStr(rec.dong, 20);
  const processRaw = clampStr(rec.process, 12);
  const process = inList(processRaw, PROCESSES) ? processRaw : '';
  const roleRaw = clampStr(rec.role, 12);
  const role = inList(roleRaw, ROLES) ? roleRaw : '';
  const urgent = rec.urgent === true;

  if (action === 'open_tool') {
    const toolId = clampStr(rec.toolId, 20);
    if (!inList(toolId, TOOL_IDS)) return fallbackSearch();
    return { action, toolId };
  }

  if (action === 'filter_jobs') {
    const dateRaw = clampStr(rec.dateFilter, 10);
    const dateFilter = inList(dateRaw, DATE_FILTERS) ? dateRaw : '';
    const out: Intent = { action };
    if (query) out.query = query;
    if (dong) out.dong = dong;
    if (process) out.process = process;
    if (role) out.role = role;
    if (urgent) out.urgent = true;
    if (dateFilter) out.dateFilter = dateFilter;
    if (!out.query && !out.dong && !out.process && !out.role && !out.urgent && !out.dateFilter) return fallbackSearch();
    return out;
  }

  if (action === 'draft_job') {
    const title = clampStr(rec.draftTitle, 50);
    const payNum = typeof rec.draftPay === 'number' ? rec.draftPay : Number(rec.draftPay);
    const draftPay = Number.isFinite(payNum) && payNum >= 10000 && payNum <= 10_000_000 ? Math.round(payNum / 100) * 100 : 0;
    const dateRaw = clampStr(rec.draftDate, 20);
    let draftDate = '';
    if (inList(dateRaw, DRAFT_DATES)) draftDate = dateRaw;
    else if (/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) draftDate = dateRaw;
    const out: Intent = { action };
    if (title) out.draftTitle = title;
    if (draftPay) out.draftPay = draftPay;
    if (draftDate) out.draftDate = draftDate;
    if (process) out.process = process;
    if (role) out.role = role;
    if (dong) out.dong = dong;
    if (urgent) out.urgent = true;
    return out;
  }

  if (action === 'open_tab') {
    const tab = clampStr(rec.tab, 20);
    if (!inList(tab, TABS)) return fallbackSearch();
    return { action, tab };
  }

  if (action === 'answer') {
    const reply = clampStr(rec.reply, 200);
    if (!reply) return fallbackSearch();
    return { action, reply };
  }

  // search
  return { action: 'search', query: query || userText.slice(0, 60) };
}

async function callGemini(apiKey: string, userText: string): Promise<Intent> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  const url = `${GEMINI_ENDPOINT}?key=${encodeURIComponent(apiKey)}`;
  const payload = {
    systemInstruction: { parts: [{ text: buildSystemPrompt() }] },
    contents: [{ role: 'user', parts: [{ text: userText }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
      temperature: 0.1,
      maxOutputTokens: 600,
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
    console.error('[home/command] gemini fetch failed:', aborted ? 'timeout' : scrubKey(String(err instanceof Error ? err.message : err), apiKey).slice(0, 200));
    if (aborted) throw new ApiError(502, 'ai_timeout', 'AI 해석이 시간 안에 끝나지 않았어요.');
    throw new ApiError(502, 'ai_unreachable', 'AI 해석 서버에 연결하지 못했어요.');
  } finally {
    clearTimeout(timer);
  }

  const rawBody = await res.text().catch(() => '');
  if (!res.ok) {
    console.error('[home/command] gemini http error:', res.status, scrubKey(rawBody, apiKey).slice(0, 300));
    if (res.status === 429) throw new ApiError(502, 'ai_rate_limited', 'AI 사용량이 잠시 한도에 닿았어요.');
    throw new ApiError(502, 'ai_failed', 'AI 해석 서비스가 잠시 응답하지 않아요.');
  }

  let data: unknown;
  try {
    data = JSON.parse(rawBody);
  } catch {
    console.error('[home/command] gemini non-json response:', scrubKey(rawBody, apiKey).slice(0, 200));
    throw new ApiError(502, 'ai_invalid_response', 'AI 응답을 해석하지 못했어요.');
  }

  const { text, blockReason, finishReason } = extractGeminiText(data);
  if (blockReason || finishReason === 'SAFETY' || finishReason === 'PROHIBITED_CONTENT' || finishReason === 'BLOCKLIST') {
    console.error('[home/command] gemini blocked:', blockReason ?? finishReason);
    throw new ApiError(502, 'ai_blocked', '이 문장은 AI가 해석할 수 없어요.');
  }
  if (!text) {
    console.error('[home/command] gemini empty response, finishReason=', finishReason ?? 'none');
    throw new ApiError(502, 'ai_invalid_response', 'AI가 해석 결과를 보내지 않았어요.');
  }

  let parsed: unknown;
  try {
    parsed = parseJsonLoose(text);
  } catch {
    console.error('[home/command] gemini text not json:', text.slice(0, 200));
    throw new ApiError(502, 'ai_invalid_response', 'AI 응답을 해석하지 못했어요.');
  }
  const intent = normalizeIntent(parsed, userText);
  if (!intent) {
    console.error('[home/command] gemini intent invalid:', JSON.stringify(parsed).slice(0, 200));
    throw new ApiError(502, 'ai_invalid_response', 'AI 해석 결과가 형식에 맞지 않았어요.');
  }
  return intent;
}

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const apiKey = ((env as { GEMINI_API_KEY?: string }).GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    throw new ApiError(503, 'ai_not_configured', 'AI 커맨드(GEMINI_API_KEY)가 아직 설정되지 않았어요.');
  }

  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw badRequest('Content-Type: application/json 으로 보내 주세요.');
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) {
    throw new ApiError(413, 'payload_too_large', '요청이 너무 커요.');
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

  if (typeof body.text !== 'string' || !body.text.trim()) {
    throw badRequest('무슨 말인지 text 에 적어 주세요.', { text: 'required' });
  }
  const text = body.text.trim().replace(/\s+/g, ' ');
  if (text.length > MAX_TEXT_CHARS) {
    throw badRequest(`text 는 ${MAX_TEXT_CHARS}자 이하로 적어 주세요.`, { text: 'too_long' });
  }

  checkRateLimit(clientIp(request));

  const started = Date.now();
  const intent = await callGemini(apiKey, text);
  const latencyMs = Date.now() - started;

  console.log(`[home/command] ok action=${intent.action} latencyMs=${latencyMs} chars=${text.length}`);

  return json({
    ok: true,
    ...intent,
    model: GEMINI_MODEL,
    latencyMs,
  });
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
