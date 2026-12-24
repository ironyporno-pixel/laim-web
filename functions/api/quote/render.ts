/**
 * POST /api/quote/render
 *  - body: JSON { prompt: string, width?: number, height?: number }
 *  - Workers AI 이미지 모델로 공간 무드 'After' 실사 이미지를 만든다
 *  - 반환: 항상 HTTP 200 JSON — { ok:true, image:'data:image/...;base64,...' } 또는 { ok:false, error }
 */

import { json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

function bytesToBase64(bytes: Uint8Array): string {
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

async function toDataUrl(res: unknown, fallbackType: string): Promise<string> {
  if (!res) return '';
  if (typeof res === 'string') {
    if (res.indexOf('data:image/') === 0) return res;
    return 'data:' + fallbackType + ';base64,' + res;
  }
  const o = res as { image?: string; arrayBuffer?: () => Promise<ArrayBuffer>; body?: unknown; mimeType?: string };
  if (typeof o.image === 'string' && o.image) {
    return o.image.indexOf('data:image/') === 0 ? o.image : 'data:image/jpeg;base64,' + o.image;
  }
  if (typeof o.arrayBuffer === 'function') {
    const buf = new Uint8Array(await o.arrayBuffer());
    if (buf.byteLength) return 'data:' + (o.mimeType || fallbackType) + ';base64,' + bytesToBase64(buf);
  }
  if (res instanceof Uint8Array && res.byteLength) {
    return 'data:' + fallbackType + ';base64,' + bytesToBase64(res);
  }
  return '';
}

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  try {
    const ai = (env as unknown as { AI?: AiBinding }).AI;
    if (!ai) return json({ ok: false, code: 'ai_unavailable', error: '이미지 생성이 아직 준비되지 않았어요.' });

    let body: { prompt?: string } = {};
    try { body = (await request.json()) as { prompt?: string }; } catch (e) { body = {}; }
    const prompt = String(body.prompt || '').trim().slice(0, 900);
    if (!prompt) return json({ ok: false, code: 'empty_prompt', error: '만들 이미지 설명이 비어 있어요.' });

    const attempts: { model: string; input: Record<string, unknown>; type: string }[] = [
      { model: '@cf/black-forest-labs/flux-1-schnell', input: { prompt, steps: 4, seed: Math.floor(Math.random() * 100000) }, type: 'image/jpeg' },
      { model: '@cf/stabilityai/stable-diffusion-xl-base-1.0', input: { prompt, width: 1024, height: 768 }, type: 'image/png' },
      { model: '@cf/bytedance/stable-diffusion-xl-lightning', input: { prompt, width: 1024, height: 768 }, type: 'image/png' },
      { model: '@cf/stabilityai/stable-diffusion-3.5-large', input: { prompt, width: 1024, height: 768 }, type: 'image/png' },
    ];

    let url = '';
    let lastErr = '';
    for (const a of attempts) {
      try {
        const res = await ai.run(a.model, a.input);
        url = await toDataUrl(res, a.type);
        if (url) { console.log('[quote/render] used', a.model); break; }
      } catch (err) {
        const msg = a.model.split('/').pop() + ': ' + (err instanceof Error ? err.message : String(err));
        lastErr = lastErr ? lastErr + ' | ' + msg : msg;
      }
    }

    if (!url) {
      console.error('[quote/render] all models failed', lastErr);
      return json({ ok: false, code: 'render_failed', error: '이미지를 만들지 못했어요. (' + lastErr.slice(0, 80) + ')' });
    }
    return json({ ok: true, image: url });
  } catch (err) {
    return json({ ok: false, code: 'render_failed', error: '이미지를 만들다 문제가 생겼어요. (' + (err instanceof Error ? err.message : String(err)).slice(0, 80) + ')' });
  }
};
