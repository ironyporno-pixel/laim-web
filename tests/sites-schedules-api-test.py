#!/usr/bin/env python3
"""현장 노트 2단계(일정 · 내 달력) 로컬 통합 검증 — wrangler pages dev + D1

실행 (tests/sites-schedules-runlocal.sh 가 띄운다):
  SITES_TEST_BASE=http://127.0.0.1:8797 \
  SITES_TEST_DB_DIR=/workspace/tmp/sites-schedules-persist/v3/d1/miniflare-D1DatabaseObject \
  python3 tests/sites-schedules-api-test.py

검증: 인증(401) · 입력 검증(400) · 일정 추가/목록/편집/삭제 · 공정 21종 기본 일정(preset auto21, 409/ replace) ·
      작업자 상태만 변경(403) · 발주자 편집 403 · GET /api/my/calendar 날짜별 묶기(site_id · site_name · role)
"""
import glob
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get('SITES_TEST_BASE', 'http://127.0.0.1:8797')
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


def add_member(site_id, user_id, role):
    now = int(time.time() * 1000)
    db_exec(
        'INSERT OR REPLACE INTO site_members (site_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        (site_id, user_id, role, now, now),
    )


def main():
    A = register('01092000001', '일정관리자')
    B = register('01092000002', '일정작업자')
    C = register('01092000003', '일정발주자')
    D = register('01092000004', '남남')

    # ── A. 인증 · 기본 검증 ──
    st, js = api('GET', '/api/sites/nope/schedules')
    check('A1 로그인 없이 일정 목록 → 401', st == 401, (st, js))
    st, js = api('GET', '/api/my/calendar')
    check('A2 로그인 없이 내 달력 → 401', st == 401, (st, js))

    st, js = api('POST', '/api/sites', body={'title': '일정 테스트 현장', 'start_date': '2026-12-29', 'end_date': '2027-02-10'}, token=A['token'])
    site = (js or {}).get('site') or {}
    site_id = site.get('id')
    check('A3 현장 만들기 → 201 · schedule_count 0', st == 201 and site.get('schedule_count') == 0, (st, js))

    add_member(site_id, B['id'], 'worker')
    add_member(site_id, C['id'], 'client')

    st, js = api('GET', '/api/sites/%s/schedules' % site_id, token=A['token'])
    check('A4 일정 목록 처음엔 빈 배열', st == 200 and (js or {}).get('schedules') == [], (st, js))
    st, js = api('GET', '/api/sites/%s/schedules?month=2027-13' % site_id, token=A['token'])
    check('A5 잘못된 month → 400', st == 400, (st, js))
    st, js = api('GET', '/api/sites/%s/schedules' % site_id, token=D['token'])
    check('A6 남의 현장 일정 → 404', st == 404, (st, js))

    # ── B. 일정 추가 (단건) + 검증 ──
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'work_date': '2026-12-29'}, token=A['token'])
    check('B1 제목·공정 없음 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': '날짜없음'}, token=A['token'])
    check('B2 날짜 없음 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': '형식', 'work_date': '2026.12.29'}, token=A['token'])
    check('B3 날짜 형식 틀림 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': '공정', 'work_date': '2026-12-29', 'process_code': '우주정거장'}, token=A['token'])
    check('B4 모르는 공정 코드 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': '역전', 'work_date': '2026-12-30', 'end_date': '2026-12-29'}, token=A['token'])
    check('B5 종료일 < 시작일 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': '상태', 'work_date': '2026-12-29', 'status': 'nope'}, token=A['token'])
    check('B6 모르는 상태 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': '제목'}, token=B['token'])
    check('B7 작업자는 일정 추가 → 403', st == 403, (st, js))
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': '제목'}, token=C['token'])
    check('B8 발주자는 일정 추가 → 403', st == 403, (st, js))

    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={
        'title': '철거 시작', 'process_code': '철거', 'work_date': '2026-12-29', 'end_date': '2026-12-30',
        'assignee_name': '김목수', 'memo': '현관 보양 먼저',
    }, token=A['token'])
    sch = (js or {}).get('schedule') or {}
    sch1_id = sch.get('id')
    check('B9 일정 추가 → 201 · 필드 반영 · 기본 상태 todo',
          st == 201 and sch.get('title') == '철거 시작' and sch.get('process_code') == '철거'
          and sch.get('work_date') == '2026-12-29' and sch.get('end_date') == '2026-12-30'
          and sch.get('assignee_name') == '김목수' and sch.get('memo') == '현관 보양 먼저'
          and sch.get('status') == 'todo' and len(sch.get('id', '')) == 24, (st, js))
    check('B10 일정 id 는 site_id 와 연결', sch.get('site_id') == site_id, sch)

    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={
        'process_code': '목공', 'work_date': '2026-12-31', 'status': 'doing',
    }, token=A['token'])
    sch_p = (js or {}).get('schedule') or {}
    check('B11 제목 없이 공정만 → 제목 = 공정 이름 · status doing',
          st == 201 and sch_p.get('title') == '목공' and sch_p.get('process_code') == '목공' and sch_p.get('status') == 'doing', (st, js))

    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': '공정 없이 제목만', 'work_date': '2027-01-03'}, token=A['token'])
    check('B12 공정 null 허용', st == 201 and (js or {}).get('schedule', {}).get('process_code') is None, (st, js))

    st, js = api('GET', '/api/sites/%s/schedules' % site_id, token=A['token'])
    check('B13 목록 3건 · 날짜순', st == 200 and [s['title'] for s in (js or {}).get('schedules', [])] == ['철거 시작', '목공', '공정 없이 제목만'], (st, js))
    st, js = api('GET', '/api/sites/%s' % site_id, token=A['token'])
    check('B14 현장 상세 schedule_count 3', st == 200 and (js or {}).get('site', {}).get('schedule_count') == 3, (st, js))

    # ── C. 공정 21종 기본 일정 채우기 (preset auto21) ──
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'preset': 'auto21', 'start_date': '2027-01-04'}, token=A['token'])
    check('C1 일정이 이미 있으면 preset → 409 already_has_schedules',
          st == 409 and (js or {}).get('code') == 'already_has_schedules', (st, js))
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'preset': 'auto21', 'start_date': '2027-01-04'}, token=B['token'])
    check('C2 작업자는 preset → 403', st == 403, (st, js))

    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'preset': 'auto21', 'start_date': '2027-01-04', 'replace': True}, token=A['token'])
    scheds = (js or {}).get('schedules') or []
    names = [s.get('process_code') for s in scheds]
    check('C3 preset auto21 replace → 201 · 21개', st == 201 and (js or {}).get('created') == 21 and len(scheds) == 21, (st, js))
    check('C4 공정 21종 순서 — 보양 → 철거 → … → 청소',
          names[:5] == ['보양', '철거', '폐기물', '설비', '전기'] and names[-3:] == ['에어컨', '양중', '청소']
          and len(set(names)) == 21, names)
    check('C5 첫 일정(보양) 2027-01-04 하루 · 두 번째(철거) 2027-01-05~01-06',
          scheds[0]['work_date'] == '2027-01-04' and scheds[0]['end_date'] == ''
          and scheds[1]['work_date'] == '2027-01-05' and scheds[1]['end_date'] == '2027-01-06', scheds[:2])
    check('C6 마지막 일정(청소) 날짜 = 시작일 + 29일 (총 30일)', scheds[-1]['work_date'] == '2027-02-02', scheds[-1])
    check('C7 preset 일정 모두 status todo · 공정 코드 = 제목',
          all(s['status'] == 'todo' and s['title'] == s['process_code'] for s in scheds), scheds[:1])
    st, js = api('GET', '/api/sites/%s/schedules?month=2027-01' % site_id, token=A['token'])
    jan = (js or {}).get('schedules') or []
    check('C8 ?month=2027-01 — 1월에 걸친 일정만', st == 200 and len(jan) > 0 and all(
        (s['work_date'].startswith('2027-01') or (s.get('end_date') or '').startswith('2027-01')) for s in jan), len(jan))
    st, js = api('GET', '/api/sites/%s/schedules?month=2026-12' % site_id, token=A['token'])
    check('C9 ?month=2026-12 — 12월 일정 0', st == 200 and (js or {}).get('schedules') == [], (st, js))

    # ── D. 일정 편집 (관리자 · 작업자 · 발주자) ──
    st, js = api('GET', '/api/sites/%s/schedules' % site_id, token=A['token'])
    first = (js or {}).get('schedules', [{}])[0]
    first_id = first.get('id')
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'title': '보양재 붙이기', 'memo': '엘베 보양 포함'}, token=A['token'])
    check('D1 관리자 제목·메모 편집 → 200', st == 200 and (js or {}).get('schedule', {}).get('title') == '보양재 붙이기'
          and (js or {}).get('schedule', {}).get('memo') == '엘베 보양 포함', (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'process_code': None}, token=A['token'])
    check('D2 공정 코드 비우기(null) → 200', st == 200 and (js or {}).get('schedule', {}).get('process_code') is None, (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'process_code': '보양'}, token=A['token'])
    check('D3 공정 코드 다시 지정 → 200', st == 200 and (js or {}).get('schedule', {}).get('process_code') == '보양', (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'end_date': '2027-01-01', 'work_date': '2027-01-04'}, token=A['token'])
    check('D4 종료일 < 시작일 편집 → 400', st == 400, (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'status': 'nope'}, token=A['token'])
    check('D5 모르는 상태 편집 → 400', st == 400, (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={}, token=A['token'])
    check('D6 빈 편집 → 400', st == 400, (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/000000000000000000000000' % site_id, body={'status': 'done'}, token=A['token'])
    check('D7 없는 일정 편집 → 404', st == 404, (st, js))

    # 작업자: 상태만
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'status': 'doing'}, token=B['token'])
    check('D8 작업자 상태 변경(doing) → 200', st == 200 and (js or {}).get('schedule', {}).get('status') == 'doing', (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'status': 'done'}, token=B['token'])
    check('D9 작업자 상태 변경(done) → 200', st == 200 and (js or {}).get('schedule', {}).get('status') == 'done', (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'title': '작업자 수정'}, token=B['token'])
    check('D10 작업자는 제목 편집 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'status': 'todo', 'memo': '메모'}, token=B['token'])
    check('D11 작업자가 상태+메모 함께 → 403', st == 403, (st, js))

    # 발주자 · 남
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'status': 'todo'}, token=C['token'])
    check('D12 발주자 상태 변경 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, first_id), body={'status': 'todo'}, token=D['token'])
    check('D13 남의 현장 일정 편집 → 404', st == 404, (st, js))

    # 목록은 작업자·발주자도 본다
    st, js = api('GET', '/api/sites/%s/schedules' % site_id, token=B['token'])
    check('D14 작업자도 일정 목록 조회 → 200 · 21건', st == 200 and len((js or {}).get('schedules', [])) == 21, (st, js))
    st, js = api('GET', '/api/sites/%s/schedules' % site_id, token=C['token'])
    check('D15 발주자도 일정 목록 조회 → 200', st == 200 and len((js or {}).get('schedules', [])) == 21, (st, js))

    # ── E. 내 달력 (/api/my/calendar) ──
    st, js = api('GET', '/api/my/calendar?month=2027-01', token=A['token'])
    cal = js or {}
    days = cal.get('days') or {}
    check('E1 내 달력 2027-01 → 200 · month · total', st == 200 and cal.get('month') == '2027-01' and cal.get('total') == len(cal.get('schedules', [])), (st, list(cal.keys())))
    check('E2 날짜별 묶기 — days 의 날짜 키 = 일정 work_date · 모든 일정에 site_id · site_name · role',
          len(days) > 0 and all(k == it['work_date'] for k, arr in days.items() for it in arr)
          and all(it.get('site_id') == site_id and it.get('site_name') == '일정 테스트 현장' and it.get('role') == 'owner'
                  for arr in days.values() for it in arr), list(days.items())[:1])
    check('E3 2027-01-04 에 보양 일정이 들어 있다', '2027-01-04' in days and any(it['title'] == '보양재 붙이기' for it in days['2027-01-04']), list(days.keys())[:4])
    # 1월 일정: 2027-01-01 이전 시작도 1월 종료일이 1월이면 포함됨 — 전체 일정 수 확인
    st, js = api('GET', '/api/my/calendar?month=2027-01', token=B['token'])
    bcal = js or {}
    check('E4 작업자 내 달력에도 같은 현장 일정(role=worker)', st == 200 and bcal.get('total') == cal.get('total')
          and all(it.get('role') == 'worker' for it in bcal.get('schedules', [])), (st, bcal.get('total')))
    st, js = api('GET', '/api/my/calendar?month=2027-01', token=C['token'])
    check('E5 발주자 내 달력에도 같은 현장 일정(role=client)', st == 200 and all(it.get('role') == 'client' for it in (js or {}).get('schedules', [])), (st, (js or {}).get('total')))
    st, js = api('GET', '/api/my/calendar?month=2027-01', token=D['token'])
    check('E6 현장 사람이 아닌 사람의 내 달력은 비어 있다', st == 200 and (js or {}).get('total') == 0 and (js or {}).get('days') == {}, (st, js))
    st, js = api('GET', '/api/my/calendar?month=2027-02', token=A['token'])
    check('E7 2027-02 내 달력 — 2월에 걸친 일정(청소 02-02 등)이 들어 있다', st == 200 and '2027-02-02' in (js or {}).get('days', {}), (st, list((js or {}).get('days', {}).keys())[-3:]))
    st, js = api('GET', '/api/my/calendar', token=A['token'])
    check('E8 month 없이 → 이번 달(KST) · 200 · month 키', st == 200 and bool((js or {}).get('month')) and len((js or {}).get('month')) == 7, (st, js))
    st, js = api('GET', '/api/my/calendar?month=2027-1', token=A['token'])
    check('E9 잘못된 month → 400', st == 400, (st, js))

    # ── F. 삭제 ──
    st, js = api('DELETE', '/api/sites/%s/schedules/%s' % (site_id, first_id), token=B['token'])
    check('F1 작업자는 일정 삭제 → 403', st == 403, (st, js))
    st, js = api('DELETE', '/api/sites/%s/schedules/%s' % (site_id, first_id), token=C['token'])
    check('F2 발주자는 일정 삭제 → 403', st == 403, (st, js))
    st, js = api('DELETE', '/api/sites/%s/schedules/%s' % (site_id, first_id), token=A['token'])
    check('F3 관리자 일정 삭제 → 200', st == 200 and (js or {}).get('deleted') == first_id, (st, js))
    st, js = api('DELETE', '/api/sites/%s/schedules/%s' % (site_id, first_id), token=A['token'])
    check('F4 이미 지운 일정 → 404', st == 404, (st, js))
    st, js = api('GET', '/api/sites/%s/schedules' % site_id, token=A['token'])
    check('F5 남은 일정 20건', st == 200 and len((js or {}).get('schedules', [])) == 20, (st, len((js or {}).get('schedules', []))))
    check('F6 DB 에서도 20건', db_one('SELECT COUNT(*) FROM site_schedules WHERE site_id = ?', (site_id,))[0] == 20)

    # 현장 삭제 시 일정도 정리
    st, js = api('DELETE', '/api/sites/%s' % site_id, token=A['token'])
    check('F7 현장 삭제 → 200 · 일정도 함께 정리', st == 200 and db_one('SELECT COUNT(*) FROM site_schedules WHERE site_id = ?', (site_id,))[0] == 0, (st, js))

    failed = [n for n, ok in RESULTS if not ok]
    print('\n%d/%d passed' % (len(RESULTS) - len(failed), len(RESULTS)))
    if failed:
        print('FAILED: ' + ', '.join(failed))
        sys.exit(1)


if __name__ == '__main__':
    main()
