#!/usr/bin/env python3
"""자재 편집샵 상품 Q&A(5차) · 시공 사진 리뷰(6차) 통합 검증 — 2027-01-02

실행: bash tests/shop-qna-reviews-runlocal.sh  (로컬 wrangler pages dev + 임시 D1)

  Q&A  : 공개 목록(비밀글 제외) · 로그인 필수 질문(검증·레이트 리밋 429) · 관리자 답변/숨김/복원(미로그인 401 · 일반 403)
  리뷰 : 작성 자격(배송 완료 주문의 주문자만 · 비구매 403 · 미완료 403 · 남의 주문 403 · 그 주문에 없는 상품 400)
         · 중복 409 · 승인 전 비공개 · 관리자 승인/숨김/복원/지우기 · 평균 별점
"""
import glob
import json
import os
import sqlite3
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get('QR_BASE', 'http://127.0.0.1:8792')
PERSIST = os.environ.get('QR_PERSIST', '/workspace/tmp/shop-qna-persist')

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


def place(phone, name, sku='LM-HW-01', qty=1):
    st, js = req('POST', '/api/shop/orders', {'items': [{'sku': sku, 'qty': qty}], 'customerName': name, 'phone': phone})
    assert st == 201, (st, js)
    return js['orderNo']


def advance(admin, order_no, to_status):
    for s in ['confirmed', 'awaiting_payment', 'paid', 'ordered', 'shipping', 'completed']:
        st, js = req('PATCH', f'/api/admin/shop-orders/{order_no}', {'status': s, 'reason': '검증'}, token=admin)
        assert st == 200, (s, st, js)
        if s == to_status:
            return


def main():
    admin = register('01094978540', '테스트관리자')
    buyer = register('010-6666-0001', '김구매')
    other = register('010-6666-0002', '박다른')

    A1 = place('010-6666-0001', '김구매')         # 완료 → 리뷰 가능
    A2 = place('010-6666-0001', '김구매', 'LM-TL-01')  # paid → 아직 리뷰 불가
    B1 = place('010-6666-0002', '박다른')          # 다른 사람의 완료 주문
    advance(admin, A1, 'completed')
    advance(admin, A2, 'paid')
    advance(admin, B1, 'completed')

    print('\n[1] 상품 Q&A — 공개 목록 · 질문 등록 (로그인 · 검증 · 레이트 리밋)')
    st, empty = req('GET', '/api/shop/products/LM-HW-01/qna')
    check('공개 목록 — 질문 없음 → 200 · total 0 · 빈 배열', st == 200 and empty['total'] == 0 and empty['questions'] == [] and empty['answeredCount'] == 0, (st, empty))
    st, nf = req('GET', '/api/shop/products/LM-NOPE/qna')
    check('없는 상품 → 404', st == 404, st)
    st, un = req('POST', '/api/shop/products/LM-HW-01/qna', {'body': '로그인 없이 질문'})
    check('질문 등록 — 미로그인 → 401', st == 401, st)
    st, short = req('POST', '/api/shop/products/LM-HW-01/qna', {'body': 'x'}, token=buyer)
    check('질문 1자 → 400 fields.body', st == 400 and 'body' in (short.get('fields') or {}), (st, short))
    st, qa = req('POST', '/api/shop/products/LM-HW-01/qna', {'body': '무광 블랙 재고 있나요? 손잡이 4개 필요해요.'}, token=buyer)
    QA = (qa or {}).get('question', {}).get('id') if isinstance(qa, dict) else None
    check('질문 등록 → 201 · authorName 가림(김○○) · status open', st == 201 and qa['question']['body'].startswith('무광 블랙') and qa['question']['authorName'].startswith('김') and '○' in qa['question']['authorName'] and qa['question']['status'] == 'open', (st, qa))
    row = q('SELECT product_id, user_id, author_name, body, is_secret, status FROM shop_qna_questions WHERE id = ?', (QA,))[0]
    check('D1 shop_qna_questions — product_id · 원래 이름 · open', row['product_id'] == 'LM-HW-01' and row['author_name'] == '김구매' and row['status'] == 'open' and row['is_secret'] == 0, row)

    st, qs = req('POST', '/api/shop/products/LM-HW-01/qna', {'body': '비밀 질문입니다 — 현장 주소를 물어봐요', 'isSecret': True}, token=other)
    QB_SECRET = (qs or {}).get('question', {}).get('id') if isinstance(qs, dict) else None
    check('비밀 질문 등록 → 201 · isSecret true', st == 201 and qs['question']['isSecret'] is True, (st, qs))
    st, pub = req('GET', '/api/shop/products/LM-HW-01/qna')
    check('공개 목록 — 비밀글은 빠진다 (총 1건 · 김구매 질문만)', st == 200 and pub['total'] == 1 and len(pub['questions']) == 1 and pub['questions'][0]['id'] == QA and all(qq['id'] != QB_SECRET for qq in pub['questions']), pub)

    # 레이트 리밋 — other 는 이미 1건(비밀글) → 9건 더 넣으면 10건, 다음은 429
    codes = []
    for i in range(9):
        st_i, _ = req('POST', '/api/shop/products/LM-HW-01/qna', {'body': f'레이트 리밋 확인 질문 {i}'}, token=other)
        codes.append(st_i)
    st, lim = req('POST', '/api/shop/products/LM-HW-01/qna', {'body': '열한 번째 질문은 막혀야 해요'}, token=other)
    check('한 시간 10건 넘으면 429 qna_rate_limited', all(c == 201 for c in codes) and st == 429 and lim.get('code') == 'qna_rate_limited', (codes, st, lim))
    QB1 = q("SELECT id FROM shop_qna_questions WHERE user_id = (SELECT id FROM users WHERE name = '박다른') AND is_secret = 0 ORDER BY id DESC LIMIT 1")[0]['id']
    st, pub2 = req('GET', '/api/shop/products/LM-HW-01/qna?limit=30')
    check('공개 목록 — 최신순 · 페이지 정보 (total 10 · 비밀글 제외)', st == 200 and pub2['total'] == 10 and pub2['questions'][0]['id'] == QB1 and pub2['hasMore'] is False, (pub2.get('total'), pub2['questions'][0]['id'] if pub2.get('questions') else None))

    print('\n[2] 상품 Q&A — 관리자 답변 · 숨김 · 복원')
    st, _ = req('GET', '/api/ops/shop/qna')
    check('관리자 Q&A 목록 — 미로그인 401', st == 401, st)
    st, _ = req('GET', '/api/ops/shop/qna', token=buyer)
    check('관리자 Q&A 목록 — 일반 회원 403', st == 403, st)
    st, aq = req('GET', '/api/ops/shop/qna?status=open&limit=30', token=admin)
    check('관리자 미답변 목록 — 비밀글 본문 포함 11건 · counts.open 11', st == 200 and aq['counts']['open'] == 11 and any(x['id'] == QB_SECRET and x['body'].startswith('비밀 질문') and x['isSecret'] is True for x in aq['questions']), aq.get('counts'))
    st, _ = req('POST', '/api/ops/shop/qna', {'action': 'answer', 'questionId': QA, 'body': '답변'})
    check('관리자 답변 — 미로그인 401', st == 401, st)
    st, _ = req('POST', '/api/ops/shop/qna', {'action': 'answer', 'questionId': QA, 'body': '답변'}, token=buyer)
    check('관리자 답변 — 일반 회원 403', st == 403, st)
    st, e = req('POST', '/api/ops/shop/qna', {'action': 'answer', 'questionId': QA, 'body': '  '}, token=admin)
    check('답변 빈 내용 → 400 fields.body', st == 400 and 'body' in (e.get('fields') or {}), (st, e))
    st, ans = req('POST', '/api/ops/shop/qna', {'action': 'answer', 'questionId': QA, 'body': '네, 무광 블랙 재고 있어요. 입고 2~3일 · 4개 배송비는 100,000원 미만이라 3,000원이에요.'}, token=admin)
    check('답변 등록 → 201 · author admin · authorName 테스트관리자 · 질문 answered', st == 201 and ans['answer']['author'] == 'admin' and ans['answer']['authorName'] == '테스트관리자' and ans['question']['status'] == 'answered', (st, ans))
    arow = q('SELECT author, author_name, body FROM shop_qna_answers WHERE question_id = ?', (QA,))
    qrow = q('SELECT status FROM shop_qna_questions WHERE id = ?', (QA,))[0]
    check('D1 — 답변 행(admin) · 질문 status answered', len(arow) == 1 and arow[0]['author'] == 'admin' and arow[0]['author_name'] == '테스트관리자' and qrow['status'] == 'answered', (arow, qrow))
    logs = q("SELECT action FROM admin_logs WHERE action = 'shop_qna.answer'")
    check('admin_logs — shop_qna.answer 기록', len(logs) >= 1, logs)
    st, pub3 = req('GET', '/api/shop/products/LM-HW-01/qna?limit=30')
    mine = next((x for x in pub3['questions'] if x['id'] == QA), None)
    check('공개 목록 — 질문에 답변 완료 상태 · 답변 글 · 답변자(라임/관리자) · answeredCount 1',
          mine and mine['status'] == 'answered' and mine['answerCount'] == 1 and mine['answers'][0]['body'].startswith('네, 무광 블랙') and mine['answers'][0]['author'] == 'admin' and pub3['answeredCount'] == 1, mine)

    st, hd = req('POST', '/api/ops/shop/qna', {'action': 'hide', 'questionId': QB1}, token=admin)
    st2, pub4 = req('GET', '/api/shop/products/LM-HW-01/qna?limit=30')
    check('숨김 → 200 · 공개 목록에서 빠진다 (total 9)', st == 200 and hd['question']['deletedAt'] > 0 and pub4['total'] == 9 and all(x['id'] != QB1 for x in pub4['questions']), (st, pub4.get('total')))
    st, ahid = req('GET', '/api/ops/shop/qna?status=hidden', token=admin)
    check('관리자 숨김 목록 — 1건 · counts.hidden 1', st == 200 and ahid['counts']['hidden'] == 1 and ahid['questions'][0]['id'] == QB1, ahid.get('counts'))
    st, rs = req('POST', '/api/ops/shop/qna', {'action': 'restore', 'questionId': QB1}, token=admin)
    st2, pub5 = req('GET', '/api/shop/products/LM-HW-01/qna?limit=30')
    check('숨김 풀기 → 공개 목록에 다시 (total 10)', st == 200 and pub5['total'] == 10, (st, pub5.get('total')))
    st, bad = req('POST', '/api/ops/shop/qna', {'action': 'oops', 'questionId': QA}, token=admin)
    check('모르는 action → 400', st == 400, (st, bad))
    st, nf2 = req('POST', '/api/ops/shop/qna', {'action': 'hide', 'questionId': 999999}, token=admin)
    check('없는 질문 → 404', st == 404, st)
    st, alias = req('GET', '/api/admin/shop-qna?status=open', token=admin)
    check('별칭 /api/admin/shop-qna 도 같은 처리 (200)', st == 200 and alias['counts']['open'] == 10, alias.get('counts') if isinstance(alias, dict) else alias)

    print('\n[3] 시공 사진 리뷰 — 작성 자격 · 중복 · 검증')
    photo = 'data:image/jpeg;base64,' + ('A' * 120)
    st, _ = req('POST', '/api/shop/reviews', {'orderNo': A1, 'sku': 'LM-HW-01', 'rating': 5, 'body': '로그인 없이'})
    check('리뷰 — 미로그인 401', st == 401, st)
    st, e = req('POST', '/api/shop/reviews', {'orderNo': A1, 'sku': 'LM-HW-01', 'rating': 6, 'body': '별점 범위 밖'}, token=buyer)
    check('별점 6 → 400 fields.rating', st == 400 and 'rating' in (e.get('fields') or {}), (st, e))
    st, e = req('POST', '/api/shop/reviews', {'orderNo': A1, 'sku': 'LM-HW-01', 'rating': 5, 'body': 'x'}, token=buyer)
    check('후기 1자 → 400 fields.body', st == 400 and 'body' in (e.get('fields') or {}), (st, e))
    st, e = req('POST', '/api/shop/reviews', {'orderNo': A1, 'sku': 'LM-HW-01', 'rating': 5, 'body': '사진 주소 이상', 'photoUrl': 'ftp://x/y.jpg'}, token=buyer)
    check('사진 주소 형식 아님 → 400 fields.photoUrl', st == 400 and 'photoUrl' in (e.get('fields') or {}), (st, e))
    st, ne = req('POST', '/api/shop/reviews', {'orderNo': A2, 'sku': 'LM-TL-01', 'rating': 5, 'body': '아직 배송 전 주문이에요'}, token=buyer)
    check('배송 완료 전(paid) 주문 → 403 not_eligible', st == 403 and ne.get('code') == 'not_eligible', (st, ne))
    st, no = req('POST', '/api/shop/reviews', {'orderNo': B1, 'sku': 'LM-HW-01', 'rating': 5, 'body': '남의 주문에 리뷰'}, token=buyer)
    check('다른 사람 주문 → 403 not_owner', st == 403 and no.get('code') == 'not_owner', (st, no))
    st, ni = req('POST', '/api/shop/reviews', {'orderNo': A1, 'sku': 'LM-TL-01', 'rating': 5, 'body': '주문에 없는 상품'}, token=buyer)
    check('그 주문에 없는 상품 → 400 item_not_in_order', st == 400 and 'sku' in (ni.get('fields') or {}), (st, ni))
    st, rv = req('POST', '/api/shop/reviews', {'orderNo': A1, 'sku': 'LM-HW-01', 'rating': 5, 'body': '시공하고 나니 질감이 아주 좋아요.', 'photoUrl': photo}, token=buyer)
    RV1 = (rv or {}).get('review', {}).get('id') if isinstance(rv, dict) else None
    check('구매자 리뷰 작성 → 201 · status pending · 안내문', st == 201 and rv['review']['status'] == 'pending' and rv['review']['rating'] == 5 and ('운영진 확인' in rv['message'] or '승인' in rv['message']), (st, rv))
    rrow = q('SELECT product_id, order_id, rating, status, photo_url FROM shop_reviews WHERE id = ?', (RV1,))[0]
    check('D1 shop_reviews — product · order · rating 5 · pending · 사진 저장', rrow['product_id'] == 'LM-HW-01' and rrow['order_id'] == A1 and rrow['rating'] == 5 and rrow['status'] == 'pending' and rrow['photo_url'] == photo, {k: (v if k != 'photo_url' else v[:30]) for k, v in rrow.items()})
    st, dup = req('POST', '/api/shop/reviews', {'orderNo': A1, 'sku': 'LM-HW-01', 'rating': 4, 'body': '두 번째 리뷰는 안 돼요'}, token=buyer)
    check('같은 주문·상품 두 번째 리뷰 → 409 review_exists', st == 409 and dup.get('code') == 'review_exists', (st, dup))

    print('\n[4] 시공 사진 리뷰 — 승인 전 비공개 · 관리자 승인/숨김 · 평균 별점')
    st, pr = req('GET', '/api/shop/products/LM-HW-01/reviews')
    check('공개 리뷰 목록 — 승인 전에는 0건 · 평균 0', st == 200 and pr['summary']['count'] == 0 and pr['reviews'] == [] and pr['total'] == 0, (st, pr))
    st, _ = req('GET', '/api/ops/shop/reviews')
    check('관리자 리뷰 목록 — 미로그인 401', st == 401, st)
    st, _ = req('GET', '/api/ops/shop/reviews', token=buyer)
    check('관리자 리뷰 목록 — 일반 회원 403', st == 403, st)
    st, ar = req('GET', '/api/ops/shop/reviews?status=pending', token=admin)
    check('관리자 승인 대기 — 1건 · 사진 · 주문번호 · counts.pending 1', st == 200 and ar['counts']['pending'] == 1 and ar['reviews'][0]['id'] == RV1 and ar['reviews'][0]['photoUrl'] == photo and ar['reviews'][0]['orderId'] == A1, ar.get('counts'))
    st, ap = req('POST', '/api/ops/shop/reviews', {'action': 'approve', 'reviewId': RV1}, token=admin)
    check('승인 → 200 · status published', st == 200 and ap['review']['status'] == 'published', (st, ap))
    st, pr2 = req('GET', '/api/shop/products/LM-HW-01/reviews')
    r1 = pr2['reviews'][0] if pr2.get('reviews') else {}
    check('공개 목록 — 1건 · 평균 5.0 · 사진 · 별점 · 글 · 이름 가림', st == 200 and pr2['summary']['count'] == 1 and pr2['summary']['average'] == 5 and r1.get('rating') == 5 and r1.get('photoUrl') == photo and r1.get('body') == '시공하고 나니 질감이 아주 좋아요.' and r1.get('authorName') == '김○○' and r1.get('verifiedPurchase') is True, (pr2.get('summary'), r1))
    check('공개 목록에 주문번호·연락처 없음', A1 not in json.dumps(pr2) and '01066660001' not in json.dumps(pr2), '')

    # 다른 구매자(userB)가 자기 완료 주문(B1)에 별점 3 리뷰 → 승인 → 평균 4.0
    st, rv2 = req('POST', '/api/shop/reviews', {'orderNo': B1, 'sku': 'LM-HW-01', 'rating': 3, 'body': '무난해요. 마감은 깔끔합니다.'}, token=other)
    RV2 = (rv2 or {}).get('review', {}).get('id') if isinstance(rv2, dict) else None
    check('두 번째 구매자 리뷰(사진 없이·별점 3) → 201 pending', st == 201 and rv2['review']['photoUrl'] == '' and rv2['review']['rating'] == 3, (st, rv2))
    st, _ = req('POST', '/api/ops/shop/reviews', {'action': 'approve', 'reviewId': RV2}, token=admin)
    st, pr3 = req('GET', '/api/shop/products/LM-HW-01/reviews')
    check('승인 후 평균 별점 (5+3)/2 = 4.0 · 2건 · 최신순(박다른 리뷰가 맨 위)', pr3['summary']['count'] == 2 and pr3['summary']['average'] == 4.0 and pr3['reviews'][0]['id'] == RV2 and pr3['reviews'][0]['authorName'] == '박○○', pr3.get('summary'))
    st, hd2 = req('POST', '/api/ops/shop/reviews', {'action': 'hide', 'reviewId': RV1}, token=admin)
    st, pr4 = req('GET', '/api/shop/products/LM-HW-01/reviews')
    check('숨김 → 공개 목록 1건 · 평균 3.0', hd2['review']['status'] == 'hidden' and pr4['summary']['count'] == 1 and pr4['summary']['average'] == 3.0, pr4.get('summary'))
    st, ahr = req('GET', '/api/ops/shop/reviews?status=hidden', token=admin)
    check('관리자 숨김 목록 — 1건 · counts.hidden 1 · counts.published 1', st == 200 and ahr['counts']['hidden'] == 1 and ahr['counts']['published'] == 1 and ahr['reviews'][0]['id'] == RV1, ahr.get('counts'))
    st, rs2 = req('POST', '/api/ops/shop/reviews', {'action': 'restore', 'reviewId': RV1}, token=admin)
    st, pr5 = req('GET', '/api/shop/products/LM-HW-01/reviews')
    check('숨김 풀기 → 승인 대기로 (공개는 여전히 1건)', st == 200 and rs2['review']['status'] == 'pending' and pr5['summary']['count'] == 1, (st, pr5.get('summary')))
    st, _ = req('POST', '/api/ops/shop/reviews', {'action': 'delete', 'reviewId': RV2}, token=admin)
    st, pr6 = req('GET', '/api/shop/products/LM-HW-01/reviews')
    check('지우기 → 공개 0건 · 평균 0', pr6['summary']['count'] == 0 and pr6['summary']['average'] == 0, pr6.get('summary'))
    dst = q('SELECT deleted_at, status FROM shop_reviews WHERE id = ?', (RV2,))[0]
    check('지운 리뷰 — deleted_at 기록 · status hidden', dst['deleted_at'] and dst['status'] == 'hidden', dst)
    st, bad2 = req('POST', '/api/ops/shop/reviews', {'action': 'oops', 'reviewId': RV1}, token=admin)
    check('모르는 action → 400', st == 400, st)
    st, nf3 = req('POST', '/api/ops/shop/reviews', {'action': 'approve', 'reviewId': 999999}, token=admin)
    check('없는 리뷰 → 404', st == 404, st)
    st, al2 = req('GET', '/api/admin/shop-reviews?status=pending', token=admin)
    check('별칭 /api/admin/shop-reviews 도 같은 처리 (200)', st == 200 and al2['counts']['pending'] == 1, al2.get('counts') if isinstance(al2, dict) else al2)
    logs2 = q("SELECT action FROM admin_logs WHERE action LIKE 'shop_review.%'")
    check('admin_logs — shop_review.* 기록', len(logs2) >= 5, len(logs2))

    print('\n[5] 관리자 콘솔 — Q&A 탭 · 리뷰 탭')
    st, html = req('GET', '/ops-k9m2/')
    html = html if isinstance(html, str) else ''
    check('콘솔 — Q&A 탭 · 리뷰 탭 · 패널 · 배지',
          'data-panel="shopqna"' in html and 'data-panel="shopreviews"' in html and 'id="shopQnaTabBadge"' in html and 'id="shopReviewTabBadge"' in html
          and 'id="panel-shopqna"' in html and 'id="panel-shopreviews"' in html, st)
    check('콘솔 — Q&A 답변·숨김·복원 · 리뷰 승인·숨김·지우기 코드',
          all(k in html for k in ['data-qnaanswer', 'data-qnahide', 'data-qnarestore', 'data-qnafilter', 'data-revact', 'data-revfilter', "api('/ops/shop/qna", "api('/ops/shop/reviews"]), '')
    check('콘솔 — 답변 근거 안내 문구 (상품 정보에서 확인되는 내용만)', '답변은 상품 정보(옵션 · 가격 · 배송비 · 반품 규정)에서 확인되는 내용만 적어 주세요' in html, '')

    print(f'\n=== {PASS + FAIL} checks · {PASS} pass · {FAIL} fail ===')
    if FAILS:
        for f in FAILS:
            print('  FAIL:', f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
