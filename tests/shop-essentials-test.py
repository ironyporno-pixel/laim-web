#!/usr/bin/env python3
"""라임 자재 편집샵 — 필수 기본기 6가지 통합 검증 (2027-01-02 · 0043)

실행: bash tests/shop-essentials-runlocal.sh  (로컬 wrangler pages dev + 임시 D1 · 실서버에는 아무것도 남기지 않는다)

검증
  1) 배송비 · 무료배송 기준 — 서버 재계산(itemsSubtotal + shippingFee = totalKrw) · 클라이언트 금액 무시 · 설정 변경 반영 · 0원
  2) 세금계산서 · 현금영수증 — 검증 400 · 저장 · 관리자 상세 receipt
  3) 택배사 · 송장번호 + shipping(배송 중) 상태 — 저장·검증·자동 전환·공개 요약 carrierName/trackingNo/trackingUrl
  4) 품절(isSoldOut) — 관리자 토글 · 공개 카탈로그 유지 + 표시 · 주문 400
  5) 주문번호 + 연락처 조회(GET /api/shop/orders?orderNo=&phone=) — 틀리면 403 · 맞으면 200(개인정보 없음)
  6) 관리자 설정 검증 400 · 콘솔 HTML · 개인정보처리방침 보강
"""
import glob
import json
import os
import sqlite3
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get('SHOP_ESS_BASE', 'http://127.0.0.1:8795')
PERSIST = os.environ.get('SHOP_ESS_PERSIST', '/workspace/tmp/shop-essentials-persist')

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


def req(method, path, body=None, token=None):
    data = None
    headers = {'Accept': 'application/json'}
    if body is not None:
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
    assert st == 201 and js.get('ok'), (st, js)
    return js['token']


def place(items, name, phone, extra=None):
    body = {'items': items, 'customerName': name, 'phone': phone}
    if extra:
        body.update(extra)
    return req('POST', '/api/shop/orders', body)


def admin_set(admin, order_no, status):
    return req('PATCH', f'/api/admin/shop-orders/{order_no}', {'status': status, 'reason': '검증'}, token=admin)


def advance(admin, order_no, to_status):
    for s in ['confirmed', 'awaiting_payment', 'paid', 'ordered', 'shipping', 'completed']:
        st, js = admin_set(admin, order_no, s)
        if s == to_status:
            return st, js
    return None, None


def main():
    admin = register('01094978540', '테스트관리자')

    print('\n[1] 배송비 · 무료배송 기준 — 기본 설정 · 서버 재계산 · 설정 변경 · 0원')
    st, c = req('GET', '/api/shop/config')
    sh = (c or {}).get('shipping') or {}
    check('공개 config — 기본 배송비 3,000원 · 100,000원 이상 무료배송', st == 200 and sh.get('shippingFeeKrw') == 3000 and sh.get('freeShippingThresholdKrw') == 100000, sh)
    st, ac = req('GET', '/api/admin/shop-config', token=admin)
    check('관리자 config — shipping 포함', st == 200 and (ac.get('shipping') or {}).get('shippingFeeKrw') == 3000, ac.get('shipping') if isinstance(ac, dict) else ac)
    st, err = req('PUT', '/api/admin/shop-config', {'bankName': '', 'accountNumber': '', 'accountHolder': '', 'shippingFeeKrw': 3000.5}, token=admin)
    check('배송비 정수 아님 → 400 shippingFeeKrw', st == 400 and 'shippingFeeKrw' in (err.get('fields') or {}), (st, err))
    st, err = req('PUT', '/api/admin/shop-config', {'bankName': '', 'accountNumber': '', 'accountHolder': '', 'shippingFeeKrw': -100}, token=admin)
    check('배송비 음수 → 400', st == 400, (st, err))
    st, err = req('PUT', '/api/admin/shop-config', {'bankName': '', 'accountNumber': '', 'accountHolder': '', 'freeShippingThresholdKrw': 20000000}, token=admin)
    check('무료배송 기준 상한 초과 → 400 freeShippingThresholdKrw', st == 400 and 'freeShippingThresholdKrw' in (err.get('fields') or {}), (st, err))

    # 48,000원 주문 → 배송비 3,000 · 총 51,000 (클라이언트가 보낸 배송비·합계는 무시)
    st, o1 = place([{'sku': 'LM-HW-01', 'qty': 2}], '주문하나', '010-7777-0001', {'shippingFeeKrw': 0, 'totalKrw': 1, 'subtotalKrw': 1})
    O1 = (o1 or {}).get('orderNo') if isinstance(o1, dict) else None
    s1 = (o1 or {}).get('summary', {}) if isinstance(o1, dict) else {}
    check('48,000원 주문 → 201 · 상품 48,000 + 배송비 3,000 = 총 51,000 (클라 금액 무시)',
          st == 201 and s1.get('subtotalKrw') == 48000 and s1.get('shippingFeeKrw') == 3000 and s1.get('totalKrw') == 51000
          and s1.get('itemsSubtotalKrw') == 48000 and o1.get('totalKrw') == 51000, (st, s1))
    row1 = q('SELECT subtotal_krw, shipping_fee, total_krw FROM shop_orders WHERE order_no = ?', (O1,))[0]
    check('D1 — subtotal_krw 48000 · shipping_fee 3000 · total_krw 51000', row1['subtotal_krw'] == 48000 and row1['shipping_fee'] == 3000 and row1['total_krw'] == 51000, row1)

    # 1,180,000원 주문 → 100,000원 이상이라 배송비 무료
    st, o2 = place([{'sku': 'LM-LT-01', 'qty': 1}], '주문둘', '010-7777-0002')
    O2 = (o2 or {}).get('orderNo') if isinstance(o2, dict) else None
    s2 = (o2 or {}).get('summary', {}) if isinstance(o2, dict) else {}
    check('1,180,000원 주문 → 무료배송 (배송비 0 · 총 1,180,000)', st == 201 and s2.get('shippingFeeKrw') == 0 and s2.get('totalKrw') == 1180000, (st, s2.get('shippingFeeKrw'), s2.get('totalKrw')))

    # 설정 변경 — 배송비 5,000원 · 60,000원 이상 무료배송
    st, put = req('PUT', '/api/admin/shop-config', {'bankName': '', 'accountNumber': '', 'accountHolder': '', 'shippingFeeKrw': 5000, 'freeShippingThresholdKrw': 60000}, token=admin)
    check('관리자 배송비 설정 변경 → 200 · 반영', st == 200 and (put.get('shipping') or {}).get('shippingFeeKrw') == 5000 and (put.get('shipping') or {}).get('freeShippingThresholdKrw') == 60000, put.get('shipping') if isinstance(put, dict) else put)
    st, c2 = req('GET', '/api/shop/config')
    check('공개 config 에 바로 반영', c2['shipping']['shippingFeeKrw'] == 5000 and c2['shipping']['freeShippingThresholdKrw'] == 60000, c2.get('shipping'))
    st, o3 = place([{'sku': 'LM-HW-02', 'qty': 1}], '주문제', '010-7777-0003')  # 9,800원 → 60,000 미만 → 배송비 5,000
    O3 = (o3 or {}).get('orderNo') if isinstance(o3, dict) else None
    s3 = (o3 or {}).get('summary', {}) if isinstance(o3, dict) else {}
    check('9,800원 주문 (기준 60,000 · 배송비 5,000) → 총 14,800', st == 201 and s3.get('shippingFeeKrw') == 5000 and s3.get('totalKrw') == 14800, (st, s3.get('shippingFeeKrw'), s3.get('totalKrw')))

    # 배송비 0원 = 배송비 없음
    st, put0 = req('PUT', '/api/admin/shop-config', {'bankName': '', 'accountNumber': '', 'accountHolder': '', 'shippingFeeKrw': 0, 'freeShippingThresholdKrw': 100000}, token=admin)
    st, o3b = place([{'sku': 'LM-HW-02', 'qty': 1}], '무료배송테스트', '010-7777-0013')
    O3B = (o3b or {}).get('orderNo') if isinstance(o3b, dict) else None
    s3b = (o3b or {}).get('summary', {}) if isinstance(o3b, dict) else {}
    check('배송비 0원 설정 → 9,800원 주문도 배송비 0 · 총 9,800', st == 201 and s3b.get('shippingFeeKrw') == 0 and s3b.get('totalKrw') == 9800, (st, s3b.get('shippingFeeKrw'), s3b.get('totalKrw')))
    # 기본값으로 되돌림
    st, put1 = req('PUT', '/api/admin/shop-config', {'bankName': '', 'accountNumber': '', 'accountHolder': '', 'shippingFeeKrw': 3000, 'freeShippingThresholdKrw': 100000}, token=admin)
    check('기본값 복원 → 3,000 · 100,000', st == 200 and put1['shipping']['shippingFeeKrw'] == 3000 and put1['shipping']['freeShippingThresholdKrw'] == 100000, put1.get('shipping') if isinstance(put1, dict) else put1)

    print('\n[2] 세금계산서 · 현금영수증 신청')
    st, e = req('POST', '/api/shop/orders', {'items': [{'sku': 'LM-TL-03', 'qty': 2}], 'customerName': '세금고객', 'phone': '010-7777-0004', 'receipt': {'type': 'tax_invoice', 'bizNo': '12345', 'bizName': '수공간', 'email': 'tax@laim.co.kr'}})
    check('세금계산서 — 사업자등록번호 10자리 아님 → 400 receipt', st == 400 and 'receipt' in (e.get('fields') or {}), (st, e))
    st, e = req('POST', '/api/shop/orders', {'items': [{'sku': 'LM-TL-03', 'qty': 2}], 'customerName': '세금고객', 'phone': '010-7777-0004', 'receipt': {'type': 'tax_invoice', 'bizNo': '1234567890', 'bizName': '', 'email': 'tax@laim.co.kr'}})
    check('세금계산서 — 상호 없음 → 400 receipt', st == 400 and 'receipt' in (e.get('fields') or {}), (st, e))
    st, e = req('POST', '/api/shop/orders', {'items': [{'sku': 'LM-TL-03', 'qty': 2}], 'customerName': '세금고객', 'phone': '010-7777-0004', 'receipt': {'type': 'tax_invoice', 'bizNo': '1234567890', 'bizName': '수공간', 'email': 'nope'}})
    check('세금계산서 — 이메일 형식 → 400 receipt', st == 400, (st, e))
    st, e = req('POST', '/api/shop/orders', {'items': [{'sku': 'LM-TL-03', 'qty': 2}], 'customerName': '세금고객', 'phone': '010-7777-0004', 'receipt': {'type': 'cash_receipt', 'cashIdentify': '123', 'cashUsage': 'income'}})
    check('현금영수증 — 번호 형식 아님 → 400 receipt', st == 400, (st, e))
    st, e = req('POST', '/api/shop/orders', {'items': [{'sku': 'LM-TL-03', 'qty': 2}], 'customerName': '세금고객', 'phone': '010-7777-0004', 'receipt': {'type': 'cash_receipt', 'cashIdentify': '01094978540'}})
    check('현금영수증 — 용도 없음 → 400 receipt', st == 400, (st, e))
    st, e = req('POST', '/api/shop/orders', {'items': [{'sku': 'LM-TL-03', 'qty': 2}], 'customerName': '세금고객', 'phone': '010-7777-0004', 'receipt': {'type': 'card'}})
    check('모르는 증빙 종류 → 400 receipt', st == 400 and 'receipt' in (e.get('fields') or {}), (st, e))

    st, o4 = place([{'sku': 'LM-TL-03', 'qty': 2}], '세금고객', '010-7777-0004', {'receipt': {'type': 'tax_invoice', 'bizNo': '123-45-67890', 'bizName': '수공간', 'email': 'tax@laim.co.kr'}})
    O4 = (o4 or {}).get('orderNo') if isinstance(o4, dict) else None
    check('세금계산서 신청 주문 → 201 · 56,000 + 배송 3,000 = 59,000', st == 201 and o4['summary']['totalKrw'] == 59000 and o4['summary']['shippingFeeKrw'] == 3000, (st, o4.get('summary') if isinstance(o4, dict) else o4))
    r4 = q('SELECT tax_type, tax_biz_no, tax_biz_name, tax_email, cash_identify, cash_usage FROM shop_orders WHERE order_no = ?', (O4,))[0]
    check('D1 — tax_type tax_invoice · biz_no 숫자 10자리 · 상호 · 이메일', r4['tax_type'] == 'tax_invoice' and r4['tax_biz_no'] == '1234567890' and r4['tax_biz_name'] == '수공간' and r4['tax_email'] == 'tax@laim.co.kr' and r4['cash_identify'] == '' and r4['cash_usage'] == '', r4)
    st, ad4 = req('GET', f'/api/admin/shop-orders/{O4}', token=admin)
    rc4 = (ad4.get('order') or {}).get('receipt') or {}
    check('관리자 상세 — receipt 세금계산서 정보', st == 200 and rc4.get('type') == 'tax_invoice' and rc4.get('typeLabel') == '세금계산서' and rc4.get('bizNo') == '1234567890' and rc4.get('bizName') == '수공간' and rc4.get('email') == 'tax@laim.co.kr', rc4)
    st, pub4 = req('GET', f'/api/shop/orders?orderNo={O4}')
    check('공개 요약에는 증빙 정보 없음 (이메일·사업자번호 비노출)', st == 200 and 'tax@laim.co.kr' not in json.dumps(pub4) and '1234567890' not in json.dumps(pub4), '')

    st, o5 = place([{'sku': 'LM-TL-04', 'qty': 1}], '현금고객', '010-7777-0005', {'receipt': {'type': 'cash_receipt', 'cashIdentify': '010-9497-8540', 'cashUsage': 'expense'}})
    O5 = (o5 or {}).get('orderNo') if isinstance(o5, dict) else None
    r5 = q('SELECT tax_type, cash_identify, cash_usage FROM shop_orders WHERE order_no = ?', (O5,))[0]
    check('현금영수증(지출증빙) 주문 → 201 · D1 cash_type/identify/usage', st == 201 and r5['tax_type'] == 'cash_receipt' and r5['cash_identify'] == '01094978540' and r5['cash_usage'] == 'expense', (st, r5))
    st, ad5 = req('GET', f'/api/admin/shop-orders/{O5}', token=admin)
    rc5 = (ad5.get('order') or {}).get('receipt') or {}
    check('관리자 상세 — 현금영수증 · 용도 지출증빙', rc5.get('type') == 'cash_receipt' and rc5.get('typeLabel') == '현금영수증' and rc5.get('cashUsage') == 'expense' and rc5.get('cashUsageLabel') == '지출증빙', rc5)

    st, ad1 = req('GET', f'/api/admin/shop-orders/{O1}', token=admin)
    a1 = ad1.get('order') or {}
    check('증빙 없는 주문 — receipt none · 상품 금액/배송비/총 결제 금액', a1['receipt']['type'] == 'none' and a1['itemsSubtotalKrw'] == 48000 and a1['shippingFeeKrw'] == 3000 and a1['totalKrw'] == 51000, {k: a1.get(k) for k in ['itemsSubtotalKrw', 'shippingFeeKrw', 'totalKrw']})

    print('\n[3] 택배사 · 송장번호 · shipping(배송 중) 상태 · 배송 조회')
    st, o6 = place([{'sku': 'LM-HW-01', 'qty': 1}], '배송고객', '010-7777-0006')
    O6 = (o6 or {}).get('orderNo') if isinstance(o6, dict) else None
    advance(admin, O6, 'paid')
    st, adv = admin_set(admin, O6, 'ordered')
    check('paid → ordered 200 · nextStatuses [shipping, cancelled]', st == 200 and adv['order']['status'] == 'ordered' and adv['order']['nextStatuses'] == ['shipping', 'cancelled'], adv.get('order', {}).get('nextStatuses') if isinstance(adv, dict) else adv)
    st, bad = admin_set(admin, O6, 'completed')
    check('ordered → completed 건너뛰기 → 409 invalid_transition (배송 중을 거쳐야)', st == 409 and bad.get('code') == 'invalid_transition', (st, bad))
    st, e = req('PATCH', f'/api/admin/shop-orders/{O6}', {'carrier': 'nope', 'trackingNo': '1234567890'}, token=admin)
    check('모르는 택배사 → 400 carrier', st == 400 and 'carrier' in (e.get('fields') or {}), (st, e))
    st, e = req('PATCH', f'/api/admin/shop-orders/{O6}', {'carrier': 'cj', 'trackingNo': ''}, token=admin)
    check('택배사만 있고 송장번호 없음 → 400 trackingNo', st == 400 and 'trackingNo' in (e.get('fields') or {}), (st, e))
    st, e = req('PATCH', f'/api/admin/shop-orders/{O6}', {'carrier': 'cj', 'trackingNo': '12'}, token=admin)
    check('송장번호 너무 짧음 → 400 trackingNo', st == 400, (st, e))
    st, e = req('PATCH', f'/api/admin/shop-orders/{O6}', {'trackingNo': '1234567890'}, token=admin)
    check('택배사 없이 송장번호만 → 400 carrier', st == 400, (st, e))
    st, sh6 = req('PATCH', f'/api/admin/shop-orders/{O6}', {'carrier': 'cj', 'trackingNo': '1234-5678-9012'}, token=admin)
    ord6 = (sh6 or {}).get('order', {}) if isinstance(sh6, dict) else {}
    check('발주 완료 주문에 송장 저장 → 200 · carrierName CJ대한통운 · trackingNo · trackingUrl · 배송 중 자동 전환',
          st == 200 and ord6.get('carrier') == 'cj' and ord6.get('carrierName') == 'CJ대한통운' and ord6.get('trackingNo') == '1234-5678-9012'
          and ord6.get('trackingUrl') == 'https://trace.cjlogistics.com/next/tracking.html?wblNo=1234-5678-9012'
          and ord6.get('status') == 'shipping' and ord6.get('statusAdminLabel') == '배송 중' and ord6.get('shippedAt', 0) > 0, ord6)
    ev6 = (sh6 or {}).get('events', []) if isinstance(sh6, dict) else []
    check('송장 저장 → shop_order_events ordered → shipping (사유 송장 등록 · 배송 시작)',
          any(e['fromStatus'] == 'ordered' and e['toStatus'] == 'shipping' and '송장 등록' in e['reason'] for e in ev6), ev6[:2])
    logs = q("SELECT action FROM admin_logs WHERE action = 'shop_order.shipping' AND target_id = ?", (O6,))
    check('admin_logs — shop_order.shipping 기록', len(logs) >= 1, logs)

    st, pub6 = req('GET', f'/api/shop/orders?orderNo={O6}')
    p6 = (pub6 or {}).get('order', {}) if isinstance(pub6, dict) else {}
    check('공개 요약 — status shipping(배송 중) · carrierName · trackingNo · trackingUrl',
          st == 200 and p6.get('status') == 'shipping' and p6.get('statusLabel') == '배송 중' and p6.get('carrierName') == 'CJ대한통운'
          and p6.get('trackingNo') == '1234-5678-9012' and p6.get('trackingUrl', '').startswith('https://trace.cjlogistics.com/'), p6)
    check('공개 요약 — 연락처·주소 없음', '01077770006' not in json.dumps(pub6) and '배송고객' not in json.dumps(pub6), '')

    # 송장 정보 수정 (상태는 그대로) · 지우기 · 직배송
    st, sh6b = req('PATCH', f'/api/admin/shop-orders/{O6}', {'carrier': 'lotte', 'trackingNo': '9988776655'}, token=admin)
    check('택배사 변경(롯데) → trackingUrl 롯데 주소 · 상태 shipping 유지',
          st == 200 and sh6b['order']['carrierName'] == '롯데택배' and sh6b['order']['trackingUrl'].startswith('https://www.lotteglogis.com/') and sh6b['order']['status'] == 'shipping', sh6b['order'].get('trackingUrl') if isinstance(sh6b, dict) else sh6b)
    st, sh6c = req('PATCH', f'/api/admin/shop-orders/{O6}', {'carrier': 'direct', 'trackingNo': ''}, token=admin)
    check('직배송은 송장번호 없이 저장 가능 · trackingUrl 빈 값', st == 200 and sh6c['order']['carrierName'] == '직배송' and sh6c['order']['trackingNo'] == '' and sh6c['order']['trackingUrl'] == '', sh6c['order'].get('carrierName') if isinstance(sh6c, dict) else sh6c)
    st, sh6d = req('PATCH', f'/api/admin/shop-orders/{O6}', {'carrier': '', 'trackingNo': ''}, token=admin)
    check('둘 다 비우면 배송 정보 지움', st == 200 and sh6d['order']['carrierName'] == '' and sh6d['order']['trackingNo'] == '', sh6d['order'].get('carrierName') if isinstance(sh6d, dict) else sh6d)

    st, done6 = admin_set(admin, O6, 'completed')
    check('shipping → completed 200 · 완료', st == 200 and done6['order']['status'] == 'completed', done6.get('order', {}).get('status') if isinstance(done6, dict) else done6)

    print('\n[4] 품절 표시 (isSoldOut)')
    st, prod = req('PATCH', '/api/admin/shop-products/LM-HW-02', {'isSoldOut': True}, token=admin)
    check('관리자 품절 켜기 → 200 · isSoldOut true', st == 200 and prod['product'].get('isSoldOut') is True, (st, prod.get('product', {}).get('isSoldOut') if isinstance(prod, dict) else prod))
    st, cat = req('GET', '/api/shop/products')
    hw02 = next((i for i in cat['items'] if i['sku'] == 'LM-HW-02'), {})
    check('공개 카탈로그 — 품절 상품도 목록에 남고 isSoldOut true (20종 유지)', st == 200 and cat['count'] == 20 and hw02.get('isSoldOut') is True and not next(i for i in cat['items'] if i['sku'] == 'LM-HW-01')['isSoldOut'], (cat.get('count'), hw02.get('isSoldOut')))
    st, sold = place([{'sku': 'LM-HW-02', 'qty': 1}], '품절고객', '010-7777-0007')
    check('품절 상품 주문 → 400 items · "품절" 안내', st == 400 and 'items' in (sold.get('fields') or {}) and '품절' in (sold.get('error') or ''), (st, sold))
    st, cat2 = req('GET', '/api/shop/products')
    cnt_sold = q("SELECT COUNT(*) AS n FROM shop_orders WHERE customer_name = '품절고객'")[0]['n']
    check('품절 주문은 저장되지 않음', cnt_sold == 0, cnt_sold)
    st, prod2 = req('PATCH', '/api/admin/shop-products/LM-HW-02', {'isSoldOut': False}, token=admin)
    st, o7 = place([{'sku': 'LM-HW-02', 'qty': 1}], '판매재개고객', '010-7777-0008')
    check('품절 해제 뒤 같은 상품 주문 → 201', st == 201, (st, o7))

    print('\n[5] 주문번호 + 연락처로 조회 (다른 기기 내 주문)')
    st, g = req('GET', '/api/shop/orders?orderNo=' + O1)
    check('연락처 없이 조회 → 200 (기존과 같다)', st == 200 and g['order']['orderNo'] == O1, st)
    st, g = req('GET', '/api/shop/orders?orderNo=' + O1 + '&phone=9999')
    check('틀린 연락처 → 403 phone_mismatch', st == 403 and g.get('code') == 'phone_mismatch', (st, g))
    st, g = req('GET', '/api/shop/orders?orderNo=' + O1 + '&phone=12')
    check('연락처 너무 짧음 → 403', st == 403 and g.get('code') == 'phone_mismatch', (st, g))
    st, g = req('GET', '/api/shop/orders?orderNo=' + O1 + '&phone=0001')
    p = (g or {}).get('order', {}) if isinstance(g, dict) else {}
    check('맞는 뒷자리 4자리 → 200 · 요약 (totalKrw · shippingFeeKrw · 배송 필드 포함)', st == 200 and p.get('orderNo') == O1 and p.get('totalKrw') == 51000 and p.get('shippingFeeKrw') == 3000 and 'trackingUrl' in p, (st, p.get('totalKrw')))
    st, g2 = req('GET', '/api/shop/orders?orderNo=' + O2 + '&phone=' + urllib.parse.quote('010-7777-0002'))
    check('맞는 전체 번호(하이픈) → 200', st == 200 and g2['order']['orderNo'] == O2, st)
    check('연락처 있는 조회 응답에도 연락처·이름·주소 없음', '01077770002' not in json.dumps(g2) and '주문둘' not in json.dumps(g2), '')

    print('\n[6] 관리자 콘솔 · 개인정보처리방침')
    st, html = req('GET', '/ops-k9m2/')
    html = html if isinstance(html, str) else ''
    check('관리자 콘솔 — 배송비 설정 입력칸 · 품절 토글 · 택배사/송장 · 배송 중 · 증빙·총 결제 금액',
          st == 200 and all(k in html for k in ['shopShippingFee', 'shopShippingFree', 'sprSoldOut', 'shopCarrier', 'shopTrackingNo', 'data-shopshipping', "'shipping'", '총 결제 금액', '증빙 (세금계산서 · 현금영수증)', '배송 정보']), st)
    check('관리자 콘솔 — 배송비 저장 · 배송정보 저장 코드', 'freeShippingThresholdKrw' in html and 'saveShopShipping' in html and 'isSoldOut' in html)
    st, pv = req('GET', '/privacy/')
    pv = pv if isinstance(pv, str) else ''
    check('개인정보처리방침 — 자재 편집샵 주문 수집 항목', st == 200 and '자재 편집샵' in pv and '배송지 주소' in pv and '세금계산서' in pv and '현금영수증' in pv and '사업자등록번호' in pv, st)
    check('개인정보처리방침 — 전자상거래법 보관 기간 (계약·대금결제·재화공급 5년 · 소비자 불만/분쟁 3년)',
          '전자상거래' in pv and '5년' in pv and '3년' in pv and '대금 결제 및 재화 등의 공급' in pv and '소비자의 불만 또는 분쟁' in pv, '')


    print('\n[7] 관리자 주문 CSV 다운로드 (/api/admin/shop-orders/export · 3차)')

    def req_raw(path, token=None):
        headers = {'Accept': 'text/csv, application/json'}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        r = urllib.request.Request(BASE + path, headers=headers, method='GET')
        try:
            with urllib.request.urlopen(r, timeout=30) as res:
                return res.status, dict(res.headers), res.read().decode('utf-8')
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), e.read().decode('utf-8', 'replace')

    # 수식처럼 보이는 이름·메모로 주문 하나 더 (CSV 인젝션 방지 확인)
    st, o8 = place([{'sku': 'LM-HW-01', 'qty': 1}], '=SUM(1,2)', '010-7777-0009', {'memo': '@cmd\n=1+1'})
    O8 = (o8 or {}).get('orderNo') if isinstance(o8, dict) else None
    check('수식 같은 이름·메모로 주문 → 201', st == 201 and bool(O8), (st, o8))

    st, hd, raw = req_raw('/api/admin/shop-orders/export')
    check('CSV — 미로그인 → 401', st == 401, st)
    customer = register('010-7777-0100', '일반고객')
    st, hd, raw = req_raw('/api/admin/shop-orders/export', customer)
    check('CSV — 일반 회원 → 403', st == 403, st)

    # 완료 주문(O6)에 송장을 다시 넣어 배송 칸 확인 (완료 주문은 상태 그대로)
    req('PATCH', f'/api/admin/shop-orders/{O6}', {'carrier': 'cj', 'trackingNo': '1234-5678-9012'}, token=admin)

    st, hd, raw = req_raw('/api/admin/shop-orders/export', admin)
    hdr_line = raw[1:].split('\r\n')[0] if raw.startswith('\ufeff') else ''
    csv_rows = [r for r in raw[1:].split('\r\n') if r][1:] if raw.startswith('\ufeff') else []
    check('CSV — 200 · UTF-8 BOM · text/csv · 첨부 파일 이름', st == 200 and raw.startswith('\ufeff') and 'text/csv' in (hd.get('Content-Type') or hd.get('content-type') or '') and '.csv' in (hd.get('Content-Disposition') or hd.get('content-disposition') or ''), (st, hd.get('Content-Type') or hd.get('content-type')))
    check('CSV — 헤더 18칸 (주문번호 … 최신 클레임)',
          hdr_line == '주문번호,상태,접수일시,고객명,연락처,이메일,업체명,배송지 주소,품목/옵션 요약,상품금액,배송비,총금액,증빙 구분,사업자번호/현금영수증,택배사,송장번호,메모,최신 클레임', hdr_line)
    check('CSV — 주문 9건 모두 한 줄씩 (헤더 18칸 · 행마다 18칸)', len(csv_rows) == 9 and all(len(r.split(',')) >= 18 for r in csv_rows), len(csv_rows))
    r1 = next((r for r in csv_rows if O1 in r), '')
    check('CSV O1 — 48,000 · 3,000 · 51,000 · 신청 안 함', r1 and ',48000,3000,51000,신청 안 함,' in r1, r1[:200])
    r4 = next((r for r in csv_rows if O4 in r), '')
    check('CSV O4 — 세금계산서 · 사업자번호/상호/이메일', r4 and '세금계산서' in r4 and '1234567890 수공간 tax@laim.co.kr' in r4, r4[:260])
    r5 = next((r for r in csv_rows if O5 in r), '')
    check('CSV O5 — 현금영수증 · 번호(용도)', r5 and '현금영수증' in r5 and '01094978540 (지출증빙)' in r5, r5[:260])
    r6 = next((r for r in csv_rows if O6 in r), '')
    check('CSV O6 — 완료 · CJ대한통운 · 1234-5678-9012', r6 and '완료' in r6 and 'CJ대한통운,1234-5678-9012' in r6, r6[:260])
    r8 = next((r for r in csv_rows if O8 in r), '')
    check('CSV 인젝션 방지 — 이름 =SUM → \'=SUM · 메모 @cmd → \'@cmd (줄바꿈은 공백)',
          r8 and "'=SUM(1,2)" in r8 and "'@cmd =1+1" in r8 and ',=SUM(' not in r8, r8[:260])

    st, hd, raw_c = req_raw('/api/admin/shop-orders/export?status=completed', admin)
    rows_c = [r for r in raw_c[1:].split('\r\n') if r][1:] if raw_c.startswith('\ufeff') else []
    check('CSV status=completed → 완료 주문만 (1행)', st == 200 and len(rows_c) == 1 and O6 in rows_c[0], len(rows_c))
    st, hd, raw_q = req_raw('/api/admin/shop-orders/export?q=' + O4, admin)
    rows_q = [r for r in raw_q[1:].split('\r\n') if r][1:] if raw_q.startswith('\ufeff') else []
    check('CSV q=주문번호 → 그 주문 1행', st == 200 and len(rows_q) == 1 and O4 in rows_q[0], len(rows_q))
    st, hd, raw_cl = req_raw('/api/admin/shop-orders/export?status=claims', admin)
    rows_cl = [r for r in raw_cl[1:].split('\r\n') if r][1:] if raw_cl.startswith('\ufeff') else []
    check('CSV status=claims → 요청 있는 주문만 (지금은 0행 · 헤더만)', st == 200 and len(rows_cl) == 0, len(rows_cl))
    st, hd, raw_bad = req_raw('/api/admin/shop-orders/export?status=bogus', admin)
    check('CSV 모르는 status → 400', st == 400, st)
    elogs = q("SELECT COUNT(*) AS n FROM admin_logs WHERE action = 'shop_orders.export'")[0]['n']
    check('admin_logs — shop_orders.export 기록', elogs >= 4, elogs)
    st, html_x = req('GET', '/ops-k9m2/')
    html_x = html_x if isinstance(html_x, str) else ''
    check('관리자 콘솔 — CSV 다운로드 버튼 · 스크립트',
          'data-shopexport' in html_x and 'CSV 다운로드' in html_x and 'exportShopOrdersCsv' in html_x and '/admin/shop-orders/export' in html_x, st)

    print('\n[8] 카카오 알림톡(알리고) 골격 — 키 없으면 준비 중 (가짜 발송 없음 · 3차)')
    st, ac2 = req('GET', '/api/admin/shop-config', token=admin)
    al = (ac2 or {}).get('alimtalk') or {}
    check('관리자 config — alimtalk 비활성 · 준비 중 안내',
          st == 200 and al.get('enabled') is False and al.get('reason') == '준비 중 (키·템플릿 설정 필요)'
          and al.get('hasApiKey') is False and al.get('hasUserId') is False and al.get('hasSenderKey') is False and al.get('hasSenderPhone') is False, al)
    check('alimtalk — 빠진 환경변수 8개 표시', sorted((al.get('missing') or [])) == sorted(['ALIGO_API_KEY', 'ALIGO_USER_ID', 'ALIGO_SENDER_KEY', 'ALIGO_SENDER_PHONE', 'ALIGO_TPL_ORDERED', 'ALIGO_TPL_PAID', 'ALIGO_TPL_SHIPPING', 'ALIGO_TPL_CLAIM']), al.get('missing'))
    st, cpub = req('GET', '/api/shop/config')
    check('공개 config 에는 알림톡 상태 없음', 'alimtalk' not in json.dumps(cpub), '')
    check('관리자 콘솔 — 알림톡 연결 상태 줄', '알림톡: ' in html_x and '준비 중 (키·템플릿 설정 필요)' in html_x and 'c.alimtalk' in html_x, '')
    cnt_orders = q('SELECT COUNT(*) AS n FROM shop_orders')[0]['n']
    check('알림톡 키 없이도 주문·상태 변경 그대로 (주문 9건 · 실패 없음)', cnt_orders == 9, cnt_orders)

    print('\n[9] 국세청 사업자 상태조회 — NTS_API_KEY 없는 서버 (503 nts_not_configured · 가짜 성공 없음 · 4차)')
    checker = register('010-7777-0110', '조회테스터')
    st, nr = req('POST', '/api/verifications/check-biz', {'bizNo': '1234567890'})
    check('미로그인 → 401', st == 401, st)
    st, nr = req('POST', '/api/verifications/check-biz', {'bizNo': '123'}, token=checker)
    check('사업자등록번호 10자리 아님 → 400 fields.bizNo', st == 400 and 'bizNo' in (nr.get('fields') or {}), (st, nr))
    st, nr = req('POST', '/api/verifications/check-biz', {'bizNo': '1234567890'}, token=checker)
    check('키 없음 → 503 nts_not_configured · "국세청 API 키 설정 전이에요. 서류 사진으로 신청해 주세요."',
          st == 503 and nr.get('code') == 'nts_not_configured' and nr.get('error') == '국세청 API 키 설정 전이에요. 서류 사진으로 신청해 주세요.', (st, nr))
    nrows = q("SELECT COUNT(*) AS n FROM biz_check_events")[0]['n']
    check('키 없을 때는 확인 기록도 남기지 않는다 (외부 호출 없음)', nrows == 0, nrows)
    docs_ok = 'data:image/jpeg;base64,' + 'A' * 32
    st, sv = req('POST', '/api/me/verify-request', {'kind': 'safety', 'docDataUrl': docs_ok}, token=checker)
    check('인증 종류 safety(건설기초안전교육 이수증) 접수 → 201 (NTS 없이도 서류 심사 흐름 그대로)', st == 201 and sv['request']['kindLabel'] == '건설기초안전교육 이수증', (st, sv))

    print(f'\n=== {PASS + FAIL} checks · {PASS} pass · {FAIL} fail ===')
    if FAILS:
        for f in FAILS:
            print('  FAIL:', f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
