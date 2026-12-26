// 실행: node --test tests/splat-reap-cron.test.mjs
// laim-ws Worker 의 scheduled() 핸들러 — 매분 3D GPU 유휴 자동 끄기(reap) 를 부르는지 확인
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'ws', 'src', 'index.js'), 'utf8');
// ws/ 에 package.json 이 없어 .js 가 CJS 로 해석된다 — ESM data URL 로 읽는다
const mod = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
const worker = mod.default;

test('scheduled() 가 기본 주소 POST https://laim.co.kr/api/splat/server/reap 을 부른다', async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers });
    return new Response('{}', { status: 200 });
  };
  try {
    await worker.scheduled({ cron: '* * * * *' }, {}, {});
  } finally {
    globalThis.fetch = orig;
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://laim.co.kr/api/splat/server/reap');
  assert.equal(calls[0].method, 'POST');
});

test('SPLAT_REAP_URL 이 있으면 그 주소를 쓴다', async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(url);
    return new Response('{}', { status: 200 });
  };
  try {
    await worker.scheduled({}, { SPLAT_REAP_URL: 'http://127.0.0.1:9999/reap' }, {});
  } finally {
    globalThis.fetch = orig;
  }
  assert.deepEqual(calls, ['http://127.0.0.1:9999/reap']);
});

test('fetch 가 실패해도 scheduled() 는 throw 하지 않는다 (다음 분에 다시 시도)', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('network down');
  };
  try {
    await worker.scheduled({}, {}, {});
  } finally {
    globalThis.fetch = orig;
  }
});

test('non-ok 응답도 throw 하지 않는다', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response('nope', { status: 503 });
  try {
    await worker.scheduled({}, {}, {});
  } finally {
    globalThis.fetch = orig;
  }
});
