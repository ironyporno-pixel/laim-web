#!/usr/bin/env python3
"""나눠 올리기(chunked upload) 로컬 통합 검증 — wrangler pages dev + 목 GPU 게이트웨이

실행 (tests/splat-upload-runlocal.sh 가 띄운다):
  SPLAT_TEST_BASE=http://127.0.0.1:8789 \
  SPLAT_TEST_MOCK=http://127.0.0.1:8889 \
  SPLAT_TEST_DB_DIR=/workspace/tmp/splat-upload-persist/v3/d1/miniflare-D1DatabaseObject \
  python3 tests/splat-upload-api-test.py

검증: uploads 시작(wake 포함) → chunk×2(재전송 idempotent · 400/404/413) → commit(503 waking 후 재시도 · GPU 로 조립된
multipart 이름·순서·크기·quality · D1 조각 한도 · 스테이징 청소) → 중복 commit idempotent → GPU 5xx 실패 시 청소
"""
import glob
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request
import uuid

BASE = os.environ.get('SPLAT_TEST_BASE', 'http://127.0.0.1:8789')
MOCK = os.environ.get('SPLAT_TEST_MOCK', 'http://127.0.0.1:8889')
DB_DIR = os.environ.get('SPLAT_TEST_DB_DIR', '')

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


def api(method, path, body=None, raw=None, ctype=None):
    h = {'Accept': 'application/json'}
    if ctype:
        h['Content-Type'] = ctype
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


def jpeg(i, extra=0):
    """i 마다 크기가 다른 가짜 JPEG 바이트"""
    return b'\xff\xd8\xff\xe0' + (bytes([65 + (i % 26)]) * (200 + i * 37 + extra)) + b'\xff\xd9'


def multipart_frames(items):
    """items: [(frame_index, bytes), ...] → multipart/form-data 본문"""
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


def multipart_named(name, data):
    boundary = '----laimupload' + uuid.uuid4().hex
    body = (
        ('--%s\r\nContent-Disposition: form-data; name="images"; filename="%s"\r\n'
         'Content-Type: image/jpeg\r\n\r\n' % (boundary, name)).encode()
        + data
        + b'\r\n'
        + ('--%s--\r\n' % boundary).encode()
    )
    return body, 'multipart/form-data; boundary=%s' % boundary


def db_path():
    files = sorted(glob.glob(os.path.join(DB_DIR, '*.sqlite')))
    if not files:
        raise RuntimeError('D1 sqlite not found under %s' % DB_DIR)
    return files[0]


def db_one(sql, params=()):
    con = sqlite3.connect(db_path(), timeout=15)
    try:
        return con.execute(sql, params).fetchone()
    finally:
        con.close()


def db_all(sql, params=()):
    con = sqlite3.connect(db_path(), timeout=15)
    try:
        return con.execute(sql, params).fetchall()
    finally:
        con.close()


def db_exec(sql, params=()):
    con = sqlite3.connect(db_path(), timeout=15)
    try:
        con.execute(sql, params)
        con.commit()
    finally:
        con.close()


def finish():
    failed = [n for n, ok in RESULTS if not ok]
    print('\n%d/%d passed' % (len(RESULTS) - len(failed), len(RESULTS)))
    if failed:
        print('FAILED: ' + ', '.join(failed))
        sys.exit(1)


def main():
    ctl_reset()
    ctl_state(gateway_ready=False, group_status='stopped', jobs_fail=False)

    # ── A. 상태 확인 GET ──
    s, j, _ = api('GET', '/api/splat/uploads')
    check('A1 GET /api/splat/uploads configured · 한도', s == 200 and j.get('configured') is True and j.get('chunk_size') == 4 and j.get('max_frames') == 100 and j.get('max_bytes') == 36 * 1024 * 1024, (s, j))

    # ── B. GPU 꺼짐 → POST uploads 가 자동으로 켜고, 기동 중에도 업로드 세션을 바로 만든다 (2026-12-29) ──
    s, j, _ = api('POST', '/api/splat/uploads', body={'quality': 'standard'})
    uid_b = (j or {}).get('upload_id', '')
    calls = ctl_calls()
    check('B1 꺼진 GPU 에 POST uploads → 200 · server_state starting · upload_id 24hex',
          s == 200 and j.get('ok') is True and len(uid_b) == 24 and all(c in '0123456789abcdef' for c in uid_b)
          and j.get('server_state') == 'starting' and j.get('chunk_size') == 4, (s, j))
    check('B2 Salad start 호출됨', calls.get('start', 0) >= 1, calls)
    check('B3 기동 중이어도 D1 splat_uploads 행을 만든다 (open · standard)',
          db_one('SELECT quality, state FROM splat_uploads WHERE upload_id = ?', (uid_b,)) == ('standard', 'open'))

    # 기동 중(pending) 사진 2장을 먼저 올려 둔다
    ctl_state(group_status='pending')
    body, ct = multipart_frames([(1, jpeg(1)), (2, jpeg(2))])
    s, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid_b, raw=body, ctype=ct)
    check('B4 기동 중(pending) chunk 2장 → 200', s == 200 and j.get('received_count') == 2, (s, j))

    # 아직 기동 중이면 commit 은 503 splat_waking — 스테이징은 그대로 둔다
    s, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid_b, body={'quality': 'standard'})
    check('B5 기동 중 commit → 503 splat_waking · state starting · 스테이징 2장 유지',
          s == 503 and j.get('code') == 'splat_waking' and j.get('state') == 'starting'
          and db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid_b,))[0] == 2
          and db_one('SELECT state, commit_started_at FROM splat_uploads WHERE upload_id = ?', (uid_b,)) == ('open', None), (s, j))

    # 기동 중에도 새 업로드 세션은 계속 만들어진다
    s, j, _ = api('POST', '/api/splat/uploads', body={'quality': 'standard'})
    check('B6 기동 중(pending) POST uploads → 200 · server_state starting',
          s == 200 and j.get('server_state') == 'starting' and len((j or {}).get('upload_id', '')) == 24, (s, j))
    ctl_reset()

    # 서버가 준비되면 사진을 다시 올리지 않고 같은 uploadId 로 commit 만 → 202
    ctl_state(gateway_ready=True, group_status='running')
    s, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid_b, body={'quality': 'standard'})
    job_b = (j or {}).get('job_id', '')
    check('B7 서버 ready 뒤 같은 uploadId 로 commit → 202 · job_id 24hex · GPU POST /jobs 1회',
          s == 202 and len(job_b) == 24 and ctl_calls().get('jobs_post') == 1, (s, j))
    check('B8 사진이 프레임 순서대로 GPU 로 (2장 · frame_0001·0002)',
          [im.get('name') for im in ((ctl_calls().get('last_job') or {}).get('images') or [])] == ['frame_0001.jpg', 'frame_0002.jpg'], ctl_calls().get('last_job'))
    ctl_state(gateway_ready=False, group_status='stopped')

    # 없는 업로드에 chunk → 404
    body, ct = multipart_frames([(1, jpeg(1))])
    s, j, _ = api('POST', '/api/splat/uploads/' + 'a' * 24 + '/chunk', raw=body, ctype=ct)
    check('B9 없는 업로드 chunk → 404 upload_not_found', s == 404 and j.get('code') == 'upload_not_found', (s, j))

    # ── C. GPU 준비 완료 → 업로드 시작 ──
    ctl_state(gateway_ready=True, group_status='running')
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/uploads', body={'quality': 'standard'})
    uid = (j or {}).get('upload_id', '')
    check('C1 POST uploads → 200 · upload_id(24hex) · chunk_size 4 · server_state ready', s == 200 and j.get('ok') is True and len(uid) == 24 and all(c in '0123456789abcdef' for c in uid) and j.get('chunk_size') == 4 and j.get('max_bytes') == 36 * 1024 * 1024 and j.get('server_state') == 'ready', (s, j))
    row = db_one('SELECT quality, state, frame_count, total_bytes FROM splat_uploads WHERE upload_id = ?', (uid,))
    check('C2 D1 splat_uploads 행 (open · standard · 0장)', row == ('standard', 'open', 0, 0), row)

    # ── D. chunk 1 — 3장 · 재전송 idempotent ──
    f12 = [(1, jpeg(1)), (2, jpeg(2)), (3, jpeg(3))]
    body, ct = multipart_frames(f12)
    s, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid, raw=body, ctype=ct)
    want_bytes = sum(len(d) for _, d in f12)
    check('D1 chunk 1 (3장) → received_count 3 · total_bytes 합', s == 200 and j.get('received_count') == 3 and j.get('total_bytes') == want_bytes and j.get('frame_indices') == [1, 2, 3], (s, j))

    s, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid, raw=body, ctype=ct)
    row = db_one('SELECT frame_count, total_bytes FROM splat_uploads WHERE upload_id = ?', (uid,))
    check('D2 같은 묶음 재전송 → received_count 3 유지 (idempotent · 행 중복 없음)', s == 200 and j.get('received_count') == 3 and j.get('total_bytes') == want_bytes, (s, j, row))
    check('D3 D1 프레임 3행 · 조각은 450,000글자 이하', db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid,))[0] == 3 and db_one('SELECT COALESCE(MAX(LENGTH(data)), 0) FROM splat_upload_parts WHERE upload_id = ?', (uid,))[0] <= 450000 and db_one('SELECT COUNT(*) FROM splat_upload_parts WHERE upload_id = ?', (uid,))[0] >= 3)

    # 이름 형식 오류 → 400
    body, ct = multipart_named('photo.jpg', jpeg(9))
    s, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid, raw=body, ctype=ct)
    check('D4 frame_0001.jpg 형식이 아닌 이름 → 400', s == 400 and j.get('code') == 'bad_request', (s, j))

    # 한 묶음 9장(>8) → 413
    body, ct = multipart_frames([(i, jpeg(i)) for i in range(10, 19)])
    s, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid, raw=body, ctype=ct)
    check('D5 한 묶음 9장 → 413 payload_too_large', s == 413 and j.get('code') == 'payload_too_large', (s, j))

    # 101번 프레임(>100) → 413
    body, ct = multipart_frames([(101, jpeg(1))])
    s, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid, raw=body, ctype=ct)
    check('D6 frame_0101 (상한 100장 초과) → 413', s == 413 and j.get('code') == 'payload_too_large', (s, j))

    # ── E. chunk 2 — 4~6번 3장 더 ──
    f456 = [(4, jpeg(4)), (5, jpeg(5)), (6, jpeg(6))]
    body, ct = multipart_frames(f456)
    s, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid, raw=body, ctype=ct)
    all_frames = f12 + f456
    total_want = sum(len(d) for _, d in all_frames)
    check('E1 chunk 2 (4~6번) → received_count 6', s == 200 and j.get('received_count') == 6 and j.get('total_bytes') == total_want, (s, j))

    # ── F. commit 직전 GPU 가 다시 잠들면 → 503 splat_waking · 스테이징 유지 ──
    ctl_state(gateway_ready=False, group_status='running')
    s, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid, body={'quality': 'standard'})
    check('F1 commit 중 GPU 기동 중 → 503 splat_waking', s == 503 and j.get('code') == 'splat_waking', (s, j))
    check('F2 waking 이면 스테이징 6장 유지', db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid,))[0] == 6 and db_one("SELECT state, commit_started_at FROM splat_uploads WHERE upload_id = ?", (uid,)) == ('open', None))

    # ── G. GPU 준비 완료 → commit ──
    ctl_state(gateway_ready=True)
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid, body={'quality': 'standard'})
    job_id = (j or {}).get('job_id', '')
    check('G1 commit → 202 · job_id(24hex) · frames 6', s == 202 and j.get('ok') is True and len(job_id) == 24 and j.get('frames') == 6 and j.get('status_url') == '/api/splat/jobs/' + job_id, (s, j))

    calls = ctl_calls()
    last = calls.get('last_job') or {}
    names = [im.get('name') for im in last.get('images', [])]
    sizes = [im.get('size') for im in last.get('images', [])]
    want_names = ['frame_%04d.jpg' % i for i in range(1, 7)]
    want_sizes = [len(d) for _, d in all_frames]
    check('G2 GPU POST /jobs multipart · 품질 standard', calls.get('jobs_post') == 1 and last.get('quality') == 'standard', (calls.get('jobs_post'), last.get('quality')))
    check('G3 GPU 가 받은 사진 6장 · frame_0001..0006 순서 · 바이트 일치', names == want_names and sizes == want_sizes, (names, sizes, want_sizes))

    check('G4 commit 뒤에도 원본 사진을 남겨 둔다 (컨테이너 재시작 복구용 — frames 6 · parts > 0)',
          db_one('SELECT COUNT(*) FROM splat_upload_parts WHERE upload_id = ?', (uid,))[0] > 0
          and db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid,))[0] == 6)
    urow = db_one('SELECT state, job_id, expires_at FROM splat_uploads WHERE upload_id = ?', (uid,))
    jrow = db_one('SELECT status, quality, frames FROM splat_jobs WHERE job_id = ?', (job_id,))
    check('G5 splat_uploads committed · job_id (장기 보관 기한) / splat_jobs queued · standard · 6장',
          urow[0] == 'committed' and urow[1] == job_id and urow[2] > int(time.time() * 1000) + 30 * 60 * 1000
          and jrow == ('queued', 'standard', 6), (urow, jrow))

    # ── H. 중복 commit → 같은 잡 idempotent ──
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid, body={'quality': 'standard'})
    calls = ctl_calls()
    check('H1 중복 commit → 같은 job_id · duplicate · GPU 재호출 없음', s == 202 and j.get('job_id') == job_id and j.get('duplicate') is True and calls.get('jobs_post') == 0, (s, j, calls.get('jobs_post')))

    # 완료된 업로드에 chunk → 409
    body, ct = multipart_frames([(7, jpeg(7))])
    s, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid, raw=body, ctype=ct)
    check('H2 완료된 업로드에 chunk → 409 upload_closed', s == 409 and j.get('code') == 'upload_closed', (s, j))

    # ── M. 결과가 보관된 뒤에야 원본 사진을 지운다 (2026-12-29) ──
    splat_bytes = b'SPLAT!' + bytes(range(256)) * 4
    ctl_state(job={'id': job_id, 'status': 'done', 'stage': 'done', 'progress': 1.0, 'gaussians': 1234,
                   'splat_hex': splat_bytes.hex(), 'ply_hex': ''})
    s, j, _ = api('GET', '/api/splat/jobs/' + job_id)
    check('M1 done → stored=true (D1 대체 보관)', s == 200 and j.get('status') == 'done' and j.get('stored') is True and j.get('storage') == 'd1', (s, j))
    check('M2 보관 성공 뒤에야 스테이징 원본 청소 (frames 0 · parts 0)',
          db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid,))[0] == 0
          and db_one('SELECT COUNT(*) FROM splat_upload_parts WHERE upload_id = ?', (uid,))[0] == 0)
    check('M3 업로드 행은 committed · job_id 로 남아 중복 commit 에 같은 잡을 돌려준다',
          db_one('SELECT state, job_id FROM splat_uploads WHERE upload_id = ?', (uid,)) == ('committed', job_id)
          and db_one('SELECT status, stored_at FROM splat_jobs WHERE job_id = ?', (job_id,))[0] == 'done')
    s, j, data = api('GET', '/api/splat/jobs/%s/result?format=splat' % job_id)
    check('M4 보관된 결과 내려받기 = 원본 바이트', s == 200 and data == splat_bytes, (s, len(data)))

    # ── I. GPU 5xx 실패 → 502 · 스테이징 청소 ──
    s, j, _ = api('POST', '/api/splat/uploads', body={'quality': 'fast'})
    uid2 = j['upload_id']
    body, ct = multipart_frames([(1, jpeg(1)), (2, jpeg(2))])
    s, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid2, raw=body, ctype=ct)
    check('I1 두 번째 업로드 chunk 2장', s == 200 and j.get('received_count') == 2, (s, j))
    ctl_state(gateway_ready=True, jobs_fail=True)
    s, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid2, body={'quality': 'fast'})
    check('I2 GPU 500 → 502 splat_upstream_error', s == 502 and j.get('code') == 'splat_upstream_error', (s, j))
    check('I3 실패한 업로드 스테이징 청소 (업로드 행 · 프레임 · 조각 0)', db_one('SELECT COUNT(*) FROM splat_uploads WHERE upload_id = ?', (uid2,))[0] == 0 and db_one('SELECT COUNT(*) FROM splat_upload_parts WHERE upload_id = ?', (uid2,))[0] == 0)
    ctl_state(jobs_fail=False)

    # ── J. 빈 업로드 commit → 400 upload_empty ──
    s, j, _ = api('POST', '/api/splat/uploads', body={'quality': 'standard'})
    uid3 = j['upload_id']
    s, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid3, body={'quality': 'standard'})
    check('J1 사진 없는 commit → 400 upload_empty', s == 400 and j.get('code') == 'upload_empty', (s, j))

    # ── L. 끊긴 commit 잠금(committing) — 최근이면 409, 오래됐으면(>180s) 다시 잡아 202 ──
    ctl_state(gateway_ready=True, group_status='running', jobs_fail=False)
    s, j, _ = api('POST', '/api/splat/uploads', body={'quality': 'standard'})
    uid4 = j['upload_id']
    body, ct = multipart_frames([(1, jpeg(1)), (2, jpeg(2))])
    s, j, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid4, raw=body, ctype=ct)
    check('L1 잠금 테스트용 업로드 chunk 2장', s == 200 and j.get('received_count') == 2, (s, j))

    # 방금 시작된 committing 잠금 → 409 commit_in_progress (스테이징 유지)
    now_ms = int(time.time() * 1000)
    db_exec("UPDATE splat_uploads SET state = 'committing', commit_started_at = ? WHERE upload_id = ?", (now_ms, uid4))
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid4, body={'quality': 'standard'})
    check('L2 최근 committing(now) 이면 → 409 commit_in_progress · GPU 호출 없음 · 스테이징 유지',
          s == 409 and j.get('code') == 'commit_in_progress' and ctl_calls().get('jobs_post') == 0
          and db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid4,))[0] == 2
          and db_one('SELECT state, commit_started_at FROM splat_uploads WHERE upload_id = ?', (uid4,)) == ('committing', now_ms), (s, j, ctl_calls().get('jobs_post')))

    # 180초 넘게 지난 committing 잠금(끊긴 commit) → 409 대신 다시 잡아 정상 commit → 202
    stale_ms = now_ms - 181_000
    db_exec("UPDATE splat_uploads SET commit_started_at = ? WHERE upload_id = ? AND state = 'committing'", (stale_ms, uid4))
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid4, body={'quality': 'standard'})
    job_l = (j or {}).get('job_id', '')
    check('L3 오래된(>180s) committing 이면 → 409 대신 다시 잡아 202 · job_id · GPU POST /jobs 1회 · frames 2',
          s == 202 and j.get('ok') is True and len(job_l) == 24 and j.get('frames') == 2 and ctl_calls().get('jobs_post') == 1, (s, j, ctl_calls().get('jobs_post')))
    urow4 = db_one('SELECT state, job_id, commit_started_at FROM splat_uploads WHERE upload_id = ?', (uid4,))
    check('L4 재-claim 뒤 committed · job_id · commit_started_at 새 시각(> stale)', urow4[0] == 'committed' and urow4[1] == job_l and urow4[2] is not None and urow4[2] > stale_ms, urow4)
    check('L5 오래된 잠금 복구 뒤에도 원본 사진 보관 유지(2장) · GPU 가 받은 사진 2장',
          db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid4,))[0] == 2
          and [im.get('name') for im in ((ctl_calls().get('last_job') or {}).get('images') or [])] == ['frame_0001.jpg', 'frame_0002.jpg'], ctl_calls().get('last_job'))
    s, j, _ = api('POST', '/api/splat/uploads/%s/commit' % uid4, body={'quality': 'standard'})
    check('L6 복구한 잡도 중복 commit 은 같은 job_id duplicate', s == 202 and j.get('job_id') == job_l and j.get('duplicate') is True, (s, j))

    # ── K. 구버전 단일 업로드 POST /api/splat/jobs 는 그대로 동작 (하위 호환) ──
    boundary = '----laimsplat' + uuid.uuid4().hex
    parts = [('--%s\r\nContent-Disposition: form-data; name="quality"\r\n\r\nstandard\r\n' % boundary).encode()]
    for i in range(3):
        parts.append(
            ('--%s\r\nContent-Disposition: form-data; name="images"; filename="frame_%04d.jpg"\r\n'
             'Content-Type: image/jpeg\r\n\r\n' % (boundary, i + 1)).encode() + jpeg(i + 1) + b'\r\n'
        )
    parts.append(('--%s--\r\n' % boundary).encode())
    body = b''.join(parts)
    s, j, _ = api('POST', '/api/splat/jobs', raw=body, ctype='multipart/form-data; boundary=%s' % boundary)
    check('K1 기존 POST /api/splat/jobs 하위 호환 202', s == 202 and j.get('ok') is True and len(j.get('job_id', '')) == 24, (s, j))

    # ════════════ N. 컨테이너 재시작 생존 · 자동 복구 (2026-12-29 · 잡 465bac7d… 유실 사고) ════════════
    ctl_state(gateway_ready=True, group_status='running', jobs_fail=False)

    def now_ms():
        return int(time.time() * 1000)

    def start_job(nframes):
        ctl_state(gateway_ready=True, group_status='running', jobs_fail=False)
        s_, j_, _ = api('POST', '/api/splat/uploads', body={'quality': 'standard'})
        u_ = j_['upload_id']
        body_, ct_ = multipart_frames([(i, jpeg(i)) for i in range(1, nframes + 1)])
        s_, j_, _ = api('POST', '/api/splat/uploads/%s/chunk' % u_, raw=body_, ctype=ct_)
        assert s_ == 200, (s_, j_)
        ctl_reset()
        s_, j_, _ = api('POST', '/api/splat/uploads/%s/commit' % u_, body={'quality': 'standard'})
        assert s_ == 202, (s_, j_)
        return u_, j_['job_id']

    # N1. 정상 commit → 새 인스턴스가 잡을 잃으면(gateway ready · 404) D1 원본으로 자동 재시작
    uid_n, job_n = start_job(3)
    check('N1 업로드 3장 commit → 잡 등록 · GPU POST 1회', len(job_n) == 24 and ctl_calls().get('jobs_post') == 1, job_n)
    ctl_state(job_delete=job_n)  # 컨테이너 재시작 — GPU 디스크의 잡이 사라졌다
    # 방금 보낸 잡(20초 안)은 아직 실패로 보지 않는다
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/server/reap')
    row_n0 = db_one('SELECT status, gpu_job_id, recover_count FROM splat_jobs WHERE job_id = ?', (job_n,))
    check('N2 갓 보낸 잡이 GPU 에 안 보여도 20초 안에는 유지 (age grace · 재제출 없음)',
          s == 200 and row_n0 == ('queued', None, 0) and ctl_calls().get('jobs_post') == 0, (s, j, row_n0))
    db_exec('UPDATE splat_jobs SET created_at = ?, updated_at = ? WHERE job_id = ?', (now_ms() - 60_000, now_ms() - 30_000, job_n))
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/server/reap')
    row_n = db_one('SELECT status, gpu_job_id, recover_count FROM splat_jobs WHERE job_id = ?', (job_n,))
    gpu_n = (row_n[1] or '') if row_n else ''
    check('N3 GPU 에서 사라진 잡 → reap 이 자동으로 다시 맡긴다 (gpu_job_id 새 id · recover_count 1 · status queued)',
          s == 200 and j.get('action') == 'kept' and ctl_calls().get('jobs_post') == 1
          and len(gpu_n) == 24 and gpu_n != job_n and row_n[0] == 'queued' and row_n[2] == 1, (s, j, row_n))
    last = ctl_calls().get('last_job') or {}
    check('N4 다시 맡길 때도 같은 원본 3장을 frame_0001..0003 순서로 보낸다',
          [im.get('name') for im in (last.get('images') or [])] == ['frame_0001.jpg', 'frame_0002.jpg', 'frame_0003.jpg']
          and (last.get('quality') == 'standard'), last)
    s, j, _ = api('GET', '/api/splat/jobs/' + job_n)
    check('N5 앱은 같은 job_id 로 폴링 — 새 GPU 잡(gpu_job_id)의 상태를 받는다', s == 200 and j.get('job_id') == job_n and j.get('status') == 'queued', (s, j))
    ctl_state(job={'id': gpu_n, 'status': 'running', 'stage': 'training', 'progress': 0.7})
    s, j, _ = api('GET', '/api/splat/jobs/' + job_n)
    check('N6 다시 맡긴 잡이 진행 중 → running · training', s == 200 and j.get('status') == 'running' and j.get('stage') == 'training', (s, j))
    ctl_state(job={'id': gpu_n, 'status': 'done', 'stage': 'done', 'progress': 1.0, 'gaussians': 4321,
                   'splat_hex': splat_bytes.hex(), 'ply_hex': ''})
    s, j, _ = api('GET', '/api/splat/jobs/' + job_n)
    check('N7 다시 맡긴 잡 완료 → 보관은 앱 job_id 로 (stored · done)', s == 200 and j.get('status') == 'done' and j.get('stored') is True
          and db_one('SELECT storage FROM splat_results WHERE job_id = ?', (job_n,)) == ('d1',), (s, j))
    check('N8 완료 보관 뒤에는 원본 사진을 지운다 (frames 0)', db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid_n,))[0] == 0)
    s, j, data = api('GET', '/api/splat/jobs/%s/result?format=splat' % job_n)
    check('N9 보관된 결과를 앱 job_id 경로로 내려받기', s == 200 and data == splat_bytes, (s, len(data)))

    # N10. 원본이 없는 잡(구버전으로 이미 지웠거나 통째 업로드)이 사라지면 failed + 사람 읽는 error
    uid_n2, job_n2 = start_job(2)
    ctl_state(job_delete=job_n2)
    db_exec('DELETE FROM splat_upload_frames WHERE upload_id = ?', (uid_n2,))
    db_exec('DELETE FROM splat_upload_parts WHERE upload_id = ?', (uid_n2,))
    db_exec('UPDATE splat_jobs SET created_at = ?, updated_at = ? WHERE job_id = ?', (now_ms() - 60_000, now_ms() - 30_000, job_n2))
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/server/reap')
    row_n2 = db_one('SELECT status, error FROM splat_jobs WHERE job_id = ?', (job_n2,))
    check('N10 원본 없는 유실 잡 → failed · 사람 읽는 한국어 error · GPU 재호출 없음',
          s == 200 and row_n2[0] == 'failed' and '다시 시도' in (row_n2[1] or '') and ctl_calls().get('jobs_post') == 0, (s, j, row_n2))
    s, j, _ = api('GET', '/api/splat/jobs/' + job_n2)
    check('N11 failed 로 끝난 잡의 GET → 404 가 아니라 failed + error (앱이 [다시 시도] 상태로)',
          s == 200 and j.get('status') == 'failed' and '다시 시도' in (j.get('error') or ''), (s, j))

    # N12. 자동 재시작 한도(2회)를 넘으면 failed
    uid_n3, job_n3 = start_job(2)
    ctl_state(job_delete=job_n3)
    db_exec('UPDATE splat_jobs SET created_at = ?, updated_at = ?, recover_count = 2 WHERE job_id = ?', (now_ms() - 60_000, now_ms() - 30_000, job_n3))
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/server/reap')
    row_n3 = db_one('SELECT status, error FROM splat_jobs WHERE job_id = ?', (job_n3,))
    check('N12 재시작 한도 초과 → failed · error · 원본 청소 · GPU 재호출 없음',
          s == 200 and row_n3[0] == 'failed' and '다시 시도' in (row_n3[1] or '') and ctl_calls().get('jobs_post') == 0
          and db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid_n3,))[0] == 0, (s, j, row_n3))

    # N13. GPU 가 꺼져(기동 중도 아님) 있고 5분 넘게 진전 없으면 failed (스톨 감시)
    uid_n4, job_n4 = start_job(2)
    ctl_state(gateway_ready=False, group_status='stopped')
    db_exec('UPDATE splat_jobs SET updated_at = ? WHERE job_id = ?', (now_ms() - 6 * 60 * 1000, job_n4))
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/server/reap')
    row_n4 = db_one('SELECT status, error FROM splat_jobs WHERE job_id = ?', (job_n4,))
    check('N13 꺼진 GPU · 5분 초과 미진전 → failed (5분 스톨 감시) · 원본 청소',
          s == 200 and row_n4[0] == 'failed' and '5분' in (row_n4[1] or '')
          and db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid_n4,))[0] == 0, (s, j, row_n4))

    # N14. GPU 가 새 인스턴스를 띄우는 중(pending)이면 5분이 지나도 기다린다 → ready 가 되면 자동 재시작
    uid_n5, job_n5 = start_job(2)
    ctl_state(gateway_ready=False, group_status='pending')
    db_exec('UPDATE splat_jobs SET created_at = ?, updated_at = ? WHERE job_id = ?', (now_ms() - 7 * 60 * 1000, now_ms() - 6 * 60 * 1000, job_n5))
    s, j, _ = api('POST', '/api/splat/server/reap')
    row_n5 = db_one('SELECT status FROM splat_jobs WHERE job_id = ?', (job_n5,))
    check('N14 새 인스턴스가 뜨는 중(pending)이면 6분 미진전이라도 기다린다 (kept · queued 유지)',
          s == 200 and row_n5[0] == 'queued' and j.get('activeJobId') == job_n5, (s, j, row_n5))
    ctl_state(gateway_ready=True, group_status='running', job_delete=job_n5)  # 새 인스턴스 ready — 그 잡은 없다
    ctl_reset()
    s, j, _ = api('POST', '/api/splat/server/reap')
    row_n5 = db_one('SELECT status, gpu_job_id, recover_count FROM splat_jobs WHERE job_id = ?', (job_n5,))
    gpu_n5 = (row_n5[1] or '') if row_n5 else ''
    check('N15 새 인스턴스 ready → 잡이 없으니 그 순간 자동 재시작 (새 gpu_job_id · recover_count 1)',
          s == 200 and len(gpu_n5) == 24 and gpu_n5 != job_n5 and row_n5[0] == 'queued' and row_n5[2] == 1
          and ctl_calls().get('jobs_post') == 1, (s, j, row_n5))
    # 정리 — 다시 맡긴 잡을 실패로 끝내 원본을 지운다
    ctl_state(job={'id': gpu_n5, 'status': 'failed', 'error': 'cleanup'})
    s, j, _ = api('POST', '/api/splat/server/reap')
    check('N16 정리 — 실패로 끝나면 원본 청소', db_one('SELECT status FROM splat_jobs WHERE job_id = ?', (job_n5,))[0] == 'failed'
          and db_one('SELECT COUNT(*) FROM splat_upload_frames WHERE upload_id = ?', (uid_n5,))[0] == 0, (s, j))

    finish()


if __name__ == '__main__':
    main()
