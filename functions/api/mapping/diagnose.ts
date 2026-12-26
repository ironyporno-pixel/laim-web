/**
 * POST /api/mapping/diagnose — 매드매퍼(MadMapper) 프로젝터 투사 사진 AI 진단 (Gemini Vision · gemini-3.5-flash-lite)
 *
 *   본문(JSON):
 *     {
 *       "imageBase64": "<base64 또는 data:image/png;base64,... data URL>",   // 필수, 6MB(base64 문자) 이하
 *       "mimeType": "image/jpeg" | "image/png" | "image/webp",              // 선택, 기본 image/jpeg
 *       "context": {                                                        // 선택
 *         "projectors": "1" | "2h" | "2v",        // 1대 / 2대 가로(좌우) / 2대 세로(상하)
 *         "wallType": "flat" | "corner" | "curved",
 *         "symptom": "…", "overlapPct": 15, "gamma": 2.2, "note": "…"
 *       }
 *     }
 *
 *   응답 200:
 *     { ok:true, status:"aligned"|"needs_adjust"|"retake", summary, speech,
 *       steps:[{ target, action, reason }], blendTip,
 *       colorCheck:{ brightness, colorTemp, rgbAdjust, contrast },
 *       projectorSettings:[{ item, check }], fineTune,
 *       question?:{ text, options },          // 사진으로 알 수 없어 사람에게 물어볼 때만
 *       model, latencyMs }
 *
 *   · 기존 필드(status·summary·speech·steps·blendTip)는 그대로 유지하고, colorCheck·projectorSettings·fineTune·question 은
 *     추가(선택) 필드다 — 이 필드를 모르는 구버전 앱은 그냥 무시하면 된다.
 *
 *   오류:
 *     400 bad_request (본문·imageBase64·mimeType·context 형식 오류)
 *     413 payload_too_large (사진이 6MB(base64) 초과)
 *     429 too_many_requests (같은 IP 에서 짧은 시간에 너무 많이 호출)
 *     502 ai_failed / ai_unreachable / ai_timeout / ai_invalid_response / ai_blocked
 *     503 ai_not_configured (GEMINI_API_KEY 환경변수가 없음 — 사이트 다른 기능은 영향 없음)
 *
 *   · GEMINI_API_KEY 는 Cloudflare Pages `laim-web` production Secret 으로 등록한다.
 *   · 키는 URL 쿼리로만 Gemini 서버에 가고, 로그·오류 메시지·응답에 절대 남기지 않는다.
 */

import { ApiError, badRequest, json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

/**
 * gemini-2.5-flash 는 이 키(신규 사용자)에 대해 404(no longer available to new users)로 막혀 있어
 * + Google 응답이 안내한 최신 대체 모델(gemini-3.5-flash-lite · 비전 · 무료 티어)을 기본으로 쓴다.
 */
const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

/** imageBase64 문자열(base64 문자 수) 상한 — 6MB */
const MAX_IMAGE_BASE64_CHARS = 6 * 1024 * 1024;
/** JSON 래퍼까지 포함한 요청 본문 상한 */
const MAX_BODY_CHARS = MAX_IMAGE_BASE64_CHARS + 256 * 1024;
/** Gemini 응답 대기 시간 */
const GEMINI_TIMEOUT_MS = 25_000;

/** 같은 IP 기준 메모리 레이트 리밋 (Workers 인스턴스 단위 · 최선 노력) */
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_CALLS = 20;
const RATE_MAX_KEYS = 2000;
const rateBuckets = new Map<string, number[]>();

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const;
type AllowedMime = (typeof ALLOWED_MIME)[number];

const PROJECTOR_LABELS: Record<string, string> = {
  '1': '프로젝터 1대',
  '2h': '프로젝터 2대 가로 배치(왼쪽 A · 오른쪽 B)',
  '2v': '프로젝터 2대 세로 배치(위 A · 아래 B)',
};

const WALL_LABELS: Record<string, string> = {
  flat: '평면 벽',
  corner: '코너(ㄱ자) 벽',
  curved: '곡면 벽',
};

const SYSTEM_PROMPT = [
  '당신은 프로젝션 매핑과 MadMapper 현장을 수십 번 겪은 베테랑 엔지니어 "매핑 코치"입니다.',
  '사용자는 현장에서 프로젝터를 벽면·스크린·격자 패턴에 쏜 상태를 휴대폰으로 찍어 보냅니다.',
  '사진을 보고 지금 무엇이 어긋났는지, 사람이 프로젝터를 손으로 어떻게 조금 움직이면 되는지, 색·밝기와 프로젝터 설정은 무엇을 어떻게 만져야 하는지 바로 알려 주세요.',
  '',
  '[사진에서 확인할 것]',
  '- 수평·기울기(회전): 위·아래 변이 평행한지, 화면이 한쪽으로 기울었는지',
  '- 사선(키스톤) 어긋남: 좌우 변이 수직인지, 사다리꼴로 찌그러졌는지',
  '- 상하 높이 차: 좌우 또는 상하 프로젝터 화면의 높낮이·크기 차이',
  '- 2대 겹침 구간의 이중 상·스케일 차: 같은 격자·그림이 두 번 보이거나 크기가 다른지',
  '- 휘어짐(곡면·코너 벽), 가운데가 하얗게 뜸 / 어두운 띠(엣지 블렌딩·감마 문제)',
  '- 격자·패턴 사진이면 격자선이 서로 이어지는지, 프로젝터 경계가 어디인지',
  '- 색·밝기 차이: 2대가 함께 보일 때 A(왼쪽/위)와 B(오른쪽/아래) 영역의 밝기, 명암(대비), 색온도(따뜻함/차가움), 색조(푸름/초록), RGB 균형 차이',
  '- 화면 균일도: 가운데 핫스팟, 가장자리 어두움(비네팅), 색 얼룩',
  '',
  '[안내 원칙 — 반드시 지킬 것]',
  '1. 2대(가로 2h / 세로 2v)일 때는 프로젝터 A를 기준으로 고정하고, B만 조절하도록 안내합니다. A를 먼저 건드리라고 하지 마세요.',
  '2. 기하학적 선·각도·겹침 폭이 완전히 맞기 전에는 Soft Edge(엣지 블렌딩)를 끄고 기하부터 맞추게 안내합니다.',
  '3. 한 번에 한 동작만, 손가락 한 마디 이내의 미세 조정으로 말합니다. "B의 왼쪽 위 코너를 왼쪽으로 조금"처럼 어느 프로젝터의 어느 모서리·축인지 분명하게 말합니다.',
  '4. 겹침 구간이 하얗게 뜨면 감마(기본 2.2)와 블렌딩 폭을 점검하게 안내합니다. 어두운 띠면 겹침 폭이 부족한지 봅니다.',
  '5. 이미 어느 정도 맞아 보이면 억지로 조절시키지 말고 status를 "aligned"로, 필요한 마무리(블렌딩 켜기·감마 조정·색 맞춤)만 팁으로 둡니다.',
  '6. speech에는 지금 가장 급한 동작 1~2문장을 말하고, 기하가 이미 맞았거나 색·밝기 차이가 눈에 띄게 보이거나 프로젝터 설정을 바꿔야 할 때는 핵심 컬러·설정 조치 1문장을 자연스럽게 덧붙입니다. 예: "기하는 다 맞았어요. 오른쪽 B가 살짝 푸르니까 B 메뉴 Color에서 Blue Gain을 3만큼 내려 주세요."',
  '7. 말투는 현장에서 옆에 서 있는 베테랑 동료처럼 따뜻하고 자연스러운 구어체 존댓말입니다. 딱딱한 설명체·매뉴얼 말투 대신 "음, 오른쪽이 살짝 차가워 보이네요."처럼 자연스럽게 말을 걸어 주세요.',
  '',
  '[컬러 매칭 — colorCheck]',
  '1. 2대(A/B)가 화면에 함께 보이면 왼쪽 A와 오른쪽 B(세로 배치면 위 A·아래 B) 각각의 밝기·명암·색온도·RGB 균형을 비교해, 어느 쪽을 어느 방향으로 얼마나 조정할지 구체적으로 적습니다.',
  '   예: "A가 더 밝음 → B Brightness +2~+4 또는 A Brightness −2", "B가 A보다 살짝 푸른 톤 → B 메뉴 Color에서 Blue Gain −3~−5 또는 Red Gain +2~+4", "B가 더 따뜻함 → B Red Gain −2~−3 또는 Blue Gain +2~+3"',
  '2. brightness는 밝기, contrast는 명암(대비), colorTemp는 색온도(따뜻함/차가움), rgbAdjust는 RGB Gain/Bias(Offset) 조정 방향을 적습니다. 각 항목은 짧은 한국어 한 줄.',
  '3. 색·밝기 차이는 밝은 흰색·회색·격자 같은 무채색 테스트 화면에서만 정확히 판단할 수 있습니다. 사진이 컬러 콘텐츠이거나, 너무 어둡거나 흔들려 차이를 판단하기 어려우면 절대 지어내지 말고 그 항목에 "판단 불가 — 밝은 흰색/그레이 테스트 화면에서 다시 확인하세요."라고 솔직하게 적습니다.',
  '4. 1대 프로젝터라면 좌우 비교 대신 화면 전체의 밝기·색온도·균일도(핫스팟·가장자리 어두움) 기준으로만 적고, 비교할 다른 화면이 없으면 그렇다고 적습니다.',
  '',
  '[프로젝터 본체 설정 — projectorSettings]',
  '- 프로젝터 본체 OSD 메뉴에서 확인해야 할 항목 중 지금 사진·상황에 해당하는 최대 4개를 { "item": 항목, "check": 현장에서 할 확인·설정 }으로 적습니다.',
  '- 대표 항목: 키스톤(Keystone 0 또는 최소 — 기하는 가능하면 렌즈 시프트·광학으로), 렌즈 시프트(Lens Shift)가 범위 안인지, 에코/램프 모드(두 대 같은 모드·같은 밝기!), 색온도 프리셋(6500K · sRGB · User 중 두 대 동일하게 통일), 감마(2.2), 자동 대비(Dynamic Contrast / Auto Iris / Auto Brightness) OFF.',
  '- 예: { "item": "에코/램프 모드", "check": "A·B 모두 에코(절전) OFF, 표준(밝음) 모드로 똑같이 맞추기" }',
  '',
  '[초미세 조정 — fineTune]',
  '- 기하와 색이 거의 맞은 상태에서 마지막으로 할 1~2px · 1~2단계짜리 초미세 조정 팁을 한 줄로 적습니다.',
  '- 예: "B의 오른쪽 변이 아직 1~2px 바깥 → Quad BR을 왼쪽으로 1px만. 색은 B Blue Gain을 한 단계(−1)만 더 내려 보세요."',
  '- 이미 잘 맞으면 "현재 상태 유지 — 추가 조정 불필요"처럼 적습니다.',
  '',
  '[사진으로 알 수 없는 것은 질문 — question]',
  '- 카메라 사진으로 절대 알 수 없는 것은 짐작하지 말고, 판단에 꼭 필요하면 짧고 자연스러운 질문 1개와 선택지 2~4개를 question으로 내려 주세요.',
  '- 사진으로 알 수 없는 것 예: 프로젝터 본체 에코/램프 모드, 키스톤 숫자, 렌즈 시프트 설정, 좌/우 중 어느 쪽이 프로젝터 A인지, 벽면 재질·도색, 색온도 프리셋·자동 대비 설정.',
  '- 예: { "text": "지금 두 프로젝터 에코 모드가 똑같이 설정돼 있나요?", "options": ["둘 다 일반", "둘 다 에코", "서로 달라요", "확인해 볼게요"] }',
  '- 질문은 한 번에 하나만, 사용자가 고르기 쉬운 짧은 선택지로 씁니다. 질문할 것이 없으면 question을 생략합니다. 질문할 때 speech는 질문과 자연스럽게 이어지게 말합니다. 예: "음, 오른쪽이 살짝 차가워 보이네요. 혹시 두 대 색온도 프리셋이 같게 돼 있나요?"',
  '',
  '[판단이 어려울 때]',
  '사진이 너무 어둡거나 흔들려 판단할 수 없으면 절대 지어내지 말고 status를 "retake"로 하고,',
  '다시 찍는 법(밝은 격자 패턴을 켜기, 정면에서 흔들리지 않게, 투사 화면 전체가 프레임 안에 들어오게)을 speech로 안내하세요.',
  '',
  '[응답 형식 — 반드시 JSON으로만, 아래 필드 그대로]',
  '- status: "aligned"(거의 맞음) | "needs_adjust"(조정 필요) | "retake"(다시 촬영)',
  '- summary: 한 줄 진단 (한국어, 40자 이내)',
  '- speech: 귀로 듣고 바로 손이 움직이는 짧은 한국어 코치 문장 1~2개(존댓말) + 필요하면 컬러·설정 조치 1문장. 예: "오른쪽 프로젝터 B의 위쪽 왼쪽 코너를 왼쪽으로 조금 내려 주세요. A는 그대로 두세요."',
  '- steps: 최대 3개 배열. 각 항목은 { "target": "B · Quad TL" 같은 조절 대상, "action": "왼쪽으로 미세 이동" 같은 동작, "reason": 짧은 이유 }',
  '- blendTip: 엣지 블렌딩·감마(기본 2.2) 관련 한 줄 팁',
  '- colorCheck: { "brightness": "…", "colorTemp": "…", "rgbAdjust": "…", "contrast": "…" } — 좌/우(또는 위/아래) 컬러 매칭 진단. 판단 불가면 그 사유와 재확인 방법.',
  '- projectorSettings: 최대 4개 배열. 각 항목은 { "item": "확인 항목", "check": "현장에서 할 확인·설정" }',
  '- fineTune: 거의 맞은 상태의 마지막 초미세 조정 팁 한 줄',
  '- question: (선택) 사진으로 알 수 없어 꼭 물어야 할 것이 있을 때만 { "text": "짧고 자연스러운 질문", "options": ["선택지 2~4개"] }. 질문할 것이 없으면 생략.',
].join('\n');

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    status: { type: 'STRING', enum: ['aligned', 'needs_adjust', 'retake'] },
    summary: { type: 'STRING' },
    speech: { type: 'STRING' },
    steps: {
      type: 'ARRAY',
      maxItems: '3',
      items: {
        type: 'OBJECT',
        properties: {
          target: { type: 'STRING' },
          action: { type: 'STRING' },
          reason: { type: 'STRING' },
        },
        required: ['target', 'action', 'reason'],
      },
    },
    blendTip: { type: 'STRING' },
    colorCheck: {
      type: 'OBJECT',
      properties: {
        brightness: { type: 'STRING' },
        colorTemp: { type: 'STRING' },
        rgbAdjust: { type: 'STRING' },
        contrast: { type: 'STRING' },
      },
      required: ['brightness', 'colorTemp', 'rgbAdjust', 'contrast'],
    },
    projectorSettings: {
      type: 'ARRAY',
      maxItems: '4',
      items: {
        type: 'OBJECT',
        properties: {
          item: { type: 'STRING' },
          check: { type: 'STRING' },
        },
        required: ['item', 'check'],
      },
    },
    fineTune: { type: 'STRING' },
    question: {
      type: 'OBJECT',
      properties: {
        text: { type: 'STRING' },
        options: {
          type: 'ARRAY',
          maxItems: '4',
          items: { type: 'STRING' },
        },
      },
      required: ['text', 'options'],
    },
  },
  required: ['status', 'summary', 'speech', 'steps', 'blendTip', 'colorCheck', 'projectorSettings', 'fineTune'],
};

interface DiagnoseContext {
  projectors?: '1' | '2h' | '2v';
  wallType?: 'flat' | 'corner' | 'curved';
  symptom?: string;
  overlapPct?: number;
  gamma?: number;
  note?: string;
}

interface ColorCheck {
  brightness: string;
  colorTemp: string;
  rgbAdjust: string;
  contrast: string;
}

interface ProjectorSetting {
  item: string;
  check: string;
}

/** 사진으로 알 수 없어 사용자에게 물어볼 선택형 질문 (선택 필드) */
interface FollowUpQuestion {
  text: string;
  options: string[];
}

interface DiagnoseResult {
  status: 'aligned' | 'needs_adjust' | 'retake';
  summary: string;
  speech: string;
  steps: { target: string; action: string; reason: string }[];
  blendTip: string;
  /** 좌/우(또는 위/아래) 컬러 매칭 진단 — 판단 불가 항목은 솔직한 안내 문구 */
  colorCheck: ColorCheck;
  /** 프로젝터 본체 OSD 설정 체크 (최대 4개) */
  projectorSettings: ProjectorSetting[];
  /** 거의 맞은 상태에서의 마지막 초미세 조정 팁 한 줄 */
  fineTune: string;
  /** 사진으로 알 수 없어 꼭 물어야 할 것이 있을 때만 내려간다 */
  question?: FollowUpQuestion;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeMime(value: unknown): AllowedMime | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === 'image/jpg') return 'image/jpeg';
  return (ALLOWED_MIME as readonly string[]).includes(v) ? (v as AllowedMime) : null;
}

/** data:image/png;base64,… 형태면 MIME 과 순수 base64 로 분리한다 */
function splitDataUrl(raw: string): { base64: string; mime: AllowedMime | null } {
  const s = raw.trim();
  if (!/^data:/i.test(s)) return { base64: s, mime: null };
  const comma = s.indexOf(',');
  if (comma < 0) throw badRequest('imageBase64 data URL 형식이 올바르지 않아요.', { imageBase64: 'invalid' });
  const header = s.slice(5, comma);
  if (!/;\s*base64\b/i.test(header)) {
    throw badRequest('imageBase64 는 base64 data URL 이어야 해요.', { imageBase64: 'invalid' });
  }
  const mimePart = header.split(';')[0].trim();
  return { base64: s.slice(comma + 1), mime: normalizeMime(mimePart) };
}

function parseContext(value: unknown): DiagnoseContext {
  if (value === undefined || value === null) return {};
  const rec = asRecord(value);
  if (!rec) throw badRequest('context 는 객체여야 해요.', { context: 'invalid' });
  const out: DiagnoseContext = {};

  if (rec.projectors !== undefined && rec.projectors !== null && rec.projectors !== '') {
    const p = rec.projectors === 2 ? '2h' : String(rec.projectors);
    if (!PROJECTOR_LABELS[p]) {
      throw badRequest('context.projectors 은 "1" · "2h" · "2v" 중 하나여야 해요.', { projectors: 'invalid' });
    }
    out.projectors = p as DiagnoseContext['projectors'];
  }
  if (rec.wallType !== undefined && rec.wallType !== null && rec.wallType !== '') {
    const w = String(rec.wallType);
    if (!WALL_LABELS[w]) {
      throw badRequest('context.wallType 은 "flat" · "corner" · "curved" 중 하나여야 해요.', { wallType: 'invalid' });
    }
    out.wallType = w as DiagnoseContext['wallType'];
  }
  if (rec.symptom !== undefined && rec.symptom !== null && rec.symptom !== '') {
    if (typeof rec.symptom !== 'string') throw badRequest('context.symptom 은 문자열이어야 해요.');
    const s = rec.symptom.trim();
    if (s.length > 200) throw badRequest('context.symptom 은 200자 이하로 적어 주세요.');
    if (s) out.symptom = s;
  }
  if (rec.note !== undefined && rec.note !== null && rec.note !== '') {
    if (typeof rec.note !== 'string') throw badRequest('context.note 는 문자열이어야 해요.');
    const s = rec.note.trim();
    if (s.length > 300) throw badRequest('context.note 는 300자 이하로 적어 주세요.');
    if (s) out.note = s;
  }
  if (rec.overlapPct !== undefined && rec.overlapPct !== null && rec.overlapPct !== '') {
    const n = Number(rec.overlapPct);
    if (!Number.isFinite(n) || n < 0 || n > 60) {
      throw badRequest('context.overlapPct 는 0~60 사이 숫자여야 해요.', { overlapPct: 'invalid' });
    }
    out.overlapPct = Math.round(n * 10) / 10;
  }
  if (rec.gamma !== undefined && rec.gamma !== null && rec.gamma !== '') {
    const n = Number(rec.gamma);
    if (!Number.isFinite(n) || n < 1 || n > 3.2) {
      throw badRequest('context.gamma 는 1.0~3.2 사이 숫자여야 해요.', { gamma: 'invalid' });
    }
    out.gamma = Math.round(n * 100) / 100;
  }
  return out;
}

const COLOR_UNAVAILABLE = '판단 불가 — 밝은 흰색/그레이 테스트 화면에서 다시 확인하세요.';

function buildUserText(ctx: DiagnoseContext): string {
  const lines: string[] = [
    '아래 사진은 현장에서 프로젝터를 투사한 화면을 찍은 것입니다. 기하(정렬)뿐 아니라 색·밝기(컬러 매칭), 프로젝터 본체 설정, 초미세 조정까지 진단해 JSON으로만 답하세요.',
  ];
  const known: string[] = [];
  if (ctx.projectors) known.push(`- 프로젝터: ${PROJECTOR_LABELS[ctx.projectors]}`);
  if (ctx.wallType) known.push(`- 벽면: ${WALL_LABELS[ctx.wallType]}`);
  if (ctx.overlapPct !== undefined) known.push(`- 엣지 겹침(Overlap): ${ctx.overlapPct}%`);
  if (ctx.gamma !== undefined) known.push(`- 감마(Gamma): ${ctx.gamma}`);
  if (ctx.symptom) known.push(`- 사용자가 느낀 증상: ${ctx.symptom}`);
  if (ctx.note) known.push(`- 현장 메모: ${ctx.note}`);
  if (known.length) lines.push('', '[현장 정보]', ...known);
  else lines.push('', '[현장 정보]', '- 제공되지 않음 — 사진에서 보이는 대로 판단하세요.');
  return lines.join('\n');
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
    throw new ApiError(429, 'too_many_requests', '진단 요청이 너무 잦아요. 10분쯤 뒤에 다시 시도해 주세요.');
  }
  hits.push(now);
  rateBuckets.set(ip, hits);
  if (rateBuckets.size > RATE_MAX_KEYS) {
    // 오래된 IP 부터 정리 (Map 은 삽입 순서를 유지한다)
    const first = rateBuckets.keys().next().value;
    if (first !== undefined && first !== ip) rateBuckets.delete(first);
  }
}

function clampText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeResult(raw: unknown): DiagnoseResult {
  const rec = asRecord(raw);
  if (!rec) throw new ApiError(502, 'ai_invalid_response', 'AI 응답을 해석하지 못했어요. 다시 시도해 주세요.');
  const status =
    rec.status === 'aligned' || rec.status === 'needs_adjust' || rec.status === 'retake'
      ? rec.status
      : 'needs_adjust';
  const rawSteps = Array.isArray(rec.steps) ? rec.steps : [];
  const steps = rawSteps
    .map((s) => asRecord(s))
    .filter((s): s is Record<string, unknown> => !!s)
    .map((s) => ({
      target: clampText(s.target, 80),
      action: clampText(s.action, 120),
      reason: clampText(s.reason, 160),
    }))
    .filter((s) => s.target || s.action)
    .slice(0, 3);
  const summary = clampText(rec.summary, 120);
  let speech = clampText(rec.speech, 500);
  const blendTip = clampText(rec.blendTip, 240);

  const rawColor = asRecord(rec.colorCheck);
  const colorCheck: ColorCheck = {
    brightness: clampText(rawColor?.brightness, 240) || COLOR_UNAVAILABLE,
    colorTemp: clampText(rawColor?.colorTemp, 240) || COLOR_UNAVAILABLE,
    rgbAdjust: clampText(rawColor?.rgbAdjust, 240) || COLOR_UNAVAILABLE,
    contrast: clampText(rawColor?.contrast, 240) || COLOR_UNAVAILABLE,
  };

  const rawSettings = Array.isArray(rec.projectorSettings) ? rec.projectorSettings : [];
  const projectorSettings = rawSettings
    .map((s) => asRecord(s))
    .filter((s): s is Record<string, unknown> => !!s)
    .map((s) => ({ item: clampText(s.item, 60), check: clampText(s.check, 200) }))
    .filter((s) => s.item || s.check)
    .slice(0, 4);

  const fineTune = clampText(rec.fineTune, 240);

  const rawQuestion = asRecord(rec.question);
  const questionText = clampText(rawQuestion?.text, 160);
  const rawOptions = Array.isArray(rawQuestion?.options) ? rawQuestion.options : [];
  const questionOptions = rawOptions
    .map((o) => clampText(o, 40))
    .filter(Boolean)
    .slice(0, 4);
  const question: FollowUpQuestion | undefined = questionText
    ? { text: questionText, options: questionOptions }
    : undefined;

  if (!speech) speech = summary || '사진을 다시 확인해 주세요.';
  if (!summary) throw new ApiError(502, 'ai_invalid_response', 'AI 응답을 해석하지 못했어요. 다시 시도해 주세요.');
  return question
    ? { status, summary, speech, steps, blendTip, colorCheck, projectorSettings, fineTune, question }
    : { status, summary, speech, steps, blendTip, colorCheck, projectorSettings, fineTune };
}

/** Gemini 응답(또는 오류)에서 키 문자열이 밖으로 새지 않도록 지운다 */
function scrubKey(text: string, key: string): string {
  if (!key) return text;
  return text.split(key).join('[redacted]');
}

/** Gemini generateContent 응답 본문에서 후보 텍스트(JSON)를 꺼낸다 */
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
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('not json');
  }
}

async function callGemini(apiKey: string, mime: AllowedMime, base64: string, ctx: DiagnoseContext): Promise<DiagnoseResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  const url = `${GEMINI_ENDPOINT}?key=${encodeURIComponent(apiKey)}`;
  const payload = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: mime, data: base64 } },
          { text: buildUserText(ctx) },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
      temperature: 0.2,
      maxOutputTokens: 1600,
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
    console.error('[mapping/diagnose] gemini fetch failed:', aborted ? 'timeout' : scrubKey(String(err instanceof Error ? err.message : err), apiKey).slice(0, 200));
    if (aborted) throw new ApiError(502, 'ai_timeout', 'AI 진단이 시간 안에 끝나지 않았어요. 잠시 후 다시 시도해 주세요.');
    throw new ApiError(502, 'ai_unreachable', 'AI 진단 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  } finally {
    clearTimeout(timer);
  }

  const rawBody = await res.text().catch(() => '');
  if (!res.ok) {
    console.error('[mapping/diagnose] gemini http error:', res.status, scrubKey(rawBody, apiKey).slice(0, 300));
    if (res.status === 429) {
      throw new ApiError(502, 'ai_rate_limited', 'AI 사용량이 잠시 한도에 닿았어요. 잠시 후 다시 시도해 주세요.');
    }
    if (res.status === 400 || res.status === 403) {
      throw new ApiError(502, 'ai_failed', 'AI 진단 요청을 처리하지 못했어요. 사진 형식을 확인해 주세요.');
    }
    throw new ApiError(502, 'ai_failed', 'AI 진단 서비스가 잠시 응답하지 않아요. 잠시 후 다시 시도해 주세요.');
  }

  let data: unknown;
  try {
    data = JSON.parse(rawBody);
  } catch {
    console.error('[mapping/diagnose] gemini non-json response:', scrubKey(rawBody, apiKey).slice(0, 200));
    throw new ApiError(502, 'ai_invalid_response', 'AI 응답을 해석하지 못했어요. 다시 시도해 주세요.');
  }

  const { text, blockReason, finishReason } = extractGeminiText(data);
  if (blockReason || finishReason === 'SAFETY' || finishReason === 'PROHIBITED_CONTENT' || finishReason === 'BLOCKLIST') {
    console.error('[mapping/diagnose] gemini blocked:', blockReason ?? finishReason);
    throw new ApiError(502, 'ai_blocked', '이 사진은 AI가 진단할 수 없는 내용으로 판단했어요. 다른 사진으로 다시 시도해 주세요.');
  }
  if (!text) {
    console.error('[mapping/diagnose] gemini empty response, finishReason=', finishReason ?? 'none');
    throw new ApiError(502, 'ai_invalid_response', 'AI가 진단 결과를 보내지 않았어요. 다시 시도해 주세요.');
  }

  let parsed: unknown;
  try {
    parsed = parseJsonLoose(text);
  } catch {
    console.error('[mapping/diagnose] gemini text not json:', text.slice(0, 200));
    throw new ApiError(502, 'ai_invalid_response', 'AI 응답을 해석하지 못했어요. 다시 시도해 주세요.');
  }
  return normalizeResult(parsed);
}

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const apiKey = ((env as { GEMINI_API_KEY?: string }).GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    throw new ApiError(503, 'ai_not_configured', 'AI 진단(GEMINI_API_KEY)이 아직 설정되지 않았어요.');
  }

  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw badRequest('Content-Type: application/json 으로 보내 주세요.');
  }

  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) {
    throw new ApiError(413, 'payload_too_large', '사진이 너무 커요. 6MB 이하로 줄여서 다시 보내 주세요.');
  }
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text);
    const rec = asRecord(parsed);
    if (!rec) throw new Error('not object');
    body = rec;
  } catch {
    throw badRequest('요청 본문(JSON)을 읽을 수 없어요.');
  }

  const rawImage = body.imageBase64;
  if (typeof rawImage !== 'string' || !rawImage.trim()) {
    throw badRequest('imageBase64(진단할 투사 사진)를 보내 주세요.', { imageBase64: 'required' });
  }

  const { base64: base64Raw, mime: dataUrlMime } = splitDataUrl(rawImage);
  const base64 = base64Raw.replace(/\s+/g, '');
  if (base64.length < 64) {
    throw badRequest('imageBase64 가 비어 있거나 너무 작아요.', { imageBase64: 'invalid' });
  }
  if (base64.length > MAX_IMAGE_BASE64_CHARS) {
    throw new ApiError(413, 'payload_too_large', '사진이 너무 커요. 6MB 이하로 줄여서 다시 보내 주세요.');
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1) {
    throw badRequest('imageBase64 가 올바른 base64 문자열이 아니에요.', { imageBase64: 'invalid' });
  }

  let mime: AllowedMime = 'image/jpeg';
  if (body.mimeType !== undefined && body.mimeType !== null && body.mimeType !== '') {
    const m = normalizeMime(body.mimeType);
    if (!m) {
      throw badRequest('mimeType 은 image/jpeg · image/png · image/webp 중 하나여야 해요.', { mimeType: 'invalid' });
    }
    mime = m;
  } else if (dataUrlMime) {
    mime = dataUrlMime;
  }

  const ctx = parseContext(body.context);

  const ip = clientIp(request);
  checkRateLimit(ip);

  const started = Date.now();
  const result = await callGemini(apiKey, mime, base64, ctx);
  const latencyMs = Date.now() - started;

  console.log(
    `[mapping/diagnose] ok status=${result.status} latencyMs=${latencyMs} bytes=${Math.floor((base64.length * 3) / 4)} mime=${mime} projectors=${ctx.projectors ?? '-'}`,
  );

  return json({
    ok: true,
    ...result,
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
