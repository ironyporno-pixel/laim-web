import assert from 'node:assert/strict';
import worker from '../ws/src/index.js';

assert.equal(typeof worker.scheduled, 'function', 'scheduled handler exists');

// 1) 만료 2건 → R2 삭제 + D1 행 삭제
{
  const deletedKeys = [];
  const rowDeletes = [];
  const rows = [
    { id: 'cm_a', r2_key: 'chat/room1/cm_a.mp4' },
    { id: 'cm_b', r2_key: 'chat/room1/cm_b.mp4' },
  ];
  const env = {
    CHAT_MEDIA: { delete: async (k) => { deletedKeys.push(k); } },
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              all: async () => {
                assert.ok(sql.includes('chat_media') && sql.includes('expires_at <= ?'));
                if (sql.startsWith('SELECT')) return { results: rows.splice(0) };
                return { results: [] };
              },
              run: async () => { rowDeletes.push(args[0]); return {}; },
            };
          },
        };
      },
    },
  };
  await worker.scheduled({}, env, {});
  assert.deepEqual(deletedKeys, ['chat/room1/cm_a.mp4', 'chat/room1/cm_b.mp4']);
  assert.deepEqual(rowDeletes, ['cm_a', 'cm_b']);
}

// 2) R2 바인딩 없음(미활성) → 아무 일도 하지 않고 조용히 끝
{
  let touched = false;
  const env = { DB: { prepare() { touched = true; throw new Error('should not query'); } } };
  await worker.scheduled({}, env, {});
  assert.equal(touched, false);
}

// 3) R2 삭제 실패한 행은 남겨 두고(다음 cron 재시도) 나머지는 정리
{
  const rowDeletes = [];
  const rows = [
    { id: 'cm_fail', r2_key: 'chat/r/cm_fail.mp4' },
    { id: 'cm_ok', r2_key: 'chat/r/cm_ok.mp4' },
  ];
  const env = {
    CHAT_MEDIA: { delete: async (k) => { if (k.includes('fail')) throw new Error('r2 down'); } },
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              all: async () => ({ results: sql.startsWith('SELECT') ? rows.splice(0) : [] }),
              run: async () => { rowDeletes.push(args[0]); return {}; },
            };
          },
        };
      },
    },
  };
  await worker.scheduled({}, env, {});
  assert.deepEqual(rowDeletes, ['cm_ok']);
}

console.log('PASS chat_media scheduled sweep (3/3)');
