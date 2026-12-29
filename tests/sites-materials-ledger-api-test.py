#!/usr/bin/env python3
"""현장 노트 3단계(자재 발주 · 돈 원장 · 내 지갑) 로컬 통합 검증 — wrangler pages dev + D1

실행 (tests/sites-materials-ledger-runlocal.sh 가 띄운다):
  SITES_TEST_BASE=http://127.0.0.1:8798 \
  SITES_TEST_DB_DIR=/workspace/tmp/sites-materials-ledger-persist/v3/d1/miniflare-D1DatabaseObject \
  python3 tests/sites-materials-ledger-api-test.py

검증: 자재 발주 CRUD · 작업자에게 단가·금액·vendor 필드 미노출(API 응답 레벨) · 발주자 403 · 견적 금액(관리자만) ·
      돈 원장(관리자 전용) 요약(견적 − 자재 − 인건비/기타 = 예상 이익) · 내 지갑(행위 기반 — 역할별 내역 분리) ·
      입금 완료/대기 토글 권한
"""
import glob
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get('SITES_TEST_BASE', 'http://127.0.0.1:8798')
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


SENSITIVE_MAT_KEYS = ('unit_price', 'amount', 'vendor', 'memo', 'qty')


def main():
    A = register('01093000001', '돈관리자')
    B = register('01093000002', '돈작업자')
    C = register('01093000003', '돈발주자')
    D = register('01093000004', '돈남남')

    st, js = api('POST', '/api/sites', body={'title': '돈 테스트 현장', 'start_date': '2026-12-22', 'end_date': '2027-01-31'}, token=A['token'])
    site_id = ((js or {}).get('site') or {}).get('id')
    check('S1 현장 만들기 → 201', st == 201 and bool(site_id), (st, js))
    add_member(site_id, B['id'], 'worker')
    add_member(site_id, C['id'], 'client')

    # ── A. 견적 금액 (sites.quote_amount — 관리자만) ──
    st, js = api('GET', '/api/sites/%s' % site_id, token=A['token'])
    check('A1 새 현장 견적 금액 null · 관리자', st == 200 and (js or {}).get('site', {}).get('quote_amount') is None, (st, js))
    st, js = api('PATCH', '/api/sites/%s' % site_id, body={'quote_amount': 9800000}, token=A['token'])
    check('A2 관리자 견적 금액 9,800,000 저장 → 200', st == 200 and (js or {}).get('site', {}).get('quote_amount') == 9800000, (st, js))
    st, js = api('PATCH', '/api/sites/%s' % site_id, body={'quote_amount': -5}, token=A['token'])
    check('A3 음수 견적 금액 → 400', st == 400, (st, js))
    st, js = api('PATCH', '/api/sites/%s' % site_id, body={'quote_amount': 12.5}, token=A['token'])
    check('A4 소수 견적 금액 → 400', st == 400, (st, js))
    st, js = api('PATCH', '/api/sites/%s' % site_id, body={'quote_amount': 5000000}, token=B['token'])
    check('A5 작업자는 견적 금액 편집 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s' % site_id, body={'quote_amount': 5000000}, token=C['token'])
    check('A6 발주자는 견적 금액 편집 → 403', st == 403, (st, js))
    st, js = api('GET', '/api/sites/%s' % site_id, token=B['token'])
    check('A7 작업자 현장 상세에 quote_amount 키 없음', st == 200 and 'quote_amount' not in ((js or {}).get('site') or {}), list(((js or {}).get('site') or {}).keys()))
    st, js = api('GET', '/api/sites/%s' % site_id, token=C['token'])
    check('A8 발주자 현장 상세에도 quote_amount 키 없음', st == 200 and 'quote_amount' not in ((js or {}).get('site') or {}), list(((js or {}).get('site') or {}).keys()))
    st, js = api('GET', '/api/sites', token=B['token'])
    b_site = ((js or {}).get('sites') or [{}])[0]
    check('A9 작업자 현장 목록에도 quote_amount 없음 · role worker', st == 200 and 'quote_amount' not in b_site and b_site.get('role') == 'worker', b_site)

    # ── B. 자재 발주 ──
    st, js = api('GET', '/api/sites/%s/materials' % site_id)
    check('B1 로그인 없이 자재 목록 → 401', st == 401, (st, js))
    st, js = api('GET', '/api/sites/%s/materials' % site_id, token=A['token'])
    check('B2 자재 목록 처음엔 빈 배열 · total 0', st == 200 and (js or {}).get('materials') == [] and (js or {}).get('total') == 0, (st, js))

    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={
        'name': '타일 300×300', 'unit_price': 25000, 'qty': 20, 'arrival_date': '2026-12-30',
        'process_code': '타일', 'vendor': '대한타일', 'memo': '욕실 2곳',
    }, token=A['token'])
    m1 = (js or {}).get('material') or {}
    m1_id = m1.get('id')
    check('B3 관리자 자재 추가 → 201 · 금액 = 단가×수량 (500,000)', st == 201 and m1.get('amount') == 500000
          and m1.get('unit_price') == 25000 and m1.get('qty') == 20 and m1.get('status') == 'ordered'
          and m1.get('vendor') == '대한타일' and m1.get('process_code') == '타일', (st, js))
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={
        'name': '수전 · 싱크대 피팅', 'unit_price': 100000, 'qty': 1.5, 'arrival_date': '2027-01-05', 'process_code': '설비',
    }, token=A['token'])
    m2 = (js or {}).get('material') or {}
    check('B4 수량 소수(1.5) → 금액 150,000', st == 201 and m2.get('amount') == 150000 and m2.get('qty') == 1.5, (st, js))

    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={'name': '', 'unit_price': 1}, token=A['token'])
    check('B5 빈 이름 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={'name': 'x', 'unit_price': -1}, token=A['token'])
    check('B6 음수 단가 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={'name': 'x', 'qty': 0}, token=A['token'])
    check('B7 수량 0 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={'name': 'x', 'arrival_date': '2026.12.30'}, token=A['token'])
    check('B8 도착일 형식 틀림 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={'name': 'x', 'process_code': '없는공정'}, token=A['token'])
    check('B9 모르는 공정 코드 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={'name': 'x', 'status': 'lost'}, token=A['token'])
    check('B10 모르는 자재 상태 → 400', st == 400, (st, js))

    st, js = api('GET', '/api/sites/%s/materials' % site_id, token=A['token'])
    mats = (js or {}).get('materials') or []
    check('B11 관리자 자재 목록 2건 · total 650,000 · 단가·거래처 포함',
          st == 200 and len(mats) == 2 and (js or {}).get('total') == 650000 and all('unit_price' in m and 'vendor' in m for m in mats), (st, js))

    # 작업자 — 단가·금액·vendor·memo 필드 자체가 없어야 한다
    st, js = api('GET', '/api/sites/%s/materials' % site_id, token=B['token'])
    wmats = (js or {}).get('materials') or []
    check('B12 작업자 자재 목록 2건 · 단가·금액·vendor·memo·qty 키 없음 · total 없음',
          st == 200 and len(wmats) == 2 and 'total' not in (js or {})
          and all(not any(k in m for k in SENSITIVE_MAT_KEYS) for m in wmats)
          and all('name' in m and 'arrival_date' in m and 'process_code' in m and 'status' in m for m in wmats), (st, js))
    st, js = api('GET', '/api/sites/%s/materials' % site_id, token=C['token'])
    check('B13 발주자 자재 목록 → 403', st == 403, (st, js))
    st, js = api('GET', '/api/sites/%s/materials' % site_id, token=D['token'])
    check('B14 남의 현장 자재 목록 → 404', st == 404, (st, js))

    # 작업자 추가 — 이름·도착일·공정·상태만
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={
        'name': '실리콘 10통', 'arrival_date': '2026-12-30', 'process_code': '타일', 'status': 'received',
    }, token=B['token'])
    wm = (js or {}).get('material') or {}
    wm_id = wm.get('id')
    check('B15 작업자 자재 추가(이름·도착일·공정·상태만) → 201 · 응답에 단가·금액 없음',
          st == 201 and wm.get('name') == '실리콘 10통' and wm.get('status') == 'received'
          and not any(k in wm for k in SENSITIVE_MAT_KEYS), (st, js))
    check('B16 작업자가 넣은 자재 DB 값 — unit_price 0 · amount 0 · vendor 빈 값',
          db_one('SELECT unit_price, amount, vendor FROM site_materials WHERE id = ?', (wm_id,)) == (0, 0, ''))
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={'name': '몰래 단가', 'unit_price': 99999}, token=B['token'])
    check('B17 작업자가 단가를 보내면 → 403', st == 403, (st, js))
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={'name': '몰래 거래처', 'vendor': 'x'}, token=B['token'])
    check('B18 작업자가 vendor 를 보내면 → 403', st == 403, (st, js))
    st, js = api('POST', '/api/sites/%s/materials' % site_id, body={'name': '발주자 추가', 'unit_price': 1}, token=C['token'])
    check('B19 발주자 자재 추가 → 403', st == 403, (st, js))

    # 편집 — 작업자는 이름·도착일·공정·상태만, 단가 시도 403
    st, js = api('PATCH', '/api/sites/%s/materials/%s' % (site_id, m1_id), body={'status': 'received'}, token=B['token'])
    check('B20 작업자 입고확인 토글 → 200 · 응답에 단가 없음', st == 200 and (js or {}).get('material', {}).get('status') == 'received'
          and not any(k in ((js or {}).get('material') or {}) for k in SENSITIVE_MAT_KEYS), (st, js))
    st, js = api('PATCH', '/api/sites/%s/materials/%s' % (site_id, m1_id), body={'title': 'x', 'unit_price': 100}, token=B['token'])
    check('B21 작업자가 단가 편집 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s/materials/%s' % (site_id, m1_id), body={'arrival_date': '2026-12-31'}, token=B['token'])
    check('B22 작업자가 도착일 편집 → 200', st == 200 and (js or {}).get('material', {}).get('arrival_date') == '2026-12-31', (st, js))
    st, js = api('PATCH', '/api/sites/%s/materials/%s' % (site_id, m1_id), body={'unit_price': 30000, 'qty': 20}, token=A['token'])
    check('B23 관리자 단가 변경 → 금액 재계산 600,000', st == 200 and (js or {}).get('material', {}).get('amount') == 600000, (st, js))
    st, js = api('PATCH', '/api/sites/%s/materials/%s' % (site_id, m1_id), body={'status': 'received'}, token=A['token'])
    check('B24 관리자 입고확인 토글 → 200', st == 200 and (js or {}).get('material', {}).get('status') == 'received', (st, js))
    st, js = api('PATCH', '/api/sites/%s/materials/%s' % (site_id, m1_id), body={'name': 'x'}, token=C['token'])
    check('B25 발주자 자재 편집 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s/materials/000000000000000000000000' % site_id, body={'name': 'x'}, token=A['token'])
    check('B26 없는 자재 편집 → 404', st == 404, (st, js))

    st, js = api('DELETE', '/api/sites/%s/materials/%s' % (site_id, wm_id), token=B['token'])
    check('B27 작업자 자재 삭제 → 403', st == 403, (st, js))
    st, js = api('DELETE', '/api/sites/%s/materials/%s' % (site_id, wm_id), token=A['token'])
    check('B28 관리자 자재 삭제 → 200', st == 200 and (js or {}).get('deleted') == wm_id, (st, js))

    # 현재 자재 합계: m1 600,000 + m2 150,000 = 750,000 (m1 도착일 2026-12-31, m2 2027-01-05)
    st, js = api('GET', '/api/sites/%s/materials' % site_id, token=A['token'])
    check('B29 자재 합계 750,000', st == 200 and (js or {}).get('total') == 750000, (st, js))

    # ── C. 돈 원장 (관리자 전용) ──
    st, js = api('GET', '/api/sites/%s/ledger' % site_id, token=B['token'])
    check('C1 작업자 돈 원장 조회 → 403', st == 403, (st, js))
    st, js = api('GET', '/api/sites/%s/ledger' % site_id, token=C['token'])
    check('C2 발주자 돈 원장 조회 → 403', st == 403, (st, js))
    st, js = api('GET', '/api/sites/%s/ledger' % site_id, token=D['token'])
    check('C3 남의 현장 돈 원장 조회 → 404', st == 404, (st, js))
    st, js = api('GET', '/api/sites/%s/ledger' % site_id, token=A['token'])
    summ = (js or {}).get('summary') or {}
    check('C4 관리자 원장 처음 — 요약이 견적·자재 합으로 계산됨',
          st == 200 and (js or {}).get('entries') == [] and summ.get('quote_amount') == 9800000
          and summ.get('material_total') == 750000 and summ.get('expense_total') == 750000
          and summ.get('remaining_budget') == 9050000 and summ.get('expected_profit') == 9050000, (st, js))

    # 일정 하나 만들어 두고 그 일정에 일당 연결
    st, js = api('POST', '/api/sites/%s/schedules' % site_id, body={'title': '목공', 'process_code': '목공', 'work_date': '2026-12-29'}, token=A['token'])
    sch_id = ((js or {}).get('schedule') or {}).get('id')
    check('C5 일정 만들기(일당 연결용) → 201', st == 201 and bool(sch_id), (st, js))

    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'labor_pay', 'title': '목공 일당', 'amount': 300000, 'work_date': '2026-12-29', 'user_id': B['id'], 'schedule_id': sch_id}, token=A['token'])
    e_labor = (js or {}).get('entry') or {}
    labor_id = e_labor.get('id')
    check('C6 인건비(일당) 추가 → 201 · user_name · paid 기본 false',
          st == 201 and e_labor.get('kind') == 'labor_pay' and e_labor.get('amount') == 300000
          and e_labor.get('user_id') == B['id'] and e_labor.get('user_name') == '돈작업자'
          and e_labor.get('paid') is False and e_labor.get('schedule_id') == sch_id, (st, js))

    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'other_expense', 'title': '운반비', 'amount': 120000, 'work_date': '2026-12-29'}, token=A['token'])
    other_id = ((js or {}).get('entry') or {}).get('id')
    check('C7 기타 지출 추가 → 201', st == 201 and ((js or {}).get('entry') or {}).get('kind') == 'other_expense', (st, js))

    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'material_cost', 'title': '현장 자재 현금', 'amount': 50000, 'work_date': '2026-12-29'}, token=A['token'])
    matcost_id = ((js or {}).get('entry') or {}).get('id')
    check('C8 자재비 추가 → 201', st == 201 and ((js or {}).get('entry') or {}).get('kind') == 'material_cost', (st, js))

    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'client_payment', 'title': '계약금 입금', 'amount': 3000000, 'work_date': '2026-12-28'}, token=A['token'])
    pay = (js or {}).get('entry') or {}
    pay_id = pay.get('id')
    check('C9 발주자 입금 추가 → 201 · paid 기본 true', st == 201 and pay.get('kind') == 'client_payment' and pay.get('paid') is True, (st, js))

    summ = (js or {}).get('summary') or {}
    check('C10 요약 — 견적 9,800,000 · 자재 750,000 · 인건비 300,000 · 기타 170,000 · 지출 1,220,000',
          summ.get('quote_amount') == 9800000 and summ.get('material_total') == 750000
          and summ.get('labor_total') == 300000 and summ.get('other_total') == 170000 and summ.get('expense_total') == 1220000, summ)
    check('C11 예상 이익 = 남은 예산 = 견적 − 지출 = 8,580,000 · 받을 돈 잔액 = 9,800,000 − 3,000,000 = 6,800,000',
          summ.get('remaining_budget') == 8580000 and summ.get('expected_profit') == 8580000
          and summ.get('client_paid_total') == 3000000 and summ.get('receivable') == 6800000, summ)

    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'income_quote', 'title': '견적 발행', 'amount': 9800000}, token=A['token'])
    income_id = ((js or {}).get('entry') or {}).get('id')
    check('C12 견적(입금 확인) 종류 추가 → 201 · 날짜 없어도 됨', st == 201 and ((js or {}).get('entry') or {}).get('work_date') == '', (st, js))

    # 검증
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'bribe', 'title': 'x', 'amount': 1}, token=A['token'])
    check('C13 모르는 종류 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'labor_pay', 'title': 'x', 'amount': -1}, token=A['token'])
    check('C14 음수 금액 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'labor_pay', 'title': 'x', 'amount': 1000, 'work_date': '2026/12/29'}, token=A['token'])
    check('C15 날짜 형식 틀림 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'labor_pay', 'title': '', 'amount': 1000}, token=A['token'])
    check('C16 빈 내용 → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'labor_pay', 'title': 'x', 'amount': 1000, 'schedule_id': 'a' * 24}, token=A['token'])
    check('C17 이 현장 일정이 아닌 schedule_id → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'labor_pay', 'title': 'x', 'amount': 1000, 'user_id': D['id']}, token=A['token'])
    check('C18 현장 사람이 아닌 user_id → 400', st == 400, (st, js))
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'labor_pay', 'title': 'x', 'amount': 1000}, token=B['token'])
    check('C19 작업자 돈 추가 → 403', st == 403, (st, js))
    st, js = api('POST', '/api/sites/%s/ledger' % site_id, body={'kind': 'labor_pay', 'title': 'x', 'amount': 1000}, token=C['token'])
    check('C20 발주자 돈 추가 → 403', st == 403, (st, js))

    # 편집 · 삭제
    st, js = api('PATCH', '/api/sites/%s/ledger/%s' % (site_id, labor_id), body={'paid': True}, token=A['token'])
    check('C21 관리자 입금 완료 토글 → 200 · paid true', st == 200 and (js or {}).get('entry', {}).get('paid') is True, (st, js))
    st, js = api('PATCH', '/api/sites/%s/ledger/%s' % (site_id, other_id), body={'amount': 150000}, token=A['token'])
    check('C22 기타 지출 금액 수정 → 200 · 요약 재계산(other 200,000)', st == 200 and (js or {}).get('summary', {}).get('other_total') == 200000, (st, js))
    st, js = api('PATCH', '/api/sites/%s/ledger/%s' % (site_id, other_id), body={'paid': True}, token=B['token'])
    check('C23 작업자 원장 편집 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s/ledger/%s' % (site_id, other_id), body={'paid': True}, token=C['token'])
    check('C24 발주자 원장 편집 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/sites/%s/ledger/000000000000000000000000' % site_id, body={'paid': True}, token=A['token'])
    check('C25 없는 원장 행 → 404', st == 404, (st, js))
    st, js = api('DELETE', '/api/sites/%s/ledger/%s' % (site_id, other_id), token=B['token'])
    check('C26 작업자 원장 삭제 → 403', st == 403, (st, js))
    st, js = api('DELETE', '/api/sites/%s/ledger/%s' % (site_id, other_id), token=A['token'])
    check('C27 관리자 원장 삭제 → 200 · 요약에서 빠짐(other 50,000)', st == 200 and (js or {}).get('summary', {}).get('other_total') == 50000, (st, js))

    # ── D. 내 지갑 (/api/my/wallet) ──
    # 현재 원장(2026-12): labor_pay 300,000(paid, user B) · material_cost 50,000 · client_payment 3,000,000
    #                   · income_quote 9,800,000(work_date 없음 → 만든 달 2026-12 로 잡힘)
    # 자재(2026-12): m1 600,000 (도착일 2026-12-31) / 2027-01: m2 150,000
    st, js = api('GET', '/api/my/wallet?month=2026-12', token=A['token'])
    w = js or {}
    ws = w.get('summary') or {}
    check('D1 관리자 지갑 2026-12 — 받을 돈 9,800,000 · 받은 돈 3,000,000',
          st == 200 and w.get('month') == '2026-12' and ws.get('receivable') == 9800000 and ws.get('collected') == 3000000, (st, ws))
    check('D2 관리자 지갑 — 나갈 돈 = 자재(12월 600,000) + 인건비 300,000 + 기타 50,000 = 950,000',
          ws.get('material_total') == 600000 and ws.get('payable') == 950000, ws)
    check('D3 관리자 지갑 — 모든 원장 내역 4건 · can_toggle_paid true',
          len(w.get('entries', [])) == 4 and all(e.get('can_toggle_paid') is True and e.get('role') == 'owner' for e in w.get('entries', [])), w.get('entries'))
    check('D4 관리자 지갑 — 현장 rollup 에 quote_amount · receivable',
          any(s.get('site_id') == site_id and s.get('quote_amount') == 9800000 and s.get('payable') == 950000
              and s.get('collected') == 3000000 for s in w.get('sites', [])), w.get('sites'))

    st, js = api('GET', '/api/my/wallet?month=2026-12', token=B['token'])
    bw = js or {}
    bws = bw.get('summary') or {}
    b_entries = bw.get('entries') or []
    check('D5 작업자 지갑 — 내 명의 일당 1건만 보인다 (다른 원장 내역 안 보임)',
          st == 200 and len(b_entries) == 1 and b_entries[0].get('id') == labor_id and b_entries[0].get('amount') == 300000
          and b_entries[0].get('user_id') == B['id'] and b_entries[0].get('is_mine') is True, b_entries)
    check('D6 작업자 지갑 — 내 일당 합계 300,000 · 입금 완료 300,000 · 대기 0 (관리자가 paid true 로 바꿔 둔 상태)',
          bws.get('my_labor_total') == 300000 and bws.get('my_labor_paid') == 300000 and bws.get('my_labor_unpaid') == 0, bws)
    check('D7 작업자 지갑 — 돈 요약(받을 돈·나갈 돈·견적 금액)이 응답 어디에도 없다',
          bws.get('receivable') == 0 and bws.get('collected') == 0 and bws.get('payable') == 0 and bws.get('material_total') == 0
          and all('quote_amount' not in s for s in bw.get('sites', [])), bws)
    check('D8 작업자 지갑 — rollup 에 my_labor_total',
          any(s.get('site_id') == site_id and s.get('role') == 'worker' and s.get('my_labor_total') == 300000 for s in bw.get('sites', [])), bw.get('sites'))

    st, js = api('GET', '/api/my/wallet?month=2026-12', token=C['token'])
    cw = js or {}
    cws = cw.get('summary') or {}
    c_entries = cw.get('entries') or []
    check('D9 발주자 지갑 — 발주자 입금(client_payment) 1건만 보인다',
          st == 200 and len(c_entries) == 1 and c_entries[0].get('kind') == 'client_payment' and c_entries[0].get('amount') == 3000000, c_entries)
    check('D10 발주자 지갑 — 입금한 돈 3,000,000 · 낼 돈 0 · 견적 금액·재료비 없음',
          cws.get('client_paid') == 3000000 and cws.get('client_due') == 0 and cws.get('my_labor_total') == 0
          and cws.get('payable') == 0 and cws.get('receivable') == 0
          and all('quote_amount' not in s for s in cw.get('sites', [])), cws)

    # 입금 완료/대기 토글 — 작업자 본인 행
    st, js = api('PATCH', '/api/my/wallet/%s' % labor_id, body={'paid': False}, token=B['token'])
    check('D11 작업자가 자기 일당 입금 대기로 토글 → 200 · paid false', st == 200 and (js or {}).get('paid') is False, (st, js))
    st, js = api('GET', '/api/my/wallet?month=2026-12', token=B['token'])
    bws2 = (js or {}).get('summary') or {}
    check('D12 작업자 지갑 — 입금 완료 0 · 대기 300,000', bws2.get('my_labor_paid') == 0 and bws2.get('my_labor_unpaid') == 300000, bws2)
    st, js = api('PATCH', '/api/my/wallet/%s' % labor_id, body={'paid': True}, token=C['token'])
    check('D13 남의 일당을 발주자가 토글 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/my/wallet/%s' % matcost_id, body={'paid': True}, token=B['token'])
    check('D14 작업자가 자기 명의가 아닌 내역 토글 → 403', st == 403, (st, js))
    st, js = api('PATCH', '/api/my/wallet/%s' % pay_id, body={'paid': False}, token=A['token'])
    check('D15 관리자(owner)는 자기 현장 내역 토글 가능 → 200', st == 200 and (js or {}).get('paid') is False, (st, js))
    st, js = api('PATCH', '/api/my/wallet/000000000000000000000000', body={'paid': True}, token=A['token'])
    check('D16 없는 내역 토글 → 404', st == 404, (st, js))

    # 월 경계 — 2027-01 은 자재 m2(150,000)만
    st, js = api('GET', '/api/my/wallet?month=2027-01', token=A['token'])
    ws3 = (js or {}).get('summary') or {}
    check('D17 2027-01 관리자 지갑 — 자재 150,000 만 나갈 돈 · 원장 내역 0 (income_quote 는 12월 생성분)',
          st == 200 and ws3.get('material_total') == 150000 and ws3.get('payable') == 150000 and ws3.get('entry_count') == 0, ws3)
    st, js = api('GET', '/api/my/wallet?month=2030-01', token=A['token'])
    ws4 = (js or {}).get('summary') or {}
    check('D18 데이터 없는 달 — 원장 0 · 자재 0', st == 200 and (js or {}).get('entries') == [] and ws4.get('payable') == 0, ws4)
    st, js = api('GET', '/api/my/wallet?month=2026-13', token=A['token'])
    check('D19 잘못된 month → 400', st == 400, (st, js))
    st, js = api('GET', '/api/my/wallet', token=A['token'])
    check('D20 month 없이 → 이번 달 · 200', st == 200 and len((js or {}).get('month', '')) == 7, (st, js))
    st, js = api('GET', '/api/my/wallet?month=2026-12')
    check('D21 로그인 없이 내 지갑 → 401', st == 401, (st, js))

    # ── E. 현장 삭제 시 자재·원장 정리 ──
    st, js = api('DELETE', '/api/sites/%s' % site_id, token=A['token'])
    check('E1 현장 삭제 → 200 · 자재·원장 행도 함께 정리',
          st == 200 and db_one('SELECT COUNT(*) FROM site_materials WHERE site_id = ?', (site_id,))[0] == 0
          and db_one('SELECT COUNT(*) FROM site_ledger WHERE site_id = ?', (site_id,))[0] == 0, (st, js))

    failed = [n for n, ok in RESULTS if not ok]
    print('\n%d/%d passed' % (len(RESULTS) - len(failed), len(RESULTS)))
    if failed:
        print('FAILED: ' + ', '.join(failed))
        sys.exit(1)


if __name__ == '__main__':
    main()
