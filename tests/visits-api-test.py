#!/usr/bin/env python3
"""자체 방문 분석(체류 · 유입 경로) 통합 검증 — 로컬 wrangler pages dev + D1

확인 항목
  1) 관리자 인증 — GET /api/admin/visits 비로그인 401 · 비관리자 403
  2) 수집 POST /api/visit — 검증 400 · 봇 미기록 · text/plain(sendBeacon) · 익명 저장(IP 원문 없음)
  3) 핵심 데이터 5세션 7페이지뷰 — 고유 방문자 · 세션 · 페이지뷰 · 세션당/페이지 평균 체류
     · 일별 · 시간대별 · 인기 페이지 · 첫 진입 페이지 · 유입 유형 · 외부 호스트 · UTM · 플랫폼
  4) 유입 분류 — 직접 · 검색(google) · SNS(instagram) · 외부 링크 · 사이트 내 이동(laim.co.kr)
     · 세션 두 번째 페이지뷰는 첫 진입 유입을 덮어쓰지 않는다(is_entry=0)
  5) 체류 — 같은 행에 최댓값만 · 다른 세션 ID 로는 못 바꿈 · 30분 상한 · 1초 미만 무시
  6) 경로 정규화 — /app/job/:id · /app/room/:roomId · /s/:token · 끝 슬래시 · 위험 문자 제거
  7) /api/admin/stats 오늘 방문 지표(visitsTodayVisitors · Sessions · Pageviews)
  8) 남용 방지 — 같은 IP 해시로 1분 120 페이지뷰까지, 121번째 429 visit_rate_limited

실행: bash tests/visits-runlocal.sh
"""
import glob
import json
import os
import sqlite3
import time
import urllib.error
import urllib.request

BASE = os.environ.get('VISITS_TEST_BASE', 'http://127.0.0.1:8797')
DB_DIR = os.environ.get('VISITS_TEST_DB_DIR', '/workspace/tmp/visits-persist/v3/d1/miniflare-D1DatabaseObject')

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


def req(method, path, body=None, token=None, ctype='application/json', ua=None, extra=None, timeout=40):
    url = BASE + path
    data = None
    headers = {'Accept': 'application/json'}
    if body is not None:
        if isinstance(body, (bytes, bytearray)):
            data = bytes(body)
        elif isinstance(body, str):
            data = body.encode('utf-8')
        else:
            data = json.dumps(body).encode('utf-8')
        if ctype:
            headers['Content-Type'] = ctype
    if token:
        headers['Authorization'] = 'Bearer ' + token
    if ua:
        headers['User-Agent'] = ua
    if extra:
        headers.update(extra)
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
        p for p in glob.glob(os.path.join(DB_DIR, '*.sqlite'))
        if not p.endswith('metadata.sqlite')
    ]
    if not paths:
        raise SystemExit('D1 sqlite 파일을 찾지 못했어요: ' + DB_DIR)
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


def register(phone, name):
    st, js = req('POST', '/api/auth/register', {'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js.get('ok'), f'register {name}: {st} {js}'
    row = q1('SELECT id FROM users WHERE phone = ?', (phone,))
    return {'token': js['token'], 'id': row['id'], 'name': name}


def pv(sid, vid, path, ua=None, **kw):
    body = {'t': 'pv', 'sid': sid, 'vid': vid, 'path': path}
    body.update(kw)
    return req('POST', '/api/visit', body, ua=ua)


def dwell(visit_id, sid, d):
    return req('POST', '/api/visit', {'t': 'dwell', 'id': visit_id, 'sid': sid, 'd': d})


def main():
    admin = register('01094978540', '방문관리자')
    other = register('01022223333', '일반사용자')
    assert q1('SELECT COUNT(*) AS c FROM visit_visits')['c'] == 0, 'visit_visits 가 비어 있어야 해요'

    # ── 1) 관리자 인증 ──
    print('\n[1] 관리자 인증')
    st, js = req('GET', '/api/admin/visits?days=7')
    check('비로그인 401', st == 401, f'{st} {js}')
    st, js = req('GET', '/api/admin/visits?days=7', token=other['token'])
    check('비관리자 403', st == 403, f'{st} {js}')

    # ── 2) 수집 검증 ──
    print('\n[2] POST /api/visit 검증')
    st, js = req('POST', '/api/visit', {'t': 'pv', 'vid': 'a' * 24, 'path': '/'})
    check('sid 없음 400', st == 400 and js.get('code') == 'bad_request', f'{st} {js}')
    st, js = req('POST', '/api/visit', {'t': 'pv', 'sid': 'short', 'vid': 'a' * 24, 'path': '/'})
    check('sid 형식 오류 400', st == 400, f'{st} {js}')
    st, js = req('POST', '/api/visit', {'t': 'pv', 'sid': 'a' * 24, 'vid': 'b' * 24, 'path': ''})
    check('path 없음 400', st == 400, f'{st} {js}')
    st, js = req('POST', '/api/visit', '{not-json', ctype='application/json')
    check('깨진 JSON 400', st == 400, f'{st} {js}')
    st, js = req('POST', '/api/visit', {'t': 'pv', 'sid': 'a' * 24, 'vid': 'b' * 24, 'path': '/', 'title': 'x' * 5000})
    check('본문 4KB 초과 400', st == 400, f'{st} {js}')

    # 봇 UA 는 기록하지 않는다
    st, js = pv('f' * 24, 'e' * 24, '/', ref='google.com', ua='Mozilla/5.0 (compatible; Googlebot/2.1)')
    check('봇 UA → recorded false', st == 200 and js.get('recorded') is False, f'{st} {js}')
    st, js = pv('f' * 24, 'e' * 24, '/', ua='Mozilla/5.0 HeadlessChrome/120')
    check('헤드리스 UA → recorded false', st == 200 and js.get('recorded') is False, f'{st} {js}')
    check('봇은 DB에 없음', q1('SELECT COUNT(*) AS c FROM visit_visits')['c'] == 0)

    # sendBeacon 은 text/plain 으로 온다 — 받아야 한다
    st, js = req('POST', '/api/visit', json.dumps({'t': 'pv', 'sid': 'a1b2c3d4e5f60718', 'vid': 'b1b2c3d4e5f60718', 'path': '/tools'}), ctype='text/plain')
    check('Content-Type text/plain 도 200', st == 200 and js.get('recorded') is True and (js.get('id') or 0) > 0, f'{st} {js}')
    q('DELETE FROM visit_visits')
    check('정리 후 빈 테이블', q1('SELECT COUNT(*) AS c FROM visit_visits')['c'] == 0)

    # ── 3) 핵심 데이터: 5세션 · 4방문자 · 7페이지뷰 · 체류 54초 ──
    print('\n[3] 핵심 데이터 — 5세션 · 4방문자 · 7페이지뷰 · 체류 54초')
    v1, v2, v3, v4 = '1111111111111111', '2222222222222222', '3333333333333333', '4444444444444444'
    s1, s2, s3, s4, s5 = 'a111111111111111', 'a222222222222222', 'a333333333333333', 'a444444444444444', 'a555555555555555'

    # 세션 1 — 직접 유입, 홈 → 커뮤니티 탭 (12초 + 8초 = 20초)
    st, r1 = pv(s1, v1, '/')
    check('pv1 200 · id', st == 200 and r1.get('recorded') and r1.get('id'), f'{st} {r1}')
    st, js = dwell(r1['id'], s1, 12000)
    check('체류 12초 200', st == 200 and js.get('updated') is True, f'{st} {js}')
    st, r2 = pv(s1, v1, '/view/community')
    check('pv2 200', st == 200 and r2.get('id'), f'{st} {r2}')
    st, js = dwell(r2['id'], s1, 8000)
    check('체류 8초', st == 200 and js.get('updated') is True, f'{st} {js}')

    # 세션 2 — google 검색 + UTM, 앱 홈 → 구인구직 (5초 + 5초)
    st, r3 = pv(s2, v1, '/app/home', ref='www.google.com', utm={'source': 'google', 'medium': 'cpc', 'campaign': 'winter'})
    check('pv3 200', st == 200 and r3.get('id'), f'{st} {r3}')
    dwell(r3['id'], s2, 5000)
    st, r4 = pv(s2, v1, '/app/jobs', ref='naver.com', utm={'source': 'should-ignore'})
    check('pv4 200', st == 200 and r4.get('id'), f'{st} {r4}')
    dwell(r4['id'], s2, 5000)

    # 세션 3 — instagram SNS + UTM, 홈 (3초)
    st, r5 = pv(s3, v2, '/', ref='instagram.com', utm={'source': 'instagram', 'medium': 'social', 'campaign': 'reels'})
    check('pv5 200', st == 200 and r5.get('id'), f'{st} {r5}')
    dwell(r5['id'], s3, 3000)

    # 세션 4 — 외부 블로그 링크, 견적 스튜디오 (21초)
    st, r6 = pv(s4, v3, '/quote', ref='blog.example.com')
    check('pv6 200', st == 200 and r6.get('id'), f'{st} {r6}')
    dwell(r6['id'], s4, 21000)

    # 세션 5 — 사이트 내 이동(laim.co.kr), 현장 도구 (체류 없음)
    st, r7 = pv(s5, v4, '/tools', ref='laim.co.kr')
    check('pv7 200', st == 200 and r7.get('id'), f'{st} {r7}')

    # 저장 상태 — 원본 IP 없음 · 익명 ID 만 · 유입 분류
    rows = q('SELECT * FROM visit_visits ORDER BY id ASC')
    check('7행 저장', len(rows) == 7, len(rows))
    rowmap = {r['id']: r for r in rows}
    check('세션1 첫 행 직접 방문', rowmap[r1['id']]['is_entry'] == 1 and rowmap[r1['id']]['ref_kind'] == 'direct' and rowmap[r1['id']]['ref_host'] == '', rowmap[r1['id']])
    check('세션1 두 번째 행 내부 이동 · is_entry 0', rowmap[r2['id']]['is_entry'] == 0 and rowmap[r2['id']]['ref_kind'] == 'internal', rowmap[r2['id']])
    check('세션2 유입 검색 · google.com · UTM', rowmap[r3['id']]['ref_kind'] == 'search' and rowmap[r3['id']]['ref_host'] == 'google.com' and rowmap[r3['id']]['utm_source'] == 'google' and rowmap[r3['id']]['utm_medium'] == 'cpc' and rowmap[r3['id']]['utm_campaign'] == 'winter', rowmap[r3['id']])
    check('세션2 두 번째 행은 UTM · 호스트 비움', rowmap[r4['id']]['utm_source'] == '' and rowmap[r4['id']]['ref_host'] == '' and rowmap[r4['id']]['is_entry'] == 0, rowmap[r4['id']])
    check('세션3 SNS', rowmap[r5['id']]['ref_kind'] == 'sns' and rowmap[r5['id']]['utm_source'] == 'instagram', rowmap[r5['id']])
    check('세션4 외부 링크', rowmap[r6['id']]['ref_kind'] == 'link' and rowmap[r6['id']]['ref_host'] == 'blog.example.com', rowmap[r6['id']])
    check('세션5 내부 이동', rowmap[r7['id']]['ref_kind'] == 'internal', rowmap[r7['id']])
    check('플랫폼 web/app/quote/tools', rowmap[r1['id']]['platform'] == 'web' and rowmap[r3['id']]['platform'] == 'app' and rowmap[r6['id']]['platform'] == 'quote' and rowmap[r7['id']]['platform'] == 'tools',
          [rowmap[x['id']]['platform'] for x in [r1, r3, r6, r7]])
    raw_dump = json.dumps(rows)
    check('원본 IP(127.0.0.1 · unknown 문자열) 저장 안 함', '127.0.0.1' not in raw_dump and '"unknown"' not in raw_dump)
    check('ip_hash 는 40자리 해시', len(rowmap[r1['id']]['ip_hash']) == 40, rowmap[r1['id']]['ip_hash'])
    check('회원 정보 컬럼 없음(개인정보 미연결)', 'user_id' not in rowmap[r1['id']] and 'phone' not in rowmap[r1['id']])

    # ── 5) 체류 — 최댓값 · 다른 세션 불가 · 상한 ──
    print('\n[5] 체류 시간 규칙')
    st, js = dwell(r1['id'], s1, 5000)
    check('작은 값은 무시(12초 유지)', st == 200 and q1('SELECT duration_ms AS d FROM visit_visits WHERE id = ?', (r1['id'],))['d'] == 12000, js)
    st, js = dwell(r1['id'], s1, 18000)
    check('큰 값이면 늘어남(18초)', st == 200 and q1('SELECT duration_ms AS d FROM visit_visits WHERE id = ?', (r1['id'],))['d'] == 18000, js)
    st, js = dwell(r1['id'], 'ffffffffffffffff', 999999)
    check('다른 세션 ID 로는 못 바꿈', st == 200 and q1('SELECT duration_ms AS d FROM visit_visits WHERE id = ?', (r1['id'],))['d'] == 18000, js)
    st, js = dwell(r1['id'], s1, 99999999)
    check('30분 상한(1800000)', q1('SELECT duration_ms AS d FROM visit_visits WHERE id = ?', (r1['id'],))['d'] == 1800000, js)
    st, js = dwell(r1['id'], s1, 0)
    check('d=0 → updated false', st == 200 and js.get('updated') is False, f'{st} {js}')
    st, js = dwell('abc', s1, 1000)
    check('id 형식 오류 400', st == 400, f'{st} {js}')
    st, js = dwell(r1['id'], '', 1000)
    check('dwell sid 없음 400', st == 400, f'{st} {js}')
    # 원래 값(12초)으로 되돌릴 수는 없다(최댓값만) — 통계 기대값이 달라지므로 18초로 맞춰 둔다
    q('UPDATE visit_visits SET duration_ms = 12000 WHERE id = ?', (r1['id'],))

    # ── 6) 경로 정규화 ──
    print('\n[6] 경로 정규화')
    norm_cases = [
        ('/app/job/abc123?x=1', '/app/job/:id'),
        ('/app/applicants/job9', '/app/applicants/:jobId'),
        ('/app/room/room42', '/app/room/:roomId'),
        ('/app/terms/privacy', '/app/terms/:slug'),
        ('/s/tok_12345', '/s/:token'),
        ('/q/qid99', '/q/:id'),
    ]
    for i, (raw_path, want) in enumerate(norm_cases):
        sid = ('b%015d' % (i + 1))
        st, js = pv(sid, v4, raw_path)
        got = q1('SELECT path FROM visit_visits WHERE id = ?', (js.get('id'),))['path'] if st == 200 else None
        check(f'경로 {raw_path} → {want}', got == want, got)
    st, js = pv('b900000000000001', v4, '/quote/')
    check('끝 슬래시 제거 /quote/', q1('SELECT path FROM visit_visits WHERE id = ?', (js.get('id'),))['path'] == '/quote')
    st, js = pv('b900000000000002', v4, '/x/<script>alert(1)</script>')
    got_x = q1('SELECT path FROM visit_visits WHERE id = ?', (js.get('id'),))['path']
    check('위험 문자 제거(괄호·공백 없음)', got_x == '/x/scriptalert1/script' and '<' not in got_x and ' ' not in got_x, got_x)
    st, js = pv('b900000000000004', v4, '/', ref='https://www.YouTube.com/watch?v=1')
    host_got = q1('SELECT ref_host AS h, ref_kind AS k FROM visit_visits WHERE session_id = ?', ('b900000000000004',))
    check('유입 호스트 정리 — https://www.YouTube.com/watch?v=1 → youtube.com(SNS)', host_got['h'] == 'youtube.com' and host_got['k'] == 'sns', host_got)
    st, js = pv('b900000000000005', v4, '/', ref='blog.naver.com')
    got5 = q1('SELECT ref_kind AS k, ref_host AS h FROM visit_visits WHERE session_id = ?', ('b900000000000005',))
    check('blog.naver.com 은 검색이 아니라 외부 링크', got5['k'] == 'link' and got5['h'] == 'blog.naver.com', got5)

    # 경로 정규화로 늘어난 행 정리 — 기대값(핵심 7행)으로 되돌린다
    q("DELETE FROM visit_visits WHERE session_id LIKE 'b%'")
    check('정규화 테스트 행 정리 후 7행', q1('SELECT COUNT(*) AS c FROM visit_visits')['c'] == 7)

    # ── 4) 관리자 조회 API ──
    print('\n[4] GET /api/admin/visits — 숫자 확인')
    st, js = req('GET', '/api/admin/visits?days=7', token=admin['token'])
    check('200 ok', st == 200 and js.get('ok') is True, f'{st} {js}')
    sm = js.get('summary') or {}
    check('고유 방문자 4', sm.get('visitors') == 4, sm)
    check('세션 5', sm.get('sessions') == 5, sm)
    check('페이지뷰 7', sm.get('pageviews') == 7, sm)
    check('총 체류 54000ms', sm.get('totalDwellMs') == 54000, sm)
    check('세션당 평균 체류 10.8초', abs((sm.get('avgSessionSec') or 0) - 10.8) < 0.05, sm)
    check('페이지 평균 체류 9초', abs((sm.get('avgPageSec') or 0) - 9.0) < 0.05, sm)
    check('세션당 페이지뷰 1.4', abs((sm.get('pagesPerSession') or 0) - 1.4) < 0.05, sm)
    td = js.get('today') or {}
    check('오늘 = 같은 값', td.get('visitors') == 4 and td.get('sessions') == 5 and td.get('pageviews') == 7, td)
    daily = js.get('daily') or []
    check('daily 7칸 · 마지막이 오늘', len(daily) == 7 and daily[-1]['pageviews'] == 7 and daily[-1]['visitors'] == 4 and daily[-1]['sessions'] == 5 and daily[-1]['dwellMs'] == 54000, daily[-1])
    check('daily 과거는 0', all(x['pageviews'] == 0 for x in daily[:-1]), daily)
    hourly = js.get('hourly') or []
    check('hourly 24칸 · 합 7', len(hourly) == 24 and sum(h['pageviews'] for h in hourly) == 7, [h for h in hourly if h['pageviews']])
    pages = js.get('pages') or []
    pmap = {p['path']: p for p in pages}
    check('인기 페이지 — 홈 2회 · 평균 7.5초', pmap.get('/') and pmap['/']['views'] == 2 and abs(pmap['/']['avgSec'] - 7.5) < 0.05, pmap.get('/'))
    check('인기 페이지 — /quote 1회 · 21초', pmap.get('/quote') and pmap['/quote']['avgSec'] == 21, pmap.get('/quote'))
    check('인기 페이지 — /tools 체류 기록 없음(0)', pmap.get('/tools') and pmap['/tools']['avgSec'] == 0, pmap.get('/tools'))
    check('인기 페이지 — 한국어 label', pmap.get('/')['label'] == '홈 (웹)' and pmap.get('/app/home')['label'] == '앱 · 홈', [p['label'] for p in pages])
    entries = js.get('entryPages') or []
    emap = {e['path']: e['sessions'] for e in entries}
    check('첫 진입 페이지 — 홈 2 · 앱홈 1 · 견적 1 · 도구 1', emap.get('/') == 2 and emap.get('/app/home') == 1 and emap.get('/quote') == 1 and emap.get('/tools') == 1 and len(entries) == 4, entries)
    kinds = js.get('refKinds') or []
    kmap = {k['kind']: k for k in kinds}
    check('유입 유형 5종 각 1세션 · 20%', len(kinds) == 5 and all(kmap[k]['sessions'] == 1 and kmap[k]['share'] == 20 for k in ['direct', 'search', 'sns', 'link', 'internal']), kinds)
    check('유입 유형 한국어 라벨', kmap['search']['label'] == '검색' and kmap['direct']['label'] == '직접 방문', kinds)
    refs = js.get('referrers') or []
    rmap = {r['host']: r['sessions'] for r in refs}
    check('외부 호스트 — google · instagram · blog (내부 laim.co.kr 제외)', rmap == {'google.com': 1, 'instagram.com': 1, 'blog.example.com': 1}, refs)
    utm = js.get('utm') or []
    umap = {(u['source'], u['medium'], u['campaign']): u['sessions'] for u in utm}
    check('UTM — google/cpc/winter · instagram/social/reels', umap == {('google', 'cpc', 'winter'): 1, ('instagram', 'social', 'reels'): 1}, utm)
    plats = js.get('platforms') or []
    plmap = {p['platform']: p for p in plats}
    check('플랫폼 — web 3뷰(2세션) · app 2뷰 · quote 1뷰 · tools 1뷰', plmap['web']['pageviews'] == 3 and plmap['web']['sessions'] == 2 and plmap['app']['pageviews'] == 2 and plmap['quote']['pageviews'] == 1 and plmap['tools']['pageviews'] == 1, plats)
    recent = js.get('recent') or []
    check('최근 방문 7건 · 최신이 /tools', len(recent) == 7 and recent[0]['path'] == '/tools' and recent[0]['isEntry'] is True, recent[0])
    check('최근 방문에 익명 ID 없음(개인정보 비노출)', 'sessionId' not in recent[0] and 'visitorId' not in recent[0] and 'ipHash' not in recent[0], list(recent[0].keys()))
    check('최근 방문 — 세션1 두 번째 행은 이어서 본 화면 표시용 isEntry false', any(r['path'] == '/view/community' and r['isEntry'] is False for r in recent), recent[:3])

    st, js = req('GET', '/api/admin/visits?days=1', token=admin['token'])
    check('days=1 — daily 1칸 · 오늘 값', st == 200 and len(js.get('daily') or []) == 1 and js['daily'][0]['pageviews'] == 7, f'{st}')
    st, js = req('GET', '/api/admin/visits?days=30', token=admin['token'])
    check('days=30 — daily 30칸', st == 200 and len(js.get('daily') or []) == 30 and (js.get('summary') or {}).get('pageviews') == 7, f'{st}')
    st, js = req('GET', '/api/admin/visits?days=999', token=admin['token'])
    check('허용 밖 days → 7일', st == 200 and js.get('days') == 7, f'{st} {js.get("days")}')

    # ── 7) 현황판 지표 ──
    print('\n[7] /api/admin/stats 오늘 방문 지표')
    st, js = req('GET', '/api/admin/stats', token=admin['token'])
    stats = js.get('stats') or {}
    check('stats 200', st == 200 and js.get('ok') is True, f'{st}')
    check('visitsTodayVisitors 4 · Sessions 5 · Pageviews 7', stats.get('visitsTodayVisitors') == 4 and stats.get('visitsTodaySessions') == 5 and stats.get('visitsTodayPageviews') == 7,
          {k: stats.get(k) for k in ['visitsTodayVisitors', 'visitsTodaySessions', 'visitsTodayPageviews']})

    # ── 8) 남용 방지 ──
    print('\n[8] 남용 방지 — IP 해시당 1분 120 페이지뷰')
    q('DELETE FROM visit_visits')
    ok_all = True
    last_id = 0
    for i in range(120):
        sid = 'c%015d' % (i + 1)
        st, js = pv(sid, v4, '/')
        if st != 200 or not js.get('recorded'):
            ok_all = False
            print('   unexpected at', i + 1, st, js)
            break
        last_id = js.get('id') or last_id
    check('120 페이지뷰까지 200', ok_all and q1('SELECT COUNT(*) AS c FROM visit_visits')['c'] == 120)
    st, js = pv('c999999999999999', v4, '/')
    check('121번째 429 visit_rate_limited', st == 429 and js.get('code') == 'visit_rate_limited', f'{st} {js}')
    # 체류(dwell)는 페이지뷰 한도에 막히지 않는다
    st, js = dwell(last_id, 'c%015d' % 120, 4000)
    check('한도 뒤에도 체류 갱신은 200', st == 200 and js.get('updated') is True, f'{st} {js}')
    check('체류 반영됨', q1('SELECT duration_ms AS d FROM visit_visits WHERE id = ?', (last_id,))['d'] == 4000)

    print(f'\n결과: PASS {PASS} / FAIL {FAIL}')
    if FAILS:
        print('실패:')
        for f in FAILS:
            print('  -', f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
