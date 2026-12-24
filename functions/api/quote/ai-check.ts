import { json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  const e = env as unknown as Record<string, unknown>;
  return json({ ok: true, keys: Object.keys(e), hasAI: !!e.AI, aiType: typeof e.AI });
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const e = env as unknown as Record<string, unknown>;
  const ai = e.AI as { run?: (m: string, i: Record<string, unknown>) => Promise<unknown> } | undefined;
  const steps: string[] = [];
  try {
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
    steps.push('bin:' + binary.length);
    const b64 = btoa(binary);
    steps.push('b64:' + b64.length);
    const out = await ai!.run('@cf/openai/whisper-large-v3-turbo', {
      audio: b64,
      task: 'transcribe',
      language: 'ko',
    });
    return json({ ok: true, steps, out });
  } catch (err) {
    return json({ ok: false, steps, err: err instanceof Error ? err.message : String(err) });
  }
};
