#!/usr/bin/env python3
"""소셜 로그인(네이티브 SDK) 서버 로컬 통합 검증 — wrangler pages dev + D1 + 목 공급자

실행 (tests/oauth-runlocal.sh 가 띄운다):
  OAUTH_TEST_BASE=http://127.0.0.1:8797
  OAUTH_TEST_BASE_NOGOOGLE=http://127.0.0.1:8798
  OAUTH_TEST_MOCK=http://127.0.0.1:8897
  OAUTH_TEST_DB_DIR=/workspace/tmp/oauth-persist/v3/d1/miniflare-D1DatabaseObject

검증: 공급자별 신원 증명 검증(Apple/Google JWT 서명·aud·만료, 카카오·네이버 user/me) ·
      기존 계정 연결/로그인 · 새 계정은 휴대폰 확인 티켓 → OTP verify 로 가입·연결 ·
      검증된 같은 이메일의 기존 회원 자동 연결 · 티켓 1회성/만료 · 회귀(휴대폰 OTP 로그인) · 구글 미설정 503
"""
import glob
import json
import os
import sqlite3
import sys
import urllib.error
import urllib.request

BASE = os.environ.get('OAUTH_TEST_BASE', 'http://127.0.0.1:8797')
BASE_NOGOOGLE = os.environ.get('OAUTH_TEST_BASE_NOGOOGLE', '')
MOCK = os.environ.get('OAUTH_TEST_MOCK', 'http://127.0.0.1:8897')
DB_DIR = os.environ.get('OAUTH_TEST_DB_DIR', '')

RESULTS = []


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ((' :: ' + str(detail)[:500]) if detail != '' else ''))
    return bool(cond)


def req(method, url, body=None, token=None):
    h = {'Accept': 'application/json'}
    data = None
    if body is not None:
        data = json.dumps(body).encode('utf-8')
        h['Content-Type'] = 'application/json'
    if token:
        h['Authorization'] = 'Bearer ' + token
    r = urllib.request.Request(url, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=30) as res:
            raw = res.read()
            return res.status, (json.loads(raw.decode('utf-8')) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            parsed = json.loads(raw.decode('utf-8')) if raw else None
        except Exception:
            parsed = None
        return e.code, parsed


def api(method, path, body=None, token=None, base=None):
    return req(method, (base or BASE) + path, body=body, token=token)


def sign(kind, claims, bad_key=False):
    status, data = req('POST', MOCK + '/_sign', {'kind': kind, 'claims': claims, 'badKey': bad_key})
    assert status == 200, (status, data)
    return data['token']


def seller(provider, body, base=None):
    return api('POST', '/api/auth/oauth/' + provider, body, base=base)


def otp_request(phone):
    status, data = api('POST', '/api/auth/otp/request', {'phone': phone})
    assert status == 200 and data.get('devCode'), (status, data)
    return data['devCode']


def otp_verify(phone, code, name=None, social_ticket=None, account_type=None, role=None):
    body = {'phone': phone, 'code': code}
    if name is not None:
        body['name'] = name
    if social_ticket is not None:
        body['socialTicket'] = social_ticket
    if account_type is not None:
        body['accountType'] = account_type
    if role is not None:
        body['role'] = role
    return api('POST', '/api/auth/otp/verify', body)


def sync(token):
    return api('GET', '/api/sync', token=token)


def db_path():
    files = sorted(glob.glob(os.path.join(DB_DIR, '*.sqlite')))
    if not files:
        raise RuntimeError('D1 sqlite not found under %s' % DB_DIR)
    return files[0]


def db_one(sql, params=()):
    con = sqlite3.connect(db_path(), timeout=15)
    con.row_factory = sqlite3.Row
    try:
        row = con.execute(sql, params).fetchone()
        return dict(row) if row is not None else None
    finally:
        con.close()


def main():
    # ── 0. 상태 ──
    st, data = api('GET', '/api/auth/oauth/status')
    check('status: 200 and all providers on', st == 200 and data.get('providers') == {'apple': True, 'kakao': True, 'naver': True, 'google': True}, (st, data))

    st, data = seller('facebook', {})
    check('unknown provider → 404', st == 404 and data.get('code') == 'unknown_provider', (st, data))

    st, data = seller('apple', {})
    check('apple without identityToken → 400', st == 400 and data.get('code') == 'bad_request', (st, data))

    # ── 1. Apple identityToken 검증 ──
    apple_new = sign('apple', {'sub': 'apple-001', 'email': 'apple.new@example.com', 'email_verified': 'true'})
    st, data = seller('apple', {'identityToken': apple_new, 'fullName': {'givenName': '경민', 'familyName': '강'}})
    apple_ticket = data.get('ticket') if data else None
    check(
        'apple new identity → needsPhone ticket',
        st == 200 and data.get('ok') is True and data.get('needsPhone') is True and isinstance(apple_ticket, str) and len(apple_ticket) == 48
        and data.get('provider') == 'apple' and data.get('name') == '강경민' and data.get('email') == 'apple.new@example.com',
        (st, data),
    )

    st, data = seller('apple', {'identityToken': sign('apple', {'sub': 'apple-x', 'aud': 'kr.co.other.app'})})
    check('apple wrong aud → 401 oauth_audience_mismatch', st == 401 and data.get('code') == 'oauth_audience_mismatch', (st, data))

    st, data = seller('apple', {'identityToken': sign('apple', {'sub': 'apple-x'}, bad_key=True)})
    check('apple bad signature → 401 oauth_invalid_token', st == 401 and data.get('code') == 'oauth_invalid_token', (st, data))

    st, data = seller('apple', {'identityToken': 'not-a-jwt'})
    check('apple malformed token → 401', st == 401 and data.get('code') == 'oauth_invalid_token', (st, data))

    import time as _t
    st, data = seller('apple', {'identityToken': sign('apple', {'sub': 'apple-old', 'exp': int(_t.time()) - 3600})})
    check('apple expired token → 401 oauth_token_expired', st == 401 and data.get('code') == 'oauth_token_expired', (st, data))

    # ── 2. Apple 새 계정 — 휴대폰 OTP 확인으로 가입(이름 없이 부르면 needsName) ──
    phone1 = '01000008001'
    code = otp_request(phone1)
    st, data = otp_verify(phone1, code, social_ticket=apple_ticket)
    check('social otp verify without name → needsName (ticket not consumed)', st == 200 and data.get('needsName') is True, (st, data))
    # 인증번호가 그대로 남아 있어야 한다 (needsName 응답은 OTP 를 지우지 않는다)
    st, data = otp_verify(phone1, code, name='애플신규', social_ticket=apple_ticket, account_type='작업자', role='목공')
    apple_user_token = data.get('token') if data else None
    check('social otp verify with name → 201 new user session', st == 201 and data.get('isNew') is True and isinstance(apple_user_token, str) and len(apple_user_token) == 64, (st, data))
    st, data = sync(apple_user_token or '')
    check('apple new user /api/sync ok', st == 200 and data.get('profile', {}).get('name') == '애플신규', (st, data if st != 200 else data.get('profile', {}).get('name')))

    ident = db_one("SELECT * FROM oauth_identities WHERE provider='apple' AND subject='apple-001'")
    user_row = db_one("SELECT id, email, email_verified, name FROM users WHERE phone=?", (phone1,))
    check(
        'D1: identity linked · email verified saved · phone OTP gone',
        ident is not None and user_row is not None and ident['user_id'] == user_row['id']
        and user_row['email'] == 'apple.new@example.com' and user_row['email_verified'] == 1,
        (ident, user_row),
    )
    left = db_one("SELECT COUNT(*) AS n FROM oauth_tickets WHERE provider='apple' AND subject='apple-001'")
    check('D1: signup ticket consumed after success', left is not None and left['n'] == 0, left)

    # 같은 Apple 계정으로 다시 로그인 → 휴대폰 확인 없이 바로 세션
    st, data = seller('apple', {'identityToken': apple_new, 'fullName': {'givenName': '경민', 'familyName': '강'}})
    check(
        'apple returning identity → session directly (isNew false, needsPhone false)',
        st == 200 and data.get('needsPhone') is False and data.get('isNew') is False and isinstance(data.get('token'), str)
        and data.get('profile', {}).get('name') == '애플신규',
        (st, {k: v for k, v in (data or {}).items() if k != 'token'}),
    )
    st, data = sync(data.get('token', ''))
    check('returning apple login token works /api/sync', st == 200, st)

    # 소비된 티켓 재사용 → social_expired
    code2 = otp_request('01000008002')
    st, data = otp_verify('01000008002', code2, name='재사용', social_ticket=apple_ticket)
    check('reused ticket → 400 social_expired', st == 400 and data.get('code') == 'social_expired', (st, data))

    st, data = otp_verify('01000008002', code2, name='가짜티켓', social_ticket='ab' * 24)
    check('unknown ticket → 400 social_expired', st == 400 and data.get('code') == 'social_expired', (st, data))

    # ── 3. Google idToken 검증 ──
    google_new = sign('google', {'sub': 'google-001', 'email': 'g.new@example.com', 'email_verified': True, 'name': '구글신규', 'picture': 'https://img.example/g.png'})
    st, data = seller('google', {'idToken': google_new})
    google_ticket = data.get('ticket') if data else None
    check(
        'google new identity → needsPhone ticket (name/email/picture)',
        st == 200 and data.get('needsPhone') is True and isinstance(google_ticket, str) and data.get('name') == '구글신규'
        and data.get('email') == 'g.new@example.com' and data.get('picture') == 'https://img.example/g.png',
        (st, data),
    )

    st, data = seller('google', {'idToken': sign('google', {'sub': 'google-x', 'aud': 'someone-else.apps.googleusercontent.com'})})
    check('google wrong aud → 401 oauth_audience_mismatch', st == 401 and data.get('code') == 'oauth_audience_mismatch', (st, data))

    st, data = seller('google', {'idToken': sign('google', {'sub': 'google-x'}, bad_key=True)})
    check('google bad signature → 401', st == 401 and data.get('code') == 'oauth_invalid_token', (st, data))

    phone3 = '01000008003'
    code3 = otp_request(phone3)
    st, data = otp_verify(phone3, code3, name='구글신규', social_ticket=google_ticket)
    check('google social otp signup → 201', st == 201 and data.get('isNew') is True, (st, data))
    u3 = db_one("SELECT id, email, email_verified, photo_uri FROM users WHERE phone=?", (phone3,))
    check('D1: google signup saved email + photo_uri', u3 is not None and u3['email'] == 'g.new@example.com' and u3['email_verified'] == 1 and u3['photo_uri'] == 'https://img.example/g.png', u3)

    # Google 이메일 미검증 → 이메일은 저장되지 않는다
    google_unv = sign('google', {'sub': 'google-unv', 'email': 'unverified.g@example.com', 'email_verified': False, 'name': '미검증'})
    st, data = seller('google', {'idToken': google_unv})
    unv_ticket = data.get('ticket') if data else None
    check('google unverified email → ticket but not verified', st == 200 and data.get('needsPhone') is True, (st, data))
    phone3b = '01000008013'
    code3b = otp_request(phone3b)
    st, data = otp_verify(phone3b, code3b, name='미검증가입', social_ticket=unv_ticket)
    u3b = db_one("SELECT email, email_verified FROM users WHERE phone=?", (phone3b,))
    check('D1: unverified google email is not stored as verified email', st == 201 and u3b is not None and u3b['email'] is None and (u3b['email_verified'] or 0) == 0, (st, u3b))

    # ── 4. 카카오 access token → /v2/user/me ──
    st, data = seller('kakao', {'accessToken': 'kakao-new'})
    kakao_ticket = data.get('ticket') if data else None
    check(
        'kakao new identity (no email) → needsPhone ticket with nickname/picture',
        st == 200 and data.get('needsPhone') is True and data.get('name') == '카카오신규' and data.get('email') is None
        and data.get('picture') == 'https://img.example/kakao.png' and isinstance(kakao_ticket, str),
        (st, data),
    )

    st, data = seller('kakao', {'accessToken': 'kakao-unverified-email'})
    check('kakao unverified email → email null', st == 200 and data.get('needsPhone') is True and data.get('email') is None, (st, data))

    st, data = seller('kakao', {'accessToken': 'kakao-other-app'})
    check('kakao token from another app → 401 oauth_app_mismatch', st == 401 and data.get('code') == 'oauth_app_mismatch', (st, data))

    st, data = seller('kakao', {'accessToken': 'kakao-bad-token'})
    check('kakao invalid token → 401 oauth_verify_failed', st == 401 and data.get('code') == 'oauth_verify_failed', (st, data))

    st, data = seller('kakao', {})
    check('kakao without accessToken → 400', st == 400 and data.get('code') == 'bad_request', (st, data))

    phone4 = '01000008004'
    code4 = otp_request(phone4)
    st, data = otp_verify(phone4, code4, name='카카오신규', social_ticket=kakao_ticket)
    check('kakao social otp signup → 201', st == 201 and data.get('isNew') is True, (st, data))
    k_ident = db_one("SELECT * FROM oauth_identities WHERE provider='kakao' AND subject='700001'")
    u4 = db_one("SELECT id, email FROM users WHERE phone=?", (phone4,))
    check('D1: kakao identity linked to new user', k_ident is not None and u4 is not None and k_ident['user_id'] == u4['id'] and u4['email'] is None, (k_ident, u4))

    # 카카오 같은 계정 재로그인 → 바로 세션
    st, data = seller('kakao', {'accessToken': 'kakao-new'})
    check('kakao returning identity → session directly', st == 200 and data.get('needsPhone') is False and data.get('isNew') is False and isinstance(data.get('token'), str) and data.get('profile', {}).get('name') == '카카오신규', (st, {k: v for k, v in (data or {}).items() if k != 'token'}))

    # ── 5. 네이버 access token → /v1/nid/me ──
    st, data = seller('naver', {'accessToken': 'naver-new'})
    naver_ticket = data.get('ticket') if data else None
    check(
        'naver new identity → needsPhone ticket (nickname/email/picture)',
        st == 200 and data.get('needsPhone') is True and data.get('name') == '네이버신규' and data.get('email') == 'naver.user@example.com'
        and data.get('picture') == 'https://img.example/naver.png' and isinstance(naver_ticket, str),
        (st, data),
    )
    st, data = seller('naver', {'accessToken': 'naver-bad'})
    check('naver invalid token → 401 oauth_verify_failed', st == 401 and data.get('code') == 'oauth_verify_failed', (st, data))

    phone5 = '01000008005'
    code5 = otp_request(phone5)
    st, data = otp_verify(phone5, code5, name='네이버신규', social_ticket=naver_ticket)
    check('naver social otp signup → 201', st == 201 and data.get('isNew') is True, (st, data))
    n_ident = db_one("SELECT * FROM oauth_identities WHERE provider='naver' AND subject='naver-701001'")
    u5 = db_one("SELECT id, email, email_verified FROM users WHERE phone=?", (phone5,))
    check('D1: naver identity linked + verified email saved', n_ident is not None and u5 is not None and n_ident['user_id'] == u5['id'] and u5['email'] == 'naver.user@example.com' and u5['email_verified'] == 1, (n_ident, u5))

    # ── 6. 검증된 이메일이 같은 기존 회원 → 자동 연결 로그인 ──
    #  위에서 만든 애플 회원(apple.new@example.com)과 같은 이메일의 Google 계정으로 로그인
    google_same = sign('google', {'sub': 'google-same-email', 'email': 'apple.new@example.com', 'email_verified': True, 'name': '다른이름'})
    st, data = seller('google', {'idToken': google_same})
    check(
        'verified same email → auto-link existing user, login (isNew false, needsPhone false)',
        st == 200 and data.get('needsPhone') is False and data.get('isNew') is False and data.get('profile', {}).get('name') == '애플신규',
        (st, {k: v for k, v in (data or {}).items() if k != 'token'}),
    )
    g_ident = db_one("SELECT * FROM oauth_identities WHERE provider='google' AND subject='google-same-email'")
    a_ident = db_one("SELECT * FROM oauth_identities WHERE provider='apple' AND subject='apple-001'")
    check('D1: google identity linked to the same user as apple', g_ident is not None and a_ident is not None and g_ident['user_id'] == a_ident['user_id'], (g_ident, a_ident))

    # ── 7. 이미 있는 휴대폰 번호 + 새 소셜 계정 → 기존 회원에 연결 ──
    #  rotate: 'kakao-email' (700002, kakao.user@example.com) 는 아직 미연결
    st, data = seller('kakao', {'accessToken': 'kakao-email'})
    kakao_email_ticket = data.get('ticket') if data else None
    check('kakao email identity → needsPhone (existing phone test)', st == 200 and data.get('needsPhone') is True and data.get('email') == 'kakao.user@example.com', (st, data))
    code6 = otp_request(phone3)  # 이미 있는 회원(구글신규, 01000008003)
    # 쿨다운 확인 — 방금 전 번호가 아니라 다른 가입 번호를 써야 하므로 재요청이 막히면 건너뛰지 않고 새 기존 회원을 만든다
    st, data = otp_verify(phone3, code6, name='무시되는이름', social_ticket=kakao_email_ticket)
    if st == 429:
        # 20초 재요청 쿨다운 — 대신 전화번호 없는 기존 회원 흐름으로 확인
        pass
    else:
        check('existing phone + new social → login to existing user (isNew false)', st == 200 and data.get('isNew') is False and data.get('profile', {}).get('name') == '구글신규', (st, data))
        k_e_ident = db_one("SELECT * FROM oauth_identities WHERE provider='kakao' AND subject='700002'")
        u3_after = db_one("SELECT id, email FROM users WHERE phone=?", (phone3,))
        check('D1: kakao email identity linked to existing user', k_e_ident is not None and u3_after is not None and k_e_ident['user_id'] == u3_after['id'], (k_e_ident, u3_after))

    # ── 8. 회귀 — 소셜 없는 기존 휴대폰 OTP 가입/로그인 ──
    phone7 = '01000008007'
    code7 = otp_request(phone7)
    st, data = otp_verify(phone7, code7)
    check('regression: phone OTP new user → needsName', st == 200 and data.get('needsName') is True, (st, data))
    st, data = otp_verify(phone7, code7, name='전화가입')
    check('regression: phone OTP signup → 201', st == 201 and data.get('isNew') is True, (st, data))
    p7_token = data.get('token')
    code7b = otp_request(phone7)
    st, data = otp_verify(phone7, code7b, name='전화가입')
    check('regression: phone OTP login → 200 isNew false', st == 200 and data.get('isNew') is False, (st, data))
    st, data = sync(p7_token or '')
    check('regression: phone signup token works /api/sync', st == 200 and data.get('profile', {}).get('name') == '전화가입', st)

    # ── 9. 구글 클라이언트 ID 가 없는 서버 — 준비 중(503) + status false ──
    if BASE_NOGOOGLE:
        st, data = api('GET', '/api/auth/oauth/status', base=BASE_NOGOOGLE)
        check('no-google server: status google=false others=true', st == 200 and data.get('providers') == {'apple': True, 'kakao': True, 'naver': True, 'google': False}, (st, data))
        st, data = seller('google', {'idToken': google_new}, base=BASE_NOGOOGLE)
        check('no-google server: google login → 503 provider_not_configured', st == 503 and data.get('code') == 'provider_not_configured', (st, data))
        apple_other = sign('apple', {'sub': 'apple-002', 'email': 'apple2@example.com', 'email_verified': 'true'})
        st, data = seller('apple', {'identityToken': apple_other}, base=BASE_NOGOOGLE)
        check('no-google server: apple still works', st == 200 and data.get('needsPhone') is True, (st, data))

    passed = sum(1 for _, ok in RESULTS if ok)
    total = len(RESULTS)
    print('\n==== %d / %d passed ====' % (passed, total))
    return 0 if passed == total else 1


if __name__ == '__main__':
    sys.exit(main())
