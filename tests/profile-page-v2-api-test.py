#!/usr/bin/env python3
"""개인 프로필 페이지 v2 — API 통합 검증 (로컬 wrangler pages dev + 빈 D1)

확인 항목
  1) GET /api/users/:id — 기존 응답 필드 전부 유지 + coverUrl·headline·specialties·selfProject·
     portfolioItems·counts.portfolio·reviewTagCounts·rating·reactions 추가 (비로그인/타인/본인)
     · 탈퇴·정지 회원 404 · /api/users/me 비로그인 401
     · 익명 글은 타인 응답에서 제외(기존 규칙 유지)
  2) PATCH /api/me/profile-page — 로그인 필수 · 본인 소유 · 커버/소개/시공분야/셀프 공사 기록 검증
  3) POST/PATCH/DELETE /api/me/portfolio — 추가·수정·소프트 삭제 · 남의 항목 404 · 최대 24장 · 크기/형식 검증
  4) 포트폴리오 이어 보기(?portfolioOffset·portfolioLimit) · 정렬(sort_order)
  5) reviewTagCounts 집계 · rating · reactions(좋아요/찜 합계)
  6) 탈퇴 유예 만료 파기 시 user_profile_meta · user_portfolio_items 도 함께 삭제

실행: bash tests/profile-page-v2-runlocal.sh
"""
import glob
import json
import os
import sqlite3
import time
import urllib.error
import urllib.request

BASE = os.environ.get('PP2_TEST_BASE', 'http://127.0.0.1:8798')
PERSIST = os.environ.get('PP2_TEST_PERSIST', '/workspace/tmp/profile-page-v2-persist')
DAY_MS = 86_400_000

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


def req(method, path, body=None, token=None, timeout=40):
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
    con.commit()
    con.close()
    return [dict(r) for r in rows]


def q1(sql, args=()):
    rows = q(sql, args)
    return rows[0] if rows else None


def exec_sql(sql, args=()):
    con = sqlite3.connect(db_file(), timeout=15)
    con.execute(sql, args)
    con.commit()
    con.close()


def register(phone, name, **extra):
    body = {'phone': phone, 'name': name, 'pin': '1234'}
    body.update(extra)
    st, js = req('POST', '/api/auth/register', body)
    assert st == 201 and js.get('ok'), f'register {name}: {st} {js}'
    row = q1('SELECT id FROM users WHERE phone = ?', (phone,))
    return {'token': js['token'], 'id': row['id'], 'name': name, 'phone': phone}


IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA=='
IMG2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='


def main():
    now = int(time.time() * 1000)

    # ── 회원 3명: 작업자 · 업체 · 셀프(발주자) ──
    w = register('01070001001', '강지후', processes=['목공', '도배'], dong='대치동', careerYears=16)
    st, _ = req('PATCH', '/api/me', {'accountType': '작업자', 'role': '기공', 'bio': '목공 16년입니다.', 'equipment': '각도절단기'}, token=w['token'])
    assert st == 200
    co = register('01070001002', '이음건축', processes=['철거', '목공'], dong='잠실동')
    st, _ = req('PATCH', '/api/me', {'accountType': '인테리어 업체', 'role': '인테리어 업체'}, token=co['token'])
    assert st == 200
    se = register('01070001003', '박서연', processes=['도배'], dong='잠실동')
    st, _ = req('PATCH', '/api/me', {'accountType': '발주자', 'role': '발주자'}, token=se['token'])
    assert st == 200

    # ───────────────────────── 1) GET 공개 프로필 — 기본값 + 기존 필드 유지 ─────────────────────────
    print('\n[1] GET /api/users/:id — 기존 필드 유지 + v2 필드 기본값')
    st, js = req('GET', '/api/users/' + w['id'])
    check('비로그인 공개 프로필 200', st == 200 and js.get('ok') is True, f'{st} {js}')
    for key in ['profile', 'counts', 'reviews', 'jobs', 'seekerPosts', 'posts', 'mine']:
        check(f'기존 필드 유지: {key}', key in js, list(js.keys()))
    check('기존 profile 필드 유지', all(k in js.get('profile', {}) for k in ['name', 'accountType', 'role', 'processes', 'temp', 'completedJobs', 'photoUri']), js.get('profile'))
    check('v2 기본값 coverUrl null · headline ""', js.get('coverUrl') is None and js.get('headline') == '', (js.get('coverUrl'), js.get('headline')))
    check('v2 기본값 specialties [] · selfProject 4칸', js.get('specialties') == [] and js.get('selfProject') == {'plan': '', 'period': '', 'budget': '', 'workers': ''}, (js.get('specialties'), js.get('selfProject')))
    check('v2 기본값 portfolioItems [] · counts.portfolio 0', js.get('portfolioItems') == [] and js.get('counts', {}).get('portfolio') == 0, (js.get('portfolioItems'), js.get('counts')))
    check('v2 기본값 reviewTagCounts [] · rating null · reactions 0', js.get('reviewTagCounts') == [] and js.get('rating') is None and js.get('reactions') == {'helpful': 0, 'scrap': 0}, (js.get('reviewTagCounts'), js.get('rating'), js.get('reactions')))
    check('portfolioHasMore false · portfolioOffset 0', js.get('portfolioHasMore') is False and js.get('portfolioOffset') == 0, (js.get('portfolioHasMore'), js.get('portfolioOffset')))

    st, js = req('GET', '/api/users/me', token=w['token'])
    check('GET /api/users/me (본인) 200 · mine true', st == 200 and js.get('mine') is True and js.get('profile', {}).get('userId') == w['id'], f'{st} {js}')
    st, js = req('GET', '/api/users/me')
    check('GET /api/users/me 비로그인 401', st == 401, f'{st} {js}')
    st, js = req('GET', '/api/users/' + w['id'], token=co['token'])
    check('타인 프로필 mine false', st == 200 and js.get('mine') is False, f'{st} {js}')

    # ───────────────────────── 2) PATCH /api/me/profile-page ─────────────────────────
    print('\n[2] PATCH /api/me/profile-page — 소유·검증')
    st, js = req('PATCH', '/api/me/profile-page', {'headline': '해킹'})
    check('비로그인 401', st == 401, f'{st} {js}')
    st, js = req('PATCH', '/api/me/profile-page', {'coverUrl': IMG, 'headline': '목공 16년 · 대치동 · 현장 132건', 'specialties': ['목공', '도배', '목공'], 'selfProject': {'plan': '2026.04 시작', 'period': '6주', 'budget': '1,850만원', 'workers': '4명'}}, token=w['token'])
    check('작업자 꾸미기 200', st == 200 and js.get('ok') is True, f'{st} {js}')
    pp = js.get('profilePage', {})
    check('coverUrl 저장', pp.get('coverUrl') == IMG, pp.get('coverUrl'))
    check('headline 저장', pp.get('headline') == '목공 16년 · 대치동 · 현장 132건', pp.get('headline'))
    check('specialties 중복 제거', pp.get('specialties') == ['목공', '도배'], pp.get('specialties'))
    check('selfProject 4칸 저장', pp.get('selfProject') == {'plan': '2026.04 시작', 'period': '6주', 'budget': '1,850만원', 'workers': '4명'}, pp.get('selfProject'))

    st, js = req('GET', '/api/users/' + w['id'])
    check('공개 프로필에 꾸미기 반영', st == 200 and js.get('coverUrl') == IMG and js.get('headline') == '목공 16년 · 대치동 · 현장 132건' and js.get('specialties') == ['목공', '도배'], f'{st} {js.get("headline")}')

    # 다른 회원은 영향 없음(본인 소유)
    st, js = req('GET', '/api/users/' + co['id'])
    check('다른 회원 메타는 그대로 (소유 분리)', st == 200 and js.get('coverUrl') is None and js.get('headline') == '' and js.get('specialties') == [], (js.get('coverUrl'), js.get('headline')))

    # 검증 실패들
    cases = [
        ('이미지 아닌 커버', {'coverUrl': 'javascript:alert(1)'}),
        ('http 커버', {'coverUrl': 'http://example.com/a.jpg'}),
        ('커버 너무 큼(80만 자 초과)', {'coverUrl': 'data:image/jpeg;base64,' + 'A' * 800_001}),
        ('한 줄 소개 60자 초과', {'headline': '가' * 61}),
        ('시공 분야 배열 아님', {'specialties': '목공'}),
        ('시공 분야 8개 초과', {'specialties': [f'분야{i}' for i in range(9)]}),
        ('시공 분야 12자 초과', {'specialties': ['가' * 13]}),
        ('공사 기록 형식 오류', {'selfProject': 'x'}),
        ('공사 기록 30자 초과', {'selfProject': {'plan': '가' * 31}}),
    ]
    for name, body in cases:
        st, js = req('PATCH', '/api/me/profile-page', body, token=w['token'])
        check(f'검증 실패 400 — {name}', st == 400 and js.get('ok') is False, f'{st} {js}')

    # 보낸 항목만 바뀐다 + null 로 지우기
    st, js = req('PATCH', '/api/me/profile-page', {'headline': '한 줄만 바꿈'}, token=w['token'])
    check('부분 수정 — headline 만 변경', st == 200 and js['profilePage']['headline'] == '한 줄만 바꿈' and js['profilePage']['coverUrl'] == IMG and js['profilePage']['specialties'] == ['목공', '도배'], js.get('profilePage'))
    st, js = req('PATCH', '/api/me/profile-page', {'coverUrl': None}, token=w['token'])
    check('coverUrl null → 기본 배경', st == 200 and js['profilePage']['coverUrl'] is None, js.get('profilePage'))
    st, js = req('PATCH', '/api/me/profile-page', {'coverUrl': IMG, 'headline': '목공 16년 · 대치동 · 현장 132건'}, token=w['token'])
    assert st == 200 and js['profilePage']['coverUrl'] == IMG
    st, js = req('PATCH', '/api/me/profile-page', {'selfProject': {'plan': '2026.04 시작', 'period': '6주', 'budget': '', 'workers': ''}}, token=se['token'])
    check('셀프 소비자 공사 기록 저장', st == 200 and js['profilePage']['selfProject']['plan'] == '2026.04 시작' and js['profilePage']['selfProject']['period'] == '6주', js.get('profilePage'))
    st, js = req('PATCH', '/api/me/profile-page', {'specialties': ['철거', '목공', '도배', '타일', '전기', '도장', '수도']}, token=co['token'])
    check('업체 시공 분야 7개 저장', st == 200 and len(js['profilePage']['specialties']) == 7, js.get('profilePage'))

    # ───────────────────────── 3) 포트폴리오 CRUD ─────────────────────────
    print('\n[3] /api/me/portfolio — 추가·수정·삭제·소유 검증')
    st, js = req('POST', '/api/me/portfolio', {'imageUrl': IMG, 'caption': '32평 전체 리모델링'})
    check('추가 비로그인 401', st == 401, f'{st} {js}')
    st, js = req('POST', '/api/me/portfolio', {'imageUrl': IMG, 'caption': '32평 전체 리모델링'}, token=co['token'])
    check('업체 시공 사례 추가 200', st == 200 and js.get('ok') is True and js.get('item', {}).get('id', '').startswith('pf_'), f'{st} {js}')
    item1 = js['item']
    check('추가 응답 — caption·imageUrl·counts', item1['caption'] == '32평 전체 리모델링' and item1['imageUrl'] == IMG and js['counts']['portfolio'] == 1, (item1, js.get('counts')))

    bad_posts = [
        ('사진 없음', {'caption': 'x'}),
        ('이미지 형식 오류', {'imageUrl': 'data:text/plain;base64,AAAA'}),
        ('사진 60만 자 초과', {'imageUrl': 'data:image/jpeg;base64,' + 'A' * 600_001}),
        ('설명 40자 초과', {'imageUrl': IMG, 'caption': '가' * 41}),
        ('제목 40자 초과', {'imageUrl': IMG, 'title': '가' * 41}),
        ('분류 20자 초과', {'imageUrl': IMG, 'category': '가' * 21}),
    ]
    for name, body in bad_posts:
        st, js = req('POST', '/api/me/portfolio', body, token=co['token'])
        check(f'추가 검증 실패 400 — {name}', st == 400 and js.get('ok') is False, f'{st} {js}')

    st, js = req('GET', '/api/users/' + co['id'])
    check('공개 프로필 portfolioItems 1개 · counts.portfolio 1', len(js.get('portfolioItems', [])) == 1 and js['counts']['portfolio'] == 1 and js['portfolioItems'][0]['caption'] == '32평 전체 리모델링', (js.get('portfolioItems'), js.get('counts')))

    # 타인은 수정·삭제 못 한다 (404 — 존재 여부도 알려 주지 않음)
    st, js = req('PATCH', f"/api/me/portfolio/{item1['id']}", {'caption': '남의 것 수정'}, token=w['token'])
    check('남의 항목 PATCH 404', st == 404, f'{st} {js}')
    st, js = req('DELETE', f"/api/me/portfolio/{item1['id']}", token=w['token'])
    check('남의 항목 DELETE 404', st == 404, f'{st} {js}')
    st, js = req('PATCH', f"/api/me/portfolio/{item1['id']}", {'caption': '남의 것 수정'})
    check('비로그인 PATCH 401', st == 401, f'{st} {js}')
    st, js = req('DELETE', f"/api/me/portfolio/{item1['id']}")
    check('비로그인 DELETE 401', st == 401, f'{st} {js}')
    st, js = req('GET', '/api/users/' + co['id'])
    check('남의 시도 뒤에도 항목 그대로', len(js.get('portfolioItems', [])) == 1 and js['portfolioItems'][0]['caption'] == '32평 전체 리모델링', js.get('portfolioItems'))

    st, js = req('PATCH', f"/api/me/portfolio/{item1['id']}", {'caption': '욕실 시공', 'sortOrder': 9, 'category': '욕실'}, token=co['token'])
    check('본인 PATCH 200', st == 200 and js['item']['caption'] == '욕실 시공' and js['item']['sortOrder'] == 9 and js['item']['category'] == '욕실', f'{st} {js}')
    st, js = req('PATCH', '/api/me/portfolio/pf_nonexistent', {'caption': 'x'}, token=co['token'])
    check('없는 항목 PATCH 404', st == 404, f'{st} {js}')

    # 추가 2장 → 정렬 확인 → 삭제
    st, js = req('POST', '/api/me/portfolio', {'imageUrl': IMG2, 'caption': '주방 리모델링'}, token=co['token'])
    item2 = js['item']
    st, js = req('POST', '/api/me/portfolio', {'imageUrl': IMG, 'caption': '바닥 시공'}, token=co['token'])
    item3 = js['item']
    check('3장 추가됨', js['counts']['portfolio'] == 3, js.get('counts'))
    st, js = req('GET', '/api/users/' + co['id'])
    order = [x['caption'] for x in js['portfolioItems']]
    # 욕실만 sortOrder 9 로 옮겼고 나머지는 새 항목(최대+1) → 9 · 10 · 11
    check('정렬 sort_order 오름차순', order == ['욕실 시공', '주방 리모델링', '바닥 시공'], order)

    st, js = req('DELETE', f"/api/me/portfolio/{item2['id']}", token=co['token'])
    check('본인 DELETE 200 · deleted true · counts 2', st == 200 and js.get('deleted') is True and js['counts']['portfolio'] == 2, f'{st} {js}')
    st, js = req('DELETE', f"/api/me/portfolio/{item2['id']}", token=co['token'])
    check('이미 삭제한 항목 다시 DELETE 404', st == 404, f'{st} {js}')
    st, js = req('GET', '/api/users/' + co['id'])
    check('삭제한 항목은 공개 목록에서 빠짐', [x['caption'] for x in js['portfolioItems']] == ['욕실 시공', '바닥 시공'] and js['counts']['portfolio'] == 2, js.get('portfolioItems'))
    check('DB 에는 소프트 삭제 행으로 남음', q1('SELECT deleted_at FROM user_portfolio_items WHERE id = ?', (item2['id'],))['deleted_at'] is not None)

    # ───────────────────────── 4) 이어 보기(pagination) + 최대 24장 ─────────────────────────
    print('\n[4] 포트폴리오 이어 보기 · 최대 24장')
    st, js = req('GET', '/api/users/' + w['id'] + '?portfolioLimit=1')
    check('작업자: 아직 0장 → 빈 목록 · hasMore false', js.get('portfolioItems') == [] and js.get('portfolioHasMore') is False, js.get('portfolioItems'))
    for i in range(14):
        st, js = req('POST', '/api/me/portfolio', {'imageUrl': IMG, 'caption': f'작업 {i + 1}'}, token=w['token'])
        assert st == 200, f'{i} {st} {js}'
    st, js = req('GET', '/api/users/' + w['id'])
    check('작업자 14장 · 첫 페이지 12장 · hasMore true', len(js['portfolioItems']) == 12 and js['counts']['portfolio'] == 14 and js['portfolioHasMore'] is True, (len(js.get('portfolioItems', [])), js.get('counts'), js.get('portfolioHasMore')))
    check('첫 페이지 첫 항목 = 작업 1', js['portfolioItems'][0]['caption'] == '작업 1', js['portfolioItems'][0]['caption'])
    st, js = req('GET', '/api/users/' + w['id'] + '?portfolioOffset=12')
    check('두 번째 페이지 2장 · hasMore false', [x['caption'] for x in js['portfolioItems']] == ['작업 13', '작업 14'] and js['portfolioHasMore'] is False, [x['caption'] for x in js.get('portfolioItems', [])])
    st, js = req('GET', '/api/users/' + w['id'] + '?portfolioLimit=3&portfolioOffset=1')
    check('limit=3 offset=1', [x['caption'] for x in js['portfolioItems']] == ['작업 2', '작업 3', '작업 4'] and js['portfolioHasMore'] is True, [x['caption'] for x in js.get('portfolioItems', [])])
    st, js = req('GET', '/api/users/' + w['id'] + '?portfolioLimit=999')
    check('limit 상한 24 로 잘림', len(js['portfolioItems']) == 14 and js['portfolioHasMore'] is False, len(js.get('portfolioItems', [])))

    # 24장까지 채우고 25번째 400
    for i in range(10):
        st, js = req('POST', '/api/me/portfolio', {'imageUrl': IMG, 'caption': f'작업 {15 + i}'}, token=w['token'])
        assert st == 200, f'fill {i} {st} {js}'
    check('24장 채움', js['counts']['portfolio'] == 24, js.get('counts'))
    st, js = req('POST', '/api/me/portfolio', {'imageUrl': IMG, 'caption': '25번째'}, token=w['token'])
    check('25번째 추가 400 (최대 24장)', st == 400 and '24' in (js.get('error') or ''), f'{st} {js}')
    # 하나 지우면 다시 추가 가능
    st, js = req('GET', '/api/users/' + w['id'])
    victim = js['portfolioItems'][0]['id']
    st, js = req('DELETE', f'/api/me/portfolio/{victim}', token=w['token'])
    check('한 장 삭제 → 23장', st == 200 and js['counts']['portfolio'] == 23, f'{st} {js}')
    st, js = req('POST', '/api/me/portfolio', {'imageUrl': IMG, 'caption': '다시 채움'}, token=w['token'])
    check('빈 자리 다시 추가 200 · 24장', st == 200 and js['counts']['portfolio'] == 24, f'{st} {js}')

    # ───────────────────────── 5) 평판 집계 · 반응 ─────────────────────────
    print('\n[5] reviewTagCounts · rating · reactions')
    # 후기 fixture — 후기는 방(room)에 붙는다: 일감 2개 · 지원 2개 · 방 2개를 만든다
    exec_sql(
        "INSERT INTO jobs (id, owner_id, process, role, title, short_title, dong, lat, lng, start_date, pay_type, created_at) VALUES ('job_pp1', ?, '목공', '기공', '대치동 목공', '대치동 목공', '대치동', 37.49, 127.06, '2026-12-20', '일당', ?)",
        (w['id'], now),
    )
    exec_sql(
        "INSERT INTO jobs (id, owner_id, process, role, title, short_title, dong, lat, lng, start_date, pay_type, created_at) VALUES ('job_pp2', ?, '도배', '기공', '잠실 도배', '잠실 도배', '잠실동', 37.51, 127.1, '2026-12-21', '일당', ?)",
        (w['id'], now),
    )
    exec_sql("INSERT INTO applications (id, job_id, applicant_id, created_at) VALUES ('app_pp1', 'job_pp1', ?, ?)", (co['id'], now))
    exec_sql("INSERT INTO applications (id, job_id, applicant_id, created_at) VALUES ('app_pp2', 'job_pp2', ?, ?)", (se['id'], now))
    exec_sql("INSERT INTO rooms (id, job_id, application_id, contractor_id, applicant_id, status, created_at, updated_at) VALUES ('room_pp1', 'job_pp1', 'app_pp1', ?, ?, '작업완료', ?, ?)", (w['id'], co['id'], now, now))
    exec_sql("INSERT INTO rooms (id, job_id, application_id, contractor_id, applicant_id, status, created_at, updated_at) VALUES ('room_pp2', 'job_pp2', 'app_pp2', ?, ?, '작업완료', ?, ?)", (w['id'], se['id'], now, now))
    exec_sql(
        "INSERT INTO reviews (id, room_id, reviewer_id, reviewee_id, tags, note, delta, created_at) VALUES ('rv_pp1', 'room_pp1', ?, ?, ?, '마감이 정말 깔끔해요', 1.0, ?)",
        (co['id'], w['id'], json.dumps(['마감이 깔끔해요', '시간 약속을 잘 지켜요', '친절해요'], ensure_ascii=False), now - 1000),
    )
    exec_sql(
        "INSERT INTO reviews (id, room_id, reviewer_id, reviewee_id, tags, note, delta, created_at) VALUES ('rv_pp2', 'room_pp2', ?, ?, ?, NULL, 1.0, ?)",
        (se['id'], w['id'], json.dumps(['마감이 깔끔해요', '시간 약속을 잘 지켜요'], ensure_ascii=False), now - 2000),
    )
    exec_sql("UPDATE users SET temp = 45.5, no_shows = 0 WHERE id = ?", (w['id'],))
    st, js = req('GET', '/api/users/' + w['id'])
    tc = js.get('reviewTagCounts')
    check('reviewTagCounts 집계 (많은 순)', tc == [
        {'tag': '마감이 깔끔해요', 'count': 2},
        {'tag': '시간 약속을 잘 지켜요', 'count': 2},
        {'tag': '친절해요', 'count': 1},
    ] or (len(tc) == 3 and tc[0]['count'] == 2 and tc[1]['count'] == 2 and tc[2] == {'tag': '친절해요', 'count': 1}), tc)
    check('rating 계산됨 (후기 2건 · 45.5도 → 3.8)', js.get('rating') == 3.8, js.get('rating'))
    check('counts.reviews 2 · reviews 목록 유지', js['counts']['reviews'] == 2 and len(js['reviews']) == 2, (js['counts'], len(js.get('reviews', []))))
    st, js = req('GET', '/api/users/' + co['id'])
    check('후기 없는 회원 rating null', js.get('rating') is None and js.get('reviewTagCounts') == [], (js.get('rating'), js.get('reviewTagCounts')))

    exec_sql(
        "INSERT INTO community_posts (id, author_id, cat, title, body, images_json, likes, created_at) VALUES ('cp_pp_pub', ?, 'tip', '목공 팁 공개 글', '본문', '[]', 7, ?)",
        (w['id'], now),
    )
    exec_sql(
        "INSERT INTO community_posts (id, author_id, cat, anon, title, body, images_json, likes, created_at) VALUES ('cp_pp_anon', ?, '현장톡', 1, '익명 비밀 글 제목', '본문', '[]', 2, ?)",
        (w['id'], now + 1),
    )
    exec_sql("INSERT INTO community_favorites (user_id, post_id, created_at) VALUES (?, 'cp_pp_pub', ?)", (co['id'], now))
    exec_sql("INSERT INTO community_favorites (user_id, post_id, created_at) VALUES (?, 'cp_pp_pub', ?)", (se['id'], now))

    st, js = req('GET', '/api/users/' + w['id'])
    check('reactions — 좋아요 7 · 찜 2 (익명 글 제외)', js.get('reactions') == {'helpful': 7, 'scrap': 2}, js.get('reactions'))
    posts = js.get('posts', [])
    check('타인에게 익명 글은 여전히 숨김', all('익명' not in (p.get('title') or '') for p in posts) and all(p.get('authorId') != w['id'] or p.get('anon') in (False, 0, None) for p in posts), [(p.get('title'), p.get('anon'), p.get('authorId')) for p in posts])
    check('타인 응답 어디에도 익명 글 제목 없음', '익명 비밀 글 제목' not in json.dumps(js, ensure_ascii=False))
    check('공개 글은 보임', any(p.get('title') == '목공 팁 공개 글' for p in posts), [p.get('title') for p in posts])
    st, js = req('GET', '/api/users/me', token=w['token'])
    check('본인에게는 익명 글도 보임 (기존 규칙)', any(p.get('title') == '익명 비밀 글 제목' for p in js.get('posts', [])), [p.get('title') for p in js.get('posts', [])])

    # ───────────────────────── 6) 탈퇴 · 정지 · 파기 ─────────────────────────
    print('\n[6] 탈퇴·정지 404 · 탈퇴 파기 시 프로필 데이터 삭제')
    d = register('01070001004', '탈퇴회원')
    st, js = req('PATCH', '/api/me/profile-page', {'coverUrl': IMG, 'headline': '곧 탈퇴'}, token=d['token'])
    assert st == 200
    st, js = req('POST', '/api/me/portfolio', {'imageUrl': IMG, 'caption': '남을 사진'}, token=d['token'])
    assert st == 200
    st, js = req('DELETE', '/api/me', {}, token=d['token'])
    check('탈퇴 요청 200', st == 200 and js.get('withdrawn') is True, f'{st} {js}')
    st, js = req('GET', '/api/users/' + d['id'])
    check('탈퇴 회원 공개 프로필 404', st == 404, f'{st} {js}')
    st, js = req('PATCH', '/api/me/profile-page', {'headline': '탈퇴 뒤'}, token=co['token'])
    check('남은 회원은 정상 수정', st == 200, f'{st} {js}')

    # 정지 회원 404
    exec_sql("UPDATE users SET banned_at = ?, banned_until = NULL WHERE id = ?", (now, se['id']))
    st, js = req('GET', '/api/users/' + se['id'])
    check('정지 회원 공개 프로필 404', st == 404, f'{st} {js}')
    exec_sql("UPDATE users SET banned_at = NULL WHERE id = ?", (se['id'],))

    # 유예 만료 파기 → 프로필 메타·포트폴리오도 함께 삭제
    exec_sql("UPDATE member_withdrawals SET purge_at = ? WHERE user_id = ?", (now - 1000, d['id']))
    st, js = req('POST', '/api/withdraw/purge-due', {})
    check('purge-due 200', st == 200, f'{st} {js}')
    check('파기 뒤 user_profile_meta 삭제', len(q('SELECT 1 FROM user_profile_meta WHERE user_id = ?', (d['id'],))) == 0)
    check('파기 뒤 user_portfolio_items 삭제', len(q('SELECT 1 FROM user_portfolio_items WHERE user_id = ?', (d['id'],))) == 0)
    check('파기 뒤 users 행 삭제', len(q('SELECT 1 FROM users WHERE id = ?', (d['id'],))) == 0)

    print(f'\n=== 프로필 페이지 v2 API 테스트: PASS {PASS} · FAIL {FAIL} ===')
    if FAILS:
        print('실패 목록:')
        for f in FAILS:
            print('  -', f)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
