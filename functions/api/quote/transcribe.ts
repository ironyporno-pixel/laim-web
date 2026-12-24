/**
 * POST /api/quote/transcribe
 *  - body: 원시 오디오 바이트 (m4a/mp3/wav/webm)  ·  최대 24MB
 *  - 1단계: Workers AI @cf/openai/whisper-large-v3-turbo 로 받아쓰기
 *  - 2단계: 받아쓴 글을 견적 스튜디오의 '상담 메모' 형식으로 정리(Workers AI LLM)
 *  - 반환: 항상 HTTP 200 JSON — { ok:true, transcript, memo } 또는 { ok:false, error }
 */

import { json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

const MAX_BYTES = 24 * 1024 * 1024;
const ASR_MODEL = '@cf/openai/whisper-large-v3-turbo';
const LLM_MODEL = '@cf/meta/llama-3.3-70b-instruct-sd';

const MEMO_PROMPT = [
  '너는 인테리어 상담 녹음을 상담 메모로 정리하는 조수다.',
  '아래 받아쓴 글을 읽고, 견적 프로그램이 읽을 수 있는 상담 메모로만 다시 써라.',
  '',
  '출력 형식(이 줄들만, 다른 말·설명·제목·목록 기호 금지):',
  '현장: (현장·단지·동호수, 없으면 생략)',
  '평형: (평수·타입·면적, 없으면 생략)',
  '컨셉: (디자인 컨셉, 없으면 생략)',
  '공사 기간: (시작~끝 날짜와 주수, 없으면 생략)',
  '(빈 줄 하나)',
  '상담 내용 요약 두세 문장. 철거·창호·설비·방수·목공·전기·조명·타일·욕실·도배·필름·마루·주방·가구 같은 공정별 금액은 "철거 320만원", "목공 1,050만원" 처럼 원문에 나온 숫자 그대로 적어라.',
  '총 견적: 원문에 있으면 "총 견적은 6,320만원 선이며 VAT 별도" 처럼 적어라.',
  '(빈 줄 하나)',
  '고민: 확정되지 않은 사항이 있으면 "고민: a, b, c" 형식으로 적어라.',
  '',
  '원문에 없는 숫자나 사실은 지어내지 마라. 말하지 않은 항목은 빼라.',
].join('\n');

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

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  try {
    const ai = (env as unknown as { AI?: AiBinding }).AI;
    if (!ai) return json({ ok: false, code: 'ai_unavailable', error: '음성 인식이 아직 준비되지 않았어요.' });

    const buf = await request.arrayBuffer();
    if (!buf || buf.byteLength < 256) {
      return json({ ok: false, code: 'empty_audio', error: '오디오 파일이 비어 있어요.' });
    }
    if (buf.byteLength > MAX_BYTES) {
      return json({ ok: false, code: 'too_large', error: '파일이 너무 커요. 24MB 이하로 나눠 올려 주세요.' });
    }

    const base64 = toBase64(new Uint8Array(buf));

    let transcript = '';
    try {
      const res = (await ai.run(ASR_MODEL, {
        audio: base64,
        task: 'transcribe',
        language: 'ko',
      })) as { text?: string } | string;
      transcript = (typeof res === 'string' ? res : res && res.text ? res.text : '').trim();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return json({ ok: false, code: 'asr_failed', error: '음을 글로 바꾸지 못했어요. 녹음 파일을 확인해 주세요. (' + msg.slice(0, 80) + ')' });
    }
    if (!transcript) {
      return json({ ok: true, transcript: '', memo: '', note: '음성이 거의 들리지 않았어요. 다시 녹음해 주세요.' });
    }

    let memo = '';
    try {
      const llm = (await ai.run(LLM_MODEL, {
        messages: [
          { role: 'system', content: MEMO_PROMPT },
          { role: 'user', content: transcript },
        ],
        temperature: 0.1,
        max_tokens: 900,
      })) as { response?: string; choices?: { message?: { content?: string } }[] } | string;
      if (typeof llm === 'string') memo = llm;
      else if (llm && llm.response) memo = llm.response;
      else if (llm && llm.choices && llm.choices[0] && llm.choices[0].message) memo = llm.choices[0].message.content || '';
      memo = memo.trim();
    } catch (err) {
      console.error('[quote/transcribe] LLM failed', err instanceof Error ? err.message : String(err));
    }
    memo = memo.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim();

    return json({ ok: true, transcript, memo: memo || transcript });
  } catch (err) {
    return json({ ok: false, code: 'transcribe_failed', error: '음성 변환 중 문제가 생겼어요. (' + (err instanceof Error ? err.message : String(err)).slice(0, 80) + ')' });
  }
};
