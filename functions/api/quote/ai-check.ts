import { json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  const e = env as unknown as Record<string, unknown>;
  return json({ ok: true, keys: Object.keys(e), hasAI: !!e.AI, aiType: typeof e.AI });
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const e = env as unknown as Record<string, unknown>;
  const ai = e.AI as { run?: (m: string, i: Record<string, unknown>) => Promise<unknown> } | undefined;
  try {
    const buf = await request.arrayBuffer();
    const out = await ai.run!('@cf/openai/whisper-large-v3-turbo', {
      audio: btoa(String.fromCharCode(...new Uint8Array(buf).slice(0, 0)) + '' ) || '',
      task: 'transcribe',
      language: 'ko',
    });
    return json({ ok: true, out });
  } catch (err) {
    return json({ ok: false, err: err instanceof Error ? err.message : String(err) });
  }
};
