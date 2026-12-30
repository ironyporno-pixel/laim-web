#!/usr/bin/env python3
"""3D 스캔 USDZ 원격 공유 링크(/api/scans/shares · /s/:token) 로컬 통합 검증

실행 (tests/scan-share-runlocal.sh 가 띄운다):
  SCAN_SHARE_TEST_BASE=http://127.0.0.1:8794 \\
  SCAN_SHARE_TEST_DB_DIR=/workspace/tmp/scan-share-persist/v3/d1/miniflare-D1DatabaseObject \\
  python3 tests/scan-share-api-test.py

검증: 인증(401) · 만들기 검증(400/413) · 소유자만(남의 토큰 404) · 조각 크기·순번 검증 ·
      조각 올리기(덮어쓰기 멱등) · complete(미완료 409 · 중복 200) · 공개 페이지 200/헤더/토큰/라벨/noindex ·
      공개 USDZ 200 (Content-Type · 바이트 일치) · Range 206 (앞·조각 경계·접미사·416) · HEAD ·
      목록(메타만) · 상세 · 삭제 → 페이지·파일 404 · D1 행 확인
"""
import glob
import json
import os
import random
import sqlite3
import sys
import urllib.error
import urllib.request

BASE = os.environ.get('SCAN_SHARE_TEST_BASE', 'http://127.0.0.1:8794')
DB_DIR = os.environ.get('SCAN_SHARE_TEST_DB_DIR', '')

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
            body = res.read()
            return res.status, body, dict(res.headers)
    except urllib.error.HTTPError as e:
        body = e.read()
        return e.code, body, dict(e.headers)


def hget(headers, key):
    for k, v in headers.items():
        if k.lower() == key.lower():
            return v
    return None


def db_path():
    files = sorted(glob.glob(os.path.join(DB_DIR, '*.sqlite')))
    if not files:
        raise RuntimeError('D1 sqlite not found under %s' % DB_DIR)
    return files[0]


def db_one(sql, params=()):
    con = sqlite3.connect(db_path(), timeout=15)
    try:
        return con.execute(sql, params).fetchone()
    finally:
        con.close()


def register(phone, name):
    st, js, _, _ = req('POST', '/api/auth/register', body={'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js and js.get('ok'), 'register failed: %s %s' % (st, js)
    row = db_one('SELECT id FROM users WHERE phone = ?', (phone,))
    return {'token': js['token'], 'id': row[0], 'name': name, 'phone': phone}


def upload_all(token, file_bytes, share_token):
    total = len(file_bytes)
    n = (total + CHUNK - 1) // CHUNK
    for seq in range(n):
        part = file_bytes[seq * CHUNK:(seq + 1) * CHUNK]
        st, _raw, _hdrs = raw_req('POST', '/api/scans/shares/%s/chunk?seq=%d' % (share_token, seq), data=part,
                               token=token, headers={'Content-Type': 'application/octet-stream'})
        if st != 200:
            raise AssertionError('chunk %d failed: %s %s' % (seq, st, _raw[:200]))
    return n


def main():
    A = register('01092000001', '공유하는사람')
    B = register('01092000002', '다른사람')

    # ── A. 인증 ──
    st, js, _, _ = req('GET', '/api/scans/shares')
    check('A1 로그인 없이 목록 → 401', st == 401 and js and js.get('code') == 'unauthorized', (st, js))
    st, js, _, _ = req('POST', '/api/scans/shares', body={'bytes': 1000})
    check('A2 로그인 없이 만들기 → 401', st == 401, (st, js))

    # ── B. 만들기 검증 ──
    st, js, _, _ = req('POST', '/api/scans/shares', body={'bytes': 0}, token=A['token'])
    check('B1 bytes 0 → 400', st == 400, (st, js))
    st, js, _, _ = req('POST', '/api/scans/shares', body={'bytes': 'abc'}, token=A['token'])
    check('B2 bytes 문자열 → 400', st == 400, (st, js))
    st, js, _, _ = req('POST', '/api/scans/shares', body={'bytes': 60 * 1024 * 1024 + 1}, token=A['token'])
    check('B3 60MB 초과 → 413 payload_too_large', st == 413 and js.get('code') == 'payload_too_large', (st, js))
    st, js, _, _ = req('POST', '/api/scans/shares', body={'bytes': 1.5}, token=A['token'])
    check('B4 bytes 소수 → 400', st == 400, (st, js))

    # ── C. 공유 1개 만들기: 2조각 + 마지막 짧은 조각 (1,585,000바이트) ──
    rng = random.Random(20261230)
    data1 = rng.randbytes(CHUNK * 2 + 12345)
    total1 = len(data1)
    st, js, _, _ = req('POST', '/api/scans/shares', body={'bytes': total1, 'label': '  잠실 17평 거실  '}, token=A['token'])
    ok = st == 201 and js and js.get('ok') and isinstance(js.get('token'), str) and len(js['token']) == 32
    check('C1 만들기 201 · 토큰 32자리 hex', ok and all(c in '0123456789abcdef' for c in js['token']), (st, js))
    tok1 = js['token']
    check('C2 응답 url = https://laim.co.kr/s/<token>', js.get('url') == 'https://laim.co.kr/s/' + tok1, js.get('url'))
    check('C3 chunk_bytes 786432 · total_chunks 3 · label 정리', js.get('chunk_bytes') == CHUNK and js.get('total_chunks') == 3 and js.get('label') == '잠실 17평 거실', js)
    check('C4 owner_user_id 는 응답에 없음', 'owner_user_id' not in js and 'owner' not in js, list(js.keys()))

    # 아직 올리기 전 상태
    st, js, _, _ = req('GET', '/api/scans/shares/' + tok1, token=A['token'])
    check('C5 내 공유 상세 · state open · 0조각', st == 200 and js['share']['state'] == 'open' and js['share']['received_chunks'] == 0, (st, js))
    st, body, hdrs = raw_req('GET', '/s/' + tok1)
    check('C6 마감 전 페이지 → 404 안내 HTML', st == 404 and 'text/html' in (hget(hdrs, 'content-type') or ''), (st, hget(hdrs, 'content-type')))
    st, body, hdrs = raw_req('GET', '/s/%s/model.usdz' % tok1)
    check('C7 마감 전 파일 → 404', st == 404, st)

    # ── D. 소유자만 ──
    st, _raw, _hdrs = raw_req('POST', '/api/scans/shares/%s/chunk?seq=0' % tok1, data=data1[:CHUNK], token=B['token'], headers={'Content-Type': 'application/octet-stream'})
    check('D1 남이 조각 올리기 → 404', st == 404, st)
    st, js, _, _ = req('POST', '/api/scans/shares/%s/complete' % tok1, token=B['token'])
    check('D2 남이 마감 → 404', st == 404, st)
    st, js, _, _ = req('DELETE', '/api/scans/shares/' + tok1, token=B['token'])
    check('D3 남이 삭제 → 404', st == 404, st)
    st, js, _, _ = req('GET', '/api/scans/shares/' + tok1, token=B['token'])
    check('D4 남이 상세 → 404', st == 404, st)
    st, js, _, _ = req('GET', '/api/scans/shares', token=B['token'])
    check('D5 남의 목록 0건', st == 200 and js.get('count') == 0, (st, js))

    # ── E. 조각 검증 ──
    st, _raw, _hdrs = raw_req('POST', '/api/scans/shares/%s/chunk?seq=9' % tok1, data=data1[:CHUNK], token=A['token'], headers={'Content-Type': 'application/octet-stream'})
    check('E1 seq 범위 밖 → 400', st == 400, (st, _raw[:200]))
    st, _raw, _hdrs = raw_req('POST', '/api/scans/shares/%s/chunk' % tok1, data=data1[:CHUNK], token=A['token'], headers={'Content-Type': 'application/octet-stream'})
    check('E2 seq 없음 → 400', st == 400, (st, _raw[:200]))
    st, _raw, _hdrs = raw_req('POST', '/api/scans/shares/%s/chunk?seq=0' % tok1, data=data1[:100], token=A['token'], headers={'Content-Type': 'application/octet-stream'})
    check('E3 조각 크기 틀림 → 400', st == 400, (st, _raw[:200]))
    st, _raw, _hdrs = raw_req('POST', '/api/scans/shares/%s/chunk?seq=2' % tok1, data=data1[CHUNK * 2:CHUNK * 2 + 100], token=A['token'], headers={'Content-Type': 'application/octet-stream'})
    check('E4 마지막 조각도 모자라면 400', st == 400, (st, _raw[:200]))

    # ── F. 올리기 · 멱등 · 미완료 마감 ──
    st, _raw, _hdrs = raw_req('POST', '/api/scans/shares/%s/chunk?seq=0' % tok1, data=data1[:CHUNK], token=A['token'], headers={'Content-Type': 'application/octet-stream'})
    j0 = json.loads(_raw)
    check('F1 seq 0 업로드 200 · 1조각', st == 200 and j0.get('received_chunks') == 1 and j0.get('received_bytes') == CHUNK, (st, j0))
    # 같은 seq 다시 — 덮어쓰기(멱등)
    st, _raw, _hdrs = raw_req('POST', '/api/scans/shares/%s/chunk?seq=0' % tok1, data=data1[:CHUNK], token=A['token'], headers={'Content-Type': 'application/octet-stream'})
    j0b = json.loads(_raw)
    check('F2 같은 조각 다시 → 200 · 조각 수 그대로 1', st == 200 and j0b.get('received_chunks') == 1 and j0b.get('received_bytes') == CHUNK, (st, j0b))
    st, js, _, _ = req('POST', '/api/scans/shares/%s/complete' % tok1, token=A['token'])
    check('F3 조각 모자란데 마감 → 409 share_incomplete', st == 409 and js.get('code') == 'share_incomplete', (st, js))
    for seq in (1, 2):
        st, _raw, _hdrs = raw_req('POST', '/api/scans/shares/%s/chunk?seq=%d' % (tok1, seq), data=data1[seq * CHUNK:(seq + 1) * CHUNK], token=A['token'], headers={'Content-Type': 'application/octet-stream'})
        jj = json.loads(_raw)
        check('F4 seq %d 업로드 200' % seq, st == 200 and jj.get('received_chunks') == seq + 1, (st, jj))
    st, js, _, _ = req('POST', '/api/scans/shares/%s/complete' % tok1, token=A['token'])
    check('F5 마감 200 · url', st == 200 and js.get('ok') and js.get('url') == 'https://laim.co.kr/s/' + tok1 and js.get('bytes') == total1, (st, js))
    st, js, _, _ = req('POST', '/api/scans/shares/%s/complete' % tok1, token=A['token'])
    check('F6 중복 마감 200 already', st == 200 and js.get('already') is True, (st, js))
    st, _raw, _hdrs = raw_req('POST', '/api/scans/shares/%s/chunk?seq=0' % tok1, data=data1[:CHUNK], token=A['token'], headers={'Content-Type': 'application/octet-stream'})
    check('F7 마감 뒤 조각 → 409 share_closed', st == 409, (st, _raw[:200]))

    # ── G. 공개 페이지 (토큰만 · 로그인 없음) ──
    st, body, hdrs = raw_req('GET', '/s/' + tok1)
    html = body.decode('utf-8', 'replace')
    check('G1 공개 페이지 200 · text/html', st == 200 and 'text/html' in (hget(hdrs, 'content-type') or ''), (st, hget(hdrs, 'content-type')))
    check('G2 noindex · no-referrer · no-store 헤더', 'noindex' in (hget(hdrs, 'x-robots-tag') or '') and hget(hdrs, 'referrer-policy') == 'no-referrer' and 'no-store' in (hget(hdrs, 'cache-control') or ''), (hget(hdrs, 'x-robots-tag'), hget(hdrs, 'referrer-policy')))
    check('G3 AR Quick Look rel=ar 링크에 이 토큰 파일 주소', ('rel="ar"' in html) and ('/s/%s/model.usdz' % tok1) in html, '')
    check('G3b 포스터 이미지 경로·CSP 헤더', ('/img/scan-ar-poster.svg' in html) and ("default-src 'none'" in (hget(hdrs, 'content-security-policy') or '')), hget(hdrs, 'content-security-policy'))
    st, body, hdrs = raw_req('GET', '/img/scan-ar-poster.svg')
    check('G3c AR 포스터 SVG 200 · image/svg+xml', st == 200 and 'image/svg' in (hget(hdrs, 'content-type') or '') and b'<svg' in body, (st, hget(hdrs, 'content-type')))
    check('G4 라벨 표시', '잠실 17평 거실' in html, '')
    check('G5 사용자 이름·전화번호·owner id 미노출', A['name'] not in html and A['phone'] not in html and A['id'] not in html, '')
    # 조회수 증가
    views = db_one('SELECT views FROM scan_shares WHERE token = ?', (tok1,))[0]
    check('G6 페이지 조회수 증가', views >= 1, views)
    st, body, hdrs = raw_req('GET', '/s/' + 'f' * 32)
    check('G7 없는 토큰 페이지 → 404 안내', st == 404 and b'noindex' in body, st)
    st, body, hdrs = raw_req('GET', '/s/not-a-token')
    check('G8 형식이 틀린 토큰 → 404', st == 404, st)
    st, body, hdrs = raw_req('GET', '/s/%s/other.bin' % tok1)
    check('G9 다른 파일 이름 → 404', st == 404, st)

    # ── H. 공개 USDZ ──
    st, body, hdrs = raw_req('GET', '/s/%s/model.usdz' % tok1)
    check('H1 USDZ 200 · model/vnd.usdz+zip', st == 200 and hget(hdrs, 'content-type') == 'model/vnd.usdz+zip', (st, hget(hdrs, 'content-type')))
    check('H2 전체 바이트 일치 (%d 바이트)' % total1, body == data1, (len(body), total1))
    check('H3 Content-Length · Accept-Ranges · no-store', hget(hdrs, 'content-length') == str(total1) and hget(hdrs, 'accept-ranges') == 'bytes' and 'no-store' in (hget(hdrs, 'cache-control') or ''), (hget(hdrs, 'content-length'), hget(hdrs, 'accept-ranges')))
    check('H4 Content-Disposition inline usdz · noindex', 'usdz' in (hget(hdrs, 'content-disposition') or '') and 'noindex' in (hget(hdrs, 'x-robots-tag') or ''), hget(hdrs, 'content-disposition'))

    # Range — 앞부분
    st, body, hdrs = raw_req('GET', '/s/%s/model.usdz' % tok1, headers={'Range': 'bytes=0-99'})
    check('H5 Range 0-99 → 206 · 100바이트 일치', st == 206 and body == data1[:100] and hget(hdrs, 'content-range') == 'bytes 0-99/%d' % total1 and hget(hdrs, 'content-length') == '100', (st, hget(hdrs, 'content-range')))
    # Range — 조각 경계를 걸친 구간
    s = CHUNK - 50
    e = CHUNK + 49
    st, body, hdrs = raw_req('GET', '/s/%s/model.usdz' % tok1, headers={'Range': 'bytes=%d-%d' % (s, e)})
    check('H6 조각 경계 걸친 Range → 206 · 바이트 일치', st == 206 and body == data1[s:e + 1] and len(body) == 100, (st, len(body)))
    # Range — 마지막 조각 안쪽 · 끝까지
    st, body, hdrs = raw_req('GET', '/s/%s/model.usdz' % tok1, headers={'Range': 'bytes=%d-' % (CHUNK * 2)})
    check('H7 마지막 조각 Range(열린 끝) → 206 · 일치', st == 206 and body == data1[CHUNK * 2:] and hget(hdrs, 'content-range') == 'bytes %d-%d/%d' % (CHUNK * 2, total1 - 1, total1), (st, len(body)))
    # Range — 접미사
    st, body, hdrs = raw_req('GET', '/s/%s/model.usdz' % tok1, headers={'Range': 'bytes=-77'})
    check('H8 접미사 Range(-77) → 206 · 마지막 77바이트', st == 206 and body == data1[-77:], (st, len(body)))
    # Range — 범위 밖
    st, body, hdrs = raw_req('GET', '/s/%s/model.usdz' % tok1, headers={'Range': 'bytes=%d-' % total1})
    check('H9 범위 밖 Range → 416 · Content-Range */total', st == 416 and hget(hdrs, 'content-range') == 'bytes */%d' % total1, (st, hget(hdrs, 'content-range')))
    # HEAD
    st, body, hdrs = raw_req('HEAD', '/s/%s/model.usdz' % tok1)
    check('H10 HEAD 200 · Content-Length · 빈 본문', st == 200 and hget(hdrs, 'content-length') == str(total1) and body == b'', (st, hget(hdrs, 'content-length')))
    # 없는 토큰 파일
    st, body, hdrs = raw_req('GET', '/s/%s/model.usdz' % ('e' * 32))
    check('H11 없는 토큰 파일 → 404', st == 404, st)

    # ── I. 목록 · 메타 (비밀 정보 미노출) ──
    st, js, _, _ = req('GET', '/api/scans/shares', token=A['token'])
    item = (js or {}).get('items', [{}])[0]
    check('I1 목록 1건 · state ready · url', st == 200 and js.get('count') == 1 and item.get('state') == 'ready' and item.get('url') == 'https://laim.co.kr/s/' + tok1, (st, js))
    check('I2 목록에 owner·조각 데이터 없음', 'owner_user_id' not in item and 'data' not in item and 'chunks' in item, list(item.keys()))
    check('I3 D1 조각 3행 · 합계 바이트', db_one('SELECT COUNT(*) FROM scan_share_chunks WHERE token = ?', (tok1,))[0] == 3 and db_one('SELECT SUM(bytes) FROM scan_share_chunks WHERE token = ?', (tok1,))[0] == total1, '')

    # ── J. 두 번째 공유(라벨 없음 · 1조각) · 토큰 중복 없음 ──
    data2 = rng.randbytes(1000)
    tokens = []
    for i in range(5):
        st, js, _, _ = req('POST', '/api/scans/shares', body={'bytes': len(data2)}, token=A['token'])
        tokens.append(js.get('token'))
    check('J1 토큰 5개 모두 서로 다름 · 32자리', len(set(tokens)) == 5 and all(len(t) == 32 for t in tokens), tokens)
    tok2 = tokens[0]
    check('J2 라벨 없는 공유 label 빈 문자열 · total_chunks 1', js.get('label') == '' and js.get('total_chunks') == 1, js)
    n2 = upload_all(A['token'], data2, tok2)
    st, js, _, _ = req('POST', '/api/scans/shares/%s/complete' % tok2, token=A['token'])
    check('J3 1조각 공유 마감 200', st == 200 and js.get('ok'), (st, js))
    st, body, hdrs = raw_req('GET', '/s/' + tok2)
    html2 = body.decode('utf-8', 'replace')
    check('J4 라벨 없는 페이지는 기본 제목 "라임 3D 스캔"', st == 200 and '라임 3D 스캔' in html2 and '잠실' not in html2, st)
    st, body, hdrs = raw_req('GET', '/s/%s/model.usdz' % tok2)
    check('J5 1조각 파일 일치', st == 200 and body == data2, (st, len(body)))

    # ── K. 삭제 ──
    st, js, _, _ = req('DELETE', '/api/scans/shares/' + tok1, token=A['token'])
    check('K1 소유자 삭제 200', st == 200 and js.get('deleted') is True, (st, js))
    st, body, hdrs = raw_req('GET', '/s/' + tok1)
    check('K2 삭제 뒤 페이지 404', st == 404, st)
    st, body, hdrs = raw_req('GET', '/s/%s/model.usdz' % tok1)
    check('K3 삭제 뒤 파일 404', st == 404, st)
    check('K4 D1 조각 0행 · 공유 0행', db_one('SELECT COUNT(*) FROM scan_share_chunks WHERE token = ?', (tok1,))[0] == 0 and db_one('SELECT COUNT(*) FROM scan_shares WHERE token = ?', (tok1,))[0] == 0, '')
    st, js, _, _ = req('DELETE', '/api/scans/shares/' + tok1, token=A['token'])
    check('K5 이미 지운 링크 삭제 → 404', st == 404, st)
    st, js, _, _ = req('GET', '/api/scans/shares', token=A['token'])
    check('K6 남은 목록 5건(토큰 5개)', st == 200 and js.get('count') == 5, (st, js.get('count') if js else None))

    # 정리 — 남은 공유 지우기
    for t in tokens[1:]:
        req('DELETE', '/api/scans/shares/' + t, token=A['token'])

    ok = sum(1 for _, c in RESULTS if c)
    print('\n%d/%d passed' % (ok, len(RESULTS)))
    sys.exit(0 if ok == len(RESULTS) else 1)


if __name__ == '__main__':
    main()
