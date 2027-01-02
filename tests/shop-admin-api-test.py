#!/usr/bin/env python3
"""라임 자재 주문 관리 — /api/admin/shop-orders 통합 검증 (2027-01-02 · 로컬 wrangler pages dev + D1)

실행: bash tests/shop-admin-runlocal.sh

검증
  · 인증 — 미로그인 401 · 비관리자 403 (목록 · 상세 · 상태 변경 모두)
  · 주문 접수(옵션 포함) → 관리자 목록: 고객 정보 · 메모 · 항목(옵션 글자) · 합계 · 상태 · 접수시각
  · 상태 흐름: 접수→확인→입금대기→입금확인→발주→완료 / 취소 · 건너뛰기 409 · 같은 상태 409 · 잘못된 값 400
  · 변경 사유 · 시각 · 기록(shop_order_events) · admin_logs
  · 상태 필터 · 주문번호/연락처/이름 검색 · 페이지네이션 · 상태별 건수
  · 매출 요약 — 입금 확인(paid) 이상만 매출 · 오늘/이번 주/이번 달(KST) · 상태별 건수·금액
  · /api/admin/stats 미처리 주문 수
  · 관리자 콘솔 HTML 에 자재 주문 탭 · 상세 모달이 들어 있다
"""
import glob
import json
import os
import sqlite3
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

BASE = os.environ.get('SHOP_ADMIN_BASE', 'http://127.0.0.1:8798')
PERSIST = os.environ.get('SHOP_ADMIN_PERSIST', '/workspace/tmp/shop-admin-persist')
KST = timezone(timedelta(hours=9))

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
    assert st == 201 and js.get('ok'), f'register {name}: {st} {js}'
    return js['token']


def place_order(items, name, phone, memo=''):
    st, js = req('POST', '/api/shop/orders', {
        'items': items, 'customerName': name, 'phone': phone,
        'companyName': '수공간', 'siteAddress': '서울시 중랑구 용마산로 670', 'memo': memo,
    })
    assert st == 201, f'order {name}: {st} {js}'
    return js['orderNo'], js['summary']


def main():
    admin = register('01094978540', '테스트관리자')
    other = register('01011112222', '일반회원')

    print('\n[1] 인증 — 미로그인 401 · 비관리자 403')
    st, js = req('GET', '/api/admin/shop-orders')
    check('목록 미로그인 → 401', st == 401, (st, js))
    st, js = req('GET', '/api/admin/shop-orders', token=other)
    check('목록 비관리자 → 403', st == 403, (st, js))
    st, js = req('GET', '/api/admin/shop-orders/LM-20270102-ABCD')
    check('상세 미로그인 → 401', st == 401, (st, js))
    st, js = req('PATCH', '/api/admin/shop-orders/LM-20270102-ABCD', {'status': 'paid'})
    check('상태 변경 미로그인 → 401', st == 401, (st, js))
    st, js = req('PATCH', '/api/admin/shop-orders/LM-20270102-ABCD', {'status': 'paid'}, token=other)
    check('상태 변경 비관리자 → 403', st == 403, (st, js))

    print('\n[2] 주문 접수 (옵션 포함) → 관리자 목록')
    A, sumA = place_order([{'sku': 'LM-HW-01', 'qty': 2, 'options': {'finish': 'matte-black', 'size': '256'}}], '김고객', '010-1111-2222', '오전 배송 희망')
    B, sumB = place_order([{'sku': 'LM-FT-02', 'qty': 1}], '박고객', '010-3333-4444')
    C, sumC = place_order([{'sku': 'LM-TL-01', 'qty': 3}], '이고객', '010-5555-6666', '현장 출입증 필요')
    D, sumD = place_order([{'sku': 'LM-LT-03', 'qty': 1, 'options': {'finish': 'matte-black', 'beam': '24'}}], '최고객', '010-7777-8888')
    check('옵션 주문 합계 — 30,000×2 = 60,000', sumA['subtotalKrw'] == 60000, sumA['subtotalKrw'])
    check('옵션 주문 합계 — 매입 스포트 (145,000+8,000) = 153,000', sumD['subtotalKrw'] == 153000, sumD['subtotalKrw'])

    st, js = req('GET', '/api/admin/shop-orders', token=admin)
    check('목록 → 200 · 4건', st == 200 and js.get('ok') and js.get('total') == 4 and len(js.get('orders', [])) == 4, (st, js.get('total') if isinstance(js, dict) else js))
    orders = js.get('orders', [])
    check('최신 접수순 (D → C → B → A)', [o['orderNo'] for o in orders] == [D, C, B, A], [o['orderNo'] for o in orders])
    a = next(o for o in orders if o['orderNo'] == A)
    check('목록 항목에 고객 정보 · 메모 · 주소 · 연락처', a['customerName'] == '김고객' and a['phone'] == '01011112222' and a['companyName'] == '수공간' and a['siteAddress'] == '서울시 중랑구 용마산로 670' and a['memo'] == '오전 배송 희망', a)
    check('항목에 옵션 글자 포함', a['items'][0]['optionsText'] == '마감: 무광 블랙 (+2,000원) · 규격: 256mm (센터 224mm) (+4,000원)' and len(a['items'][0]['options']) == 2, a['items'][0].get('optionsText'))
    check('합계 · 상태 · 접수시각 · 상태라벨', a['subtotalKrw'] == 60000 and a['status'] == 'requested' and a['statusAdminLabel'] == '접수' and a['createdAt'] > 0 and '접수' in a['statusLabel'], a['statusLabel'])
    check('statuses 8종 · nextStatuses [confirmed, cancelled]', a['nextStatuses'] == ['confirmed', 'cancelled'] and js.get('statuses') == ['requested', 'confirmed', 'awaiting_payment', 'paid', 'ordered', 'shipping', 'completed', 'cancelled'], a.get('nextStatuses'))
    check('counts — 접수 4 · 전체 4', js['counts']['requested'] == 4 and js['counts']['all'] == 4 and js['counts']['paid'] == 0, js.get('counts'))

    print('\n[3] 상태 흐름 — 건너뛰기 금지 · 사유 · 기록')
    st, js = req('PATCH', f'/api/admin/shop-orders/{A}', {'status': 'paid', 'reason': '건너뛰기'}, token=admin)
    check('접수 → 입금확인 건너뛰기 → 409 invalid_transition', st == 409 and js.get('code') == 'invalid_transition', (st, js))
    st, js = req('PATCH', f'/api/admin/shop-orders/{A}', {'status': 'requested'}, token=admin)
    check('같은 상태 → 409 same_status', st == 409 and js.get('code') == 'same_status', (st, js))
    st, js = req('PATCH', f'/api/admin/shop-orders/{A}', {'status': 'nope'}, token=admin)
    check('모르는 상태 값 → 400', st == 400, (st, js))
    st, js = req('PATCH', f'/api/admin/shop-orders/{A}', {'status': 'confirmed', 'reason': 'x' * 201}, token=admin)
    check('사유 200자 초과 → 400', st == 400, (st, js))
    st, js = req('PATCH', '/api/admin/shop-orders/LM-20270102-ZZZZ', {'status': 'confirmed'}, token=admin)
    check('없는 주문 → 404', st == 404, (st, js))
    st, js = req('PATCH', '/api/admin/shop-orders/bad', {'status': 'confirmed'}, token=admin)
    check('형식 틀린 주문번호 → 400', st == 400, (st, js))
    st, js = req('GET', '/api/admin/shop-orders/LM-20270102-ZZZZ', token=admin)
    check('상세 없는 주문 → 404', st == 404, (st, js))

    # A: 접수 → 확인 → 입금대기 → 입금확인 → 발주 → 완료
    seq = [
        ('confirmed', '전화로 수량 확인함'),
        ('awaiting_payment', '확정 견적 문자 발송 · 입금 안내'),
        ('paid', '계좌 입금 확인 (입금자 김고객)'),
        ('ordered', '거래처 발주 완료'),
        ('shipping', '택배 인계 완료'),
        ('completed', '현장 인수 완료'),
    ]
    ok_seq = True
    for stt, reason in seq:
        st, js = req('PATCH', f'/api/admin/shop-orders/{A}', {'status': stt, 'reason': reason}, token=admin)
        if not (st == 200 and js.get('ok') and js['order']['status'] == stt and js['order']['statusReason'] == reason and js['order']['statusUpdatedAt'] > 0):
            ok_seq = False
            print('    seq fail', stt, st, js)
    check('A — 확인→입금대기→입금확인→발주→배송 중→완료 순서대로 200 · 사유·시각 기록', ok_seq)
    st, js = req('PATCH', f'/api/admin/shop-orders/{A}', {'status': 'cancelled'}, token=admin)
    check('완료된 주문은 더 못 바꿈 (취소 포함) → 409', st == 409 and js.get('code') == 'invalid_transition', (st, js))
    st, js = req('GET', f'/api/admin/shop-orders/{A}', token=admin)
    ev = js.get('events', []) if isinstance(js, dict) else []
    check('상세 — 이벤트 6건 (최신순 · 완료가 맨 위 · 그 아래 배송 중)', len(ev) == 6 and ev[0]['toStatus'] == 'completed' and ev[1]['toStatus'] == 'shipping' and ev[-1]['toStatus'] == 'confirmed', [e['toStatus'] for e in ev])
    check('이벤트 — 사유 · 관리자 이름 · 시각', ev[3]['toStatus'] == 'paid' and ev[3]['reason'] == '계좌 입금 확인 (입금자 김고객)' and ev[3]['adminName'] == '테스트관리자' and ev[3]['createdAt'] > 0, ev[3])
    dba = q('SELECT status, status_reason, status_updated_at FROM shop_orders WHERE order_no = ?', (A,))[0]
    check('D1 shop_orders 상태 반영', dba['status'] == 'completed' and dba['status_reason'] == '현장 인수 완료' and dba['status_updated_at'] > 0, dba)
    check('D1 shop_order_events 6행', q('SELECT COUNT(*) AS n FROM shop_order_events WHERE order_no = ?', (A,))[0]['n'] == 6)
    logs = q("SELECT action, target_id, detail FROM admin_logs WHERE action = 'shop_order.status' AND target_id = ?", (A,))
    check('admin_logs — shop_order.status 기록', len(logs) >= 6, len(logs))

    # B: 취소
    st, js = req('PATCH', f'/api/admin/shop-orders/{B}', {'status': 'cancelled', 'reason': '고객 요청 취소'}, token=admin)
    check('B — 접수 → 취소 200', st == 200 and js['order']['status'] == 'cancelled' and js['order']['isRevenue'] is False, (st, js.get('order', {}).get('status') if isinstance(js, dict) else js))

    print('\n[4] 목록 필터 · 검색 · 페이지네이션')
    st, js = req('GET', '/api/admin/shop-orders?status=completed', token=admin)
    check('status=completed → A 1건', st == 200 and js['total'] == 1 and js['orders'][0]['orderNo'] == A, (st, js.get('total')))
    st, js = req('GET', '/api/admin/shop-orders?status=cancelled', token=admin)
    check('status=cancelled → B 1건', js['total'] == 1 and js['orders'][0]['orderNo'] == B, js.get('total'))
    st, js = req('GET', '/api/admin/shop-orders?status=requested', token=admin)
    check('status=requested → C · D 2건 (최신순 D, C)', js['total'] == 2 and [o['orderNo'] for o in js['orders']] == [D, C], [o['orderNo'] for o in js.get('orders', [])])
    check('상태 필터와 무관하게 counts 는 전체 기준', js['counts']['all'] == 4 and js['counts']['completed'] == 1 and js['counts']['cancelled'] == 1 and js['counts']['requested'] == 2, js.get('counts'))
    st, js = req('GET', '/api/admin/shop-orders?status=bogus', token=admin)
    check('모르는 status 필터 → 400', st == 400, st)
    st, js = req('GET', f'/api/admin/shop-orders?q={A}', token=admin)
    check('검색 — 주문번호', js['total'] == 1 and js['orders'][0]['orderNo'] == A, js.get('total'))
    st, js = req('GET', '/api/admin/shop-orders?q=010-3333', token=admin)
    check('검색 — 연락처(하이픈 있어도)', js['total'] == 1 and js['orders'][0]['orderNo'] == B, js.get('total'))
    st, js = req('GET', '/api/admin/shop-orders?q=' + urllib.parse.quote('최고'), token=admin)
    check('검색 — 이름', js['total'] == 1 and js['orders'][0]['orderNo'] == D, js.get('total'))
    st, js = req('GET', '/api/admin/shop-orders?q=nothingmatch', token=admin)
    check('검색 결과 없음 → 0건 · counts 도 0', js['total'] == 0 and js['counts']['all'] == 0, (js.get('total'), js.get('counts')))

    # 대량 행 직접 삽입 (시간당 20건 접수 제한을 피하려고 D1 에 바로 넣는다) — 페이지네이션·기간 경계
    now = int(time.time() * 1000)
    kst_now = datetime.now(KST)
    day_start = int(kst_now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)
    for i in range(21):
        no = f'LM-20270102-B{i:03d}'
        created = day_start - (i + 1) * 3600_000  # 오늘 00:00 이전 → 어제 쪽
        q(
            "INSERT INTO shop_orders (order_no, created_at, status, customer_name, phone, items_json, item_count, line_count, subtotal_krw, is_sample_price) VALUES (?,?,?,?,?,?,?,?,?,1)",
            (no, created, 'requested', f'대량{i}', '01000009999', json.dumps([{'sku': 'LM-TL-01', 'qty': 1, 'brand': 'Atlas Concorde', 'name': '포세린 타일', 'unit': '장', 'qty_': 1, 'unitRefPriceKrw': 34000, 'lineRefPriceKrw': 34000}], ensure_ascii=False), 1, 1, 34000),
        )
    # 위 items_json 의 qty 를 표준 모양으로 고친다
    q("UPDATE shop_orders SET items_json = ? WHERE order_no LIKE 'LM-20270102-B%'", (json.dumps([{'sku': 'LM-TL-01', 'brand': 'Atlas Concorde', 'name': '포세린 타일', 'unit': '장', 'qty': 1, 'unitRefPriceKrw': 34000, 'lineRefPriceKrw': 34000}], ensure_ascii=False),))
    st, js = req('GET', '/api/admin/shop-orders?limit=10&offset=0', token=admin)
    check('페이지 1 — limit 10 · total 25 · hasMore', st == 200 and len(js['orders']) == 10 and js['total'] == 25 and js['hasMore'] is True, (len(js.get('orders', [])), js.get('total'), js.get('hasMore')))
    check('페이지 1 — 최신순 정렬', all(js['orders'][i]['createdAt'] >= js['orders'][i + 1]['createdAt'] for i in range(9)))
    st, js_last = req('GET', '/api/admin/shop-orders?limit=10&offset=20', token=admin)
    check('마지막 페이지 — 5건 · hasMore false', len(js_last['orders']) == 5 and js_last['hasMore'] is False, (len(js_last.get('orders', [])), js_last.get('hasMore')))
    st, js = req('GET', '/api/admin/shop-orders?limit=999', token=admin)
    check('limit 상한 100', isinstance(js, dict) and js.get('limit') == 100, js.get('limit') if isinstance(js, dict) else st)

    print('\n[5] 매출 요약 — 입금 확인 이상만 · 오늘/이번 주/이번 달')
    st, js = req('GET', '/api/admin/shop-orders?limit=1', token=admin)
    sales = js.get('sales') if isinstance(js, dict) else None
    check('목록 응답에 sales 있음', isinstance(sales, dict) and len(sales.get('byStatus', [])) == 8, type(sales).__name__)
    rule = (sales or {}).get('rule', '')
    check('매출 규칙 문구 — 입금 확인 이상 · PG/정산 없음', '입금 확인' in rule and '완료' in rule and '수수료' in rule and '정산' in rule, rule)

    def bounds_kst(dt):
        k = dt.astimezone(KST)
        d0 = k.replace(hour=0, minute=0, second=0, microsecond=0)
        w0 = d0 - timedelta(days=k.weekday())
        m0 = d0.replace(day=1)
        return int(d0.timestamp() * 1000), int(w0.timestamp() * 1000), int(m0.timestamp() * 1000)

    day_b, week_b, month_b = bounds_kst(kst_now)
    rows = q('SELECT created_at, status, subtotal_krw FROM shop_orders')
    rev = {'paid', 'ordered', 'shipping', 'completed'}
    exp = {}
    for key, b in [('today', day_b), ('week', week_b), ('month', month_b)]:
        inb = [r for r in rows if r['created_at'] >= b]
        exp[key] = (
            len(inb),
            sum(r['subtotal_krw'] for r in inb),
            sum(1 for r in inb if r['status'] in rev),
            sum(r['subtotal_krw'] for r in inb if r['status'] in rev),
        )
    for key in ['today', 'week', 'month']:
        p = sales[key]
        got = (p['orderCount'], p['orderAmountKrw'], p['revenueCount'], p['revenueKrw'])
        check(f'{key} — 건수·금액·매출(입금확인 이상) DB 집계와 일치 {exp[key]}', got == exp[key], got)
    # 오늘: A(완료 60,000) · B(취소 690,000) · C(접수 102,000) · D(접수 153,000) — 대량 21건은 어제 이전
    check('오늘 매출 = A 60,000 만 (취소·접수 제외)', sales['today']['revenueKrw'] == 60000 and sales['today']['revenueCount'] == 1, sales['today'])
    check('오늘 접수 합계 = 60,000+690,000+102,000+153,000', sales['today']['orderCount'] == 4 and sales['today']['orderAmountKrw'] == 1005000, sales['today'])
    by = {x['status']: x for x in sales['byStatus']}
    check('상태별 — 완료 60,000(매출) · 취소 690,000(매출 아님) · 접수 23건(매출 아님)', by['completed']['count'] == 1 and by['completed']['amountKrw'] == 60000 and by['completed']['isRevenue'] is True and by['cancelled']['count'] == 1 and by['cancelled']['amountKrw'] == 690000 and by['cancelled']['isRevenue'] is False and by['requested']['count'] == 23 and by['requested']['isRevenue'] is False, {k: (v['count'], v['amountKrw'], v['isRevenue']) for k, v in by.items()})
    check('전체 매출 = 60,000 (completed 만)', sales['totalRevenueKrw'] == 60000 and sales['totalOrders'] == 25, (sales['totalRevenueKrw'], sales['totalOrders']))
    check('매출 상태 목록 paid·ordered·shipping·completed', sales['revenueStatuses'] == ['paid', 'ordered', 'shipping', 'completed'], sales.get('revenueStatuses'))

    print('\n[6] 현황판 stats · 관리자 콘솔 HTML')
    st, js = req('GET', '/api/admin/stats', token=admin)
    s = js.get('stats', {}) if isinstance(js, dict) else {}
    check('stats — shopOrdersPending 23 · shopOrdersTotal 25', s.get('shopOrdersPending') == 23 and s.get('shopOrdersTotal') == 25, (s.get('shopOrdersPending'), s.get('shopOrdersTotal')))
    st, html, = req('GET', '/ops-k9m2/')
    html = html if isinstance(html, str) else ''
    check('관리자 콘솔 /ops-k9m2/ — 자재 주문 탭 · 패널 · 상세 모달 · 매출 요약', st == 200 and 'data-panel="shop"' in html and 'id="panel-shop"' in html and 'id="shopOrderModal"' in html and 'id="shopSales"' in html and '자재 주문' in html, st)
    check('관리자 콘솔 — shop-orders API 호출 코드', '/admin/shop-orders' in html and 'data-shopstatus' in html)
    check('관리자 콘솔 — 참고가(예시) 단서 문구 없음 (자재 주문 화면)', '참고가(예시)' not in html)

    print(f'\n=== {PASS + FAIL} checks · {PASS} pass · {FAIL} fail ===')
    if FAILS:
        for f in FAILS:
            print('  FAIL:', f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == '__main__':
    import urllib.parse  # noqa: E402  (quote 검색에 사용)
    main()
