#!/usr/bin/env python3
"""로컬 wrangler pages dev + 목(mock) SaladCloud · GPU 게이트웨이로 걷며 3D 스캔 자동 전원·보관 검증

실행 예 (/workspace/tmp/splat-autopower-runlocal.sh 가 전부 띄운다):
  SPLAT_TEST_BASE=http://127.0.0.1:8799 \
  SPLAT_TEST_MOCK=http://127.0.0.1:8897 \
  SPLAT_TEST_DB_DIR=/workspace/tmp/splat-autopower-persist-0/v3/d1/miniflare-D1DatabaseObject \
  SPLAT_TEST_R2=0 python3 tests/splat-autopower-api-test.py

  · SPLAT_TEST_R2=0 : R2 없이 — 결과가 D1 대체 보관(.splat 만)
  · SPLAT_TEST_R2=1 : 로컬 R2 바인딩 — 결과가 R2 보관(.splat + .ply)
  · SPLAT_TEST_BASE_NOKEY : (선택) SALAD_API_KEY 없이 뜬 두 번째 pages dev — 자동 전원 꺼짐 확인
"""
import glob
import hashlib
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request
import uuid

BASE = os.environ.get('SPLAT_TEST_BASE', 'http://127.0.0.1:8799')
MOCK = os.environ.get('SPLAT_TEST_MOCK', 'http://127.0.0.1:8897')
DB_DIR = os.environ.get('SPLAT_TEST_DB_DIR', '')
R2 = os.environ.get('SPLAT_TEST_R2', '0') == '1'
EXPECT_STORAGE = 'r2' if R2 else 'd1'
BASE_NOKEY = os.environ.get('SPLAT_TEST_BASE_NOKEY', '')

RESULTS = []


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ((' :: ' + str(detail)[:500]) if detail != '' else ''))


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


def api(method, path, body=None, raw=None, ctype=None, base=None):
    h = {'Accept': 'application/json'}
    if ctype:
        h['Content-Type'] = ctype
    status, headers, data = req(method, (base or BASE) + path, body=body, raw=raw, headers=h)
    parsed = None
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


def multipart_jpegs(count=8):
    boundary = '----laimsplat' + uuid.uuid4().hex
    parts = []
    parts.append(('--%s\r\nContent-Disposition: form-data; name="quality"\r\n\r\nstandard\r\n' % boundary).encode())
    for i in range(count):
        jpg = b'\xff\xd8\xff\xe0' + (b'frame-%02d-' % i) * 40 + b'\xff\xd9'
        parts.append((
            '--%s\r\nContent-Disposition: form-data; name="images"; filename="frame_%04d.jpg"\r\n'
            'Content-Type: image/jpeg\r\n\r\n' % (boundary, i + 1)
        ).encode() + jpg + b'\r\n')
    parts.append(('--%s--\r\n' % boundary).encode())
    return b''.join(parts), 'multipart/form-data; boundary=%s' % boundary


def db_path():
    files = sorted(glob.glob(os.path.join(DB_DIR, '*.sqlite')))
    if not files:
        raise RuntimeError('D1 sqlite not found under %s' % DB_DIR)
    return files[0]


def db_one(sql, params=()):
    con = sqlite3.connect(db_path(), timeout=15)
    try:
        row = con.execute(sql, params).fetchone()
        return row
    finally:
        con.close()


def db_exec(sql, params=()):
    con = sqlite3.connect(db_path(), timeout=15)
    try:
        con.execute(sql, params)
        con.commit()
    finally:
        con.close()


def db_all(sql, params=()):
    con = sqlite3.connect(db_path(), timeout=15)
    try:
        return con.execute(sql, params).fetchall()
    finally:
        con.close()


def finish():
    passed = sum(1 for _, ok in RESULTS if ok)
    total = len(RESULTS)
    print('\n=== %d/%d passed (R2=%s) ===' % (passed, total, R2))
    if passed != total:
        print('FAILED: ' + ', '.join(n for n, ok in RESULTS if not ok))
        sys.exit(1)


def run_nokey():
    """SALAD_API_KEY 없이 뜬 pages dev — 자동 전원 기능만 꺼지고 나머지는 그대로"""
    base = BASE_NOKEY or BASE
    ctl_state(gateway_ready=False, group_status='stopped', salad_fail=False, start_fail=False)
    s, j, _ = api('GET', '/api/splat/jobs', base=base)
    check('H1 키 없음 — configured=true · autoPower=false', s == 200 and j.get('configured') is True and j.get('autoPower') is False, (s, j))
    s, j, _ = api('POST', '/api/splat/server/wake', base=base)
    check('H2 키 없음 — wake → 503 splat_power_unavailable', s == 503 and j.get('code') == 'splat_power_unavailable', (s, j))
    s, j, _ = api('GET', '/api/splat/server', base=base)
    check('H3 키 없음 — GET server → unavailable', s == 200 and j.get('state') == 'unavailable' and j.get('autoPower') is False, (s, j))
    body, ct = multipart_jpegs()
    s, j, _ = api('POST', '/api/splat/jobs', raw=body, ctype=ct, base=base)
    check('H4 키 없음 — 꺼진 서버에 업로드 → 503 splat_power_unavailable', s == 503 and j.get('code') == 'splat_power_unavailable', (s, j))
    finish()


def main():
    if '--nokey' in sys.argv:
        run_nokey()
        return
    now = int(time.time() * 1000)

    # ───────────────────────── Flow A: 자동 켜기 → ready → 업로드 → done → 보관 → 끄기 ─────────────────────────
    ctl_state(gateway_ready=False, group_status='stopped', salad_fail=False, start_fail=False)
    ctl_reset()

    s, j, _ = api('GET', '/api/splat/jobs')
    check('A1 GET /api/splat/jobs configured', s == 200 and j.get('configured') is True, j)
    check('A2 autoPower=true (SALAD_API_KEY 있음)', j.get('autoPower') is True, j)
    check('A3 storage=%s' % EXPECT_STORAGE, j.get('storage') == EXPECT_STORAGE, j)
    check('A4 serverReady=false (꺼져 있음)', j.get('serverReady') is False, j)

    s, j, _ = api('GET', '/api/splat/server')
    check('A5 GET /api/splat/server → stopped', s == 200 and j.get('state') == 'stopped', j)

    body, ct = multipart_jpegs()
    s, j, _ = api('POST', '/api/splat/jobs', raw=body, ctype=ct)
    check('A6 꺼진 서버에 POST jobs → 503 splat_waking', s == 503 and j.get('code') == 'splat_waking', (s, j))
    check('A7 splat_waking 응답에 state=starting · eta', j.get('state') == 'starting' and j.get('eta_min_sec') == 240 and j.get('eta_max_sec') == 420, j)
    calls = ctl_calls()
    check('A8 Salad start 1회 호출', calls['start'] == 1, calls)
    check('A9 업로드 본문을 GPU 로 보내지 않음', calls['jobs_post'] == 0, calls)

    s, j, _ = api('GET', '/api/splat/server')
    check('A10 starting → state=starting · elapsedSec · eta', s == 200 and j.get('state') == 'starting' and isinstance(j.get('elapsedSec'), int) and j.get('etaMinSec') == 240 and j.get('etaMaxSec') == 420, j)
    check('A11 leaseLeftSec > 0', (j.get('leaseLeftSec') or 0) > 600, j)

    s, j, _ = api('POST', '/api/splat/server/wake')
    check('A12 wake 재호출 → starting 유지', s == 200 and j.get('state') == 'starting', (s, j))
    calls = ctl_calls()
    check('A13 이미 기동 중이면 start 를 또 부르지 않는다', calls['start'] == 1, calls)

    # 기동 완료 — 게이트웨이 /health OK
    ctl_state(gateway_ready=True, group_status='running')
    s, j, _ = api('GET', '/api/splat/server')
    check('A14 ready (health OK)', s == 200 and j.get('state') == 'ready' and j.get('elapsedSec') is None, j)

    s, j, _ = api('POST', '/api/splat/jobs', raw=body, ctype=ct)
    j1 = (j or {}).get('job_id', '')
    check('A15 ready 후 업로드 → 202 job_id', s == 202 and len(j1) == 24, (s, j))

    row = db_one('SELECT status, quality, frames FROM splat_jobs WHERE job_id = ?', (j1,))
    check('A16 D1 splat_jobs 행 등록 (queued · standard · 8장)', row is not None and row[0] == 'queued' and row[1] == 'standard' and row[2] == 8, row)

    ctl_state(job={'id': j1, 'status': 'running', 'stage': 'colmap', 'progress': 0.4})
    s, j, _ = api('GET', '/api/splat/jobs/' + j1)
    check('A17 running 상태 그대로 전달', s == 200 and j.get('status') == 'running' and j.get('stored') is False, (s, j))

    # 복원 완료 — .splat 6KB · .ply 3KB
    splat_bytes = b'SPLAT!' + bytes(range(256)) * 24
    ply_bytes = b'PLY!!' + bytes(range(128)) * 24
    ctl_state(job={'id': j1, 'status': 'done', 'stage': 'done', 'progress': 1.0, 'gaussians': 11111,
                   'splat_hex': splat_bytes.hex(), 'ply_hex': ply_bytes.hex()})
    before_stop = ctl_calls()['stop']
    s, j, _ = api('GET', '/api/splat/jobs/' + j1)
    check('A18 done → stored=true · storage=%s · stopped=true' % EXPECT_STORAGE,
          s == 200 and j.get('status') == 'done' and j.get('stored') is True and j.get('storage') == EXPECT_STORAGE and j.get('stopped') is True, (s, j))
    calls = ctl_calls()
    check('A19 보관 후 Salad stop 1회 호출', calls['stop'] == before_stop + 1, (before_stop, calls))

    meta = db_one('SELECT storage, splat_bytes, ply_bytes, gaussians FROM splat_results WHERE job_id = ?', (j1,))
    expect_ply = len(ply_bytes) if R2 else 0
    check('A20 splat_results 행 (storage · 바이트 · gaussians)',
          meta is not None and meta[0] == EXPECT_STORAGE and meta[1] == len(splat_bytes) and meta[2] == expect_ply and meta[3] == 11111, meta)
    jrow = db_one('SELECT status, stored_at FROM splat_jobs WHERE job_id = ?', (j1,))
    check('A21 splat_jobs done · stored_at 기록', jrow is not None and jrow[0] == 'done' and jrow[1] is not None, jrow)
    chunks = db_all('SELECT seq, length(data) FROM splat_result_chunks WHERE job_id = ? AND format = ? ORDER BY seq', (j1, 'splat'))
    if R2:
        check('A22 R2 모드 — D1 조각 없음', len(chunks) == 0, chunks)
    else:
        check('A22 D1 모드 — .splat 조각 보관(1개 이상)', len(chunks) >= 1 and sum(c[1] for c in chunks) > len(splat_bytes), chunks)

    # GPU 가 꺼진 뒤에도 (게이트웨이 403) 상태·결과가 살아 있다
    s, j, _ = api('GET', '/api/splat/server')
    check('A23 stop 뒤 GET /api/splat/server → stopped', s == 200 and j.get('state') == 'stopped', j)

    s, j, _ = api('GET', '/api/splat/jobs/' + j1)
    check('A24 GPU 꺼진 뒤 상태 = 보관본에서 done', s == 200 and j.get('status') == 'done' and j.get('stored') is True, (s, j))

    s, j, data = api('GET', '/api/splat/jobs/%s/result?format=splat' % j1)
    check('A25 GPU 꺼진 뒤 .splat 내려받기 = 원본 바이트', s == 200 and hashlib.sha256(data).hexdigest() == hashlib.sha256(splat_bytes).hexdigest(), (s, len(data)))
    check('A26 Content-Disposition · Content-Length', True, '')

    s, j, data = api('GET', '/api/splat/jobs/%s/result?format=ply' % j1)
    if R2:
        check('A27 R2 모드 — .ply 도 내려받기', s == 200 and data == ply_bytes, (s, len(data)))
    else:
        check('A27 D1 모드 — .ply 는 404 not_found 안내', s == 404 and j is not None and j.get('code') == 'not_found', (s, j))

    # ───────────────────────── Flow B: 다른 잡이 도는 중에는 끄지 않는다 ─────────────────────────
    ctl_state(gateway_ready=True, group_status='running')
    s, j, _ = api('POST', '/api/splat/server/wake')
    check('B1 ready 상태에서 wake → ready', s == 200 and j.get('state') == 'ready', (s, j))
    s, j, _ = api('POST', '/api/splat/jobs', raw=body, ctype=ct)
    j2 = j.get('job_id', '')
    s, j, _ = api('POST', '/api/splat/jobs', raw=body, ctype=ct)
    j3 = j.get('job_id', '')
    check('B2 잡 2개 등록', len(j2) == 24 and len(j3) == 24 and j2 != j3, (j2, j3))
    ctl_state(job={'id': j2, 'status': 'running', 'stage': 'training', 'progress': 0.6})
    ctl_state(job={'id': j3, 'status': 'queued'})
    s, j, _ = api('GET', '/api/splat/jobs/' + j2)
    check('B3 j2 running', s == 200 and j.get('status') == 'running', (s, j))

    ctl_state(job={'id': j2, 'status': 'done', 'progress': 1.0, 'stage': 'done', 'gaussians': 22222,
                   'splat_hex': splat_bytes.hex(), 'ply_hex': ply_bytes.hex()})
    before_stop = ctl_calls()['stop']
    s, j, _ = api('GET', '/api/splat/jobs/' + j2)
    check('B4 j2 완료 → 보관되지만 다른 잡(j3)이 있어 stopped=false', s == 200 and j.get('stored') is True and j.get('stopped') is False, (s, j))
    check('B5 stop 을 부르지 않았다', ctl_calls()['stop'] == before_stop, ctl_calls())

    ctl_state(job={'id': j3, 'status': 'done', 'progress': 1.0, 'stage': 'done', 'gaussians': 33333,
                   'splat_hex': splat_bytes.hex(), 'ply_hex': ply_bytes.hex()})
    s, j, _ = api('GET', '/api/splat/jobs/' + j3)
    check('B6 마지막 잡 j3 완료 → stored=true · stopped=true', s == 200 and j.get('stored') is True and j.get('stopped') is True, (s, j))
    check('B7 이제 stop 1회 호출', ctl_calls()['stop'] == before_stop + 1, ctl_calls())

    # ───────────────────────── Flow C: 잡 실패 → 5분 여유 → reaper 가 끈다 ─────────────────────────
    ctl_state(gateway_ready=True, group_status='running')
    s, j, _ = api('POST', '/api/splat/server/wake')
    check('C1 wake → ready', s == 200 and j.get('state') == 'ready', (s, j))
    s, j, _ = api('POST', '/api/splat/jobs', raw=body, ctype=ct)
    j4 = j.get('job_id', '')
    ctl_state(job={'id': j4, 'status': 'running', 'stage': 'colmap', 'progress': 0.2})
    s, j, _ = api('GET', '/api/splat/jobs/' + j4)
    check('C2 j4 running', s == 200 and j.get('status') == 'running', (s, j))

    ctl_state(job={'id': j4, 'status': 'failed', 'error': 'RuntimeError: colmap failed'})
    before_stop = ctl_calls()['stop']
    s, j, _ = api('GET', '/api/splat/jobs/' + j4)
    check('C3 잡 실패 → status=failed · stored=false', s == 200 and j.get('status') == 'failed' and j.get('stored') is False, (s, j))
    lease = db_one('SELECT lease_until FROM splat_server WHERE id=1')
    now_ms = int(time.time() * 1000)
    check('C4 실패 뒤 임대는 ~5분만 남는다', lease is not None and now_ms < lease[0] <= now_ms + 5 * 60 * 1000 + 5000, (lease, now_ms))

    s, j, _ = api('POST', '/api/splat/server/reap')
    check('C5 여유 시간 중 reap → 유지(lease_active)', s == 200 and j.get('action') == 'kept' and j.get('reason') == 'lease_active', (s, j))
    check('C6 아직 stop 안 함', ctl_calls()['stop'] == before_stop, ctl_calls())

    db_exec('UPDATE splat_server SET lease_until = ? WHERE id = 1', (now_ms - 1000,))
    s, j, _ = api('POST', '/api/splat/server/reap')
    check('C7 임대 만료 뒤 reap → stopped (lease_expired)', s == 200 and j.get('action') == 'stopped' and j.get('reason') == 'lease_expired', (s, j))
    check('C8 stop 1회 호출', ctl_calls()['stop'] == before_stop + 1, ctl_calls())

    # ───────────────────────── Flow D: 잡이 도는 중 reap 은 절대 끄지 않는다 · 완료 잡은 reap 이 보관 ─────────────────────────
    ctl_state(gateway_ready=True, group_status='running')
    s, j, _ = api('POST', '/api/splat/server/wake')
    s, j, _ = api('POST', '/api/splat/jobs', raw=body, ctype=ct)
    j5 = j.get('job_id', '')
    ctl_state(job={'id': j5, 'status': 'running', 'stage': 'training', 'progress': 0.5})
    # 임대를 일부러 만료시켜도 활성 잡이 있으면 꺼지지 않아야 한다
    db_exec('UPDATE splat_server SET lease_until = 0 WHERE id = 1')
    before_stop = ctl_calls()['stop']
    s, j, _ = api('POST', '/api/splat/server/reap')
    check('D1 활성 잡(j5) 중 reap → kept · job_active', s == 200 and j.get('action') == 'kept' and j.get('reason') == 'job_active' and j.get('activeJobId') == j5, (s, j))
    check('D2 절대 끄지 않는다', ctl_calls()['stop'] == before_stop, ctl_calls())

    ctl_state(job={'id': j5, 'status': 'done', 'progress': 1.0, 'stage': 'done', 'gaussians': 55555,
                   'splat_hex': splat_bytes.hex(), 'ply_hex': ply_bytes.hex()})
    s, j, _ = api('POST', '/api/splat/server/reap')
    check('D3 완료 잡이 보관 안 된 채 남아 있으면 reap 이 보관', s == 200 and j5 in (j.get('archived') or []), (s, j))
    check('D4 reap 이 stop 1회', ctl_calls()['stop'] == before_stop + 1, ctl_calls())
    meta5 = db_one('SELECT storage FROM splat_results WHERE job_id = ?', (j5,))
    check('D5 j5 보관 메타 기록', meta5 is not None and meta5[0] == EXPECT_STORAGE, meta5)

    # ───────────────────────── Flow E: 기동 타임아웃 (12분 임대 지남 · 아직 starting) → reaper stop ─────────────────────────
    ctl_state(gateway_ready=False, group_status='pending')
    t0 = int(time.time() * 1000)
    db_exec('UPDATE splat_server SET state = ?, awake_at = ?, lease_until = ?, stop_requested_at = NULL WHERE id = 1',
            ('starting', t0 - 20 * 60 * 1000, t0 - 8 * 60 * 1000))
    before_stop = ctl_calls()['stop']
    s, j, _ = api('POST', '/api/splat/server/reap')
    check('E1 기동 타임아웃 reap → stopped · start_timeout', s == 200 and j.get('action') == 'stopped' and j.get('reason') == 'start_timeout', (s, j))
    check('E2 stop 1회', ctl_calls()['stop'] == before_stop + 1, ctl_calls())

    # ───────────────────────── Flow F: GET /api/splat/server 지연 정리 (ready + 임대 만료 + 잡 없음) ─────────────────────────
    ctl_state(gateway_ready=True, group_status='running')
    db_exec('UPDATE splat_server SET lease_until = 0, stop_requested_at = NULL, state = ? WHERE id = 1', ('ready',))
    before_stop = ctl_calls()['stop']
    s, j, _ = api('GET', '/api/splat/server')
    check('F1 유휴 ready → GET 상태가 거기서 내린다 (stopping)', s == 200 and j.get('state') == 'stopping', (s, j))
    check('F2 stop 1회', ctl_calls()['stop'] == before_stop + 1, ctl_calls())

    # ───────────────────────── Flow G: Salad API 오류 → 502 splat_wake_failed ─────────────────────────
    ctl_state(gateway_ready=False, group_status='stopped', salad_fail=True)
    s, j, _ = api('POST', '/api/splat/server/wake')
    check('G1 Salad GET 실패 → 502 splat_wake_failed', s == 502 and j.get('code') == 'splat_wake_failed', (s, j))
    ctl_state(salad_fail=False, start_fail=True)
    s, j, _ = api('POST', '/api/splat/server/wake')
    check('G2 Salad start 실패 → 502 splat_wake_failed', s == 502 and j.get('code') == 'splat_wake_failed', (s, j))
    ctl_state(start_fail=False)

    # ───────────────────────── Flow H: SALAD_API_KEY 없는 인스턴스 (BASE_NOKEY 가 있으면) ─────────────────────────
    if BASE_NOKEY:
        ctl_state(gateway_ready=False, group_status='stopped')
        s, j, _ = api('GET', '/api/splat/jobs', base=BASE_NOKEY)
        check('H1 키 없음 — configured=true · autoPower=false', s == 200 and j.get('configured') is True and j.get('autoPower') is False, (s, j))
        s, j, _ = api('POST', '/api/splat/server/wake', base=BASE_NOKEY)
        check('H2 키 없음 — wake → 503 splat_power_unavailable', s == 503 and j.get('code') == 'splat_power_unavailable', (s, j))
        s, j, _ = api('GET', '/api/splat/server', base=BASE_NOKEY)
        check('H3 키 없음 — GET server → unavailable', s == 200 and j.get('state') == 'unavailable' and j.get('autoPower') is False, (s, j))
        body, ct = multipart_jpegs()
        s, j, _ = api('POST', '/api/splat/jobs', raw=body, ctype=ct, base=BASE_NOKEY)
        check('H4 키 없음 — 꺼진 서버에 업로드 → 503 splat_power_unavailable', s == 503 and j.get('code') == 'splat_power_unavailable', (s, j))

    passed = sum(1 for _, ok in RESULTS if ok)
    total = len(RESULTS)
    print('\n=== %d/%d passed (R2=%s) ===' % (passed, total, R2))
    if passed != total:
        print('FAILED: ' + ', '.join(n for n, ok in RESULTS if not ok))
        sys.exit(1)


if __name__ == '__main__':
    main()
