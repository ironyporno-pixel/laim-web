#!/usr/bin/env python3
"""자동 로드뷰 투어 원격 공유(/api/scans/tours · /s/:token 360 뷰어) 로컬 통합 검증"""
import glob
import json
import os
import sqlite3
import urllib.error
import urllib.request

BASE = os.environ.get('TOUR_SHARE_TEST_BASE', 'http://127.0.0.1:8796')
DB_DIR = os.environ.get('TOUR_SHARE_TEST_DB_DIR', '')
RESULTS = []
CHUNK = 786432


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ((' :: ' + str(detail)[:400]) if detail != '' else ''))


def req(method, path, body=None, token=None):
    h = {'Accept': 'application/json'}
    data = None
    if body is not None:
        data = json.dumps(body).encode('utf-8')
        h['Content-Type'] = 'application/json'
    if token:
        h['Authorization'] = 'Bearer ' + token
    r = urllib.request.Request(BASE + path, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=60) as res:
            raw = res.read()
            try:
                parsed = json.loads(raw.decode('utf-8')) if raw else None
            except Exception:
                parsed = None
            return res.status, parsed, dict(res.headers), raw
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            parsed = json.loads(raw.decode('utf-8')) if raw else None
        except Exception:
            parsed = None
        return e.code, parsed, dict(e.headers), raw


def raw_req(method, path, data=None, token=None, headers=None):
    h = {'Accept': '*/*'}
    if headers:
        h.update(headers)
    if token:
        h['Authorization'] = 'Bearer ' + token
    r = urllib.request.Request(BASE + path, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=120) as res:
            return res.status, res.read(), dict(res.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers)


def db_one(sql, params=()):
    files = sorted(glob.glob(os.path.join(DB_DIR, '*.sqlite')))
    con = sqlite3.connect(files[0], timeout=15)
    try:
        return con.execute(sql, params).fetchone()
    finally:
        con.close()


def register(phone, name):
    st, js, _, _ = req('POST', '/api/auth/register', body={'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js and js.get('ok'), 'register failed: %s %s' % (st, js)
    row = db_one('SELECT id FROM users WHERE phone = ?', (phone,))
    return {'token': js['token'], 'id': row[0]}


def photo_bytes(seed, n):
    return bytes((seed * 37 + i * 13) % 251 for i in range(n))


def main():
    A = register('01093000001', '로드뷰만드는사람')
    B = register('01093000002', '다른사람')
    p0 = photo_bytes(1, 5000)
    p1 = photo_bytes(2, CHUNK + 2048)  # 두 조각
    manifest = {
        'v': 1,
        'title': '자동 로드뷰 데모',
        'spots': [
            {'name': '지점 1', 'bytes': len(p0), 'links': [{'to': 1, 'yaw': 0, 'label': '지점 2'}]},
            {'name': '지점 2', 'bytes': len(p1), 'links': [{'to': 0, 'yaw': 180, 'label': '지점 1'}]},
        ],
    }

    st, js, _, _ = req('POST', '/api/scans/tours', body={'label': 'x', 'manifest': manifest})
    check('A1 로그인 없이 만들기 → 401', st == 401, (st, js))
    st, js, _, _ = req('GET', '/api/scans/tours')
    check('A2 로그인 없이 목록 → 401', st == 401, (st, js))

    st, js, _, _ = req('POST', '/api/scans/tours', body={'label': 'x', 'manifest': {'v': 1, 'spots': []}}, token=A['token'])
    check('B1 빈 manifest → 400', st == 400, (st, js))
    bad = json.loads(json.dumps(manifest))
    bad['spots'][0]['bytes'] = -1
    st, js, _, _ = req('POST', '/api/scans/tours', body={'label': 'x', 'manifest': bad}, token=A['token'])
    check('B2 사진 크기 이상 → 400', st == 400, (st, js))

    st, js, _, _ = req('POST', '/api/scans/tours', body={'label': '  자동 로드뷰 데모  ', 'manifest': manifest}, token=A['token'])
    ok = st == 201 and js and js.get('ok') and isinstance(js.get('token'), str) and len(js['token']) == 32
    check('C1 만들기 201 · 토큰 32자리 hex', ok, (st, js))
    tok = js['token']
    check('C2 응답 url · chunk_bytes', js.get('url') == 'https://laim.co.kr/s/' + tok and js.get('chunk_bytes') == CHUNK, js)

    # 남의 토큰 → 404
    st, _body, _hdr = raw_req('POST', '/api/scans/tours/%s/photo?i=0&seq=0' % tok, data=p0, token=B['token'], headers={'Content-Type': 'application/octet-stream'})
    check('D1 남이 올리기 → 404', st == 404, st)
    st, js, _, _ = req('DELETE', '/api/scans/tours/%s' % tok, token=B['token'])
    check('D2 남이 삭제 → 404', st == 404, st)
    st, _, _ = raw_req('GET', '/s/%s' % tok)
    check('D3 아직 open 이면 페이지 404', st == 404, st)

    # 조각 크기 검증
    st, _, _ = raw_req('POST', '/api/scans/tours/%s/photo?i=0&seq=0' % tok, data=p0[:-1], token=A['token'], headers={'Content-Type': 'application/octet-stream'})
    check('E1 조각 크기 틀림 → 400', st == 400, st)
    st, _, _ = raw_req('POST', '/api/scans/tours/%s/photo?i=5&seq=0' % tok, data=p0, token=A['token'], headers={'Content-Type': 'application/octet-stream'})
    check('E2 없는 지점 번호 → 400', st == 400, st)

    # 올리기
    st, _, _ = raw_req('POST', '/api/scans/tours/%s/photo?i=0&seq=0' % tok, data=p0, token=A['token'], headers={'Content-Type': 'application/octet-stream'})
    check('F1 지점0 올리기 200', st == 200, st)
    st, js, _, _ = req('POST', '/api/scans/tours/%s/complete' % tok, body={}, token=A['token'])
    check('F2 모자란 채 마감 → 409 share_incomplete', st == 409 and js and js.get('code') == 'share_incomplete', (st, js))
    for seq, part in enumerate([p1[:CHUNK], p1[CHUNK:]]):
        st, _, _ = raw_req('POST', '/api/scans/tours/%s/photo?i=1&seq=%d' % (tok, seq), data=part, token=A['token'], headers={'Content-Type': 'application/octet-stream'})
        check('F3 지점1 조각%d 200' % seq, st == 200, st)
    st, js, _, _ = req('POST', '/api/scans/tours/%s/complete' % tok, body={}, token=A['token'])
    check('F4 마감 200 · url', st == 200 and js and js.get('ok') and js.get('url') == 'https://laim.co.kr/s/' + tok, (st, js))
    st, js, _, _ = req('POST', '/api/scans/tours/%s/complete' % tok, body={}, token=A['token'])
    check('F5 중복 마감 200 already', st == 200 and js and js.get('already') is True, (st, js))

    # 공개 페이지·데이터
    st, body, hdrs = raw_req('GET', '/s/%s' % tok)
    html = body.decode('utf-8', 'ignore')
    check('G1 투어 페이지 200 · HTML', st == 200 and 'text/html' in hdrs.get('Content-Type', ''), (st, hdrs.get('Content-Type')))
    check('G2 Pannellum · 뷰어 스크립트 · 제목', '/vendor/pannellum/pannellum.js' in html and 'pannellum.viewer' in html and '자동 로드뷰 데모' in html, '')
    check('G3 장면 2개 · 핫스팟 yaw(Pannellum：방위−180 · 도착 방향 targetYaw)', '"s0"' in html and '"s1"' in html and '"targetYaw":-180' in html and '"targetYaw":0' in html and '"yaw":-180' in html, '')
    check('G4 noindex 헤더', 'noindex' in hdrs.get('X-Robots-Tag', ''), hdrs.get('X-Robots-Tag'))
    st, body, hdrs = raw_req('GET', '/vendor/pannellum/pannellum.js')
    check('G5 Pannellum 파일 200', st == 200 and b'libpannellum' in body, st)
    st, body, hdrs = raw_req('GET', '/vendor/pannellum/pannellum.css')
    check('G6 Pannellum CSS 200', st == 200 and b'pnlm-hotspot' in body, st)

    st, js, _, _ = req('GET', '/s/%s/tour.json' % tok)
    check('H1 tour.json manifest 일치', st == 200 and js and js.get('title') == '자동 로드뷰 데모' and len(js.get('spots', [])) == 2 and js['spots'][1]['links'][0]['yaw'] == 180, (st, js))

    st, body, hdrs = raw_req('GET', '/s/%s/p/0' % tok)
    check('H2 사진0 바이트 일치 · image/jpeg', st == 200 and body == p0 and hdrs.get('Content-Type') == 'image/jpeg', (st, len(body), hdrs.get('Content-Type')))
    st, body, hdrs = raw_req('GET', '/s/%s/p/1' % tok)
    check('H3 사진1(두 조각) 바이트 일치', st == 200 and body == p1, (st, len(body), len(p1)))
    st, _, _ = raw_req('GET', '/s/%s/p/2' % tok)
    check('H4 없는 지점 사진 → 404', st == 404, st)

    st, js, _, _ = req('GET', '/api/scans/tours', token=A['token'])
    check('I1 목록에 표시', st == 200 and js.get('count') == 1 and js['items'][0]['token'] == tok and js['items'][0]['spots'] == 2, (st, js))

    st, js, _, _ = req('DELETE', '/api/scans/tours/%s' % tok, token=A['token'])
    check('I2 삭제 200', st == 200 and js and js.get('deleted') is True, (st, js))
    st, _, _ = raw_req('GET', '/s/%s' % tok)
    check('I3 삭제 후 페이지 404', st == 404, st)
    st, _, _ = raw_req('GET', '/s/%s/p/0' % tok)
    check('I4 삭제 후 사진 404', st == 404, st)

    passed = sum(1 for _, ok in RESULTS if ok)
    print('\n%d/%d PASS' % (passed, len(RESULTS)))
    raise SystemExit(0 if passed == len(RESULTS) else 1)


if __name__ == '__main__':
    main()
