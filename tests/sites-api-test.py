#!/usr/bin/env python3
"""현장 노트 1단계(/api/sites) 로컬 통합 검증 — wrangler pages dev + D1

실행 (tests/sites-runlocal.sh 가 띄운다):
  SITES_TEST_BASE=http://127.0.0.1:8796 \
  SITES_TEST_DB_DIR=/workspace/tmp/sites-persist/v3/d1/miniflare-D1DatabaseObject \
  python3 tests/sites-api-test.py

검증: 인증(401) · 만들기 검증(400) · 만들기/목록/상세 · 남의 현장 404 · 편집(owner 만) ·
      3D 스캔 붙이기/떼기(중복 409 · 없는 잡 404) · 내 역할 설정(돈 정보는 owner 에게만) · 삭제
"""
import glob
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get('SITES_TEST_BASE', 'http://127.0.0.1:8796')
DB_DIR = os.environ.get('SITES_TEST_DB_DIR', '')

RESULTS = []


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ((' :: ' + str(detail)[:600]) if detail != '' else ''))


def req(method, url, body=None, token=None):
    h = {'Accept': 'application/json'}
    data = None
    if body is not None:
        data = json.dumps(body).encode('utf-8')
        h['Content-Type'] = 'application/json'
    if token:
        h['Authorization'] = 'Bearer ' + token
    r = urllib.request.Request(url, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=30) as res:
            raw = res.read()
            return res.status, (json.loads(raw.decode('utf-8')) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            parsed = json.loads(raw.decode('utf-8')) if raw else None
        except Exception:
            parsed = None
        return e.code, parsed


def api(method, path, body=None, token=None):
    return req(method, BASE + path, body=body, token=token)


def db_path():
    files = sorted(glob.glob(os.path.join(DB_DIR, '*.sqlite')))
    if not files:
        raise RuntimeError('D1 sqlite not found under %s' % DB_DIR)
    return files[0]


def db_exec(sql, params=()):
    con = sqlite3.connect(db_path(), timeout=15)
    try:
        con.execute(sql, params)
        con.commit()
    finally:
        con.close()


def db_one(sql, params=()):
    con = sqlite3.connect(db_path(), timeout=15)
    try:
        return con.execute(sql, params).fetchone()
    finally:
        con.close()


def register(phone, name):
    st, js = api('POST', '/api/auth/register', body={'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js and js.get('ok'), 'register failed: %s %s' % (st, js)
    row = db_one('SELECT id FROM users WHERE phone = ?', (phone,))
    return {'token': js['token'], 'id': row[0], 'name': name}


def main():
    now = int(time.time() * 1000)
    job1 = 'a' * 24
    job2 = 'b' * 24
    job3 = 'c' * 24
    job4 = 'd' * 24
    # 3D 스캔 기록을 직접 넣어 둔다 (붙이기는 splat_jobs 또는 splat_results 존재를 확인한다)
    db_exec(
        "INSERT OR REPLACE INTO splat_jobs (job_id, status, quality, frames, created_at, updated_at, finished_at, stored_at) "
        "VALUES (?, 'done', 'standard', 58, ?, ?, ?, ?)",
        (job1, now, now, now, now),
    )
    db_exec(
        "INSERT OR REPLACE INTO splat_results (job_id, splat_bytes, ply_bytes, gaussians, storage, splat_chunks, ply_chunks, stored_at) "
        "VALUES (?, 123456, 0, 1000, 'r2', 1, 0, ?)",
        (job1, now),
    )
    db_exec(
        "INSERT OR REPLACE INTO splat_jobs (job_id, status, quality, frames, created_at, updated_at) "
        "VALUES (?, 'queued', 'fast', 40, ?, ?)",
        (job2, now, now),
    )
    db_exec(
        "INSERT OR REPLACE INTO splat_jobs (job_id, status, quality, frames, created_at, updated_at) "
        "VALUES (?, 'running', 'standard', 60, ?, ?)",
        (job3, now, now),
    )
    # job4 는 splat_jobs 행 없이 보관된 결과(splat_results)만 있다 — 붙이기 존재 확인이 결과만으로도 되는지
    db_exec(
        "INSERT OR REPLACE INTO splat_results (job_id, splat_bytes, ply_bytes, gaussians, storage, splat_chunks, ply_chunks, stored_at) "
        "VALUES (?, 2048, 0, 500, 'd1', 1, 0, ?)",
        (job4, now - 5000),
    )

    A = register('01091000001', '현장관리자')
    B = register('01091000002', '다른사람')

    # ── A. 인증 · 검증 ──
    st, js = api('GET', '/api/sites')
    check('A1 로그인 없이 목록 → 401', st == 401, (st, js))
    st, js = api('POST', '/api/sites', body={'title': 'x'})
    check('A2 로그인 없이 만들기 → 401', st == 401, (st, js))
    st, js = api('POST', '/api/sites', body={'title': ''}, token=A['token'])
    check('A3 빈 이름 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites', body={'title': '날짜형식', 'start_date': '2026.12.29'}, token=A['token'])
    check('A4 날짜 형식 틀림 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites', body={'title': '역전', 'start_date': '2026-12-30', 'end_date': '2026-12-01'}, token=A['token'])
    check('A5 시작일 > 종료일 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites', body={'title': '상태', 'status': 'nope'}, token=A['token'])
    check('A6 알 수 없는 상태 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites', body={'title': '평수', 'area_pyeong': -3}, token=A['token'])
    check('A7 평수 음수 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites', body={'title': 'x' * 61}, token=A['token'])
    check('A8 이름 60자 초과 → 400', st == 400, (st, js))

    # ── B. 만들기 · 목록 ──
    st, js = api('POST', '/api/sites', body={
        'title': '충인동 주택', 'address': '경기 수원시 팔달구 충인동', 'area_pyeong': 17,
        'status': 'active', 'start_date': '2026-12-22', 'end_date': '2026-12-30',
    }, token=A['token'])
    site1 = (js or {}).get('site') or {}
    check('B1 현장 만들기 → 201 · 만든 사람이 owner', st == 201 and site1.get('role') == 'owner', (st, js))
    check('B2 상세 필드 · counts 0 · can_see_money true', site1.get('title') == '충인동 주택' and site1.get('area_pyeong') == 17
          and site1.get('start_date') == '2026-12-22' and site1.get('end_date') == '2026-12-30'
          and site1.get('counts') == {'splats': 0, 'drawings': 0, 'quotes': 0, 'orders': 0}
          and site1.get('can_see_money') is True
          and isinstance(site1.get('members'), list) and len(site1['members']) == 1
          and site1['members'][0]['role'] == 'owner' and site1['members'][0]['user_name'] == '현장관리자'
          and site1.get('splats') == [], site1)
    check('B3 현장 id 는 24자리 hex', len(site1.get('id', '')) == 24 and all(c in '0123456789abcdef' for c in site1.get('id', '')), site1.get('id'))
    site1_id = site1.get('id')

    st, js = api('POST', '/api/sites', body={'title': '앤더슨벨 안국점', 'status': 'quote'}, token=A['token'])
    site2 = (js or {}).get('site') or {}
    check('B4 두 번째 현장(견적) → 201', st == 201 and site2.get('status') == 'quote', (st, js))
    site2_id = site2.get('id')

    st, js = api('GET', '/api/sites', token=A['token'])
    ids = [s['id'] for s in (js or {}).get('sites', [])]
    check('B5 내 현장 목록 2개 · 진행 중이 견적보다 먼저', st == 200 and len(ids) == 2 and ids[0] == site1_id and ids[1] == site2_id, (st, js))
    st, js = api('GET', '/api/sites', token=B['token'])
    check('B6 다른 사람 목록은 0개', st == 200 and (js or {}).get('sites') == [], (st, js))

    # ── C. 상세 · 편집 · 남의 현장 ──
    st, js = api('GET', '/api/sites/%s' % site1_id, token=B['token'])
    check('C1 남의 현장 상세 → 404', st == 404, (st, js))
    st, js = api('PATCH', '/api/sites/%s' % site1_id, body={'title': '해킹'}, token=B['token'])
    check('C2 남의 현장 편집 → 404', st == 404, (st, js))
    st, js = api('POST', '/api/sites/%s/splats' % site1_id, body={'job_id': job1}, token=B['token'])
    check('C3 남의 현장에 스캔 붙이기 → 404', st == 404, (st, js))
    st, js = api('GET', '/api/sites/zzz', token=A['token'])
    check('C4 잘못된 현장 id → 404', st == 404, (st, js))

    st, js = api('PATCH', '/api/sites/%s' % site1_id, body={
        'title': '충인동 주택 2', 'address': '수원시 팔달구 충인동 1', 'area_pyeong': 17.5,
        'status': 'active', 'start_date': '2026-12-23', 'end_date': '2026-12-31',
    }, token=A['token'])
    edited = (js or {}).get('site') or {}
    check('C5 편집 → 200 · 값 반영', st == 200 and edited.get('title') == '충인동 주택 2' and edited.get('area_pyeong') == 17.5
          and edited.get('start_date') == '2026-12-23' and edited.get('end_date') == '2026-12-31', (st, js))
    st, js = api('PATCH', '/api/sites/%s' % site1_id, body={'start_date': '2027-01-05'}, token=A['token'])
    check('C6 편집도 시작일 > 종료일 → 400', st == 400, (st, js))
    st, js = api('PATCH', '/api/sites/%s' % site1_id, body={'title': '   '}, token=A['token'])
    check('C7 빈 이름 편집 → 400', st == 400, (st, js))

    # ── D. 3D 스캔 붙이기 ──
    st, js = api('POST', '/api/sites/%s/splats' % site1_id, body={'job_id': 'nope'}, token=A['token'])
    check('D1 잘못된 job_id → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/splats' % site1_id, body={'job_id': 'e' * 24}, token=A['token'])
    check('D2 없는 3D 스캔 → 404', st == 404, (st, js))
    st, js = api('POST', '/api/sites/%s/splats' % site1_id, body={'job_id': job1, 'room_label': '거실'}, token=A['token'])
    s = (js or {}).get('site') or {}
    spl = (s.get('splats') or [{}])[0]
    check('D3 3D 스캔 붙이기 → 200 · splats 1 · counts.splats 1', st == 200 and len(s.get('splats', [])) == 1
          and s.get('counts', {}).get('splats') == 1 and js.get('attached') == job1, (st, js))
    check('D4 붙인 스캔 정보(방 이름 · 58장 · 완료 · 보관됨 · gaussians)', spl.get('job_id') == job1 and spl.get('room_label') == '거실'
          and spl.get('title') == '거실' and spl.get('frames') == 58 and spl.get('status') == 'done'
          and spl.get('stored') is True and spl.get('gaussians') == 1000 and spl.get('quality') == 'standard', spl)
    st, js = api('POST', '/api/sites/%s/splats' % site1_id, body={'job_id': job1, 'room_label': '주방'}, token=A['token'])
    s = (js or {}).get('site') or {}
    check('D5 같은 스캔 다시 붙이면 방 이름만 갱신 (중복 없음)', st == 200 and len(s.get('splats', [])) == 1
          and s['splats'][0].get('room_label') == '주방', (st, js))
    st, js = api('POST', '/api/sites/%s/splats' % site1_id, body={'job_id': job2}, token=A['token'])
    s = (js or {}).get('site') or {}
    spl2 = [x for x in s.get('splats', []) if x.get('job_id') == job2]
    check('D6 아직 만드는 중인 잡도 붙는다 (queued · 방 이름 없으면 3D 스캔)', st == 200 and len(s.get('splats', [])) == 2
          and len(spl2) == 1 and spl2[0].get('status') == 'queued' and spl2[0].get('title') == '3D 스캔' and spl2[0].get('stored') is False, (st, js))
    st, js = api('POST', '/api/sites/%s/splats' % site2_id, body={'job_id': job1}, token=A['token'])
    check('D7 다른 현장에 이미 붙은 스캔 → 409 already_attached', st == 409 and (js or {}).get('code') == 'already_attached', (st, js))
    st, js = api('POST', '/api/sites/%s/splats' % site2_id, body={'job_id': job3}, token=A['token'])
    check('D8 두 번째 현장에 다른 스캔 붙이기 → 200', st == 200 and (js or {}).get('site', {}).get('counts', {}).get('splats') == 1, (st, js))
    st, js = api('GET', '/api/sites', token=A['token'])
    counts = {x['id']: x['counts']['splats'] for x in (js or {}).get('sites', [])}
    check('D9 목록 counts 에도 붙은 스캔 수', counts.get(site1_id) == 2 and counts.get(site2_id) == 1, counts)

    # ── E. 내 역할 설정 ──
    st, js = api('PATCH', '/api/sites/%s/role' % site1_id, body={'role': 'boss'}, token=A['token'])
    check('E1 알 수 없는 역할 → 400', st == 400, (st, js))
    st, js = api('PATCH', '/api/sites/%s/role' % site1_id, body={'role': 'worker'}, token=A['token'])
    s = (js or {}).get('site') or {}
    check('E2 작업자로 바꾸면 can_see_money false', st == 200 and s.get('role') == 'worker' and s.get('can_see_money') is False, (st, js))
    check('E3 작업자에겐 돈 정보가 내려오지 않는다', 'money' not in s and not any(k in s for k in ('quote_amount', 'expense', 'budget', 'expected_profit', 'amount')), list(s.keys()))
    st, js = api('PATCH', '/api/sites/%s' % site1_id, body={'title': '작업자 편집'}, token=A['token'])
    check('E4 작업자는 현장 편집 → 403', st == 403, (st, js))
    st, js = api('POST', '/api/sites/%s/splats' % site1_id, body={'job_id': job4}, token=A['token'])
    check('E5 작업자는 3D 스캔 붙이기 가능 → 200 (splat_results 만 있는 잡도)', st == 200 and any(x['job_id'] == job4 for x in (js or {}).get('site', {}).get('splats', [])), (st, js))
    st, js = api('DELETE', '/api/sites/%s/splats/%s' % (site1_id, job4), token=A['token'])
    check('E6 작업자는 3D 스캔 떼기 가능 → 200', st == 200 and all(x['job_id'] != job4 for x in (js or {}).get('site', {}).get('splats', [])), (st, js))
    st, js = api('PATCH', '/api/sites/%s/role' % site1_id, body={'role': 'client'}, token=A['token'])
    s = (js or {}).get('site') or {}
    check('E7 발주자로 바꾸면 can_see_money false', st == 200 and s.get('role') == 'client' and s.get('can_see_money') is False, (st, js))
    st, js = api('POST', '/api/sites/%s/splats' % site1_id, body={'job_id': job4}, token=A['token'])
    check('E8 발주자는 3D 스캔 붙이기 → 403', st == 403, (st, js))
    st, js = api('DELETE', '/api/sites/%s/splats/%s' % (site1_id, job2), token=A['token'])
    check('E9 발주자는 3D 스캔 떼기 → 403', st == 403, (st, js))
    st, js = api('GET', '/api/sites/%s' % site1_id, token=A['token'])
    check('E10 발주자도 현장 상세는 본다 (역할 client · splats 2)', st == 200 and (js or {}).get('site', {}).get('role') == 'client'
          and len((js or {}).get('site', {}).get('splats', [])) == 2, (st, js))
    st, js = api('PATCH', '/api/sites/%s/role' % site1_id, body={'role': 'owner'}, token=A['token'])
    check('E11 관리자로 되돌리면 can_see_money true', st == 200 and (js or {}).get('site', {}).get('can_see_money') is True, (st, js))
    check('E12 site_members.role = owner 로 저장', db_one('SELECT role FROM site_members WHERE site_id = ? AND user_id = ?', (site1_id, A['id']))[0] == 'owner')

    # ── F. 떼기 ──
    st, js = api('DELETE', '/api/sites/%s/splats/%s' % (site1_id, job1), token=A['token'])
    s = (js or {}).get('site') or {}
    check('F1 스캔 떼기 → 200 · counts.splats 1', st == 200 and s.get('counts', {}).get('splats') == 1
          and [x['job_id'] for x in s.get('splats', [])] == [job2], (st, js))
    check('F2 떼도 splat_results · splat_jobs 는 남는다', db_one('SELECT 1 FROM splat_results WHERE job_id = ?', (job1,)) is not None
          and db_one('SELECT 1 FROM splat_jobs WHERE job_id = ?', (job1,)) is not None)
    st, js = api('DELETE', '/api/sites/%s/splats/%s' % (site1_id, job1), token=A['token'])
    check('F3 이 현장에 없는 스캔 떼기 → 404', st == 404, (st, js))

    # ── G. 삭제 ──
    st, js = api('DELETE', '/api/sites/%s' % site2_id, token=B['token'])
    check('G1 남의 현장 삭제 → 404', st == 404, (st, js))
    st, js = api('DELETE', '/api/sites/%s' % site2_id, token=A['token'])
    check('G2 현장 삭제 → 200', st == 200 and (js or {}).get('deleted') == site2_id, (st, js))
    st, js = api('GET', '/api/sites/%s' % site2_id, token=A['token'])
    check('G3 삭제한 현장 → 404', st == 404, (st, js))
    check('G4 삭제하면 붙였던 링크도 정리 · splat_jobs 는 남는다',
          db_one('SELECT 1 FROM site_splats WHERE site_id = ?', (site2_id,)) is None
          and db_one('SELECT 1 FROM site_members WHERE site_id = ?', (site2_id,)) is None
          and db_one('SELECT 1 FROM splat_jobs WHERE job_id = ?', (job3,)) is not None)
    st, js = api('DELETE', '/api/sites/%s' % site1_id, token=A['token'])
    check('G5 첫 현장 삭제 → 200', st == 200, (st, js))
    st, js = api('GET', '/api/sites', token=A['token'])
    check('G6 목록 빈 배열', st == 200 and (js or {}).get('sites') == [], (st, js))
    check('G7 sites · site_members · site_splats 정리 · splat_jobs 3건 보존',
          db_one('SELECT COUNT(*) FROM sites')[0] == 0 and db_one('SELECT COUNT(*) FROM site_members')[0] == 0
          and db_one('SELECT COUNT(*) FROM site_splats')[0] == 0
          and db_one('SELECT COUNT(*) FROM splat_jobs WHERE job_id IN (?, ?, ?)', (job1, job2, job3))[0] == 3)

    failed = [n for n, ok in RESULTS if not ok]
    print('\n%d/%d passed' % (len(RESULTS) - len(failed), len(RESULTS)))
    if failed:
        print('FAILED: ' + ', '.join(failed))
        sys.exit(1)


if __name__ == '__main__':
    main()
