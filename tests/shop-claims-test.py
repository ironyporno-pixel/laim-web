#!/usr/bin/env python3
"""라임 자재 편집샵 — 고객 주문 취소 · 반품/교환 요청 + 관리자 처리 통합 검증 (2027-01-02 · 0042)

실행: bash tests/shop-claims-runlocal.sh
(로컬 wrangler pages dev + D1, 실서버에는 아무것도 남기지 않는다)

검증
  · 입금 전(접수·확인·입금대기) 고객 직접 취소 — 휴대폰 확인(403) · 바로 cancelled · 이벤트(고객) · admin_logs
  · 입금 확인(paid)·발주(ordered)·완료(completed) 직접 취소 → 409 cancel_not_allowed (안내 문구)
  · 취소 요청(paid/ordered) · 반품/교환 요청(completed) 접수 — 사유 목록 필수 · 상세 500자 · 중복 409
  · GET /api/shop/orders?orderNo= 최신 claim 요약(개인정보 없음)
  · 관리자: status=claims 필터 · counts.claims · 목록 claim/claimsOpen · 상세 claims
  · 관리자 PATCH /api/admin/shop-claims/:id — 승인/거절/완료 · 취소 승인 시 주문 cancelled 연동 · admin_logs
  · 레이트 리밋(10분 20회) 429 claim_rate_limited
  · 관리자 콘솔 HTML — ‘취소·반품 요청’ 필터 · 클레임 처리 코드
"""
import glob
import json
import os
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get('SHOP_CLAIMS_BASE', 'http://127.0.0.1:8797')
PERSIST = os.environ.get('SHOP_CLAIMS_PERSIST', '/workspace/tmp/shop-claims-persist')

PASS = 0
FAIL = 0
FAILS = []


def check(name, cond, detail=''):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f'  PASS  {name}')
    else:
        FAIL += 1
        FAILS.append(f'{name} — {detail}')
        print(f'  FAIL  {name}  {str(detail)[:400]}')


def req(method, path, body=None, token=None, raw_body=None, content_type='application/json'):
    data = None
    headers = {'Accept': 'application/json'}
    if raw_body is not None:
        data = raw_body.encode('utf-8')
        if content_type:
            headers['Content-Type'] = content_type
    elif body is not None:
        data = json.dumps(body).encode('utf-8')
        headers['Content-Type'] = 'application/json'
    if token:
        headers['Authorization'] = 'Bearer ' + token
    r = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=30) as res:
            raw = res.read().decode('utf-8', 'replace')
            try:
                return res.status, json.loads(raw)
            except Exception:
                return res.status, raw
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', 'replace')
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw


def db_file():
    paths = [p for p in glob.glob(os.path.join(PERSIST, 'v3', 'd1', 'miniflare-D1DatabaseObject', '*.sqlite')) if not p.endswith('metadata.sqlite')]
    if not paths:
        raise SystemExit('D1 sqlite not found: ' + PERSIST)
    return paths[0]


def q(sql, args=()):
    con = sqlite3.connect(db_file(), timeout=15)
    con.row_factory = sqlite3.Row
    rows = con.execute(sql, args).fetchall()
    con.commit()
    con.close()
    return [dict(r) for r in rows]


def register(phone, name):
    st, js = req('POST', '/api/auth/register', {'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js.get('ok'), f'register {name}: {st} {js}'
    return js['token']


def place_order(name, phone, items=None):
    st, js = req('POST', '/api/shop/orders', {
        'items': items or [{'sku': 'LM-HW-01', 'qty': 1}],
        'customerName': name, 'phone': phone,
        'companyName': '수공간', 'siteAddress': '[04634] 서울시 중랑구 용마산로 670 3층',
    })
    assert st == 201, f'order {name}: {st} {js}'
    return js['orderNo']


def admin_status(order_no, status, token):
    st, js = req('PATCH', f'/api/admin/shop-orders/{order_no}', {'status': status, 'reason': '테스트'}, token=token)
    assert st == 200, f'admin status {order_no} {status}: {st} {js}'
    return js


def advance(order_no, token, to_status):
    flow = ['confirmed', 'awaiting_payment', 'paid', 'ordered', 'shipping', 'completed']
    for s in flow:
        admin_status(order_no, s, token)
        if s == to_status:
            return


def main():
    admin = register('01094978540', '테스트관리자')
    other = register('01011112222', '일반회원')

    A = place_order('김취소', '010-1111-0001', [{'sku': 'LM-HW-01', 'qty': 2}])   # requested — 직접 취소
    B = place_order('이입금전', '01011110002')                                      # awaiting_payment — 직접 취소
    C = place_order('박취소요청', '010-1111-0003')                                  # paid — 취소 요청 → 승인
    D = place_order('최완료', '010-1111-0004')                                      # completed — 반품/교환
    E = place_order('정요청', '010-1111-0005')                                      # requested — 요청 불가 안내
    advance(B, admin, 'awaiting_payment')
    advance(C, admin, 'paid')
    advance(D, admin, 'completed')

    cert = q('SELECT order_no, status, phone FROM shop_orders WHERE order_no IN (?,?,?,?,?)', (A, B, C, D, E))
    check('준비 — 주문 5건 상태 (requested · awaiting_payment · paid · completed · requested)',
          sorted([(r['order_no'], r['status']) for r in cert]) == sorted([(A, 'requested'), (B, 'awaiting_payment'), (C, 'paid'), (D, 'completed'), (E, 'requested')]),
          cert)

    print('\n[1] 형식 · 입력 검증')
    st, js = req('POST', '/api/shop/orders/bad/cancel', {'phone': '8540'})
    check('취소 — 형식 틀린 주문번호 → 400', st == 400, (st, js))
    st, js = req('POST', '/api/shop/orders/LM-20270102-ZZZZ/cancel', {'phone': '8540'})
    check('취소 — 없는 주문 → 404', st == 404 and js.get('code') == 'not_found', (st, js))
    st, js = req('POST', f'/api/shop/orders/{A}/cancel', raw_body='{"phone":"8540"}', content_type='text/plain')
    check('취소 — Content-Type 없음 → 400', st == 400, (st, js))
    st, js = req('POST', f'/api/shop/orders/{A}/cancel', {'phone': ''})
    check('취소 — 휴대폰 비어 있음 → 400 phone', st == 400 and 'phone' in (js.get('fields') or {}), (st, js))
    st, js = req('POST', f'/api/shop/orders/{A}/claims', {'kind': 'refund', 'reason': '단순 변심', 'phone': '0001'})
    check('요청 — 모르는 종류 → 400 kind', st == 400 and 'kind' in (js.get('fields') or {}), (st, js))
    st, js = req('POST', f'/api/shop/orders/{A}/claims', {'kind': 'cancel', 'reason': '', 'phone': '0001'})
    check('요청 — 사유 없음 → 400 reason', st == 400 and 'reason' in (js.get('fields') or {}), (st, js))
    st, js = req('POST', f'/api/shop/orders/{D}/claims', {'kind': 'return', 'reason': '그냥요', 'phone': '0004'})
    check('요청 — 목록에 없는 사유 → 400 reason', st == 400 and 'reason' in (js.get('fields') or {}), (st, js))
    st, js = req('POST', f'/api/shop/orders/{D}/claims', {'kind': 'return', 'reason': '단순 변심', 'detail': 'x' * 501, 'phone': '0004'})
    check('요청 — 상세 500자 초과 → 400 detail', st == 400 and 'detail' in (js.get('fields') or {}), (st, js))
    st, js = req('POST', f'/api/shop/orders/{D}/claims', {'kind': 'return', 'reason': '단순 변심', 'detail': 'x' * 500, 'phone': '0004'})
    check('요청 — 상세 500자 · completed 반품 요청 → 201', st == 201 and js.get('ok') is True, (st, js))
    D_RETURN_ID = (js.get('claim') or {}).get('id') if isinstance(js, dict) else None
    check('요청 응답 — claim {id, kindLabel:반품 요청, status:requested, reason, createdAt} · 주문 상태 그대로',
          isinstance(js, dict) and js['claim']['kind'] == 'return' and js['claim']['kindLabel'] == '반품 요청'
          and js['claim']['status'] == 'requested' and js['claim']['reason'] == '단순 변심' and js['claim']['createdAt'] > 0
          and js['order']['status'] == 'completed' and js['order']['statusLabel'] == '완료', js)
    st, js = req('POST', f'/api/shop/orders/{D}/claims', {'kind': 'return', 'reason': '단순 변심', 'phone': '0004'})
    check('요청 — 진행 중 같은 요청 중복 → 409 claim_pending', st == 409 and js.get('code') == 'claim_pending', (st, js))
    st, js = req('POST', f'/api/shop/orders/{D}/claims', {'kind': 'cancel', 'reason': '단순 변심', 'phone': '0004'})
    check('요청 — completed 에서 취소 요청 → 409 claim_not_allowed', st == 409 and js.get('code') == 'claim_not_allowed', (st, js))

    print('\n[2] 본인 확인(휴대폰) · 상태 규칙')
    st, js = req('POST', f'/api/shop/orders/{A}/cancel', {'phone': '010-9999-9999'})
    check('취소 — 휴대폰 불일치 → 403 phone_mismatch', st == 403 and js.get('code') == 'phone_mismatch', (st, js))
    st, js = req('POST', f'/api/shop/orders/{C}/claims', {'kind': 'cancel', 'reason': '단순 변심', 'phone': '010-0000-0000'})
    check('요청 — 휴대폰 불일치 → 403 phone_mismatch', st == 403 and js.get('code') == 'phone_mismatch', (st, js))
    st, js = req('POST', f'/api/shop/orders/{E}/claims', {'kind': 'cancel', 'reason': '단순 변심', 'phone': '0005'})
    check('요청 — 입금 전(requested) 주문은 409 direct_cancel_available', st == 409 and js.get('code') == 'direct_cancel_available', (st, js))
    st, js = req('POST', f'/api/shop/orders/{C}/cancel', {'phone': '0003'})
    check('취소 — 입금 확인(paid) → 409 cancel_not_allowed + 안내 문구',
          st == 409 and js.get('code') == 'cancel_not_allowed' and '입금 확인·발주 이후에는 취소 요청 또는 반품/교환' in (js.get('error') or ''), (st, js))
    st, js = req('POST', f'/api/shop/orders/{D}/cancel', {'phone': '01011110004'})
    check('취소 — 완료(completed) → 409 cancel_not_allowed', st == 409 and js.get('code') == 'cancel_not_allowed', (st, js))

    print('\n[3] 입금 전 고객 직접 취소 — A(requested) · B(awaiting_payment)')
    before = int(time.time() * 1000)
    st, js = req('POST', f'/api/shop/orders/{A}/cancel', {'phone': '010-1111-0001', 'reason': '단순 변심'})
    check('A 취소 → 200 · status cancelled · statusLabel 취소됨 · claim null',
          st == 200 and js.get('ok') and js['order']['status'] == 'cancelled' and js['order']['statusLabel'] == '취소됨' and js.get('claim') is None, (st, js))
    row = q('SELECT status, status_reason, status_updated_at FROM shop_orders WHERE order_no = ?', (A,))[0]
    check('A D1 — status cancelled · status_reason · status_updated_at',
          row['status'] == 'cancelled' and row['status_reason'] == '고객 요청 취소 · 단순 변심' and row['status_updated_at'] >= before, row)
    ev = q("SELECT from_status, to_status, reason, admin_name FROM shop_order_events WHERE order_no = ?", (A,))
    check('A shop_order_events — requested → cancelled · 고객', len(ev) == 1 and ev[0]['from_status'] == 'requested' and ev[0]['to_status'] == 'cancelled' and ev[0]['admin_name'] == '고객' and ev[0]['reason'] == '고객 요청 취소 · 단순 변심', ev)
    logs = q("SELECT action, admin_name, detail FROM admin_logs WHERE action = 'shop_order.customer_cancel' AND target_id = ?", (A,))
    check('A admin_logs — shop_order.customer_cancel 기록', len(logs) == 1 and logs[0]['admin_name'] == '고객' and 'requested → cancelled' in logs[0]['detail'], logs)
    st, js = req('POST', f'/api/shop/orders/{A}/cancel', {'phone': '0001'})
    check('A 이미 취소 → 다시 취소 409 already_cancelled', st == 409 and js.get('code') == 'already_cancelled', (st, js))
    st, js = req('POST', f'/api/shop/orders/{B}/cancel', {'phone': '0002'})
    check('B 입금 대기 — 뒷자리 4자리로 취소 200 · cancelled', st == 200 and js['order']['status'] == 'cancelled', (st, js))
    rowb = q('SELECT status, status_reason FROM shop_orders WHERE order_no = ?', (B,))[0]
    check('B D1 — cancelled · 사유 기본 문구', rowb['status'] == 'cancelled' and rowb['status_reason'] == '고객 요청 취소', rowb)
    st, js = req('GET', f'/api/shop/orders?orderNo={A}')
    check('GET 주문 요약 — 취소된 A 는 claim null · 상태 cancelled', st == 200 and js['order']['status'] == 'cancelled' and js['order'].get('claim') is None, (st, js))

    print('\n[4] 취소 요청(paid) — C · 접수 → 중복 → 관리자 승인 → 주문 cancelled')
    st, js = req('POST', f'/api/shop/orders/{C}/claims', {'kind': 'cancel', 'reason': '옵션·수량 변경', 'detail': '수량을 줄이고 싶어요', 'phone': '010-1111-0003'})
    check('C 취소 요청 → 201 · claim cancel/취소 요청/requested · 주문은 paid 그대로',
          st == 201 and js['claim']['kind'] == 'cancel' and js['claim']['kindLabel'] == '취소 요청' and js['claim']['status'] == 'requested'
          and js['claim']['reason'] == '옵션·수량 변경' and js['order']['status'] == 'paid', (st, js))
    C_CLAIM_ID = js['claim']['id'] if isinstance(js, dict) else None
    st, js = req('POST', f'/api/shop/orders/{C}/claims', {'kind': 'cancel', 'reason': '단순 변심', 'phone': '0003'})
    check('C 같은 취소 요청 중복 → 409 claim_pending', st == 409 and js.get('code') == 'claim_pending', (st, js))
    st, js = req('GET', f'/api/shop/orders?orderNo={C}')
    check('GET 주문 요약 — 최신 claim 요약 {kind: cancel, status: requested, reason, createdAt} · 연락처 없음',
          st == 200 and js['order']['claim']['kind'] == 'cancel' and js['order']['claim']['status'] == 'requested'
          and js['order']['claim']['reason'] == '옵션·수량 변경' and js['order']['claim']['createdAt'] > 0
          and '01011110003' not in json.dumps(js) and '010-1111-0003' not in json.dumps(js), (st, js.get('order', {}).get('claim') if isinstance(js, dict) else js))
    check('공개 claim 요약 — detail·adminNote·phone 없음', isinstance(js, dict) and all(k not in js['order']['claim'] for k in ['detail', 'adminNote', 'phone']))
    clogs = q("SELECT detail FROM admin_logs WHERE action = 'shop_claim.create' AND target_id = ?", (C,))
    check('C admin_logs — shop_claim.create 기록', len(clogs) == 1 and '취소 요청' in clogs[0]['detail'] and '옵션·수량 변경' in clogs[0]['detail'], clogs)

    print('\n[5] 관리자 — 인증 · 목록 클레임 필터 · 상세')
    st, js = req('PATCH', f'/api/admin/shop-claims/{C_CLAIM_ID}', {'status': 'approved'})
    check('클레임 처리 미로그인 → 401', st == 401, (st, js))
    st, js = req('PATCH', f'/api/admin/shop-claims/{C_CLAIM_ID}', {'status': 'approved'}, token=other)
    check('클레임 처리 비관리자 → 403', st == 403, (st, js))
    st, js = req('PATCH', '/api/admin/shop-claims/abc', {'status': 'approved'}, token=admin)
    check('클레임 번호 형식 오류 → 400', st == 400, (st, js))
    st, js = req('PATCH', '/api/admin/shop-claims/999999', {'status': 'approved'}, token=admin)
    check('없는 클레임 → 404', st == 404, (st, js))
    st, js = req('PATCH', f'/api/admin/shop-claims/{C_CLAIM_ID}', {'status': 'requested'}, token=admin)
    check('모르는 처리 상태 → 400', st == 400, (st, js))
    st, js = req('PATCH', f'/api/admin/shop-claims/{C_CLAIM_ID}', {'status': 'approved', 'adminNote': 'x' * 301}, token=admin)
    check('관리자 메모 300자 초과 → 400', st == 400, (st, js))

    st, js = req('GET', '/api/admin/shop-orders?status=claims', token=admin)
    check('status=claims 필터 → 접수 중 요청이 있는 주문만 (C · D 2건)',
          st == 200 and js['total'] == 2 and sorted(o['orderNo'] for o in js['orders']) == sorted([C, D]), (st, js.get('total') if isinstance(js, dict) else js, [o.get('orderNo') for o in (js.get('orders') or [])]))
    check('counts.claims = 2 (전체 기준)', js['counts'].get('claims') == 2 and js['counts']['all'] == 5, js.get('counts'))
    c_row = next(o for o in js['orders'] if o['orderNo'] == C)
    check('목록 항목 — claim 요약 + claimsOpen=1', c_row.get('claim', {}).get('kind') == 'cancel' and c_row.get('claim', {}).get('kindLabel') == '취소 요청' and c_row.get('claimsOpen') == 1, c_row.get('claim'))
    a_row = next(o for o in req('GET', '/api/admin/shop-orders', token=admin)[1]['orders'] if o['orderNo'] == A)
    check('요청 없는 주문 — claim null · claimsOpen 0', a_row.get('claim') is None and a_row.get('claimsOpen') == 0, (a_row.get('claim'), a_row.get('claimsOpen')))
    st, js = req('GET', f'/api/admin/shop-orders/{D}', token=admin)
    check('상세 D — claims 목록에 반품 요청 1건 (kindLabel · reason · detail · nextStatuses)',
          st == 200 and len(js.get('claims', [])) == 1 and js['claims'][0]['kindLabel'] == '반품 요청' and js['claims'][0]['detail'] == 'x' * 500
          and js['claims'][0]['status'] == 'requested' and js['claims'][0]['nextStatuses'] == ['approved', 'rejected'] and js['order']['claimsOpen'] == 1, (js.get('claims') or [])[:1])

    print('\n[6] 관리자 — 취소 요청 승인(C) → 주문 cancelled 연동 · 반품 거절 → 교환 승인 → 완료(D)')
    st, js = req('PATCH', f'/api/admin/shop-claims/{C_CLAIM_ID}', {'status': 'approved', 'adminNote': '환불 처리했어요'}, token=admin)
    check('C 취소 요청 승인 → 200 · claim approved/승인됨 · adminNote',
          st == 200 and js['claim']['status'] == 'approved' and js['claim']['statusLabel'] == '승인됨' and js['claim']['adminNote'] == '환불 처리했어요', (st, js.get('claim') if isinstance(js, dict) else js))
    check('C 승인 → 주문도 cancelled · isRevenue false · nextStatuses []',
          js['order']['status'] == 'cancelled' and js['order']['isRevenue'] is False and js['order']['nextStatuses'] == [], js.get('order'))
    crow = q('SELECT status, status_reason FROM shop_orders WHERE order_no = ?', (C,))[0]
    check('C D1 — cancelled · 사유에 취소 요청 승인 · 관리자 메모', crow['status'] == 'cancelled' and '취소 요청 승인' in crow['status_reason'] and '환불 처리했어요' in crow['status_reason'], crow)
    cev = q("SELECT from_status, to_status, reason, admin_name FROM shop_order_events WHERE order_no = ? AND to_status = 'cancelled'", (C,))
    check('C shop_order_events — paid → cancelled · 관리자 이름', len(cev) == 1 and cev[0]['from_status'] == 'paid' and cev[0]['admin_name'] == '테스트관리자', cev)
    st, js = req('GET', f'/api/shop/orders?orderNo={C}')
    check('C 공개 조회 — 주문 cancelled · 최신 claim approved(승인됨)', st == 200 and js['order']['status'] == 'cancelled' and js['order']['claim']['status'] == 'approved' and js['order']['claim']['statusLabel'] == '승인됨', (st, js))
    st, js = req('PATCH', f'/api/admin/shop-claims/{C_CLAIM_ID}', {'status': 'completed'}, token=admin)
    check('C 승인 뒤 완료 처리 → 200 completed/처리 완료', st == 200 and js['claim']['status'] == 'completed' and js['claim']['statusLabel'] == '처리 완료', (st, js.get('claim') if isinstance(js, dict) else js))
    st, js = req('PATCH', f'/api/admin/shop-claims/{C_CLAIM_ID}', {'status': 'approved'}, token=admin)
    check('C 완료 뒤 되돌리기 → 409 invalid_transition', st == 409 and js.get('code') == 'invalid_transition', (st, js))

    st, js = req('PATCH', f'/api/admin/shop-claims/{D_RETURN_ID}', {'status': 'rejected', 'adminNote': '개봉 후 사용 흔적'}, token=admin)
    check('D 반품 요청 거절 → 200 rejected/거절됨 · 주문은 completed 그대로', st == 200 and js['claim']['status'] == 'rejected' and js['claim']['statusLabel'] == '거절됨' and js['order']['status'] == 'completed', (st, js.get('claim') if isinstance(js, dict) else js))
    st, js = req('PATCH', f'/api/admin/shop-claims/{D_RETURN_ID}', {'status': 'approved'}, token=admin)
    check('D 거절 뒤 승인 → 409 invalid_transition', st == 409 and js.get('code') == 'invalid_transition', (st, js))
    st, js = req('PATCH', f'/api/admin/shop-claims/{D_RETURN_ID}', {'status': 'rejected'}, token=admin)
    check('D 같은 상태로 또 거절 → 409 same_status', st == 409 and js.get('code') == 'same_status', (st, js))

    st, js = req('POST', f'/api/shop/orders/{D}/claims', {'kind': 'exchange', 'reason': '상품 파손·하자', 'detail': '모서리가 찍혀 왔어요', 'phone': '010-1111-0004'})
    check('D 교환 요청(거절 뒤 새 요청) → 201 · 교환 요청', st == 201 and js['claim']['kind'] == 'exchange' and js['claim']['kindLabel'] == '교환 요청', (st, js))
    D_EXCH_ID = js['claim']['id'] if isinstance(js, dict) else None
    st, js = req('PATCH', f'/api/admin/shop-claims/{D_EXCH_ID}', {'status': 'approved'}, token=admin)
    check('D 교환 요청 승인 → 200 approved · 주문은 completed 유지', st == 200 and js['claim']['status'] == 'approved' and js['order']['status'] == 'completed', (st, js.get('claim') if isinstance(js, dict) else js))
    st, js = req('PATCH', f'/api/admin/shop-claims/{D_EXCH_ID}', {'status': 'completed'}, token=admin)
    check('D 교환 처리 완료 → 200 completed', st == 200 and js['claim']['status'] == 'completed', (st, js.get('claim') if isinstance(js, dict) else js))
    st, js = req('GET', f'/api/admin/shop-orders/{D}', token=admin)
    check('D 상세 — claims 2건 (교환 완료 · 반품 거절) 최신순',
          st == 200 and len(js['claims']) == 2 and js['claims'][0]['kind'] == 'exchange' and js['claims'][0]['status'] == 'completed'
          and js['claims'][1]['kind'] == 'return' and js['claims'][1]['status'] == 'rejected', [(c['kind'], c['status']) for c in (js.get('claims') or [])])
    dlog = q("SELECT detail FROM admin_logs WHERE action = 'shop_claim.status' AND target_id = ?", (D,))
    check('D admin_logs — shop_claim.status 기록 (반품 거절 · 교환 승인 · 교환 완료)', len(dlog) >= 3, len(dlog))

    st, js = req('GET', '/api/admin/shop-orders?status=claims', token=admin)
    check('모두 처리한 뒤 status=claims → 0건 · counts.claims 0', st == 200 and js['total'] == 0 and js['counts'].get('claims') == 0, (st, js.get('total') if isinstance(js, dict) else js, js.get('counts') if isinstance(js, dict) else None))
    st, js = req('GET', f'/api/admin/shop-orders?status=claims&q={urllib.parse.quote("최완료")}', token=admin)
    check('status=claims + 검색(q) → 조건 맞는 주문만', st == 200 and js['total'] == 0, (st, js.get('total') if isinstance(js, dict) else js))

    print('\n[7] D1 상태 · 관리자 콘솔 HTML')
    rows = q('SELECT order_no, kind, status, reason FROM shop_order_claims ORDER BY id')
    check('shop_order_claims 3건 (D 반품 거절 · C 취소 완료 · D 교환 완료)',
          [(r['order_no'], r['kind'], r['status']) for r in rows] == [(D, 'return', 'rejected'), (C, 'cancel', 'completed'), (D, 'exchange', 'completed')], rows)
    check('shop_orders 최종 — A·B·C cancelled · D completed · E requested',
          sorted((r['order_no'], r['status']) for r in q('SELECT order_no, status FROM shop_orders')) == sorted([(A, 'cancelled'), (B, 'cancelled'), (C, 'cancelled'), (D, 'completed'), (E, 'requested')]),
          q('SELECT order_no, status FROM shop_orders'))
    st, html = req('GET', '/ops-k9m2/')
    html = html if isinstance(html, str) else ''
    check('관리자 콘솔 — 취소·반품 요청 필터 · 클레임 처리 API 호출', st == 200 and '취소·반품 요청' in html and '/admin/shop-claims' in html and 'data-shopfilter="claims"' in html, st)
    st, pc = req('GET', '/shop/postcode/')
    pc = pc if isinstance(pc, str) else ''
    check('주소 검색 다리 페이지 /shop/postcode/ — 200 · 다음 우편번호 스크립트 · ReactNativeWebView/iframe 메시지',
          st == 200 and 'postcode.v2.js' in pc and 'ReactNativeWebView' in pc and 'laim-shop-postcode' in pc and 'daum.Postcode' in pc, st)

    print('\n[8] 레이트 리밋 — 취소 요청 10분에 20회')
    limited = False
    for i in range(30):
        st, js = req('POST', '/api/shop/orders/LM-20270102-ZZZZ/cancel', {'phone': '010-0000-0000'})
        if st == 429:
            limited = True
            check('10분 20회 초과 → 429 claim_rate_limited', js.get('code') == 'claim_rate_limited', (i, st, js))
            break
    check('레이트 리밋이 실제로 걸린다', limited, '429 없음')

    print(f'\n=== {PASS + FAIL} checks · {PASS} pass · {FAIL} fail ===')
    if FAILS:
        for f in FAILS:
            print('  FAIL:', f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
