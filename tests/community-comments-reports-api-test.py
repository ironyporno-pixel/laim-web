#!/usr/bin/env python3
"""커뮤니티 댓글 + 구직 상세 + 신고 정책 통합 검증 (로컬 wrangler pages dev + D1)

확인 항목
  1) 커뮤니티 글 작성(공정·중고장터 분류·가격) · 목록/상세/댓글 수 실제 일치
  2) 댓글 작성 · 목록 · 삭제 · 댓글 수 반영
  3) 구직글 상세 GET /api/seekers/:id
  4) 신고 정책
     · 신고 접수(접수 상태) → 신고자 화면에서만 즉시 숨김 (다른 사람은 그대로 보임)
     · 같은 대상 중복 신고 → 409 '이미 신고한 글이에요.'
     · 하루(KST) 5건 초과 → 429 '오늘은 신고를 5번까지 할 수 있어요.'
     · 관리자 상세 — seeker · comment · community 대상 정보(제목·작성자·본문/댓글 내용·원글)
     · 관리자 처리완료 → 전체 숨김 · 기각 → 원상복구 (글 · 댓글 · 구직글)
     · 목록(관리자 신고/분쟁함 GET /api/admin/reports)에 '접수' 로 뜬다

실행: bash tests/community-comments-reports-runlocal.sh
"""
import glob
import json
import os
import sqlite3
import urllib.error
import urllib.request

BASE = os.environ.get('CR_TEST_BASE', 'http://127.0.0.1:8793')
PERSIST = os.environ.get('CR_TEST_PERSIST', '/workspace/tmp/community-reports-persist')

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
        print(f'  FAIL  {name}  {detail}')


def req(method, path, body=None, token=None, timeout=30):
    url = BASE + path
    data = None
    headers = {'Accept': 'application/json'}
    if body is not None:
        data = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    if token:
        headers['Authorization'] = 'Bearer ' + token
    r = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as res:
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
    paths = [
        p for p in glob.glob(os.path.join(PERSIST, 'v3', 'd1', 'miniflare-D1DatabaseObject', '*.sqlite'))
        if not p.endswith('metadata.sqlite')
    ]
    if not paths:
        raise SystemExit('D1 sqlite 파일을 찾지 못했어요: ' + PERSIST)
    return paths[0]


def q(sql, args=()):
    con = sqlite3.connect(db_file(), timeout=15)
    con.row_factory = sqlite3.Row
    rows = con.execute(sql, args).fetchall()
    con.close()
    return [dict(r) for r in rows]


def q1(sql, args=()):
    rows = q(sql, args)
    return rows[0] if rows else None


def register(phone, name):
    st, js = req('POST', '/api/auth/register', {'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js.get('ok'), f'register {name}: {st} {js}'
    row = q1('SELECT id FROM users WHERE phone = ?', (phone,))
    return {'token': js['token'], 'id': row['id'], 'name': name}


def create_community(user, cat, title, body, **extra):
    payload = {'cat': cat, 'title': title, 'body': body}
    payload.update(extra)
    st, js = req('POST', '/api/community', payload, token=user['token'])
    assert st == 201 and js.get('ok'), f'create_community: {st} {js}'
    return js['post']


def create_seeker(user, title='구직 테스트 글', body='성실한 기공입니다'):
    st, js = req('POST', '/api/seekers', {
        'process': '목공', 'role': '기공', 'title': title, 'body': body,
        'payType': '일당', 'payAmount': 250000, 'available': '내일부터 가능',
    }, token=user['token'])
    assert st == 201 and js.get('ok'), f'create_seeker: {st} {js}'
    return js['post']


def main():
    admin = register('01094978540', '테스트관리자')
    author = register('01090000001', '작성자B')
    reporter = register('01090000002', '신고자A')

    # ── 1. 커뮤니티 글 + 상세 + 댓글 ─────────────────────────────
    print('\n[1] 커뮤니티 글 · 댓글')
    market = create_community(author, 'market', '레이저 레벨기 팝니다', '상태 좋아요', marketCategory='중고 공구', price=85000)
    check('중고장터 글 — 분류·가격 저장', market.get('marketCategory') == '중고 공구' and market.get('price') == 85000, str(market))
    review = create_community(author, 'review', '목공 마감 후기', '깔끔하게 끝냈습니다', process='목공')
    check('작업후기 글 — 공정 저장', review.get('process') == '목공', str(review))

    st, js = req('GET', f'/api/community/{market["id"]}', token=reporter['token'])
    check('커뮤니티 상세 GET 200', st == 200 and js.get('post', {}).get('id') == market['id'], f'{st} {js}')
    check('상세 DTO — 사진·분류·가격·댓글 수', js['post'].get('images') == [] and js['post'].get('comments') == 0, str(js))

    st, js = req('POST', f'/api/community/{market["id"]}/comments', {'body': '가격 협의 가능할까요?'}, token=reporter['token'])
    check('댓글 작성 201 + count 1', st == 201 and js.get('count') == 1 and js.get('comment', {}).get('mine') is True, f'{st} {js}')
    c1 = js['comment']
    st, js = req('POST', f'/api/community/{market["id"]}/comments', {'body': '네, 조금 가능해요'}, token=author['token'])
    c2 = js['comment']
    check('두 번째 댓글 count 2', js.get('count') == 2, str(js))

    st, js = req('GET', f'/api/community/{market["id"]}/comments', token=author['token'])
    check('댓글 목록 2건 (작성 순)', st == 200 and js.get('count') == 2 and [c['id'] for c in js['comments']] == [c1['id'], c2['id']], f'{st} {js}')

    st, js = req('GET', '/api/community', token=reporter['token'])
    row = next((p for p in js['posts'] if p['id'] == market['id']), None)
    check('커뮤니티 목록 — comments 실제 개수 2', row is not None and row.get('comments') == 2, str(row))

    st, js = req('POST', f'/api/community/{market["id"]}/comments', {'body': '지울 댓글'}, token=reporter['token'])
    c3 = js['comment']
    st, js = req('DELETE', f'/api/community/{market["id"]}/comments/{c3["id"]}', token=author['token'])
    check('남의 댓글 삭제 403', st == 403, f'{st} {js}')
    st, js = req('DELETE', f'/api/community/{market["id"]}/comments/{c3["id"]}', token=reporter['token'])
    check('내 댓글 삭제 200 + count 2', st == 200 and js.get('count') == 2, f'{st} {js}')

    # ── 2. 구직 상세 ─────────────────────────────────────────────
    print('\n[2] 구직 상세')
    sk1 = create_seeker(author, '목공 9년차', '아파트 마감 다수 경험')
    st, js = req('GET', f'/api/seekers/{sk1["id"]}', token=reporter['token'])
    check('구직 상세 GET 200 — 제목·본문·작성자', st == 200 and js.get('seekerPost', {}).get('title') == '목공 9년차'
          and js['seekerPost'].get('name') == '작성자B' and js['seekerPost'].get('body') == '아파트 마감 다수 경험', f'{st} {js}')
    st, js = req('GET', '/api/seekers', token=reporter['token'])
    check('구직 목록에 노출', any(p['id'] == sk1['id'] for p in js.get('seekerPosts', [])), str(js)[:200])

    # ── 3. 신고 — 신고자만 즉시 숨김 + 중복 + 하루 한도 ──────────
    print('\n[3] 신고 정책')
    cp2 = create_community(author, 'tip', '문틀 수평 팁', '수평계를 두 번 보세요', process='목공')
    sk2 = create_seeker(author, '전기 기공 4년차', '조명 시공 가능')

    st, js = req('POST', '/api/reports', {
        'reason': '허위공고', 'detail': '허위 정보예요', 'targetType': 'community', 'targetId': market['id'],
    }, token=reporter['token'])
    check('커뮤니티 글 신고 201 · 상태 접수', st == 201 and js.get('report', {}).get('status') == '접수', f'{st} {js}')
    rep_cp = js['report']['id']
    rep_row = q1('SELECT * FROM reports WHERE id = ?', (rep_cp,))
    check('reports 테이블에 접수 상태로 저장', rep_row is not None and rep_row['status'] == '접수' and rep_row['target_type'] == 'community', str(rep_row))

    # 신고자 화면에서만 숨김
    st, js = req('GET', '/api/community', token=reporter['token'])
    check('신고자 목록에서 신고한 글 숨김', all(p['id'] != market['id'] for p in js['posts']), 'still visible')
    st, js = req('GET', '/api/community', token=author['token'])
    check('다른 사람 목록엔 그대로 보임', any(p['id'] == market['id'] for p in js['posts']), 'hidden for others')
    st, js = req('GET', f'/api/community/{market["id"]}', token=reporter['token'])
    check('신고자 상세 404', st == 404, f'{st} {js}')
    st, js = req('GET', f'/api/community/{market["id"]}', token=author['token'])
    check('작성자 상세 200', st == 200, f'{st} {js}')
    st, js = req('GET', '/api/community', token=admin['token'])
    check('관리자 목록엔 그대로 보임(전체 숨김 아님)', any(p['id'] == market['id'] for p in js['posts']), 'hidden globally')

    # 중복 신고
    st, js = req('POST', '/api/reports', {
        'reason': '허위공고', 'detail': '또 신고', 'targetType': 'community', 'targetId': market['id'],
    }, token=reporter['token'])
    check('중복 신고 409 · 이미 신고한 글이에요', st == 409 and js.get('code') == 'duplicate_report' and '이미 신고한' in (js.get('error') or ''), f'{st} {js}')

    # 댓글 신고 (c1)
    st, js = req('POST', '/api/reports', {
        'reason': '비매너', 'detail': '불쾌한 댓글이에요', 'targetType': 'comment', 'targetId': c1['id'],
    }, token=reporter['token'])
    check('댓글 신고 201', st == 201 and js.get('report', {}).get('targetType') == 'comment', f'{st} {js}')
    rep_cm = js['report']['id']
    st, js = req('GET', f'/api/community/{market["id"]}/comments', token=reporter['token'])
    check('신고자 댓글 목록에서 그 댓글만 숨김', [c['id'] for c in js['comments']] == [c2['id']] and js['count'] == 1, f'{st} {js}')
    st, js = req('GET', f'/api/community/{market["id"]}/comments', token=author['token'])
    check('다른 사람 댓글 목록엔 그대로', [c['id'] for c in js['comments']] == [c1['id'], c2['id']], f'{st} {js}')

    # 구직글 신고
    st, js = req('POST', '/api/reports', {
        'reason': '허위공고', 'detail': '허위 구직글이에요', 'targetType': 'seeker', 'targetId': sk1['id'],
    }, token=reporter['token'])
    check('구직글 신고 201 · targetType seeker', st == 201 and js.get('report', {}).get('targetType') == 'seeker', f'{st} {js}')
    rep_sk = js['report']['id']
    st, js = req('GET', '/api/seekers', token=reporter['token'])
    check('신고자 구직 목록에서 숨김', all(p['id'] != sk1['id'] for p in js['seekerPosts']), 'still visible')
    st, js = req('GET', '/api/seekers', token=author['token'])
    check('다른 사람 구직 목록엔 보임', any(p['id'] == sk1['id'] for p in js['seekerPosts']), 'hidden')
    st, js = req('GET', f'/api/seekers/{sk1["id"]}', token=reporter['token'])
    check('신고자 구직 상세 404', st == 404, f'{st} {js}')

    # 한도 (현재 3건) — 2건 더 = 5건, 6번째 429
    st, js = req('POST', '/api/reports', {
        'reason': '스팸', 'detail': '스팸 광고예요', 'targetType': 'community', 'targetId': cp2['id'],
    }, token=reporter['token'])
    # '스팸' 은 REPORT_REASONS 에 없다 → 기타로
    if st == 400:
        st, js = req('POST', '/api/reports', {
            'reason': '기타', 'detail': '스팸 광고예요', 'targetType': 'community', 'targetId': cp2['id'],
        }, token=reporter['token'])
    check('4번째 신고 201', st == 201, f'{st} {js}')
    st, js = req('POST', '/api/reports', {
        'reason': '기타', 'detail': '허위 구직글이에요', 'targetType': 'seeker', 'targetId': sk2['id'],
    }, token=reporter['token'])
    check('5번째 신고 201', st == 201, f'{st} {js}')

    cp3 = create_community(author, 'promo', '셀프홍보 테스트', '홍보 문구', process='목공')
    st, js = req('POST', '/api/reports', {
        'reason': '기타', 'detail': '6번째 신고 시도', 'targetType': 'community', 'targetId': cp3['id'],
    }, token=reporter['token'])
    check('6번째 신고 429 · 오늘은 신고를 5번까지 할 수 있어요',
          st == 429 and js.get('code') == 'report_limit' and '5번까지' in (js.get('error') or ''), f'{st} {js}')

    # ── 4. 관리자 신고/분쟁함 + 상세 ─────────────────────────────
    print('\n[4] 관리자 신고/분쟁함 · 상세')
    st, js = req('GET', '/api/admin/reports', token=admin['token'])
    ids = [r['id'] for r in js.get('reports', [])]
    check('관리자 신고 목록에 접수 신고 5건', st == 200 and all(x in ids for x in [rep_cp, rep_cm, rep_sk]), f'{st} {len(ids)}')

    st, js = req('GET', f'/api/admin/reports/{rep_cp}', token=admin['token'])
    tc = js.get('targetCommunity') or {}
    check('관리자 상세(community) — 제목·작성자·본문',
          st == 200 and tc.get('title') == '레이저 레벨기 팝니다' and tc.get('authorName') == '작성자B' and tc.get('body') == '상태 좋아요', str(tc))

    st, js = req('GET', f'/api/admin/reports/{rep_sk}', token=admin['token'])
    ts = js.get('targetSeeker') or {}
    check('관리자 상세(seeker) — 제목·작성자·본문',
          st == 200 and ts.get('title') == '목공 9년차' and ts.get('authorName') == '작성자B' and ts.get('body') == '아파트 마감 다수 경험', str(ts))

    st, js = req('GET', f'/api/admin/reports/{rep_cm}', token=admin['token'])
    tcm = js.get('targetComment') or {}
    tc2 = js.get('targetCommunity') or {}
    check('관리자 상세(comment) — 댓글 내용·작성자·원글',
          st == 200 and tcm.get('body') == '가격 협의 가능할까요?' and tcm.get('authorName') == '신고자A'
          and tc2.get('id') == market['id'] and tc2.get('title') == '레이저 레벨기 팝니다', f'{tcm} / {tc2}')

    # ── 5. 처리완료 = 전체 숨김 / 기각 = 원상복구 ─────────────────
    print('\n[5] 관리자 처리완료 · 기각')
    st, js = req('PATCH', f'/api/admin/reports/{rep_cp}', {'status': '처리완료'}, token=admin['token'])
    check('커뮤니티 글 신고 처리완료', st == 200 and js.get('targetEffect') == 'hidden', f'{st} {js}')
    st, js = req('GET', '/api/community', token=author['token'])
    check('처리완료 → 전체 목록에서 숨김', all(p['id'] != market['id'] for p in js['posts']), 'still visible')
    st, js = req('GET', f'/api/community/{market["id"]}', token=author['token'])
    check('처리완료 → 상세 404 (전체)', st == 404, f'{st} {js}')
    st, js = req('PATCH', f'/api/admin/reports/{rep_cp}', {'status': '기각'}, token=admin['token'])
    check('커뮤니티 글 신고 기각', st == 200 and js.get('targetEffect') == 'restored', f'{st} {js}')
    st, js = req('GET', '/api/community', token=author['token'])
    check('기각 → 전체 목록 복구', any(p['id'] == market['id'] for p in js['posts']), 'not restored')
    st, js = req('GET', '/api/community', token=reporter['token'])
    check('기각 → 신고자 화면에도 다시 보임', any(p['id'] == market['id'] for p in js['posts']), 'still hidden for reporter')
    st, js = req('GET', f'/api/community/{market["id"]}', token=reporter['token'])
    check('기각 → 신고자 상세 200', st == 200, f'{st} {js}')

    st, js = req('PATCH', f'/api/admin/reports/{rep_cm}', {'status': '처리완료'}, token=admin['token'])
    check('댓글 신고 처리완료', st == 200 and js.get('targetEffect') == 'hidden', f'{st} {js}')
    st, js = req('GET', f'/api/community/{market["id"]}/comments', token=author['token'])
    check('처리완료 → 그 댓글만 전체 숨김 (count 1)', [c['id'] for c in js['comments']] == [c2['id']] and js['count'] == 1, f'{st} {js}')
    st, js = req('GET', '/api/community', token=author['token'])
    row = next((p for p in js['posts'] if p['id'] == market['id']), None)
    check('댓글 숨김 → 글 목록 comments 1 로 반영', row is not None and row.get('comments') == 1, str(row))
    st, js = req('PATCH', f'/api/admin/reports/{rep_cm}', {'status': '기각'}, token=admin['token'])
    check('댓글 신고 기각', st == 200 and js.get('targetEffect') == 'restored', f'{st} {js}')
    st, js = req('GET', f'/api/community/{market["id"]}/comments', token=author['token'])
    check('기각 → 댓글 복구 (count 2)', [c['id'] for c in js['comments']] == [c1['id'], c2['id']], f'{st} {js}')

    st, js = req('PATCH', f'/api/admin/reports/{rep_sk}', {'status': '처리완료'}, token=admin['token'])
    check('구직글 신고 처리완료', st == 200 and js.get('targetEffect') == 'hidden', f'{st} {js}')
    st, js = req('GET', '/api/seekers', token=author['token'])
    check('처리완료 → 구직 목록 전체 숨김', all(p['id'] != sk1['id'] for p in js['seekerPosts']), 'still visible')
    st, js = req('GET', f'/api/seekers/{sk1["id"]}', token=author['token'])
    check('처리완료 → 구직 상세 404', st == 404, f'{st} {js}')
    st, js = req('PATCH', f'/api/admin/reports/{rep_sk}', {'status': '기각'}, token=admin['token'])
    check('구직글 신고 기각', st == 200 and js.get('targetEffect') == 'restored', f'{st} {js}')
    st, js = req('GET', '/api/seekers', token=author['token'])
    check('기각 → 구직 목록 복구', any(p['id'] == sk1['id'] for p in js['seekerPosts']), 'not restored')
    st, js = req('GET', f'/api/seekers/{sk1["id"]}', token=author['token'])
    check('기각 → 구직 상세 200', st == 200, f'{st} {js}')

    # ── 6. 커뮤니티 8대 메뉴 — 새 분류(pay·warn·sos) + 익명 글 ─────
    print('\n[6] 커뮤니티 8대 메뉴 · 익명 글')
    pay = create_community(author, 'pay', '잠실권 목공 일당 얼마예요?', '요즘 시세 궁금해요', anon=True)
    check('새 분류 pay(단가·일당) 글 201 + 익명 저장', pay.get('cat') == 'pay' and pay.get('anon') is True, str(pay))
    st, js = req('GET', f'/api/community/{pay["id"]}', token=reporter['token'])
    p2 = js.get('post', {})
    check('익명 글 — 다른 사람에게 이름·계정 가림',
          p2.get('authorName') == '익명의 현장 작업자' and p2.get('authorInitial') == '익'
          and p2.get('authorId') is None and p2.get('anon') is True and p2.get('mine') is False, str(p2))
    st, js = req('GET', f'/api/community/{pay["id"]}', token=author['token'])
    p3 = js.get('post', {})
    check('익명 글 — 본인에게는 실제 이름·내 글', p3.get('authorName') == '작성자B' and p3.get('mine') is True, str(p3))
    st, js = req('GET', '/api/community?cat=pay', token=reporter['token'])
    check('cat=pay 목록에 새 분류 글', st == 200 and any(p['id'] == pay['id'] for p in js.get('posts', [])), str(js)[:200])
    st, js = req('GET', '/api/community?cat=warn', token=reporter['token'])
    check('cat=warn 목록 200 (새 분류 허용)', st == 200 and all(p['cat'] == 'warn' for p in js.get('posts', [])), str(js)[:200])
    sos = create_community(author, 'sos', '욕실 줄눈이 튀어요', '사진 첨부할게요', anon=True)
    check('sos 는 익명 대상 아님 — anon 무시', sos.get('cat') == 'sos' and sos.get('anon') is False, str(sos))
    warn = create_community(author, 'warn', '타일 잔금 3주째 미납', '연락이 안 돼요', anon=True)
    check('warn(주의·미수금) 익명 글 201', warn.get('cat') == 'warn' and warn.get('anon') is True, str(warn))
    tip = create_community(author, 'tip', '문틀 수평 팁 새 글', '수평계 두 번', process='목공')
    check('tip(시공 노하우) 글 201 · 익명 아님', tip.get('cat') == 'tip' and tip.get('anon') is False, str(tip))

    # ── 7. 댓글 알림(link) · 좋아요 서버 저장 (2026-12-30) ─────────
    print('\n[7] 댓글 알림 link · 좋아요 서버 저장')
    st, js = req('GET', '/api/notices', token=author['token'])
    cm_notice = next((n for n in js.get('notices', []) if n.get('kind') == 'community' and n.get('title') == '새 댓글이 달렸어요'), None)
    check('댓글 알림 기록 + link 가 그 글로', cm_notice is not None and cm_notice.get('link') == f'/post/{market["id"]}', str(cm_notice))
    st, js = req('GET', '/api/notices', token=reporter['token'])
    own = [n for n in js.get('notices', []) if n.get('title') == '새 댓글이 달렸어요']
    check('댓글 단 사람에게는 댓글 알림이 안 온다', len(own) == 0, str(own))
    # 내 글에 내가 단 댓글(c2)은 알림을 만들지 않는다 — author 알림은 남이 단 댓글(c1) 몫만
    st, js = req('GET', '/api/notices', token=author['token'])
    mine_cm = [n for n in js.get('notices', []) if n.get('title') == '새 댓글이 달렸어요' and n.get('body', '').startswith('레이저 레벨기 팝니다 · 신고자A')]
    self_cm = [n for n in js.get('notices', []) if n.get('title') == '새 댓글이 달렸어요' and '작성자B:' in n.get('body', '')]
    check('남의 댓글만 알림 · 내 댓글(c2)은 알림 없음', len(mine_cm) >= 1 and len(self_cm) == 0, str(mine_cm) + ' / ' + str(self_cm))

    st, js = req('POST', f'/api/community/{review["id"]}/like', token=reporter['token'])
    check('좋아요 누름 → liked true · likes 1', st == 200 and js.get('liked') is True and js.get('likes') == 1, f'{st} {js}')
    st, js = req('GET', f'/api/community/{review["id"]}', token=reporter['token'])
    check('상세 DTO — 내가 누른 좋아요 liked true', js['post'].get('liked') is True and js['post'].get('likes') == 1, str(js))
    st, js = req('GET', f'/api/community/{review["id"]}', token=author['token'])
    check('다른 사람에겐 liked false · likes 1', js['post'].get('liked') is False and js['post'].get('likes') == 1, str(js))
    st, js = req('GET', '/api/community', token=reporter['token'])
    row = next((p for p in js['posts'] if p['id'] == review['id']), None)
    check('목록 DTO — liked·likes 반영', row is not None and row.get('liked') is True and row.get('likes') == 1, str(row))
    st, js = req('POST', f'/api/community/{review["id"]}/like', token=reporter['token'])
    check('다시 누르면 취소 → liked false · likes 0', st == 200 and js.get('liked') is False and js.get('likes') == 0, f'{st} {js}')
    st, js = req('POST', f'/api/community/{review["id"]}/like', token=author['token'])
    check('작성자도 좋아요 → likes 1', st == 200 and js.get('liked') is True and js.get('likes') == 1, f'{st} {js}')
    st, js = req('POST', '/api/community/cp_nope/like', token=author['token'])
    check('없는 글 좋아요 404', st == 404, f'{st} {js}')

    # ── 8. 구직 제안 채팅 · 구직글 찜 (2026-12-30) ──────────────────
    print('\n[8] 구직 제안 채팅 · 구직글 찜')
    seeker = register('01090000003', '구직자C')
    sp = create_seeker(seeker, title='목공 5년차 구합니다', body='잠실 근처 목공 일 구해요')
    st, js = req('POST', f'/api/seekers/{sp["id"]}/contact', {'message': '', 'proposedPay': 200000, 'available': '이번 주'}, token=reporter['token'])
    check('구직 제안 → 제안 방 생성 201', st == 201 and js.get('ok') and js.get('reused') is False and js.get('roomId'), f'{st} {js}')
    prop_room = js['room']
    check('제안 방 DTO — kind proposal · seekerPostId · 제목·급여', prop_room.get('kind') == 'proposal' and prop_room.get('seekerPostId') == sp['id']
          and prop_room.get('jobTitle') == '목공 5년차 구합니다' and '200,000' in (prop_room.get('payLabel') or ''), str(prop_room)[:400])
    check('첫 메시지에 제안 요약', any('제안 급여 · 200,000원' in m.get('text', '') and '가능일 · 이번 주' in m.get('text', '') for m in prop_room.get('messages', [])), str(prop_room.get('messages')))
    room_id = js['roomId']

    st, js = req('GET', '/api/sync', token=seeker['token'])
    sr = next((r for r in js.get('rooms', []) if r['id'] == room_id), None)
    check('구직자 sync — 제안 방이 채팅 목록에 뜬다', sr is not None and sr.get('kind') == 'proposal' and sr.get('peerName') == '신고자A', str(sr)[:300])
    sn = next((n for n in js.get('notices', []) if n.get('title') == '구직 제안이 왔어요'), None)
    check('구직자 알림 — link 가 그 채팅방', sn is not None and sn.get('link') == f'/room/{room_id}', str(sn))
    check('구직자 내 지원 목록엔 제안 행이 없다', all(a.get('jobId') != prop_room.get('jobId') for a in js.get('myApplications', [])), str(js.get('myApplications'))[:200])

    st, js = req('POST', f'/api/rooms/{room_id}/messages', {'text': '네, 가능해요!'}, token=seeker['token'])
    check('제안 방에서 구직자 답장 201', st == 201 and any(m.get('text') == '네, 가능해요!' for m in js.get('room', {}).get('messages', [])), f'{st} {str(js)[:200]}')
    st, js = req('POST', f'/api/rooms/{room_id}/confirm', {'dateLabel': '내일', 'timeLabel': '09:00', 'address': '잠실', 'payLabel': '일당 200,000원'}, token=reporter['token'])
    check('제안 방에서는 작업 확정 불가 409', st == 409, f'{st} {js}')

    st, js = req('GET', '/api/sync', token=reporter['token'])
    check('제안자의 내 공고·내 지원에 숨김 공고 없음', all(j.get('kind') is None and '구직 제안' != j.get('site') for j in js.get('jobs', []))
          and all(a.get('jobId') != prop_room.get('jobId') for a in js.get('myApplications', [])), str(js.get('jobs'))[:200])
    check('제안자의 채팅 목록엔 제안 방', any(r['id'] == room_id and r.get('kind') == 'proposal' for r in js.get('rooms', [])), '')

    st, js = req('POST', f'/api/seekers/{sp["id"]}/contact', {'proposedPay': 210000}, token=reporter['token'])
    check('같은 구직글에 다시 제안 → 같은 방에 이어 보냄 200', st == 200 and js.get('reused') is True and js.get('roomId') == room_id
          and len(js.get('room', {}).get('messages', [])) >= 3, f'{st} {str(js)[:200]}')
    st, js = req('POST', f'/api/seekers/{sp["id"]}/contact', {'message': '셀프'}, token=seeker['token'])
    check('내 구직글에 제안 400', st == 400, f'{st} {js}')

    st, js = req('POST', f'/api/seekers/{sp["id"]}/favorite', token=reporter['token'])
    check('구직글 찜 true', st == 200 and js.get('favorite') is True, f'{st} {js}')
    st, js = req('GET', '/api/sync', token=reporter['token'])
    check('sync seekerFavorites 에 포함', sp['id'] in (js.get('seekerFavorites') or []), str(js.get('seekerFavorites')))
    st, js = req('POST', f'/api/seekers/{sp["id"]}/favorite', token=reporter['token'])
    check('구직글 찜 다시 누르면 해제', st == 200 and js.get('favorite') is False, f'{st} {js}')

    # ── 9. 키워드·공정 알림 기준 서버 저장·매칭 (2026-12-30) ─────────
    print('\n[9] 키워드·공정 알림 기준 서버 저장 · 매칭')
    st, js = req('POST', '/api/alerts', {'scope': 'jobs', 'keyword': '타일', 'process': '전체', 'radiusKm': 0, 'withinDays': 0}, token=reporter['token'])
    check('알림 기준 저장 201', st == 201 and js.get('alert', {}).get('keyword') == '타일' and js['alert'].get('enabled') is True, f'{st} {js}')
    rule_job = js['alert']
    st, js = req('POST', '/api/alerts', {'scope': 'community', 'keyword': '줄눈', 'process': '전체'}, token=reporter['token'])
    rule_com = js.get('alert', {})
    st, js = req('GET', '/api/alerts', token=reporter['token'])
    check('내 알림 기준 목록 2개', st == 200 and len(js.get('alerts', [])) == 2, f'{st} {js}')
    st, js = req('POST', '/api/alerts', {'scope': 'jobs', 'keyword': '', 'process': '전체'}, token=reporter['token'])
    check('빈 기준은 400', st == 400, f'{st} {js}')
    st, js = req('POST', '/api/jobs', {'process': '타일', 'role': '기공', 'title': '타일 시공 구합니다', 'payType': '일당', 'payAmount': 200000,
                                       'dongName': '잠실동', 'startInDays': 1, 'site': '테스트 현장', 'memo': '타일 줄눈 작업'}, token=author['token'])
    check('구인 등록 201 (타일)', st == 201 and js.get('job', {}).get('id'), f'{st} {js}')
    alert_job = js['job']
    st, js = req('GET', '/api/notices', token=reporter['token'])
    an = next((n for n in js.get('notices', []) if n.get('title') == '알림 기준에 맞는 구인글이 올라왔어요'), None)
    check('키워드 맞는 새 구인글 → 알림 + link', an is not None and an.get('link') == f"/job/{alert_job['id']}" and '타일 시공 구합니다' in an.get('body', ''), str(an))
    st, js = req('GET', '/api/notices', token=author['token'])
    check('글쓴이 본인은 기준이 맞아도 알림 없음', not any(n.get('title') == '알림 기준에 맞는 구인글이 올라왔어요' for n in js.get('notices', [])), '')

    st, js = req('POST', '/api/jobs', {'process': '목공', 'role': '기공', 'title': '목공 구합니다', 'payType': '일당', 'payAmount': 200000,
                                       'dongName': '잠실동', 'startInDays': 1, 'memo': '목공 작업'}, token=author['token'])
    st, js = req('GET', '/api/notices', token=reporter['token'])
    job_alerts = [n for n in js.get('notices', []) if n.get('title') == '알림 기준에 맞는 구인글이 올라왔어요']
    check('키워드 안 맞는 공고는 알림 없음', len(job_alerts) == 1, str(job_alerts))

    alert_post = create_community(author, 'tip', '욕실 줄눈 깔끔하게 하는 법', '줄눈 시공 팁입니다')
    st, js = req('GET', '/api/notices', token=reporter['token'])
    cn = next((n for n in js.get('notices', []) if n.get('title') == '알림 기준에 맞는 글이 올라왔어요'), None)
    check('커뮤니티 키워드 알림 + link', cn is not None and cn.get('link') == f"/post/{alert_post['id']}", str(cn))

    st, js = req('PATCH', f'/api/alerts/{rule_job["id"]}', {'enabled': False}, token=reporter['token'])
    check('알림 기준 끄기 PATCH', st == 200 and js.get('alert', {}).get('enabled') is False, f'{st} {js}')
    st, js = req('POST', '/api/jobs', {'process': '타일', 'role': '기공', 'title': '타일 추가 공고', 'payType': '일당', 'payAmount': 200000,
                                       'dongName': '잠실동', 'startInDays': 1, 'memo': '타일'}, token=author['token'])
    st, js = req('GET', '/api/notices', token=reporter['token'])
    job_alerts = [n for n in js.get('notices', []) if n.get('title') == '알림 기준에 맞는 구인글이 올라왔어요']
    check('끈 기준은 알림을 만들지 않는다', len(job_alerts) == 1, str(len(job_alerts)))
    st, js = req('DELETE', f'/api/alerts/{rule_com["id"]}', token=reporter['token'])
    check('알림 기준 삭제 200', st == 200, f'{st} {js}')
    st, js = req('GET', '/api/alerts', token=reporter['token'])
    check('삭제 뒤 목록 1개', len(js.get('alerts', [])) == 1, str(js))

    print(f'\n결과: PASS {PASS} / FAIL {FAIL}')
    if FAIL:
        for f in FAILS:
            print('  -', f)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
