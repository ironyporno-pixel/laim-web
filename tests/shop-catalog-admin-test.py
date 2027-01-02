#!/usr/bin/env python3
"""자재 상품 관리 · 입금 계좌 설정 · PG/업로드 골격 · 약관 검증 (2027-01-02 · 로컬 wrangler pages dev + D1)

실행: bash tests/shop-admin-runlocal.sh  (shop-admin-api-test.py 뒤에 이어서 실행)

검증
  · /api/admin/shop-products — 미로그인 401 · 비관리자 403 · 목록(20종 시드) · 등록 201 · 중복 SKU 409 · 검증 400
  · 등록/수정/숨김 → 공개 GET /api/shop/products 에 바로 반영(앱 OTA 없이) · 숨긴 상품은 빠짐 · 노출 순서 정렬
  · 새 상품 · 새 옵션으로 주문 → 서버가 추가금 계산 (D1 카탈로그 기준)
  · /api/shop/config — 계좌 비어 있음 · PG 꺼짐(준비 중) · 관리자 PUT 계좌 저장 → 공개 config 에 반영 · 비우기 · 검증 400
  · POST /api/admin/shop-images — 미로그인 401 · R2 바인딩 없음 → 503 image_storage_not_configured
  · POST /api/shop/payments/confirm · webhook — PG 꺼짐 → 503 pg_not_configured (가짜 결제 성공 없음)
  · 주문 접수 알림 — RESEND_API_KEY 없이도 주문 201 (알림은 건너뜀)
  · /terms/ — 배송 · 환불 · 청약철회 · 통신판매 조항
"""
import glob
import json
import os
import sqlite3
import time
import urllib.error
import urllib.request

BASE = os.environ.get('SHOP_ADMIN_BASE', 'http://127.0.0.1:8798')
PERSIST = os.environ.get('SHOP_ADMIN_PERSIST', '/workspace/tmp/shop-admin-persist')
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


def req(method, path, body=None, token=None, raw=None, ctype=None):
    headers = {'Accept': 'application/json'}
    data = None
    if raw is not None:
        data = raw
        headers['Content-Type'] = ctype or 'application/octet-stream'
    elif body is not None:
        data = json.dumps(body).encode('utf-8')
        headers['Content-Type'] = 'application/json'
    if token:
        headers['Authorization'] = 'Bearer ' + token
    r = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=30) as res:
            text = res.read().decode('utf-8', 'replace')
            try:
                return res.status, json.loads(text)
            except Exception:
                return res.status, text
    except urllib.error.HTTPError as e:
        text = e.read().decode('utf-8', 'replace')
        try:
            return e.code, json.loads(text)
        except Exception:
            return e.code, text


def db(sql, args=()):
    paths = [p for p in glob.glob(os.path.join(PERSIST, 'v3', 'd1', 'miniflare-D1DatabaseObject', '*.sqlite')) if not p.endswith('metadata.sqlite')]
    con = sqlite3.connect(paths[0], timeout=15)
    cur = con.execute(sql, args)
    rows = cur.fetchall()
    con.commit()
    con.close()
    return rows


def register(phone, name):
    st, js = req('POST', '/api/auth/register', {'phone': phone, 'name': name, 'pin': '1234'})
    if st == 409:
        st, js = req('POST', '/api/auth/login', {'phone': phone, 'pin': '1234'})
    assert st in (200, 201) and js.get('ok') and js.get('token'), f'register/login: {st} {js}'
    return js['token']


def main():
    admin = register('01094978540', '상품관리자')
    other = register('01022223333', '일반')

    print('\n[1] 상품 관리 권한 · 시드 20종')
    st, js = req('GET', '/api/admin/shop-products')
    check('목록 미로그인 → 401', st == 401, st)
    st, js = req('GET', '/api/admin/shop-products', token=other)
    check('목록 비관리자 → 403', st == 403, st)
    st, js = req('POST', '/api/admin/shop-products', {'sku': 'LM-XX-01'})
    check('등록 미로그인 → 401', st == 401, st)
    st, js = req('GET', '/api/admin/shop-products', token=admin)
    check('관리자 목록 → 200 · 20종 시드', st == 200 and js.get('count') == 20 and js.get('activeCount') == 20 and len(js.get('products', [])) == 20, (st, js.get('count') if isinstance(js, dict) else js))
    cats = [c['key'] for c in (js.get('categories') or [])]
    check('카테고리 5종', cats == ['hardware', 'switch', 'lighting', 'water', 'tile'], cats)
    p0 = js['products'][0]
    check('목록 항목 — 옵션 · 상태 · 순서 포함', p0['sku'] == 'LM-HW-01' and p0['status'] == 'active' and p0['sortOrder'] == 0 and len(p0['options']) == 2, p0.get('sku'))
    n = db('SELECT COUNT(*) FROM shop_products')[0][0]
    check('D1 shop_products 20행', n == 20, n)

    print('\n[2] 상품 등록 · 수정 · 숨김 → 공개 카탈로그 즉시 반영')
    newp = {
        'sku': 'LM-AA-05', 'category': 'hardware', 'brand': 'Häfele',
        'name': '테스트 손잡이 — 라운드 128', 'spec': '매트 블랙 · 128mm', 'unit': '개',
        'refPriceKrw': 18000, 'leadTime': '2~4일', 'image': '/shop/img/p-hw-01.webp',
        'description': '관리자 등록 테스트 상품',
        'details': [{'label': '재질', 'value': '알루미늄'}, {'label': '길이', 'value': '128mm'}],
        'options': [
            {'id': 'finish', 'label': '마감', 'choices': [
                {'id': 'black', 'label': '매트 블랙', 'priceDeltaKrw': 0},
                {'id': 'brass', 'label': '브라스', 'priceDeltaKrw': 3000},
            ]},
        ],
        'sortOrder': 0, 'status': 'active',
    }
    st, js = req('POST', '/api/admin/shop-products', newp, token=admin)
    check('새 상품 등록 → 201', st == 201 and js.get('ok') and js['product']['sku'] == 'LM-AA-05', (st, js if st != 201 else ''))
    st, js = req('POST', '/api/admin/shop-products', newp, token=admin)
    check('같은 SKU 재등록 → 409 sku_exists', st == 409 and js.get('code') == 'sku_exists', (st, js))

    st, pub = req('GET', '/api/shop/products')
    items = pub.get('items', []) if isinstance(pub, dict) else []
    by = {i['sku']: i for i in items}
    check('공개 카탈로그 21종 · 새 상품 포함 (앱 OTA 없이)', st == 200 and pub.get('count') == 21 and 'LM-AA-05' in by, (st, pub.get('count') if isinstance(pub, dict) else ''))
    check('노출 순서 0 · 같은 0 중 sku 빠른 순 → 맨 앞', items and items[0]['sku'] == 'LM-AA-05', items[0]['sku'] if items else None)
    check('새 상품 옵션·스펙 그대로 내려옴', by['LM-AA-05']['options'][0]['choices'][1]['priceDeltaKrw'] == 3000 and len(by['LM-AA-05']['details']) == 2)
    check('공개 응답 모양 유지 (categoryLabel · isSamplePrice · version)', by['LM-AA-05']['categoryLabel'] == '하드웨어' and by['LM-AA-05']['isSamplePrice'] is True and bool(pub.get('version')))

    # 새 상품 · 새 옵션 주문 → 서버 추가금 계산 (D1 카탈로그)
    st, o = req('POST', '/api/shop/orders', {
        'items': [{'sku': 'LM-AA-05', 'qty': 2, 'options': {'finish': 'brass'}}],
        'customerName': '상품테스트', 'phone': '010-5555-0001',
    })
    check('새 상품 옵션 주문 → 201 · (18,000+3,000)×2 = 42,000', st == 201 and o['summary']['subtotalKrw'] == 42000 and '브라스 (+3,000원)' in o['summary']['items'][0]['optionsText'], (st, o if st != 201 else o['summary']['subtotalKrw']))
    st, bad = req('POST', '/api/shop/orders', {'items': [{'sku': 'LM-AA-05', 'qty': 1, 'options': {'finish': 'gold'}}], 'customerName': '상품테스트', 'phone': '010-5555-0001'})
    check('새 상품에도 모르는 옵션 → 400', st == 400, st)

    # 수정 — 가격·이름·옵션 추가금
    st, js = req('PATCH', '/api/admin/shop-products/LM-AA-05', {'refPriceKrw': 20000, 'name': '테스트 손잡이 — 라운드 128 (수정)'}, token=admin)
    check('상품 수정 → 200 · 가격 20,000', st == 200 and js['product']['refPriceKrw'] == 20000 and js['product']['brand'] == 'Häfele', (st, js if st != 200 else ''))
    st, pub = req('GET', '/api/shop/products')
    by = {i['sku']: i for i in pub['items']}
    check('수정이 공개 카탈로그에 바로 반영', by['LM-AA-05']['refPriceKrw'] == 20000 and '(수정)' in by['LM-AA-05']['name'], by['LM-AA-05']['refPriceKrw'])
    st, o2 = req('POST', '/api/shop/orders', {'items': [{'sku': 'LM-AA-05', 'qty': 1}], 'customerName': '상품테스트', 'phone': '010-5555-0001'})
    check('기본 옵션 주문 → 수정된 20,000 (기본 추가금 0)', st == 201 and o2['summary']['subtotalKrw'] == 20000, o2.get('summary', {}).get('subtotalKrw') if isinstance(o2, dict) else st)
    st, logs = req('GET', '/api/admin/shop-products/LM-AA-05', token=admin)
    check('상품 단건 조회', st == 200 and logs['product']['sku'] == 'LM-AA-05', st)
    st, nf = req('PATCH', '/api/admin/shop-products/LM-ZZ-99', {'name': '없음'}, token=admin)
    check('없는 상품 수정 → 404', st == 404, st)

    # 숨김 → 공개 카탈로그에서 빠짐
    st, js = req('PATCH', '/api/admin/shop-products/LM-AA-05', {'status': 'hidden'}, token=admin)
    check('숨김 → 200', st == 200 and js['product']['status'] == 'hidden', st)
    st, pub = req('GET', '/api/shop/products')
    skus = [i['sku'] for i in pub['items']]
    check('숨긴 상품은 공개 카탈로그에서 빠짐 (20종)', 'LM-AA-05' not in skus and len(skus) == 20, len(skus))
    st, o3 = req('POST', '/api/shop/orders', {'items': [{'sku': 'LM-AA-05', 'qty': 1}], 'customerName': '상품테스트', 'phone': '010-5555-0001'})
    check('숨긴 상품은 주문도 거절 → 400', st == 400, st)
    st, js = req('PATCH', '/api/admin/shop-products/LM-AA-05', {'status': 'active'}, token=admin)
    st, pub = req('GET', '/api/shop/products')
    check('다시 판매중 → 공개 카탈로그 21종', len(pub['items']) == 21, len(pub['items']))

    print('\n[3] 상품 입력 검증 400')
    base = {'sku': 'LM-QA-01', 'category': 'lighting', 'brand': 'Flos', 'name': '검증용 조명', 'refPriceKrw': 1000}
    cases = [
        ('SKU 형식', {**base, 'sku': 'bad sku'}),
        ('카테고리', {**base, 'category': 'food'}),
        ('브랜드 없음', {**base, 'brand': ''}),
        ('이름 짧음', {**base, 'name': 'a'}),
        ('가격 음수', {**base, 'refPriceKrw': -1}),
        ('사진 주소 형식', {**base, 'image': 'javascript:alert(1)'}),
        ('옵션 첫 선택지 추가금 != 0', {**base, 'options': [{'id': 'g', 'label': '그룹', 'choices': [{'id': 'a', 'label': 'A', 'priceDeltaKrw': 100}, {'id': 'b', 'label': 'B', 'priceDeltaKrw': 0}]}]}),
        ('옵션 id 형식', {**base, 'options': [{'id': 'G ROUP', 'label': '그룹', 'choices': [{'id': 'a', 'label': 'A'}]}]}),
        ('옵션 추가금 음수', {**base, 'options': [{'id': 'g', 'label': '그룹', 'choices': [{'id': 'a', 'label': 'A', 'priceDeltaKrw': 0}, {'id': 'b', 'label': 'B', 'priceDeltaKrw': -5}]}]}),
        ('상태 값', {**base, 'status': 'deleted'}),
    ]
    ok_all = True
    for label, body in cases:
        st, js = req('POST', '/api/admin/shop-products', body, token=admin)
        if not (st == 400 and isinstance(js, dict) and js.get('fields')):
            ok_all = False
            print('    fail', label, st, js)
    check('잘못된 상품 입력 10종 → 모두 400 + fields', ok_all)
    art = req('GET', '/api/shop/products')[1]['count']
    check('검증 실패 상품은 저장되지 않음 (21종 유지)', art == 21, art)

    print('\n[4] 입금 계좌 설정 (/api/shop/config · /api/admin/shop-config)')
    st, c = req('GET', '/api/shop/config')
    check('공개 config — 계좌 비어 있음 (가짜 계좌 없음)', st == 200 and c['bank']['ready'] is False and c['bank']['bankName'] == '' and c['bank']['accountNumber'] == '', c.get('bank'))
    check('공개 config — 계좌이체 켜짐 · 카드(GP) 꺼짐(준비 중)', c['payment']['bankTransfer'] is True and c['payment']['card'] is False and c['payment']['pgEnabled'] is False and '준비 중' in c['payment']['pgReason'], c.get('payment'))
    st, ac = req('GET', '/api/admin/shop-config')
    check('관리자 config 미로그인 → 401', st == 401, st)
    st, ac = req('PUT', '/api/admin/shop-config', {'bankName': '국민은행', 'accountNumber': '000000-00-000000'})
    check('관리자 계좌 저장 미로그인 → 401', st == 401, st)
    st, ac = req('GET', '/api/admin/shop-config', token=other)
    check('관리자 config 비관리자 → 403', st == 403, st)
    st, ac = req('GET', '/api/admin/shop-config', token=admin)
    check('관리자 config — PG 상태 · 저장소 상태 포함', st == 200 and ac['pg']['enabled'] is False and ac['pg']['hasSecretKey'] is False and ac['pg']['imageStorageReady'] is False and ac['pg']['notifyEmailReady'] is False, ac.get('pg'))
    st, err = req('PUT', '/api/admin/shop-config', {'bankName': '국민은행', 'accountNumber': ''}, token=admin)
    check('은행만 입력 → 400 (둘 다 채우거나 비움)', st == 400 and 'accountNumber' in (err.get('fields') or {}), (st, err))
    st, err = req('PUT', '/api/admin/shop-config', {'bankName': '', 'accountNumber': '123456-78-901234'}, token=admin)
    check('계좌번호만 입력 → 400', st == 400, st)
    st, ac = req('PUT', '/api/admin/shop-config', {'bankName': '테스트은행', 'accountNumber': '123-456-789012', 'accountHolder': '주식회사 아무것도두려워말라'}, token=admin)
    check('계좌 저장 → 200 · ready', st == 200 and ac['bank']['ready'] is True and ac['bank']['bankName'] == '테스트은행', (st, ac.get('bank') if isinstance(ac, dict) else ac))
    st, c = req('GET', '/api/shop/config')
    check('공개 config 에 바로 반영', c['bank']['ready'] is True and c['bank']['accountNumber'] == '123-456-789012' and c['bank']['accountHolder'] == '주식회사 아무것도두려워말라', c.get('bank'))
    st, ac = req('PUT', '/api/admin/shop-config', {'bankName': '', 'accountNumber': '', 'accountHolder': ''}, token=admin)
    check('계좌 비우기 → 200 · ready false · 예금주 기본값', st == 200 and ac['bank']['ready'] is False and ac['bank']['accountHolder'] == '주식회사 아무것도두려워말라', ac.get('bank') if isinstance(ac, dict) else st)
    st, c = req('GET', '/api/shop/config')
    check('비운 뒤 공개 config — 다시 빈 계좌', c['bank']['ready'] is False, c.get('bank'))
    logs = db("SELECT COUNT(*) FROM admin_logs WHERE action = 'shop_config.bank'")[0][0]
    check('관리자 로그 shop_config.bank 기록', logs >= 2, logs)

    print('\n[5] 사진 업로드 · 토스페이먼츠 골격 — 키/바인딩 없으면 503 (가짜 성공 없음)')
    st, js = req('POST', '/api/admin/shop-images', raw=b'\x00\x01', ctype='image/webp')
    check('사진 업로드 미로그인 → 401', st == 401, st)
    st, js = req('POST', '/api/admin/shop-images', raw=b'RIFF0000WEBP', ctype='image/webp', token=admin)
    check('R2 SHOP_IMAGES 없음 → 503 image_storage_not_configured', st == 503 and js.get('code') == 'image_storage_not_configured', (st, js))
    st, js = req('POST', '/api/admin/shop-images', raw=b'RIFF0000WEBP', ctype='text/plain', token=admin)
    check('사진 형식 아님 → 400 (또는 바인딩 없음 503)', st in (400, 503), (st, js))
    st, img = req('GET', '/api/shop/img/shop/abcdef123456')
    check('없는 사진 → 404', st == 404, st)
    st, js = req('POST', '/api/shop/payments/confirm', {'orderNo': 'LM-20270102-ABCD', 'paymentKey': 'x', 'amount': 1000})
    check('결제 승인 — PG 꺼짐 → 503 pg_not_configured', st == 503 and js.get('code') == 'pg_not_configured', (st, js))
    st, js = req('POST', '/api/shop/payments/webhook', {'eventType': 'PAYMENT_STATUS_CHANGED', 'data': {'paymentKey': 'x', 'orderId': 'LM-20270102-ABCD', 'status': 'DONE'}})
    check('웹훅 — PG 꺼짐 → 503 pg_not_configured (주문 상태 안 바뀜)', st == 503 and js.get('code') == 'pg_not_configured', (st, js))

    print('\n[6] 알림 메일 키 없이도 주문 접수 · 약관')
    st, js = req('POST', '/api/shop/orders', {'items': [{'sku': 'LM-TL-01', 'qty': 1}], 'customerName': '알림테스트', 'phone': '010-7777-0001'})
    check('RESEND_API_KEY 없이 주문 → 201 그대로', st == 201 and js.get('ok') is True, st)
    st, html = req('GET', '/terms/')
    html = html if isinstance(html, str) else ''
    for kw in ['자재 편집샵 거래약관', '통신판매', '청약철회', '배송', '환불', '사업자등록번호 204-86-18125', '대표자', '입금', '소비자분쟁해결기준']:
        check(f'/terms/ 조항 — {kw}', kw in html, 'missing')
    check('/terms/ — 통신판매업 신고번호 자리 (임의 번호 만들지 않고 준비 중)', '통신판매업 신고번호' in html and '준비 중' in html)

    print(f'\n=== {PASS + FAIL} checks · {PASS} pass · {FAIL} fail ===')
    for f in FAILS:
        print('  FAIL:', f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
