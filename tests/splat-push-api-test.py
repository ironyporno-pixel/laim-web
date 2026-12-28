#!/usr/bin/env python3
"""3D 스캔 완성 푸시(소유자 저장 · notified_at 원자적 1회 · 알림함 한 줄) — 로컬 통합 검증

실행 (tests/splat-push-runlocal.sh 가 띄운다):
  SPLAT_TEST_BASE=http://127.0.0.1:8794 SPLAT_TEST_MOCK=http://127.0.0.1:8896 \
  SPLAT_TEST_PERSIST=/workspace/tmp/splat-push-persist python3 tests/splat-push-api-test.py

실제 exp.host 로는 보내지 않는다(푸시 토큰을 등록하지 않아 sendPushToUser 가 0건으로 끝난다).
검증: 로그인 토큰으로 잡 만들면 owner_user_id 저장 · 완성 시 notified_at + notices 한 줄 · 두 번 폴링해도 한 번만 ·
      익명 잡은 owner 없음 → 푸시/알림 없음
"""
import glob
import json
import os
import sqlite3
import urllib.error
import urllib.request
import uuid

BASE = os.environ.get('SPLAT_TEST_BASE', 'http://127.0.0.1:8794')
MOCK = os.environ.get('SPLAT_TEST_MOCK', 'http://127.0.0.1:8896')
PERSIST = os.environ.get('SPLAT_TEST_PERSIST', '/workspace/tmp/splat-push-persist')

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


def register(phone, name):
    st, js, _ = api('POST', '/api/auth/register', body={'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js.get('ok'), f'register: {st} {js}'
    row = q1('SELECT id FROM users WHERE phone = ?', (phone,))
    return {'token': js['token'], 'id': row['id'], 'name': name}


def commit_job(token=None):
    st, js, _ = api('POST', '/api/splat/uploads', body={'quality': 'standard'}, token=token)
    if st != 200:
        return st, js
    uid = js['upload_id']
    body, ct = multipart_frames([(1, jpeg(1)), (2, jpeg(2))])
    st, js, _ = api('POST', '/api/splat/uploads/%s/chunk' % uid, raw=body, ctype=ct, token=token)
    if st != 200:
        return st, js
    st, js, _ = api('POST', '/api/splat/uploads/%s/commit' % uid, body={'quality': 'standard'}, token=token)
    return st, js


def main():
    ctl_state(gateway_ready=True, group_status='running')

    # ── A. 로그인 회원이 만든 잡 → owner_user_id 저장 ──
    user = register('01090000011', '스캔소유자')
    st, js = commit_job(user['token'])
    check('A1 로그인 토큰으로 commit → 202', st == 202 and bool((js or {}).get('job_id')), (st, js))
    job_id = (js or {}).get('job_id', '')
    row = q1('SELECT owner_user_id, notified_at, status FROM splat_jobs WHERE job_id = ?', (job_id,))
    check('A2 splat_jobs.owner_user_id = 로그인 회원 · notified_at NULL', row is not None and row['owner_user_id'] == user['id'] and row['notified_at'] is None, row)

    # ── B. GPU 완료 → 폴링이 마무리하며 1회 알림 ──
    ctl_state(job={
        'id': job_id, 'status': 'done', 'gaussians': 12000,
        'splat_hex': 'aabbccdd' * 16, 'ply_hex': '11223344' * 16,
    })
    st, js, _ = api('GET', '/api/splat/jobs/' + job_id)
    check('B1 완료 잡 폴링 → 200 · done', st == 200 and (js or {}).get('status') == 'done', (st, js))
    row = q1('SELECT stored_at, notified_at FROM splat_jobs WHERE job_id = ?', (job_id,))
    check('B2 보관 성공(stored_at) · notified_at 기록', row is not None and row['stored_at'] is not None and row['notified_at'] is not None, row)
    notices = q("SELECT kind, title, body, read FROM notices WHERE user_id = ? ORDER BY created_at DESC", (user['id'],))
    check('B3 알림함 한 줄 — system · 3D 스캔이 완성됐어요 / 지금 열어 확인해 보세요', len(notices) == 1 and notices[0]['kind'] == 'system' and notices[0]['title'] == '3D 스캔이 완성됐어요' and notices[0]['body'] == '지금 열어 확인해 보세요' and notices[0]['read'] == 0, notices)
    first_notified = row['notified_at'] if row else None

    # ── C. 다시 폴링해도 두 번 울리지 않는다 ──
    st2, js2, _ = api('GET', '/api/splat/jobs/' + job_id)
    row2 = q1('SELECT notified_at FROM splat_jobs WHERE job_id = ?', (job_id,))
    notices2 = q("SELECT COUNT(*) AS n FROM notices WHERE user_id = ?", (user['id'],))[0]['n']
    check('C1 재폴링 → 200 · notified_at 그대로 · 알림 1건 유지', st2 == 200 and row2['notified_at'] == first_notified and notices2 == 1, (st2, row2, notices2))

    # ── D. 익명 잡(토큰 없음) → owner 없음 · 알림 없음 ──
    # 앞 잡이 끝나며 GPU 를 껐을 수 있으니 다시 켜진 상태로
    ctl_state(gateway_ready=True, group_status='running')
    st, js = commit_job(None)
    check('D1 토큰 없이 commit → 202 (익명 유지)', st == 202 and bool((js or {}).get('job_id')), (st, js))
    anon_id = (js or {}).get('job_id', '')
    arow = q1('SELECT owner_user_id, notified_at FROM splat_jobs WHERE job_id = ?', (anon_id,))
    check('D2 익명 잡 owner_user_id NULL', arow is not None and arow['owner_user_id'] is None, arow)
    ctl_state(job={
        'id': anon_id, 'status': 'done', 'gaussians': 500,
        'splat_hex': 'aabbccdd' * 16, 'ply_hex': '11223344' * 16,
    })
    st, js, _ = api('GET', '/api/splat/jobs/' + anon_id)
    arow = q1('SELECT stored_at, notified_at FROM splat_jobs WHERE job_id = ?', (anon_id,))
    total_notices = q("SELECT COUNT(*) AS n FROM notices")[0]['n']
    check('D3 익명 잡 완성 → 보관은 되고 notified_at NULL · 알림 0건', st == 200 and (js or {}).get('status') == 'done' and arow['stored_at'] is not None and arow['notified_at'] is None and total_notices == 1, (st, arow, total_notices))

    # ── E. 사용자 알림 API 에도 한 줄이 보인다 ──
    st, js, _ = api('GET', '/api/notices', token=user['token'])
    check('E1 /api/notices → 시스템 알림 한 줄 포함', st == 200 and isinstance(js, dict) and any(n.get('title') == '3D 스캔이 완성됐어요' for n in (js.get('notices') or [])), (st, js))

    passed = sum(1 for _, ok in RESULTS if ok)
    print('\n=== %d/%d PASS ===' % (passed, len(RESULTS)))
    if passed != len(RESULTS):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
