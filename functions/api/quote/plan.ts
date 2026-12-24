/**
 * POST /api/quote/plan
 *  - body: 원시 이미지 바이트 (jpg/png/webp)  ·  최대 8MB
 *  - Workers AI 비전 모델로 평면도·도면을 읽어 견적 스튜디오의 '상담 메모' 형식으로 정리
 *  - 반환: 항상 HTTP 200 JSON — { ok:true, memo } 또는 { ok:false, error }
 */

import { json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

const MAX_BYTES = 8 * 1024 * 1024;

const PLAN_PROMPT = [
  '너는 인테리어 상담을 돕는 도면 읽기 조수다. 첨부한 평면도·도면 이미지를 보고, 견적 프로그램이 읽는 상담 메모 형식으로만 한국어로 적어라.',
  '',
  '출력 형식(이 줄들만, 다른 말·설명·제목·목록 기호 금지. 보이지 않으면 그 줄은 빼라):',
  '평형: (이미지에 적힌 평수·전용면적·타입. 예: 34평 C타입, 전용 112㎡)',
  '구조: (보이는 방 개수와 이름. 예: 거실 1, 침실 3, 욕실 2, 주방·식당, 현관, 베란다)',
  '도면 메모: (바뀐 벽·확장·철거해도 되는 벽·수납 위치처럼 견적에 영향을 주는 점은 짧게)',
  '(빈 줄 하나)',
  '이 평면도 기준으로 보이는 공간을 각각 한 줄로 정리: 거실·주방·침실·욕실·현관·베란다의 특징을 한두 줄씩. 크기·벽·창 위치가 잘 보이면 적어라.',
  '',
  '이미지에 없는 숫자나 사실은 지어내지 마라. 치수·면적은 이미지에 숫자가 보일 때만 적어라.',
].join('\n');

const SYS_PROMPT = 'You read architectural floor plans. You answer in Korean, and output only the requested memo lines.';

interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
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

function pickText(res: unknown): string {
  if (!res) return '';
  if (typeof res === 'string') return res;
  const o = res as { response?: string; description?: string; choices?: { message?: { content?: string } }[] };
  if (o.response) return o.response;
  if (o.description) return o.description;
  if (o.choices && o.choices[0] && o.choices[0].message) return o.choices[0].message.content || '';
  return '';
}

function imageMessages(dataUrl: string) {
  return [
    { role: 'system', content: SYS_PROMPT },
    {
      role: 'user',
      content: [
        { type: 'text', text: PLAN_PROMPT_SAFE() },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
    },
  ];
}
function PLAN_PROMPT_SAFE() { return PLAN_PROMPT; }

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  try {
    const ai = (env as unknown as { AI?: AiBinding }).AI;
    if (!ai) return json({ ok: false, code: 'ai_unavailable', error: '도면 분석이 아직 준비되지 않았어요.' });

    const buf = await request.arrayBuffer();
    if (!buf || buf.byteLength < 256) {
      return json({ ok: false, code: 'empty_image', error: '이미지 파일이 비어 있어요.' });
    }
    if (buf.byteLength > MAX_BYTES) {
      return json({ ok: false, code: 'too_large', error: '이미지가 너무 커요. 8MB 이하로 올려 주세요.' });
    }

    const type = (request.headers.get('Content-Type') || 'image/jpeg').split(';')[0].trim() || 'image/jpeg';
    const base64 = toBase64(new Uint8Array(buf));
    const dataUrl = 'data:' + type + ';base64,' + base64;
    const bare = base64;

    // 비전 모델을 차례로 시도한다 (계정에서 약관 동의가 필요한 모델은 건너뛴다).
    const attempts: { model: string; input: Record<string, unknown> }[] = [
      { model: '@cf/google/gemma-3-12b-it', input: { messages: imageMessages(dataUrl), max_tokens: 900, temperature: 0.1 } },
      { model: '@cf/mistralai/mistral-small-3.1-24b-instruct', input: { messages: imageMessages(dataUrl), max_tokens: 900, temperature: 0.1 } },
      { model: '@cf/llava-hf/llava-1.5-7b-hf', input: { image: bare, prompt: PLAN_PROMPT, max_tokens: 600 } },
      { model: '@cf/meta/llama-3.2-11b-vision-instruct', input: { messages: imageMessages(dataUrl), max_tokens: 900, temperature: 0.1 } },
    ];

    let text = '';
    let lastErr = '';
    for (const a of attempts) {
      try {
        const res = await ai.run(a.model, a.input);
        text = pickText(res).trim();
        if (text) { console.log('[quote/plan] used', a.model); break; }
      } catch (err) {
        lastErr = a.model.split('/').pop() + ': ' + (err instanceof Error ? err.message : String(err));
      }
    }

    text = String(text || '').replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim();

    if (!text) {
      console.error('[quote/plan] vision failed', lastErr);
      return json({ ok: false, code: 'vision_failed', error: '도면을 읽지 못했어요. 사진이 선명한지 확인해 주세요.' });
    }
    return json({ ok: true, memo: text });
  } catch (err) {
    return json({ ok: false, code: 'plan_failed', error: '도면 분석 중 문제가 생겼어요. (' + (err instanceof Error ? err.message : String(err)).slice(0, 80) + ')' });
  }
};
