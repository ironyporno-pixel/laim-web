#!/usr/bin/env python3
"""GPU ready 뒤 서버 자동 commit · ready 상태 저장 · 기동 중 업로드 TTL 연장 — 로컬 통합 검증

실행 (tests/splat-autocommit-runlocal.sh 가 띄운다):
  SPLAT_TEST_BASE=http://127.0.0.1:8797 SPLAT_TEST_MOCK=http://127.0.0.1:8898 \
  SPLAT_TEST_PERSIST=/workspace/tmp/splat-autocommit-persist python3 tests/splat-autocommit-api-test.py

검증:
  A. GPU 가 ready 인데 활성 잡이 없을 때 reap → splat_server 에 state=ready · ready_at 저장 (전엔 starting · null)
  B. open 스테이징(사진 3장 · 로그인 회원)을 서버가 대신 commit → 잡 queued · owner_user_id 물려받음 · 완성 알림
     · 다음 reap 은 재제출 안 함 · 앱의 늦은 commit 은 같은 job_id duplicate
  C. 자동 commit 이 GPU 500 으로 실패 → 스테이징 청소 · 앱 commit 은 404 upload_not_found (앱은 기기 프레임으로 재업로드)
  D. 자동 commit 이 429 busy → 잠금만 풀고 스테이징 유지 → 다음 reap 에 다시 제출
  E. 기동 중 reap → 만료 전 열린 업로드 만료를 기동 임대 끝 + 5분까지 연장 · 이미 만료된 세션은 되살리지 않고 자동 commit 대상에서도 뺌
  F. 다른 commit(서버 자동 commit)이 최근 잠금을 잡고 있으면 잠깐 기다렸다가 duplicate 202 / 끝나지 않으면 409
"""
import glob
import json
import os
import sqlite3
import threading
import time
import urllib.error
import urllib.request
import uuid

BASE = os.environ.get('SPLAT_TEST_BASE', 'http://127.0.0.1:8797')
MOCK = os.environ.get('SPLAT_TEST_MOCK', 'http://127.0.0.1:8898')
PERSIST = os.environ.get('SPLAT_TEST_PERSIST', '/workspace/tmp/splat-autocommit-persist')

RESULTS = []


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ((' :: ' + str(detail)[:600]) if detail != '' else ''))


def req(method, url, body=None, headers=None, raw=None, timeout=90):
    h = dict(headers or {})
    data = None
    if raw is not None:
        data = raw
    elif body is not None:
        data = json.dumps(body).encode('utf-8')
        h.setdefault('Content-Type', 'application/json')
    r = urllib.request.Request(url, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as res:
            return res.status, dict(res.headers), res.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def api(method, path, body=None, raw=None, ctype=None, token=None):
    h = {'Accept': 'application/json'}
    if ctype:
        h['Content-Type'] = ctype
    if token:
        h['Authorization'] = 'Bearer ' + token
    status, headers, data = req(method, BASE + path, body=body, raw=raw, headers=h)
    try:
        parsed = json.loads(data.decode('utf-8')) if data else None
    except Exception:
        parsed = None
    return status, parsed, data


def ctl_state(**patch):
    s, _, _ = req('POST', MOCK + '/__control/state', body=patch)
    assert s == 200, 'control state failed %s' % s


def ctl_calls():
    s, _, data = req('GET', MOCK + '/__control/calls')
    return json.loads(data.decode('utf-8'))


def ctl_reset():
    req('POST', MOCK + '/__control/reset')


def jpeg(i):
    return b'\xff\xd8\xff\xe0' + (bytes([65 + (i % 26)]) * (200 + i * 37)) + b'\xff\xd9'


def multipart_frames(items):
    boundary = '----laimupload' + uuid.uuid4().hex
    parts = []
    for idx, data in items:
        parts.append(
            (
                '--%s\r\nContent-Disposition: form-data; name="images"; filename="frame_%04d.jpg"\r\n'
                'Content-Type: image/jpeg\r\n\r\n' % (boundary, idx)
            ).encode()
            + data
            + b'\r\n'
        )
    parts.append(('--%s--\r\n' % boundary).encode())
    return b''.join(parts), 'multipart/form-data; boundary=%s' % boundary


def db_file():
    paths = [
        p for p in glob.glob(os.path.join(PERSIST, 'v3', 'd1', 'miniflare-D1DatabaseObject', '*.sqlite'))
        if not p.endswith('metadata.sqlite')
    ]
    if not paths:
        raise SystemExit('D1 sqlite not found under ' + PERSIST)
    return paths[0]


def q(sql, args=()):
    con = sqlite3.connect(db_file(), timeout=15)
    con.row_factory = sqlite3.Row
    rows = con.execute(sql, args).fetchall()
    con.close()
    return [dict(r) for r in rows]


def q1(sql, args=()):
    rows = q(sql, args)
    return rows[0] if rows else None


def db_exec(sql, args=()):
    con = sqlite3.connect(db_file(), timeout=15)
    try:
        con.execute(sql, args)
        con.commit()
    finally:
        con.close()


def now_ms():
    return int(time.time() * 1000)


def register(phone, name):
    st, js, _ = api('POST', '/api/auth/register', body={'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and (js or {}).get('ok'), 'register: %s %s' % (st, js)
    row = q1('SELECT id FROM users WHERE phone = ?', (phone,))
    return {'token': js['token'], 'id': row['id'], 'name': name}


def make_upload(token, frames):
    """uploads 시작 → chunk → (commit 결과, upload_id) — commit 은 부르지 않는다"""
    st, js, _ = api('POST', '/api/splat/uploads', body={'quality': 'standard'}, token=token)
    assert st == 200, 'uploads: %s %s' % (st, js)
    uid = js['upload_id']
    body, ct = multipart_frames([(i, jpeg(i)) for i in range(1, frames + 1)])
    st, js, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid, raw=body, ctype=ct, token=token)
    assert st == 200, 'chunk: %s %s' % (st, js)
    return uid


def main():
    ctl_reset()
    ctl_state(gateway_ready=False, group_status='stopped', jobs_fail=False, jobs_busy=False)
    user = register('01090000021', '자동커밋소유자')

    # ════════════ A. ready 인데 활성 잡 없음 → reap 이 ready · ready_at 를 D1 에 남긴다 ════════════
    ctl_state(gateway_ready=False, group_status='pending')
    st, j, _ = api('POST', '/api/splat/server/wake')
    row0 = q1('SELECT state, ready_at FROM splat_server WHERE id = 1')
    check('A1 기동 중(starting) — splat_server state starting · ready_at NULL',
          st == 200 and j.get('state') == 'starting' and row0 is not None and row0['state'] == 'starting' and row0['ready_at'] is None,
          (st, j, row0))

    ctl_state(gateway_ready=True, group_status='running')
    ctl_reset()
    st, j, _ = api('POST', '/api/splat/server/reap')
    row1 = q1('SELECT state, ready_at, lease_until, stop_requested_at FROM splat_server WHERE id = 1')
    t = now_ms()
    check('A2 ready 인데 활성 잡 없음 → reap 이 D1 에 state=ready · ready_at 저장 (kept lease_active · 유휴 stop 안 함)',
          st == 200 and j.get('action') == 'kept' and j.get('reason') == 'lease_active' and j.get('state') == 'ready'
          and row1['state'] == 'ready' and row1['ready_at'] is not None and abs(row1['ready_at'] - t) < 30000
          and row1['lease_until'] > t and ctl_calls().get('stop') == 0,
          (st, j, row1))

    # ════════════ B. open 스테이징을 서버가 대신 commit — 앱이 백그라운드여도 잡이 시작된다 ════════════
    ctl_state(gateway_ready=False, group_status='running', jobs_fail=False, jobs_busy=False)
    st, j, _ = api('POST', '/api/splat/uploads', body={'quality': 'standard'}, token=user['token'])
    uid = (j or {}).get('upload_id', '')
    check('B1 기동 중(starting) 로그인 토큰으로 POST uploads → 200 · server_state starting · upload_id 24hex',
          st == 200 and len(uid) == 24 and j.get('server_state') == 'starting', (st, j))
    row = q1('SELECT owner_user_id, state, frame_count FROM splat_uploads WHERE upload_id = ?', (uid,))
    check('B2 업로드 세션에 주인(owner_user_id)을 저장한다 (open · 0장)',
          row is not None and row['owner_user_id'] == user['id'] and row['state'] == 'open' and row['frame_count'] == 0, row)

    body, ct = multipart_frames([(1, jpeg(1)), (2, jpeg(2)), (3, jpeg(3))])
    st, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid, raw=body, ctype=ct, token=user['token'])
    check('B3 기동 중 chunk 3장 → 200', st == 200 and j.get('received_count') == 3, (st, j))
    st, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid, body={'quality': 'standard'}, token=user['token'])
    crow = q1('SELECT state, commit_started_at, frame_count FROM splat_uploads WHERE upload_id = ?', (uid,))
    check('B4 기동 중 commit → 503 splat_waking · open 스테이징 3장 유지 (이 뒤 앱은 백그라운드로 갔다고 가정)',
          st == 503 and j.get('code') == 'splat_waking'
          and crow is not None and crow['state'] == 'open' and crow['commit_started_at'] is None and crow['frame_count'] == 3,
          (st, j, crow))

    ctl_state(gateway_ready=True, group_status='running')
    ctl_reset()
    st, j, _ = api('POST', '/api/splat/server/reap')
    job_b = (j or {}).get('autoCommitted') or ''
    check('B5 GPU ready → reap 이 앱 대신 자동 commit (reason auto_commit · autoCommitted job_id · GPU POST /jobs 1회)',
          st == 200 and j.get('reason') == 'auto_commit' and len(job_b) == 24 and j.get('activeJobId') == job_b
          and len(job_b) == 24 and all(c in '0123456789abcdef' for c in job_b)
          and ctl_calls().get('jobs_post') == 1,
          (st, j, ctl_calls().get('jobs_post')))
    urow = q1('SELECT state, job_id FROM splat_uploads WHERE upload_id = ?', (uid,))
    jrow = q1('SELECT status, quality, frames, owner_user_id, notified_at FROM splat_jobs WHERE job_id = ?', (job_b,))
    check('B6 업로드 세션 committed · job_id / splat_jobs queued · standard · 3장 · owner_user_id 물려받음',
          urow is not None and urow['state'] == 'committed' and urow['job_id'] == job_b
          and jrow == {'status': 'queued', 'quality': 'standard', 'frames': 3, 'owner_user_id': user['id'], 'notified_at': None},
          (urow, jrow))
    last = ctl_calls().get('last_job') or {}
    check('B7 GPU 가 받은 사진 3장 frame_0001..0003 순서 · quality standard',
          [im.get('name') for im in (last.get('images') or [])] == ['frame_0001.jpg', 'frame_0002.jpg', 'frame_0003.jpg']
          and last.get('quality') == 'standard', last)
    srow = q1('SELECT lease_until FROM splat_server WHERE id = 1')
    check('B8 잡을 보내며 임대를 연장한다 (유휴로 오인해 바로 끄지 않게 · > now + 10분)',
          srow['lease_until'] > now_ms() + 10 * 60 * 1000, srow)

    st, j, _ = api('POST', '/api/splat/server/reap')
    check('B9 다음 reap — 활성 잡(job_active) 유지 · GPU 재호출 없음 (중복 제출 금지)',
          st == 200 and j.get('reason') == 'job_active' and j.get('activeJobId') == job_b and ctl_calls().get('jobs_post') == 1,
          (st, j))

    st, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid, body={'quality': 'standard'}, token=user['token'])
    check('B10 앱의 늦은 commit → 202 같은 job_id · duplicate · GPU 재호출 없음',
          st == 202 and j.get('job_id') == job_b and j.get('duplicate') is True and ctl_calls().get('jobs_post') == 1,
          (st, j))

    splat_bytes = b'SPLAT!' + bytes(range(256)) * 4
    ctl_state(job={'id': job_b, 'status': 'done', 'stage': 'done', 'progress': 1.0, 'gaussians': 1234,
                   'splat_hex': splat_bytes.hex(), 'ply_hex': ''})
    st, j, _ = api('GET', '/api/splat/jobs/' + job_b)
    notified = q1('SELECT status, stored_at, notified_at FROM splat_jobs WHERE job_id = ?', (job_b,))
    notices = q('SELECT kind, title, body FROM notices WHERE user_id = ? ORDER BY created_at DESC', (user['id'],))
    check('B11 자동 commit 잡 완성 → 보관 · 알림함 한 줄 · notified_at 기록 (세션 주인 물려받아 푸시 경로가 돈다)',
          st == 200 and j.get('status') == 'done' and j.get('stored') is True
          and notified['status'] == 'done' and notified['stored_at'] is not None and notified['notified_at'] is not None
          and any(n['title'] == '3D 스캔이 완성됐어요' for n in notices),
          (st, j, notified, notices))
    check('B12 완료 뒤 스테이징 원본 청소 (frames 0)',
          q1('SELECT COUNT(*) AS c FROM splat_upload_frames WHERE upload_id = ?', (uid,))['c'] == 0)

    # ════════════ C. 자동 commit 이 GPU 500 으로 실패 → 스테이징 청소 · 앱 commit 은 404 ════════════
    ctl_state(gateway_ready=True, group_status='running', jobs_fail=True, jobs_busy=False)
    uid_c = make_upload(user['token'], 2)
    ctl_reset()
    st, j, _ = api('POST', '/api/splat/server/reap')
    c_left = q1('SELECT COUNT(*) AS c FROM splat_uploads WHERE upload_id = ?', (uid_c,))['c']
    c_frames = q1('SELECT COUNT(*) AS c FROM splat_upload_frames WHERE upload_id = ?', (uid_c,))['c']
    c_open = q1("SELECT COUNT(*) AS c FROM splat_jobs WHERE status IN ('queued','running')")['c']
    check('C1 자동 commit 이 GPU 500 → 실패 처리(스테이징 청소 · 새 잡 없음) · GPU POST /jobs 1회',
          st == 200 and ctl_calls().get('jobs_post') == 1 and c_left == 0 and c_frames == 0 and c_open == 0
          and j.get('action') == 'kept',
          (st, j, c_left, c_frames, c_open))
    st, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid_c, body={'quality': 'standard'}, token=user['token'])
    check('C2 앱이 뒤늦게 commit → 404 upload_not_found (앱은 stagedUploadId 를 버리고 기기 프레임으로 재업로드)',
          st == 404 and j.get('code') == 'upload_not_found', (st, j))
    ctl_state(jobs_fail=False)

    # ════════════ D. 자동 commit 이 429 busy → 잠금만 풀고 스테이징 유지 → 다음 reap 에 다시 제출 ════════════
    ctl_state(gateway_ready=True, group_status='running', jobs_fail=False, jobs_busy=True)
    uid_d = make_upload(user['token'], 2)
    ctl_reset()
    st, j, _ = api('POST', '/api/splat/server/reap')
    drow = q1('SELECT state, commit_started_at, frame_count FROM splat_uploads WHERE upload_id = ?', (uid_d,))
    check('D1 GPU 429 busy → 잠금만 풀고 스테이징 유지 (open · commit_started_at NULL · frames 2 · 잡 없음)',
          st == 200 and ctl_calls().get('jobs_post') == 1
          and drow is not None and drow['state'] == 'open' and drow['commit_started_at'] is None and drow['frame_count'] == 2,
          (st, j, drow))
    ctl_state(jobs_busy=False)
    ctl_reset()
    st, j, _ = api('POST', '/api/splat/server/reap')
    job_d = (j or {}).get('autoCommitted') or ''
    check('D2 다음 reap 에 다시 제출 → auto_commit · 같은 업로드가 committed',
          st == 200 and j.get('reason') == 'auto_commit' and len(job_d) == 24 and ctl_calls().get('jobs_post') == 1
          and q1('SELECT state, job_id FROM splat_uploads WHERE upload_id = ?', (uid_d,)) == {'state': 'committed', 'job_id': job_d},
          (st, j))
    # 정리 — 그 잡을 실패로 끝내 활성 잡을 비운다
    ctl_state(job={'id': job_d, 'status': 'failed', 'error': 'cleanup'})
    api('GET', '/api/splat/jobs/' + job_d)

    # ════════════ E. 기동 중 reap → 만료 전 열린 업로드 TTL 연장 · 만료된 세션은 되살리지 않음 ════════════
    ctl_state(gateway_ready=False, group_status='pending', jobs_fail=False, jobs_busy=False)
    t = now_ms()
    db_exec(
        'UPDATE splat_server SET state = ?, awake_at = ?, ready_at = NULL, lease_until = ?, stop_requested_at = NULL, stop_reason = NULL WHERE id = 1',
        ('starting', t - 5 * 60 * 1000, t + 10 * 60 * 1000),
    )
    uid_e1 = make_upload(user['token'], 2)
    uid_e2 = make_upload(user['token'], 2)
    t = now_ms()
    db_exec('UPDATE splat_uploads SET expires_at = ? WHERE upload_id = ?', (t + 60000, uid_e1))
    db_exec('UPDATE splat_uploads SET expires_at = ? WHERE upload_id = ?', (t - 1000, uid_e2))
    ctl_reset()
    st, j, _ = api('POST', '/api/splat/server/reap')
    e1 = q1('SELECT expires_at, state FROM splat_uploads WHERE upload_id = ?', (uid_e1,))
    e2 = q1('SELECT expires_at, state FROM splat_uploads WHERE upload_id = ?', (uid_e2,))
    check('E1 기동 중(starting) reap → 만료 전 열린 업로드의 expires_at 을 기동 임대 끝 + 5분까지 연장',
          st == 200 and e1 is not None and e1['state'] == 'open'
          and e1['expires_at'] >= t + 14 * 60 * 1000 and ctl_calls().get('jobs_post') == 0,
          (st, j, e1))
    check('E2 이미 만료된 세션은 되살리지 않는다 (expires_at 그대로 · 지금이 지났다)',
          e2 is not None and e2['expires_at'] == t - 1000, e2)

    ctl_state(gateway_ready=True, group_status='running')
    ctl_reset()
    st, j, _ = api('POST', '/api/splat/server/reap')
    job_e = (j or {}).get('autoCommitted') or ''
    e1b = q1('SELECT state, job_id FROM splat_uploads WHERE upload_id = ?', (uid_e1,))
    e2b = q1('SELECT state, job_id FROM splat_uploads WHERE upload_id = ?', (uid_e2,))
    last = ctl_calls().get('last_job') or {}
    check('E3 ready → 만료 전 세션(e1)만 자동 commit · 만료된 세션(e2)은 건드리지 않는다 (GPU POST 1회 · frame_0001·0002)',
          st == 200 and j.get('reason') == 'auto_commit' and len(job_e) == 24 and ctl_calls().get('jobs_post') == 1
          and e1b == {'state': 'committed', 'job_id': job_e}
          and e2b == {'state': 'open', 'job_id': None}
          and [im.get('name') for im in (last.get('images') or [])] == ['frame_0001.jpg', 'frame_0002.jpg'],
          (st, j, e1b, e2b))
    ctl_state(job={'id': job_e, 'status': 'failed', 'error': 'cleanup'})
    api('GET', '/api/splat/jobs/' + job_e)

    # ════════════ F. 서버 자동 commit 과 앱 commit 의 경합 — 잠금이 풀릴 때까지 잠깐 기다린다 ════════════
    ctl_state(gateway_ready=True, group_status='running', jobs_fail=False, jobs_busy=False)
    uid_f = make_upload(user['token'], 2)
    fake_job = 'c' * 24
    db_exec("UPDATE splat_uploads SET state = 'committing', commit_started_at = ? WHERE upload_id = ?", (now_ms(), uid_f))

    def finish_later():
        time.sleep(1.2)
        tt = now_ms()
        db_exec(
            "UPDATE splat_uploads SET state = 'committed', job_id = ?, expires_at = ?, updated_at = ? WHERE upload_id = ?",
            (fake_job, tt + 90 * 60 * 1000, tt, uid_f),
        )

    th = threading.Thread(target=finish_later)
    th.start()
    t0 = time.time()
    st, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid_f, body={'quality': 'standard'}, token=user['token'])
    waited = time.time() - t0
    th.join()
    check('F1 다른 commit(서버 자동 commit)이 먼저 잡은 잠금 → 잠깐 기다렸다가 202 같은 job_id duplicate',
          st == 202 and j.get('job_id') == fake_job and j.get('duplicate') is True and waited >= 0.9,
          (st, j, round(waited, 2)))

    uid_g = make_upload(user['token'], 1)
    db_exec("UPDATE splat_uploads SET state = 'committing', commit_started_at = ? WHERE upload_id = ?", (now_ms(), uid_g))
    t0 = time.time()
    st, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid_g, body={'quality': 'standard'}, token=user['token'])
    waited = time.time() - t0
    gframes = q1('SELECT COUNT(*) AS c FROM splat_upload_frames WHERE upload_id = ?', (uid_g,))['c']
    gstate = q1('SELECT state FROM splat_uploads WHERE upload_id = ?', (uid_g,))
    check('F2 끝나지 않는 잠금 → 4초 기다린 뒤 409 commit_in_progress · 스테이징 1장 유지',
          st == 409 and j.get('code') == 'commit_in_progress' and waited >= 3.0 and gframes == 1 and gstate == {'state': 'committing'},
          (st, j, round(waited, 2), gframes))

    passed = sum(1 for _, ok in RESULTS if ok)
    total = len(RESULTS)
    print('\n=== %d/%d passed ===' % (passed, total))
    if passed != total:
        print('FAILED: ' + ', '.join(n for n, ok in RESULTS if not ok))
        raise SystemExit(1)


if __name__ == '__main__':
    main()
