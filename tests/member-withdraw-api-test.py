#!/usr/bin/env python3
"""회원 탈퇴 · 30일 유예 · 복구 · 자동 파기 · 콘솔 API 통합 검증

확인 항목
  1) 앱 탈퇴 (DELETE /api/me)
     · 로그인 필요(401) · 관리자 계정은 앱에서 탈퇴 불가(400)
     · 사유(선택) 받기 · 없어도(본문 없이) 동작 · 30일 유예(purgeAt = 신청 + 30일)
     · 즉시 정리: 세션 · 푸시 토큰 · 인증번호 · 소셜 연결 삭제, 전화번호 UNIQUE 비움(wd:<id>),
       이름·사진·소개·장비·이메일·PIN 마스킹/삭제, last_login_at NULL, withdraw_status='pending'
     · member_withdrawals 기록(마스킹 이름·전화 + 유예 중 복구용 원본 이름·전화 + 사유)
     · 기존 토큰 무효(401) · 공개 프로필 404
  2) 관리자 「탈퇴 회원 관리」 API
     · GET /api/admin/withdrawals — 401 비로그인 · 403 비관리자 · 200 관리자(목록 · daysLeft · stats · 사유별 통계 · 검색 · 상태 필터)
     · GET /api/admin/users — 탈퇴 회원은 마스킹 이름·전화 + withdraw 정보로 내려온다
     · GET /api/admin/stats — withdrawPending · 가입자 수에서 탈퇴 회원 제외
  3) 탈퇴한 번호로 재로그인 → 복구 확인 흐름
     · OTP 확인 → withdrawPending + ticket + purgeAt · nameMasked (세션 없음)
     · POST /api/auth/recover { action:'restore' } → 전화번호·이름 복구 · member_withdrawals 'restored' · 바로 로그인
     · POST /api/auth/recover { action:'new' } → 탈퇴 계정 즉시 파기 + 같은 번호로 새 계정
     · ticket 없음/오류 400 · 이미 처리된 기록 409
  4) 콘솔 행동
     · PATCH /api/admin/withdrawals/:id { action:'restore' } → 복구 · admin_logs 'user.withdraw.restore' · 다시 누르면 409
     · DELETE /api/admin/withdrawals/:id → 즉시 파기 · users 행 + 공고·구직글·커뮤니티 글 CASCADE 삭제 · 기록은 purged(원본 NULL) · admin_logs 'user.withdraw.purge'
     · 같은 번호로 새 계정이 있으면 복구 409 phone_taken
  5) 유예 만료 자동 파기
     · GET /api/admin/withdrawals 가 만료 건을 먼저 파기 · POST /api/withdraw/purge-due · POST /api/splat/server/reap(purgedWithdrawals)
  6) 기존 관리자 강제 탈퇴 (DELETE /api/admin/users/:id) — 기록(purged · source admin) 남기고 즉시 파기
  7) 같은 번호 재가입
     · 탈퇴 직후 PIN 가입(POST /api/auth/register) 같은 번호 → 새 계정 생성 + 옛 유예 건 즉시 파기
     · OTP 가입도 가능(새 계정 생기면 옛 유예 건 정리)

실행: bash tests/member-withdraw-runlocal.sh
"""
import glob
import json
import os
import sqlite3
import time
import urllib.error
import urllib.request

BASE = os.environ.get('MW_TEST_BASE', 'http://127.0.0.1:8796')
PERSIST = os.environ.get('MW_TEST_PERSIST', '/workspace/tmp/member-withdraw-persist')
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


def req(method, path, body=None, token=None, timeout=40, raw_body=None, content_type='application/json'):
    url = BASE + path
    data = None
    headers = {'Accept': 'application/json'}
    if raw_body is not None:
        data = raw_body
        if content_type:
            headers['Content-Type'] = content_type
    elif body is not None:
        data = json.dumps(body).encode()
        headers['Content-Type'] = content_type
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


def register(phone, name):
    st, js = req('POST', '/api/auth/register', {'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js.get('ok'), f'register {name}: {st} {js}'
    row = q1('SELECT id FROM users WHERE phone = ?', (phone,))
    return {'token': js['token'], 'id': row['id'], 'name': name, 'phone': phone}


def otp_login(phone, name=None, account_type=None, role=None):
    """OTP 발급 → 확인 (필요하면 이름까지) — (status, json)"""
    st, js = req('POST', '/api/auth/otp/request', {'phone': phone})
    if st != 200 or not js.get('devCode'):
        return st, js
    code = js['devCode']
    body = {'phone': phone, 'code': code}
    if name is not None:
        body['name'] = name
    if account_type:
        body['accountType'] = account_type
    if role:
        body['role'] = role
    return req('POST', '/api/auth/otp/verify', body)


def main():
    now = int(time.time() * 1000)
    admin = register('01094978540', '테스트관리자')

    # ───────────────────────── 1) 앱 탈퇴 ─────────────────────────
    print('\n[1] 앱 탈퇴 — DELETE /api/me')
    u = register('01055556666', '김탈퇴')
    # 프로필 채우기(사진·소개·장비)
    st, js = req('PATCH', '/api/me', {
        'bio': '목수입니다', 'equipment': '각도절단기', 'photoUri': 'data:image/png;base64,iVBORw0KGgo=',
        'email': 'leak@example.com',
    }, token=u['token'])
    check('프로필 채우기 200', st == 200 and js.get('profile', {}).get('bio') == '목수입니다', f'{st} {js}')
    # 세션 추가(다른 기기 로그인) + 푸시 토큰 + 소셜 연결 + 인증번호 + 글
    st, js = req('POST', '/api/auth/login', {'phone': '01055556666', 'pin': '1234'})
    check('다른 기기 로그인 200', st == 200 and js.get('token'), f'{st} {js}')
    exec_sql("INSERT OR REPLACE INTO push_tokens (token, user_id, platform, updated_at) VALUES ('ExponentPushToken[testwithdraw1]', ?, 'ios', ?)", (u['id'], now))
    exec_sql("INSERT OR REPLACE INTO oauth_identities (provider, subject, user_id, email, email_verified, name, picture, created_at, last_login_at) VALUES ('kakao', 'sub-w-1', ?, 'leak@example.com', 1, '김탈퇴', NULL, ?, ?)", (u['id'], now, now))
    exec_sql("INSERT INTO phone_otps (phone, code_hash, expires_at, attempts, sent_at) VALUES ('01055556666', 'x', ?, 0, ?) ON CONFLICT(phone) DO UPDATE SET code_hash = 'x'", (now + 300000, now))
    exec_sql("INSERT INTO community_posts (id, author_id, cat, title, body, images_json, likes, created_at) VALUES ('cp_w1', ?, 'tip', '탈퇴 테스트 글', '본문', '[]', 0, ?)", (u['id'], now))
    exec_sql("INSERT INTO seeker_posts (id, user_id, process, role, title, body, pay_type, pay_amount, available, created_at) VALUES ('sp_w1', ?, '목공', '기공', '탈퇴 테스트 구직', '본문', '일당', 200000, '가능', ?)", (u['id'], now))
    before = q1('SELECT last_login_at, blocked_col FROM (SELECT last_login_at, 1 AS blocked_col FROM users WHERE id = ?)', (u['id'],))
    check('로그인하면 last_login_at 기록', before and before['last_login_at'] and before['last_login_at'] > 0, before)

    st, js = req('DELETE', '/api/me', {'reason': '원하는 기능이 없어요'})
    check('탈퇴 비로그인 401', st == 401, f'{st} {js}')
    st, js = req('DELETE', '/api/me', {'reason': '관리자는 안 돼요'}, token=admin['token'])
    check('관리자 계정은 앱 탈퇴 400', st == 400 and '관리자' in (js.get('error') or ''), f'{st} {js}')

    st, js = req('DELETE', '/api/me', {'reason': '원하는 기능이 없어요'}, token=u['token'])
    check('탈퇴 요청 200', st == 200 and js.get('ok') and js.get('withdrawn') is True, f'{st} {js}')
    requested_at = js.get('requestedAt') or 0
    purge_at = js.get('purgeAt') or 0
    check('유예 30일 (purgeAt = requestedAt + 30일)', js.get('graceDays') == 30 and purge_at - requested_at == 30 * DAY_MS, (js.get('graceDays'), purge_at - requested_at))

    row = q1('SELECT * FROM users WHERE id = ?', (u['id'],))
    check('users 행은 남고 withdraw_status=pending', row and row['withdraw_status'] == 'pending', row and row['withdraw_status'])
    check('전화번호 tombstone(wd:<id>)으로 UNIQUE 비움', row and row['phone'] == 'wd:' + u['id'], row and row['phone'])
    check('이름 마스킹(탈퇴회원) · initial 탈', row and row['name'] == '탈퇴회원' and row['initial'] == '탈', (row and row['name'], row and row['initial']))
    check('사진·소개·장비·이메일 삭제', row and row['photo_uri'] is None and row['bio'] == '' and row['equipment'] == '' and row['email'] is None, row and (row['photo_uri'], row['bio'], row['equipment'], row['email']))
    check('PIN 삭제 · last_login_at NULL', row and row['pin_hash'] == '' and row['pin_salt'] == '' and row['last_login_at'] is None, row and (row['pin_hash'], row['last_login_at']))
    check('withdrawn_at · purge_at · withdraw_reason 저장', row and row['withdrawn_at'] == requested_at and row['purge_at'] == purge_at and row['withdraw_reason'] == '원하는 기능이 없어요', row and (row['withdrawn_at'], row['purge_at'], row['withdraw_reason']))

    check('세션 모두 삭제', len(q('SELECT 1 FROM sessions WHERE user_id = ?', (u['id'],))) == 0)
    check('푸시 토큰 삭제', len(q('SELECT 1 FROM push_tokens WHERE user_id = ?', (u['id'],))) == 0)
    check('소셜 연결 삭제', len(q('SELECT 1 FROM oauth_identities WHERE user_id = ?', (u['id'],))) == 0)
    check('인증번호 삭제', len(q("SELECT 1 FROM phone_otps WHERE phone = '01055556666'")) == 0)

    wd = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u['id'],))
    check('탈퇴 기록 생성(pending · app)', wd and wd['status'] == 'pending' and wd['source'] == 'app', wd and (wd['status'], wd['source']))
    check('마스킹 이름·전화', wd and wd['name_masked'] == '김*퇴' and wd['phone_masked'] == '010-****-6666', wd and (wd['name_masked'], wd['phone_masked']))
    check('유예 중 복구용 원본 이름·전화 보관', wd and wd['name'] == '김탈퇴' and wd['phone'] == '01055556666', wd and (wd['name'], wd['phone']))
    check('탈퇴 사유 저장', wd and wd['reason'] == '원하는 기능이 없어요', wd and wd['reason'])
    check('콘텐츠는 아직 남음(유예 중)', len(q("SELECT 1 FROM community_posts WHERE id = 'cp_w1'")) == 1 and len(q("SELECT 1 FROM seeker_posts WHERE id = 'sp_w1'")) == 1)

    st, js = req('GET', '/api/me', token=u['token'])
    check('기존 토큰 무효 401', st == 401, f'{st} {js}')
    st, js = req('GET', '/api/users/' + u['id'], token=admin['token'])
    check('탈퇴 회원 공개 프로필 404', st == 404, f'{st} {js}')
    st, js = req('POST', '/api/auth/login', {'phone': '01055556666', 'pin': '1234'})
    check('PIN 로그인 불가(401)', st == 401, f'{st} {js}')

    # 본문 없이 탈퇴(구버전 앱과 같은 요청) — DELETE 에 body/content-type 없음
    u_bare = register('01055550001', '본문없음')
    st, js = req('DELETE', '/api/me', token=u_bare['token'])
    check('본문 없이 탈퇴도 200 (사유 빈 값)', st == 200 and js.get('ok') and js.get('withdrawn') is True, f'{st} {js}')
    wd_bare = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u_bare['id'],))
    check('사유 없음 기록', wd_bare and wd_bare['status'] == 'pending' and wd_bare['reason'] == '', wd_bare and wd_bare['reason'])

    # ───────────────────────── 2) 관리자 API ─────────────────────────
    print('\n[2] 관리자 「탈퇴 회원 관리」 API')
    st, js = req('GET', '/api/admin/withdrawals')
    check('목록 비로그인 401', st == 401, f'{st} {js}')
    st, js = req('GET', '/api/admin/withdrawals', token=register('01033330001', '일반인')['token'])
    check('목록 비관리자 403', st == 403, f'{st} {js}')
    st, js = req('GET', '/api/admin/withdrawals', token=admin['token'])
    check('목록 200', st == 200 and js.get('ok'), f'{st} {js}')
    items = js.get('items') or []
    it = next((x for x in items if x['id'] == (wd and wd['id'])), None)
    check('목록에 탈퇴 건 표시', it is not None, items[:1])
    if it:
        check('목록 항목 — 마스킹 이름·전화·사유·유예 만료·남은 일수', it['nameMasked'] == '김*퇴' and it['phoneMasked'] == '010-****-6666'
              and it['reason'] == '원하는 기능이 없어요' and it['purgeAt'] == purge_at and it['daysLeft'] in (29, 30), it)
    stats = js.get('stats') or {}
    check('통계 — 유예중 2 · 탈퇴완료 0', stats.get('pending') == 2 and stats.get('purged') == 0, stats)
    reasons = stats.get('byReason') or []
    check('사유별 통계 — 사유 1건', any(r['reason'] == '원하는 기능이 없어요' and r['count'] == 1 for r in reasons), reasons)

    st, js = req('GET', '/api/admin/withdrawals?q=' + urllib.request.quote('김*퇴'), token=admin['token'])
    check('검색(마스킹 이름) 200 · 1건', st == 200 and len(js.get('items') or []) == 1, f'{st} {js}')
    st, js = req('GET', '/api/admin/withdrawals?q=6666', token=admin['token'])
    check('검색(원본 전화번호 일부)로도 찾기', st == 200 and any(x['id'] == (wd and wd['id']) for x in (js.get('items') or [])), f'{st} {js}')
    st, js = req('GET', '/api/admin/withdrawals?status=purged', token=admin['token'])
    check('상태 필터(purged) — 0건', st == 200 and len(js.get('items') or []) == 0, f'{st} {js}')

    st, js = req('GET', '/api/admin/users?q=' + urllib.request.quote('탈퇴회원'), token=admin['token'])
    check('회원/인증 관리 목록 200', st == 200 and js.get('ok'), f'{st} {js}')
    urow = next((x for x in (js.get('users') or []) if x['id'] == u['id']), None)
    check('회원 목록 — 탈퇴 상태 withdraw 정보 + 마스킹 이름·전화', urow is not None and urow.get('withdraw') and urow['withdraw']['status'] == 'pending'
          and urow['name'] == '김*퇴' and urow['phoneMasked'] == '010-****-6666', urow)

    st, js = req('GET', '/api/admin/stats', token=admin['token'])
    stats = js.get('stats') or {}
    check('현황판 — withdrawPending 2', st == 200 and stats.get('withdrawPending') == 2, stats.get('withdrawPending'))
    total_users = q1("SELECT COUNT(*) AS n FROM users WHERE COALESCE(withdraw_status,'') = ''")['n']
    check('현황판 가입자 수 — 탈퇴 회원 제외', stats.get('users') == total_users, (stats.get('users'), total_users))

    # ───────────────────────── 3) 재로그인 → 복구 확인 ─────────────────────────
    print('\n[3] 탈퇴한 번호로 재로그인 → 복구 확인 흐름')
    st, js = otp_login('01055556666')
    check('OTP 확인 → withdrawPending + ticket', st == 200 and js.get('withdrawPending') is True and js.get('ticket'), f'{st} {js}')
    ticket = js.get('ticket') if isinstance(js, dict) else None
    check('withdrawPending — purgeAt · nameMasked · 세션 없음', isinstance(js, dict) and js.get('purgeAt') == purge_at and js.get('nameMasked') == '김*퇴' and not js.get('token'), js)
    check('withdraw_tickets — 해시로 1행', len(q('SELECT 1 FROM withdraw_tickets')) >= 1)
    con_phone = q1("SELECT phone FROM withdraw_tickets ORDER BY created_at DESC LIMIT 1")
    check('withdraw_tickets.phone 저장', con_phone and con_phone['phone'] == '01055556666', con_phone)

    st, js = req('POST', '/api/auth/recover', {'ticket': ticket or 'bad', 'action': 'restore'})
    check('복구 200 — token · profile.name 복원', st == 200 and js.get('ok') and js.get('token') and js.get('profile', {}).get('name') == '김탈퇴' and js.get('restored') is True, f'{st} {js}')
    restored_token = js.get('token') if isinstance(js, dict) else None
    row = q1('SELECT * FROM users WHERE id = ?', (u['id'],))
    check('users 복구 — 전화번호·이름·initial · withdraw_status NULL', row['phone'] == '01055556666' and row['name'] == '김탈퇴' and row['initial'] == '김' and row['withdraw_status'] is None and row['purge_at'] is None, (row['phone'], row['name'], row['withdraw_status']))
    wd_now = q1('SELECT * FROM member_withdrawals WHERE id = ?', (wd['id'],))
    check('기록 restored · 원본 이름·전화 NULL 처리', wd_now['status'] == 'restored' and wd_now['name'] is None and wd_now['phone'] is None and wd_now['resolved_at'], wd_now)
    check('티켓 소비', len(q('SELECT 1 FROM withdraw_tickets WHERE withdrawal_id = ?', (wd['id'],))) == 0)
    check('콘텐츠 그대로(복구)', len(q("SELECT 1 FROM community_posts WHERE id = 'cp_w1'")) == 1)
    st, js = req('GET', '/api/me', token=restored_token)
    check('복구 후 토큰으로 /api/me 200', st == 200 and js.get('profile', {}).get('name') == '김탈퇴', f'{st} {js}')
    check('프로필 사진·소개는 다시 올려야 함(지워짐)', js.get('profile', {}).get('bio') == '' and js.get('profile', {}).get('photoUri') is None, js.get('profile', {}).get('bio'))
    st, js = req('POST', '/api/auth/recover', {'ticket': ticket or 'bad', 'action': 'restore'})
    check('소비된 티켓 재사용 400', st == 400, f'{st} {js}')

    # 관리자 복구 (PATCH) — 두 번째 회원
    u2 = register('01077778888', '박복구')
    st, js = req('DELETE', '/api/me', {'reason': ''}, token=u2['token'])
    check('두 번째 탈퇴 200', st == 200, f'{st} {js}')
    wd2 = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u2['id'],))
    st, js = req('PATCH', '/api/admin/withdrawals/' + wd2['id'], {'action': 'restore'})
    check('관리자 복구 비로그인 401', st == 401, f'{st} {js}')
    st, js = req('PATCH', '/api/admin/withdrawals/' + wd2['id'], {'action': 'restore'}, token=u_bare['token'] if False else register('01033330002', '일반인2')['token'])
    check('관리자 복구 비관리자 403', st == 403, f'{st} {js}')
    st, js = req('PATCH', '/api/admin/withdrawals/' + wd2['id'], {'action': 'nope'}, token=admin['token'])
    check('잘못된 action 400', st == 400, f'{st} {js}')
    st, js = req('PATCH', '/api/admin/withdrawals/' + wd2['id'], {'action': 'restore'}, token=admin['token'])
    check('관리자 복구 200', st == 200 and js.get('restored') is True, f'{st} {js}')
    row2 = q1('SELECT * FROM users WHERE id = ?', (u2['id'],))
    check('복구된 회원 — 전화번호·이름 복원', row2['phone'] == '01077778888' and row2['name'] == '박복구' and row2['withdraw_status'] is None, (row2['phone'], row2['name'], row2['withdraw_status']))
    log = q1("SELECT * FROM admin_logs WHERE action = 'user.withdraw.restore' ORDER BY id DESC LIMIT 1")
    check('관리자 복구 로그(user.withdraw.restore)', log and log['target_id'] == u2['id'] and '박*구' in log['detail'], log)
    st, js = req('PATCH', '/api/admin/withdrawals/' + wd2['id'], {'action': 'restore'}, token=admin['token'])
    check('이미 복구된 기록 다시 복구 409', st == 409, f'{st} {js}')
    st, js = req('PATCH', '/api/admin/withdrawals/wdr_nope', {'action': 'restore'}, token=admin['token'])
    check('없는 탈퇴 기록 404', st == 404, f'{st} {js}')

    # ───────────────────────── 4) 즉시 삭제(DELETE) ─────────────────────────
    print('\n[4] 관리자 즉시 삭제 — DELETE /api/admin/withdrawals/:id')
    # 복구된 u2 는 세션이 비워졌으니 OTP 로 다시 로그인한 뒤 재탈퇴 (PIN 은 탈퇴 때 지워진다)
    st, js = otp_login('01077778888')
    check('복구된 계정 OTP 재로그인 200', st == 200 and js.get('token') and js.get('isNew') is False, f'{st} {js}')
    u2 = {**u2, 'token': js.get('token')}
    st, js = req('DELETE', '/api/me', {'reason': ''}, token=u2['token'])
    check('u2 다시 탈퇴 200', st == 200, f'{st} {js}')
    wd3 = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u2['id'],))
    exec_sql("INSERT INTO community_posts (id, author_id, cat, title, body, images_json, likes, created_at) VALUES ('cp_w2', ?, 'tip', '즉시 삭제 글', '본문', '[]', 0, ?)", (u2['id'], now))
    st, js = req('DELETE', '/api/admin/withdrawals/' + wd3['id'])
    check('즉시 삭제 비로그인 401', st == 401, f'{st} {js}')
    st, js = req('DELETE', '/api/admin/withdrawals/' + wd3['id'], token=admin['token'])
    check('즉시 삭제 200', st == 200 and js.get('purged') == wd3['id'], f'{st} {js}')
    check('users 행 삭제', q1('SELECT 1 AS x FROM users WHERE id = ?', (u2['id'],)) is None)
    check('커뮤니티 글 CASCADE 삭제', q1("SELECT 1 AS x FROM community_posts WHERE id = 'cp_w2'") is None)
    wd3_now = q1('SELECT * FROM member_withdrawals WHERE id = ?', (wd3['id'],))
    check('기록 purged · 원본 이름·전화 NULL · 마스킹은 남음', wd3_now['status'] == 'purged' and wd3_now['name'] is None and wd3_now['phone'] is None and wd3_now['name_masked'] == '박*구' and wd3_now['resolved_at'], wd3_now)
    log = q1("SELECT * FROM admin_logs WHERE action = 'user.withdraw.purge' ORDER BY id DESC LIMIT 1")
    check('즉시 파기 로그(user.withdraw.purge)', log and log['target_id'] == u2['id'], log)
    st, js = req('DELETE', '/api/admin/withdrawals/' + wd3['id'], token=admin['token'])
    check('이미 파기된 기록 다시 삭제 409', st == 409, f'{st} {js}')

    # 같은 번호로 새 계정이 생기면 복구 409 phone_taken
    u5 = register('01088881111', '충돌테스트')
    st, js = req('DELETE', '/api/me', {'reason': ''}, token=u5['token'])
    wd5 = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u5['id'],))
    exec_sql("INSERT INTO users (id, phone, pin_hash, pin_salt, name, initial, created_at) VALUES ('u_squatter', '01088881111', '', '', '새계정', '새', ?)", (now,))
    st, js = req('PATCH', '/api/admin/withdrawals/' + wd5['id'], {'action': 'restore'}, token=admin['token'])
    check('같은 번호 새 계정 있으면 복구 409 phone_taken', st == 409 and js.get('code') == 'phone_taken', f'{st} {js}')
    exec_sql("DELETE FROM users WHERE id = 'u_squatter'")

    # ───────────────────────── 5) OTP 복구 화면에서 '새 계정으로 가입' ─────────────────────────
    print('\n[5] OTP 확인 뒤 새 계정으로 가입 (action:new) · 같은 번호 재가입')
    st, js = otp_login('01088881111')
    check('OTP 확인 → withdrawPending', st == 200 and js.get('withdrawPending') is True and js.get('ticket'), f'{st} {js}')
    ticket5 = js.get('ticket') if isinstance(js, dict) else None
    st, js = req('POST', '/api/auth/recover', {'ticket': ticket5, 'action': 'new'})
    check('action:new 이름 없으면 400', st == 400, f'{st} {js}')
    st, js = req('POST', '/api/auth/recover', {'ticket': ticket5, 'action': 'new', 'name': '새사람', 'accountType': '작업자', 'role': '목공'})
    check('action:new 201 — 새 계정 + 토큰', st == 201 and js.get('isNew') is True and js.get('token') and js.get('profile', {}).get('name') == '새사람', f'{st} {js}')
    new_id = q1("SELECT id FROM users WHERE phone = '01088881111'")
    check('새 계정이 같은 번호 사용', new_id is not None and new_id['id'] != u5['id'], new_id)
    check('옛 탈퇴 계정 즉시 파기', q1('SELECT 1 AS x FROM users WHERE id = ?', (u5['id'],)) is None)
    wd5_now = q1('SELECT * FROM member_withdrawals WHERE id = ?', (wd5['id'],))
    check('옛 기록 purged', wd5_now['status'] == 'purged' and wd5_now['name'] is None, wd5_now)
    st, js = otp_login('01088881111')
    check('새 계정 OTP 로그인 정상', st == 200 and js.get('token') and js.get('isNew') is False, f'{st} {js}')

    # PIN 가입(같은 번호) — 옛 유예 건 즉시 정리
    u6 = register('01088882222', '핀재가입')
    st, js = req('DELETE', '/api/me', {'reason': ''}, token=u6['token'])
    wd6 = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u6['id'],))
    check('u6 탈퇴 200', st == 200, f'{st} {js}')
    st, js = req('POST', '/api/auth/register', {'phone': '01088882222', 'name': '새핀계정', 'pin': '4321'})
    check('같은 번호로 PIN 재가입 201', st == 201 and js.get('ok'), f'{st} {js}')
    check('재가입 시 옛 유예 건 즉시 파기', q1('SELECT 1 AS x FROM users WHERE id = ?', (u6['id'],)) is None and q1('SELECT status FROM member_withdrawals WHERE id = ?', (wd6['id'],))['status'] == 'purged')

    # ───────────────────────── 6) 유예 만료 자동 파기 ─────────────────────────
    print('\n[6] 유예 만료 자동 파기')
    u7 = register('01088883333', '만료회원')
    st, js = req('DELETE', '/api/me', {'reason': ''}, token=u7['token'])
    wd7 = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u7['id'],))
    # 유예 만료로 시각 되돌리기
    exec_sql('UPDATE member_withdrawals SET purge_at = ? WHERE id = ?', (now - 1000, wd7['id']))
    st, js = req('GET', '/api/admin/withdrawals?status=pending', token=admin['token'])
    check('목록 조회가 만료 건을 먼저 파기', st == 200 and not any(x['id'] == wd7['id'] for x in (js.get('items') or [])), f'{st} {js}')
    check('만료 건 users 행 삭제 · 기록 purged', q1('SELECT 1 AS x FROM users WHERE id = ?', (u7['id'],)) is None and q1('SELECT status FROM member_withdrawals WHERE id = ?', (wd7['id'],))['status'] == 'purged')

    u8 = register('01088884444', '만료회원2')
    st, js = req('DELETE', '/api/me', {'reason': ''}, token=u8['token'])
    wd8 = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u8['id'],))
    exec_sql('UPDATE member_withdrawals SET purge_at = ? WHERE id = ?', (now - 1000, wd8['id']))
    st, js = req('POST', '/api/withdraw/purge-due')
    check('POST /api/withdraw/purge-due 로그인 없이 200 · purged ≥ 1', st == 200 and js.get('ok') and (js.get('purged') or 0) >= 1, f'{st} {js}')
    check('purge-due 후 만료 건 삭제', q1('SELECT 1 AS x FROM users WHERE id = ?', (u8['id'],)) is None)

    u9 = register('01088885555', '만료회원3')
    st, js = req('DELETE', '/api/me', {'reason': ''}, token=u9['token'])
    wd9 = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u9['id'],))
    exec_sql('UPDATE member_withdrawals SET purge_at = ? WHERE id = ?', (now - 1000, wd9['id']))
    st, js = req('POST', '/api/splat/server/reap', {})
    check('reap(cron) 응답에 purgedWithdrawals 포함 · purged ≥ 1', st == 200 and (js.get('purgedWithdrawals') or 0) >= 1, f'{st} {js}')
    check('reap 후 만료 건 삭제', q1('SELECT 1 AS x FROM users WHERE id = ?', (u9['id'],)) is None)

    # 만료 뒤 복구 시도 → 410
    u10 = register('01088886666', '만료복구')
    st, js = req('DELETE', '/api/me', {'reason': ''}, token=u10['token'])
    st, js = otp_login('01088886666')
    check('만료 전 OTP → withdrawPending', st == 200 and js.get('withdrawPending') is True, f'{st} {js}')
    ticket10 = js.get('ticket') if isinstance(js, dict) else None
    wd10 = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u10['id'],))
    exec_sql('UPDATE member_withdrawals SET purge_at = ? WHERE id = ?', (now - 1000, wd10['id']))
    st, js = req('POST', '/api/auth/recover', {'ticket': ticket10 or 'bad', 'action': 'restore'})
    check('만료 뒤 복구 410 withdraw_expired · 계정 파기', st == 410 and js.get('code') == 'withdraw_expired' and q1('SELECT 1 AS x FROM users WHERE id = ?', (u10['id'],)) is None, f'{st} {js}')

    # ───────────────────────── 7) 기존 관리자 강제 탈퇴(DELETE /api/admin/users/:id) ─────────────────────────
    print('\n[7] 관리자 강제 탈퇴 — 기록 남기고 즉시 파기')
    u11 = register('01088887777', '강제탈퇴')
    st, js = req('DELETE', '/api/admin/users/' + u11['id'], token=admin['token'])
    check('강제 탈퇴 200', st == 200 and js.get('deleted') == u11['id'], f'{st} {js}')
    check('강제 탈퇴 — users 행 삭제', q1('SELECT 1 AS x FROM users WHERE id = ?', (u11['id'],)) is None)
    wd11 = q1('SELECT * FROM member_withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1', (u11['id'],))
    check('강제 탈퇴 — 기록(purged · source admin · 사유 · 마스킹)', wd11 and wd11['status'] == 'purged' and wd11['source'] == 'admin' and wd11['reason'] == '관리자 강제 탈퇴' and wd11['name'] is None and wd11['name_masked'] == '강**퇴' and wd11['resolved_by'] == admin['id'], wd11)
    log = q1("SELECT * FROM admin_logs WHERE action = 'user.delete' ORDER BY id DESC LIMIT 1")
    check('강제 탈퇴 로그(user.delete)', log and log['target_id'] == u11['id'] and wd11['id'] in log['detail'], log)

    # 탈퇴 유예 중 회원에 대한 기존 관리자 PATCH는 막힘
    st, js = req('PATCH', '/api/admin/users/' + u_bare['id'], {'banned': True}, token=admin['token'])
    check('탈퇴 유예 회원 정지 시도 400', st == 400, f'{st} {js}')

    # ───────────────────────── 8) 마무리 확인 ─────────────────────────
    print('\n[8] 전체 상태 확인')
    st, js = req('GET', '/api/admin/withdrawals', token=admin['token'])
    stats = js.get('stats') or {}
    db_counts = {r['status']: r['n'] for r in q('SELECT status, COUNT(*) AS n FROM member_withdrawals GROUP BY status')}
    check('최종 통계가 DB와 일치', st == 200 and stats.get('pending') == db_counts.get('pending', 0) and stats.get('restored') == db_counts.get('restored', 0)
          and stats.get('purged') == db_counts.get('purged', 0) and stats.get('total') == sum(db_counts.values()), (stats, db_counts))
    check('최종 — pending 1 · restored 2 · purged 8', stats.get('pending') == 1 and stats.get('restored') == 2 and stats.get('purged') == 8, stats)
    # 유예 중 건의 원본 이름·전화가 남아 있고, 파기된 건은 NULL
    pending_rows = q("SELECT * FROM member_withdrawals WHERE status = 'pending'")
    check('pending 기록은 복구용 원본 보관 · purged 기록은 원본 NULL', all(r['phone'] and r['name'] for r in pending_rows) and all(
        (r['phone'] is None and r['name'] is None) for r in q("SELECT * FROM member_withdrawals WHERE status IN ('purged','restored')")), pending_rows[:1])

    print(f'\n결과: PASS {PASS} / FAIL {FAIL}')
    if FAIL:
        for f in FAILS:
            print('  -', f)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
