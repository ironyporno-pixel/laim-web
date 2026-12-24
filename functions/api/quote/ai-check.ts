import { ApiError, json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  const e = env as unknown as Record<string, unknown>;
  return json({ ok: true, keys: Object.keys(e), hasAI: !!e.AI, aiType: typeof e.AI });
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const e = env as unknown as Record<string, unknown>;
  const ai = e.AI as { run?: (m: string, i: Record<string, unknown>) => Promise<unknown> } | undefined;
  const url = new URL(request.url);
  const step = url.searchParams.get('step') || 'asr';
  const steps: string[] = [];
  if (step === 'throw') throw new ApiError(502, 'test_throw', '테스트 오류입니다.');
  try {
    if (step === 'llm') {
      const out = await ai!.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
        messages: [
          { role: 'system', content: '받아쓴 인테리어 상담을 상담 메모 형식으로 정리한다.' },
          { role: 'user', content: '철거는 320만원, 목공은 1050만원, 총 4000만원입니다. 현장은 잠실 주공 502동 1403호요.' },
        ],
        temperature: 0.1,
        max_tokens: 400,
      });
      return json({ ok: true, steps, out });
    }
    const buf = await request.arrayBuffer();
    steps.push('buf:' + buf.byteLength);
    const bytes = new Uint8Array(buf);
    let binary = '';
    const CHUNK = 0x4000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
      let part = '';
      for (let j = 0; j < slice.length; j++) part += String.fromCharCode(slice[j]);
      binary += part;
    }
    const b64 = btoa(binary);
    steps.push('b64:' + b64.length);
    const out = await ai!.run('@cf/openai/whisper-large-v3-turbo', { audio: b64, task: 'transcribe', language: 'ko' });
    return json({ ok: true, steps, out });
  } catch (err) {
    return json({ ok: false, steps, err: err instanceof Error ? err.message : String(err) });
  }
};
