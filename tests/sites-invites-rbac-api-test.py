#!/usr/bin/env python3
"""현장 노트 4단계(초대 코드 · 권한 분리 · 발주자 계정 초대) 로컬 통합 검증 — wrangler pages dev + D1

실행 (tests/sites-invites-rbac-runlocal.sh 가 띄운다):
  SITES_TEST_BASE=http://127.0.0.1:8799 \
  SITES_TEST_DB_DIR=/workspace/tmp/sites-invites-rbac-persist/v3/d1/miniflare-D1DatabaseObject \
  python3 tests/sites-invites-rbac-api-test.py

검증: 초대 코드 생성/목록/폐기(관리자만) · POST /api/sites/join(작업자·발주자 계정 합류 · 재사용 시 현재 역할) ·
      만료/폐기/인원 마감(410) · GET /api/sites/:id/members · 역할별 API 차단(작업자·발주자가 ledger 조회 403,
      자재 단가 필드 미노출, 민감 필드 API 응답 레벨 제외)
"""
import glob
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get('SITES_TEST_BASE', 'http://127.0.0.1:8799')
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
    A = register('01094000001', '초대관리자')
    B = register('01094000002', '초대작업자')
    C = register('01094000003', '초대발주자')
    E = register('01094000004', '초대남')

    st, js = api('POST', '/api/sites', body={'title': '초대 테스트 현장', 'start_date': '2027-01-04', 'end_date': '2027-02-15'}, token=A['token'])
    site_id = ((js or {}).get('site') or {}).get('id')
    check('S1 현장 만들기 → 201 · 만든 사람 owner', st == 201 and ((js or {}).get('site') or {}).get('role') == 'owner', (st, js))

    # 관리자 준비: 견적 금액 · 일정 · 자재 · 원장
    api('PATCH', '/api/sites/%s' % site_id, body={'quote_amount': 12000000}, token=A['token'])
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': '철거', 'process_code': '철거', 'work_date': '2027-01-04'}, token=A['token'])
    sch_id = ((js or {}).get('schedule') or {}).get('id')
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={'name': '타일', 'unit_price': 20000, 'qty': 10, 'arrival_date': '2027-01-06', 'vendor': '대한타일', 'process_code': '타일'}, token=A['token'])
    mat_id = ((js or {}).get('material') or {}).get('id')
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'labor_pay', 'title': '철거 일당', 'amount': 250000, 'work_date': '2027-01-04'}, token=A['token'])
    led_id = ((js or {}).get('entry') or {}).get('id')
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'client_payment', 'title': '계약금', 'amount': 4000000, 'work_date': '2027-01-04'}, token=A['token'])
    pay_id = ((js or {}).get('entry') or {}).get('id')

    # ── A. 초대 코드 — 인증 · 권한 · 검증 ──
    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'worker'})
    check('A1 로그인 없이 초대 코드 생성 → 401', st == 401, (st, js))
    st, js = api('GET', '/api/sites/%s/invites' % site_id, token=A['token'])
    check('A2 처음엔 초대 코드 0개', st == 200 and (js or {}).get('invites') == [], (st, js))
    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'owner'}, token=A['token'])
    check('A3 관리자 역할 초대는 없다 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'worker', 'expires_in_days': 0}, token=A['token'])
    check('A4 기간 0일 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'worker', 'expires_in_days': 91}, token=A['token'])
    check('A5 기간 91일 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'worker', 'max_uses': 0}, token=A['token'])
    check('A6 최대 인원 0 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'worker'}, token=E['token'])
    check('A7 현장 사람이 아닌 사람이 초대 코드 생성 → 404', st == 404, (st, js))

    # ── B. 초대 코드 생성 · 합류 ──
    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'worker'}, token=A['token'])
    inv_w = (js or {}).get('invite') or {}
    w_code = inv_w.get('code', '')
    check('B1 작업자 초대 코드 생성 → 201 · 8자리 대문자/숫자 · 기간 7일',
          st == 201 and bool(re.match(r'^[A-Z0-9]{6,8}$', w_code)) and inv_w.get('role') == 'worker'
          and inv_w.get('used_count') == 0 and inv_w.get('max_uses') is None, (st, js))
    now = int(time.time() * 1000)
    check('B2 만료 시각 ≈ 지금 + 7일', abs(inv_w.get('expires_at', 0) - (now + 7 * 86400000)) < 60000, inv_w.get('expires_at'))

    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'client', 'expires_in_days': 3, 'max_uses': 1}, token=A['token'])
    inv_c = (js or {}).get('invite') or {}
    c_code = inv_c.get('code', '')
    check('B3 발주자 초대 코드 생성(3일 · 1명) → 201', st == 201 and inv_c.get('role') == 'client'
          and inv_c.get('max_uses') == 1 and inv_c.get('remaining_uses') == 1, (st, js))

    st, js = api('GET', '/api/sites/%s/invites' % site_id, token=A['token'])
    check('B4 활성 초대 코드 2개', st == 200 and len((js or {}).get('invites', [])) == 2, (st, js))
    st, js = api('GET', '/api/sites/%s/invites' % site_id, token=B['token'])
    check('B5 아직 현장 사람이 아닌 사람이 초대 코드 목록 → 404', st == 404, (st, js))

    # 합류 검증
    st, js = api('POST', '/api/sites/join', body={'code': 'abc'}, token=B['token'])
    check('B6 짧은 코드 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/join', body={'code': 'ZZZZZZZZ'}, token=B['token'])
    check('B7 없는 코드 → 404', st == 404, (st, js))
    st, js = api('POST', '/api/sites/join', body={'code': w_code})
    check('B8 로그인 없이 합류 → 401', st == 401, (st, js))

    # 소문자·하이픈 섞여도 정규화
    messy = (w_code[:4] + '-' + w_code[4:]).lower()
    st, js = api('POST', '/api/sites/join', body={'code': messy}, token=B['token'])
    b_site = (js or {}).get('site') or {}
    check('B9 작업자 계정이 코드로 합류 → 201 · role worker · can_see_money false',
          st == 201 and (js or {}).get('joined') is True and (js or {}).get('role') == 'worker'
          and b_site.get('role') == 'worker' and b_site.get('can_see_money') is False, (st, js))
    check('B10 합류 응답 현장 상세에 quote_amount 없음', 'quote_amount' not in b_site, list(b_site.keys()))
    check('B11 site_members 에 worker 로 들어갔다',
          db_one('SELECT role FROM site_members WHERE site_id = ? AND user_id = ?', (site_id, B['id'])) == ('worker',))
    check('B12 초대 코드 used_count 1', db_one('SELECT used_count FROM site_invites WHERE code = ?', (w_code,))[0] == 1)

    st, js = api('POST', '/api/sites/join', body={'code': w_code}, token=B['token'])
    check('B13 이미 멤버가 같은 코드를 다시 써도 → 200 · already_member · 현재 역할 worker (used_count 안 올라감)',
          st == 200 and (js or {}).get('joined') is False and (js or {}).get('already_member') is True
          and (js or {}).get('role') == 'worker'
          and db_one('SELECT used_count FROM site_invites WHERE code = ?', (w_code,))[0] == 1, (st, js))

    st, js = api('GET', '/api/sites', token=B['token'])
    check('B14 작업자 현장 목록에 합류한 현장이 보인다 · role worker · quote_amount 없음',
          st == 200 and len((js or {}).get('sites', [])) == 1 and (js or {})['sites'][0]['id'] == site_id
          and (js or {})['sites'][0]['role'] == 'worker' and 'quote_amount' not in (js or {})['sites'][0], (st, js))

    # 발주자(계정) 합류 — 1명 제한
    st, js = api('POST', '/api/sites/join', body={'code': c_code}, token=C['token'])
    check('B15 발주자 계정으로 합류 → 201 · role client · can_see_money false',
          st == 201 and (js or {}).get('joined') is True and (js or {}).get('role') == 'client'
          and ((js or {}).get('site') or {}).get('role') == 'client' and ((js or {}).get('site') or {}).get('can_see_money') is False, (st, js))
    check('B16 발주자 응답에도 quote_amount 없음', 'quote_amount' not in ((js or {}).get('site') or {}), list(((js or {}).get('site') or {}).keys()))
    st, js = api('POST', '/api/sites/join', body={'code': c_code}, token=E['token'])
    check('B17 1명 제한 코드를 이미 쓴 뒤 다른 사람이 → 410 invite_invalid',
          st == 410 and (js or {}).get('code') == 'invite_invalid', (st, js))
    st, js = api('GET', '/api/sites/%s/invites' % site_id, token=A['token'])
    codes = [i['code'] for i in (js or {}).get('invites', [])]
    check('B18 인원 마감된 발주자 코드는 활성 목록에서 빠지고 작업자 코드는 남는다', c_code not in codes and w_code in codes, codes)

    # 두 번째 발주자 코드로 E 합류 (다른 코드가 필요하니 관리자가 새로 만든다)
    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'client', 'expires_in_days': 1}, token=A['token'])
    c_code2 = ((js or {}).get('invite') or {}).get('code', '')
    st, js = api('POST', '/api/sites/join', body={'code': c_code2}, token=E['token'])
    check('B19 새 발주자 코드로 다른 계정 합류 → 201 role client', st == 201 and (js or {}).get('role') == 'client', (st, js))

    # 폐기
    st, js = api('DELETE', '/api/sites/%s/invites/%s' % (site_id, w_code), token=A['token'])
    check('B20 관리자 초대 코드 폐기 → 200 · revoked', st == 200 and (js or {}).get('revoked') == w_code, (st, js))
    st, js = api('GET', '/api/sites/%s/invites' % site_id, token=A['token'])
    check('B21 폐기한 코드는 활성 목록에서 사라짐', st == 200 and all(i['code'] != w_code for i in (js or {}).get('invites', [])), (js or {}).get('invites'))
    st, js = api('DELETE', '/api/sites/%s/invites/%s' % (site_id, w_code), token=A['token'])
    check('B22 이미 폐기한 코드 또 폐기 → 404', st == 404, (st, js))
    st, js = api('POST', '/api/sites/join', body={'code': w_code}, token=register('01094000005', '초대늦은')[ 'token'])
    check('B23 폐기된 코드로 합류 → 410 invite_invalid', st == 410 and (js or {}).get('code') == 'invite_invalid', (st, js))

    # 만료된 코드
    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'worker'}, token=A['token'])
    exp_code = ((js or {}).get('invite') or {}).get('code')
    db_exec('UPDATE site_invites SET expires_at = ? WHERE code = ?', (int(time.time() * 1000) - 1000, exp_code))
    st, js = api('POST', '/api/sites/join', body={'code': exp_code}, token=register('01094000006', '초대만료')['token'])
    check('B24 만료된 코드로 합류 → 410 invite_invalid', st == 410 and (js or {}).get('code') == 'invite_invalid', (st, js))
    st, js = api('GET', '/api/sites/%s/invites' % site_id, token=A['token'])
    check('B25 만료된 코드는 활성 목록에서 빠진다', st == 200 and all(i['code'] != exp_code for i in (js or {}).get('invites', [])), (st, js))

    # ── C. 멤버 목록 ──
    st, js = api('GET', '/api/sites/%s/members' % site_id, token=A['token'])
    members = (js or {}).get('members') or []
    roles = sorted((m.get('user_name'), m.get('role')) for m in members)
    check('C1 관리자 멤버 목록 — 4명(관리자 1 · 작업자 1 · 발주자 2)', st == 200 and len(members) == 4
          and ('초대관리자', 'owner') in roles and ('초대작업자', 'worker') in roles
          and ('초대발주자', 'client') in roles, roles)
    check('C2 멤버 항목에 연락처 같은 민감 필드 없음',
          all(not any(k in m for k in ('phone', 'pin_hash', 'amount', 'unit_price')) for m in members), members[:1])
    st, js = api('GET', '/api/sites/%s/members' % site_id, token=B['token'])
    check('C3 작업자도 멤버 목록 조회 → 200', st == 200 and len((js or {}).get('members', [])) == 4, (st, js))
    st, js = api('GET', '/api/sites/%s/members' % site_id, token=C['token'])
    check('C4 발주자도 멤버 목록 조회 → 200', st == 200 and len((js or {}).get('members', [])) == 4, (st, js))
    L = register('01094000007', '초대바깥')
    st, js = api('GET', '/api/sites/%s/members' % site_id, token=L['token'])
    check('C5 현장 밖 사람 → 404', st == 404, (st, js))

    # ── D. 권한 분리 — API 응답 레벨 ──
    SENSITIVE_KEYS = ('quote_amount', 'amount', 'unit_price', 'qty', 'vendor', 'expense', 'budget', 'expected_profit')

    # 관리자
    st, js = api('GET', '/api/sites/%s' % site_id, token=A['token'])
    check('D1 관리자 현장 상세 — quote_amount 12,000,000 · can_see_money true',
          st == 200 and (js or {}).get('site', {}).get('quote_amount') == 12000000 and (js or {}).get('site', {}).get('can_see_money') is True, (st, js))
    st, js = api('GET', '/api/sites/%s/ledger' % site_id, token=A['token'])
    check('D2 관리자 돈 원장 → 200 · 견적·지출·예상 이익 요약 포함',
          st == 200 and (js or {}).get('summary', {}).get('quote_amount') == 12000000 and (js or {}).get('summary', {}).get('expected_profit') is not None, (st, js))
    st, js = api('GET', '/api/sites/%s/materials' % site_id, token=A['token'])
    check('D3 관리자 자재 목록 — 단가·금액·vendor 포함 · total 200,000',
          st == 200 and (js or {}).get('total') == 200000 and (js or {}).get('materials', [{}])[0].get('vendor') == '대한타일', (st, js))

    # 작업자
    st, js = api('GET', '/api/sites/%s' % site_id, token=B['token'])
    bs = (js or {}).get('site') or {}
    check('D4 작업자 현장 상세 — 민감 필드 없음 (quote_amount 등)', st == 200 and bs.get('role') == 'worker'
          and not any(k in bs for k in ('quote_amount', 'expense', 'budget', 'expected_profit')), bs)
    st, js = api('GET', '/api/sites/%s/materials' % site_id, token=B['token'])
    wmat = (js or {}).get('materials', [{}])[0]
    check('D5 작업자 자재 — 단가·금액·vendor·memo 필드 API 에서 제외', st == 200
          and not any(k in wmat for k in ('unit_price', 'amount', 'vendor', 'memo', 'qty')) and wmat.get('name') == '타일', wmat)
    st, js = api('GET', '/api/sites/%s/ledger' % site_id, token=B['token'])
    check('D6 작업자 돈 원장 조회 → 403 (차단)', st == 403, (st, js))
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'labor_pay', 'title': 'x', 'amount': 1}, token=B['token'])
    check('D7 작업자 돈 원장 추가 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s' % site_id, body={'quote_amount': 1}, token=B['token'])
    check('D8 작업자 견적 금액 수정 → 403', st == 403, (st, js))
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': 'x', 'work_date': '2027-01-05'}, token=B['token'])
    check('D9 작업자 일정 추가 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, sch_id), body={'status': 'doing'}, token=B['token'])
    check('D10 작업자 일정 상태 체크 → 200', st == 200 and (js or {}).get('schedule', {}).get('status') == 'doing', (st, js))
    st, js = api('GET', '/api/sites/%s/invites' % site_id, token=B['token'])
    check('D11 작업자 초대 코드 목록 → 403', st == 403, (st, js))
    st, js = api('POST', '/api/sites/%s/invites' % site_id, body={'role': 'worker'}, token=B['token'])
    check('D12 작업자 초대 코드 생성 → 403', st == 403, (st, js))
    st, js = api('GET', '/api/sites/%s/schedules' % site_id, token=B['token'])
    check('D13 작업자 일정 목록 → 200', st == 200 and len((js or {}).get('schedules', [])) == 1, (st, js))
    st, js = api('GET', '/api/my/wallet?month=2027-01', token=B['token'])
    bws = (js or {}).get('summary') or {}
    check('D14 작업자 지갑 — 관리자 돈 요약 없음(받을 돈·나갈 돈 0) · 내 일당 내역만',
          st == 200 and bws.get('receivable') == 0 and bws.get('payable') == 0 and bws.get('collected') == 0
          and all(e.get('role') == 'worker' for e in (js or {}).get('entries', [])), bws)

    # 발주자
    st, js = api('GET', '/api/sites/%s' % site_id, token=C['token'])
    cs = (js or {}).get('site') or {}
    check('D15 발주자 현장 상세 — role client · can_see_money false · 민감 필드 없음',
          st == 200 and cs.get('role') == 'client' and cs.get('can_see_money') is False
          and not any(k in cs for k in ('quote_amount', 'expense', 'budget', 'expected_profit')), cs)
    st, js = api('GET', '/api/sites/%s/materials' % site_id, token=C['token'])
    check('D16 발주자 자재 목록 → 403', st == 403, (st, js))
    st, js = api('GET', '/api/sites/%s/ledger' % site_id, token=C['token'])
    check('D17 발주자 돈 원장 조회 → 403 (단가·지출·예상 이익 차단)', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s/schedules/%s' % (site_id, sch_id), body={'status': 'done'}, token=C['token'])
    check('D18 발주자 일정 체크 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s' % site_id, body={'title': '발주자 수정'}, token=C['token'])
    check('D19 발주자 현장 정보 수정 → 403', st == 403, (st, js))
    st, js = api('GET', '/api/my/wallet?month=2027-01', token=C['token'])
    cws = (js or {}).get('summary') or {}
    c_entries = (js or {}).get('entries') or []
    check('D20 발주자 지갑 — 발주자 입금만 (계약금 4,000,000) · 인건비·자재 내역 없음 · 견적 금액 없음',
          st == 200 and len(c_entries) == 1 and c_entries[0].get('kind') == 'client_payment'
          and cws.get('client_paid') == 4000000 and cws.get('payable') == 0 and cws.get('receivable') == 0
          and all('quote_amount' not in s for s in (js or {}).get('sites', [])), (c_entries, cws))
    st, js = api('PATCH', '/api/my/wallet/%s' % led_id, body={'paid': True}, token=C['token'])
    check('D21 발주자가 남의 인건비 내역 토글 → 403', st == 403, (st, js))

    # 현장 밖 사람
    for label, method, path, body in [
        ('D22 현장 상세', 'GET', '/api/sites/%s' % site_id, None),
        ('D23 현장 일정', 'GET', '/api/sites/%s/schedules' % site_id, None),
        ('D24 현장 자재', 'GET', '/api/sites/%s/materials' % site_id, None),
        ('D25 현장 원장', 'GET', '/api/sites/%s/ledger' % site_id, None),
        ('D26 현장 초대 코드', 'GET', '/api/sites/%s/invites' % site_id, None),
    ]:
        st, js = api(method, path, body=body, token=L['token'])
        check('%s 현장 밖 사람 → 404' % label, st == 404, (st, js))

    # DB — 초대 · 멤버 · 원장이 남아 있고 3D 스캔 테이블은 손대지 않음
    check('E1 site_invites · site_members DB 확인',
          db_one('SELECT COUNT(*) FROM site_invites WHERE site_id = ?', (site_id,))[0] >= 4
          and db_one('SELECT COUNT(*) FROM site_members WHERE site_id = ?', (site_id,))[0] == 4)
    st, js = api('DELETE', '/api/sites/%s' % site_id, token=A['token'])
    check('E2 현장 삭제 → 초대 코드 · 멤버 · 원장 정리',
          st == 200 and db_one('SELECT COUNT(*) FROM site_invites WHERE site_id = ?', (site_id,))[0] == 0
          and db_one('SELECT COUNT(*) FROM site_members WHERE site_id = ?', (site_id,))[0] == 0
          and db_one('SELECT COUNT(*) FROM site_ledger WHERE site_id = ?', (site_id,))[0] == 0, (st, js))

    failed = [n for n, ok in RESULTS if not ok]
    print('\n%d/%d passed' % (len(RESULTS) - len(failed), len(RESULTS)))
    if failed:
        print('FAILED: ' + ', '.join(failed))
        sys.exit(1)


if __name__ == '__main__':
    main()
