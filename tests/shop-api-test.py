#!/usr/bin/env python3
"""라임 자재 편집샵(/shop/ · /api/shop/products · /api/shop/orders) 로컬 통합 검증

실행 (tests/shop-runlocal.sh 가 띄운다):
  SHOP_TEST_BASE=http://127.0.0.1:8799 \
  SHOP_TEST_DB_DIR=/workspace/tmp/shop-persist/v3/d1/miniflare-D1DatabaseObject \
  python3 tests/shop-api-test.py

검증: 정적 페이지(200) · 카탈로그 20종·5카테고리·이미지 200 ·
      주문 검증(400) · 서버 재계산 합계(클라이언트 금액 무시) · 주문번호 형식 · D1 저장 ·
      주문번호 조회(연락처 미노출) · 없는 번호 404 · 형식 오류 400 · 시간당 20건 레이트 리밋(429)
"""
import glob
import json
import os
import re
import sqlite3
import sys
import urllib.error
import urllib.request

BASE = os.environ.get('SHOP_TEST_BASE', 'http://127.0.0.1:8799')
DB_DIR = os.environ.get('SHOP_TEST_DB_DIR', '')

RESULTS = []


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ((' :: ' + str(detail)[:400]) if detail != '' else ''))


def http(method, path, body=None, headers=None):
    h = {'Accept': '*/*'}
    data = None
    if body is not None:
        data = json.dumps(body).encode('utf-8')
        h['Content-Type'] = 'application/json'
    if headers:
        h.update(headers)
    r = urllib.request.Request(BASE + path, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=30) as res:
            return res.status, res.read(), dict(res.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers)


def jreq(method, path, body=None, headers=None):
    status, raw, _ = http(method, path, body, headers)
    try:
        return status, json.loads(raw.decode('utf-8')) if raw else None
    except Exception:
        return status, raw.decode('utf-8', 'replace')


def db_rows(query, params=()):
    files = glob.glob(os.path.join(DB_DIR, '*.sqlite'))
    out = []
    for f in files:
        con = sqlite3.connect(f)
        try:
            cur = con.execute(query, params)
            out += cur.fetchall()
        except sqlite3.Error:
            pass
        finally:
            con.close()
    return out


# 1) 정적 페이지
st, raw, hdr = http('GET', '/shop/')
html = raw.decode('utf-8', 'replace')
check('GET /shop/ → 200 HTML', st == 200 and '자재 편집샵' in html and '참고가' in html, st)
check('shop html — LAIM SHOP 헤더 · 장바구니 · 주문/견적 요청 문구', all(s in html for s in ['LAIM', 'SHOP', '장바구니', '주문/견적 요청']))
st, raw, _ = http('GET', '/shop/shop.css')
check('GET /shop/shop.css → 200', st == 200 and b'--paper' in raw, st)
st, raw, _ = http('GET', '/shop/shop.js')
check('GET /shop/shop.js → 200', st == 200 and b'/api/shop/orders' in raw, st)
st, raw, _ = http('GET', '/shop/img/p-hw-01.webp')
check('GET /shop/img/p-hw-01.webp → 200 webp', st == 200 and raw[:4] == b'RIFF' and b'WEBP' in raw[:16], st)

# 2) 카탈로그
st, data = jreq('GET', '/api/shop/products')
check('GET /api/shop/products → 200', st == 200 and isinstance(data, dict) and data.get('ok') is True, st)
items = (data or {}).get('items', []) if isinstance(data, dict) else []
cats = (data or {}).get('categories', []) if isinstance(data, dict) else []
check('카탈로그 20종 · 카테고리 5종', len(items) == 20 and len(cats) == 5 and (data or {}).get('count') == 20, f'{len(items)}/{len(cats)}')
check('카테고리마다 4종', all(sum(1 for i in items if i['category'] == c['key']) == 4 for c in cats) if cats else False)
check('모든 상품 isSamplePrice=true · 필수 필드', all(i.get('isSamplePrice') is True and i.get('sku') and i.get('brand') and i.get('name') and i.get('spec') and i.get('unit') and i.get('leadTime') and isinstance(i.get('refPriceKrw'), int) and i['refPriceKrw'] > 0 and i.get('image', '').startswith('/shop/img/') for i in items))
check('sku 20개 모두 다름', len({i['sku'] for i in items}) == 20)
img_ok = True
for i in items:
    s2, raw2, _ = http('GET', i['image'])
    if s2 != 200 or raw2[:4] != b'RIFF':
        img_ok = False
        print('  image fail', i['sku'], i['image'], s2)
check('상품 이미지 20장 모두 200 webp', img_ok)
check('참고가 안내 문구 포함', '참고가' in ((data or {}).get('notice') or '') and '결제' in ((data or {}).get('paymentNote') or ''))

# 3) 주문 검증 400
st, d = jreq('POST', '/api/shop/orders', {})
check('POST 빈 본문 → 400 items', st == 400 and d.get('code') == 'bad_request' and 'items' in (d.get('fields') or {}), (st, d))
st, d = jreq('POST', '/api/shop/orders', {'items': [{'sku': 'NOPE-99', 'qty': 1}], 'customerName': '강경민', 'phone': '01094978540'})
check('없는 sku → 400 items', st == 400 and 'items' in (d.get('fields') or {}), (st, d))
st, d = jreq('POST', '/api/shop/orders', {'items': [{'sku': 'LM-HW-01', 'qty': 1}], 'customerName': '강경민', 'phone': '1234'})
check('잘못된 연락처 → 400 phone', st == 400 and 'phone' in (d.get('fields') or {}), (st, d))
st, d = jreq('POST', '/api/shop/orders', {'items': [{'sku': 'LM-HW-01', 'qty': 1}], 'customerName': '강', 'phone': '01094978540'})
check('짧은 이름 → 400 customerName', st == 400 and 'customerName' in (d.get('fields') or {}), (st, d))
st, d = jreq('POST', '/api/shop/orders', {'items': [{'sku': 'LM-HW-01', 'qty': 0}], 'customerName': '강경민', 'phone': '01094978540'})
check('수량 0 → 400 items', st == 400 and 'items' in (d.get('fields') or {}), (st, d))
st, d = jreq('POST', '/api/shop/orders', {'items': [{'sku': 'LM-HW-01', 'qty': 1}], 'customerName': '강경민', 'phone': '01094978540', 'email': 'nope'})
check('이메일 형식 → 400 email', st == 400 and 'email' in (d.get('fields') or {}), (st, d))
st, d = jreq('POST', '/api/shop/orders', None)
check('Content-Type 없음 → 400', st == 400, st)

# 4) 정상 주문 — 클라이언트가 보낸 금액은 무시하고 서버가 카탈로그로 계산
payload = {
    'items': [{'sku': 'LM-HW-01', 'qty': 2, 'unitRefPriceKrw': 1, 'lineRefPriceKrw': 1}, {'sku': 'LM-LT-01', 'qty': 1}],
    'customerName': '통합테스트',
    'phone': '010-0000-1111',
    'email': 'shop-test@laim.co.kr',
    'companyName': '테스트업체',
    'siteAddress': '서울시 중랑구 테스트로 1',
    'memo': '로컬 통합 검증용 요청',
    'subtotalKrw': 1,
    'total': 1,
}
st, d = jreq('POST', '/api/shop/orders', payload)
ok_order = st == 201 and isinstance(d, dict) and d.get('ok') is True
order_no = d.get('orderNo', '') if isinstance(d, dict) else ''
check('POST 정상 주문 → 201 · orderNo LM-YYYYMMDD-XXXX', ok_order and bool(re.match(r'^LM-\d{8}-[A-HJ-NP-Z2-9]{4}$', order_no)), (st, d if not ok_order else order_no))
if ok_order:
    sm = d['summary']
    check('서버 재계산 합계 = 24,000×2 + 1,180,000 = 1,228,000', sm['subtotalKrw'] == 1228000, sm['subtotalKrw'])
    check('품목 2종 · 수량 3개 · isSamplePrice', sm['lineCount'] == 2 and sm['itemCount'] == 3 and sm['isSamplePrice'] is True)
    check('참고가 안내 문구', '참고가' in sm['notice'] and '확정 견적' in sm['notice'])
    check('상태 라벨', d.get('status') == 'requested' and '접수' in (d.get('statusLabel') or ''), d.get('statusLabel'))
    check('요약에 연락처·주소·메모 없음', all(k not in json.dumps(sm) for k in ['01094978540', '010-0000-1111', '테스트로', '검증용']))

    rows = db_rows('SELECT order_no, phone, subtotal_krw, item_count, line_count, status, is_sample_price FROM shop_orders WHERE order_no = ?', (order_no,))
    check('D1 shop_orders 저장', len(rows) == 1 and rows[0][0] == order_no and rows[0][2] == 1228000 and rows[0][3] == 3 and rows[0][4] == 2, rows)
    check('D1 에도 연락처는 정규화(숫자) 저장', len(rows) == 1 and rows[0][1] == '01000001111', rows[:1])

    # 5) 주문번호 조회
    st, g = jreq('GET', '/api/shop/orders?orderNo=' + order_no)
    check('GET ?orderNo= → 200 요약', st == 200 and g.get('ok') and g['order']['orderNo'] == order_no and g['order']['subtotalKrw'] == 1228000, st)
    check('조회 응답에 연락처·주소·메모 없음', all(k not in json.dumps(g) for k in ['01000001111', '테스트로', '검증용', '통합테스트']))
    check('조회 품목 2줄', len(g['order']['items']) == 2 and g['order']['items'][0]['name'] == '가구 손잡이 — 아키텍처 바 풀 192')

st, g = jreq('GET', '/api/shop/orders?orderNo=LM-20270101-ZZZZ')
check('없는 주문번호 → 404', st == 404 and g.get('code') == 'not_found', (st, g))
st, g = jreq('GET', '/api/shop/orders?orderNo=bad')
check('형식 틀린 주문번호 → 400', st == 400, (st, g))

# 6) 레이트 리밋 — 같은 IP 에서 시간당 20건
limited = False
for i in range(21):
    st, d = jreq('POST', '/api/shop/orders', {'items': [{'sku': 'LM-HW-02', 'qty': 1}], 'customerName': '레이트테스트', 'phone': '01000002222'})
    if st == 429:
        limited = True
        check('시간당 20건 초과 → 429 rate_limited', d.get('code') == 'rate_limited', (i + 1, st, d))
        break
if not limited:
    check('시간당 20건 초과 → 429 rate_limited', False, '429 가 오지 않음')
cnt = db_rows("SELECT COUNT(*) FROM shop_orders WHERE customer_name IN ('통합테스트', '레이트테스트')")[0][0]
check('레이트 리밋 이후 같은 IP 저장 행은 20건에서 멈춤 (정상 1 + 레이트 19)', cnt == 20, cnt)

fails = [n for n, ok in RESULTS if not ok]
print('\n=== %d checks · %d pass · %d fail ===' % (len(RESULTS), len(RESULTS) - len(fails), len(fails)))
sys.exit(1 if fails else 0)
