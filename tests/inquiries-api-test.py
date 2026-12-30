#!/usr/bin/env python3
"""1:1 문의함(/api/inquiries · /api/inquiries/mine · /api/admin/inquiries) 로컬 통합 검증

실행 (tests/inquiries-runlocal.sh 가 띄운다):
  INQUIRIES_TEST_BASE=http://127.0.0.1:8798 \\
  INQUIRIES_TEST_DB_DIR=/workspace/tmp/inquiries-persist/v3/d1/miniflare-D1DatabaseObject \\
  python3 tests/inquiries-api-test.py

검증: 인증(401) · 관리자 가드(403) · 등록 검증(400) · 등록(201) · D1 저장 ·
      내 문의 목록(본인만 · 회원 id 미노출) · 관리자 목록(상태 필터 · 건수 · 회원 이름/전화) ·
      답변(권한 · 없는 id 404 · 빈 답변 400 · 저장 후 answered · replied_at · notices 알림 · admin_logs) ·
      상태 변경(closed · answered 규칙 · open 다시 열기 · 400/404) · 운영 현황판 inquiriesPending
"""
import glob
import json
import os
import sqlite3
import sys
import urllib.error
import urllib.request

BASE = os.environ.get('INQUIRIES_TEST_BASE', 'http://127.0.0.1:8798')
DB_DIR = os.environ.get('INQUIRIES_TEST_DB_DIR', '')

RESULTS = []


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ((' :: ' + str(detail)[:500]) if detail != '' else ''))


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
    st, js = req('POST', '/api/auth/register', body={'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js and js.get('ok'), 'register failed: %s %s' % (st, js)
    row = db_one('SELECT id FROM users WHERE phone = ?', (phone.replace('-', ''),))
    return {'token': js['token'], 'id': row[0], 'name': name, 'phone': phone.replace('-', '')}


def main():
    A = register('01093000001', '문의자에이')
    B = register('01093000002', '다른회원비')
    # 관리자 = 대표 번호(ADMIN_PHONES 기본값 01094978540)
    ADM = register('01094978540', '운영자')

    # ── A. 인증 · 관리자 가드 ──
    st, js = req('GET', '/api/inquiries/mine')
    check('A1 로그인 없이 내 문의 → 401', st == 401 and js and js.get('code') == 'unauthorized', (st, js))
    st, js = req('POST', '/api/inquiries', body={'category': '제안/기타', 'title': '제목', 'body': '내용'})
    check('A2 로그인 없이 문의 등록 → 401', st == 401, (st, js))
    st, js = req('GET', '/api/admin/inquiries', token=A['token'])
    check('A3 일반 회원이 관리자 목록 → 403', st == 403, (st, js))
    st, js = req('GET', '/api/admin/inquiries')
    check('A4 로그인 없이 관리자 목록 → 401', st == 401, (st, js))
    st, js = req('POST', '/api/admin/inquiries/inq_0000000000000000/reply', body={'reply': '안녕'}, token=A['token'])
    check('A5 일반 회원이 답변 → 403', st == 403, (st, js))
    st, js = req('PATCH', '/api/admin/inquiries/inq_0000000000000000', body={'status': 'closed'}, token=A['token'])
    check('A6 일반 회원이 상태 변경 → 403', st == 403, (st, js))

    # ── B. 등록 검증 ──
    st, js = req('POST', '/api/inquiries', body={'category': '없는유형', 'title': '제목입니다', 'body': '내용입니다'}, token=A['token'])
    check('B1 모르는 유형 → 400', st == 400, (st, js))
    st, js = req('POST', '/api/inquiries', body={'category': '제안/기타', 'title': '', 'body': '내용입니다'}, token=A['token'])
    check('B2 제목 없음 → 400', st == 400, (st, js))
    st, js = req('POST', '/api/inquiries', body={'category': '제안/기타', 'title': '가', 'body': '내용입니다'}, token=A['token'])
    check('B3 제목 1자 → 400', st == 400, (st, js))
    st, js = req('POST', '/api/inquiries', body={'category': '제안/기타', 'title': '가' * 101, 'body': '내용입니다'}, token=A['token'])
    check('B4 제목 101자 → 400', st == 400, (st, js))
    st, js = req('POST', '/api/inquiries', body={'category': '제안/기타', 'title': '제목입니다', 'body': ''}, token=A['token'])
    check('B5 내용 없음 → 400', st == 400, (st, js))
    st, js = req('POST', '/api/inquiries', body={'category': '제안/기타', 'title': '제목입니다', 'body': '가' * 2001}, token=A['token'])
    check('B6 내용 2001자 → 400', st == 400, (st, js))
    st, js = req('POST', '/api/inquiries', body={'category': '제안/기타', 'title': '제목입니다', 'body': '내용입니다', 'contactNote': '가' * 201}, token=A['token'])
    check('B7 연락처 메모 201자 → 400', st == 400, (st, js))
    row = db_one('SELECT COUNT(*) FROM inquiries')
    check('B8 검증 실패 문의는 저장되지 않음 (0건)', row is not None and row[0] == 0, row)

    # ── C. 등록 성공 ──
    st, js = req('POST', '/api/inquiries', body={
        'category': '계정/로그인',
        'title': '  로그인이 안 돼요  ',
        'body': '  비밀번호를 잊어버렸는데\r\n다시 들어갈 수 있나요?  ',
        'contactNote': '오후 6시 이후 연락 가능',
    }, token=A['token'])
    q1 = (js or {}).get('inquiry') or {}
    check('C1 문의 등록 → 201', st == 201 and js and js.get('ok') is True, (st, js))
    check('C2 id inq_ + 16hex · status open · statusLabel 답변 대기',
          q1.get('id', '').startswith('inq_') and len(q1.get('id', '')) == 20
          and q1.get('status') == 'open' and q1.get('statusLabel') == '답변 대기', q1)
    check('C3 제목 앞뒤 공백 정리', q1.get('title') == '로그인이 안 돼요', q1.get('title'))
    check('C4 내용 \\r\\n → \\n 정리', q1.get('body') == '비밀번호를 잊어버렸는데\n다시 들어갈 수 있나요?', q1.get('body'))
    check('C5 새 문의는 답변 비어 있음', q1.get('adminReply') == '' and q1.get('repliedAt') is None, q1)
    check('C6 사용자 응답에 회원 id·연락처 메모 없음', 'userId' not in q1 and 'contactNote' not in q1 and 'user_id' not in q1, q1.keys())
    q1id = q1.get('id')
    dbrow = db_one('SELECT user_id, category, contact_note, status, admin_reply, replied_at FROM inquiries WHERE id = ?', (q1id,))
    check('C7 D1 행: 주인 A · 유형 · 연락처 메모 · open',
          dbrow is not None and dbrow[0] == A['id'] and dbrow[1] == '계정/로그인' and dbrow[2] == '오후 6시 이후 연락 가능'
          and dbrow[3] == 'open' and dbrow[4] == '' and dbrow[5] is None, dbrow)

    # ── D. 내 문의 목록 ──
    st, js = req('GET', '/api/inquiries/mine', token=A['token'])
    mine = (js or {}).get('inquiries') or []
    check('D1 A 내 문의 → 1건 · 방금 쓴 문의', st == 200 and js.get('count') == 1 and len(mine) == 1 and mine[0]['id'] == q1id, (st, js))
    check('D2 openCount 1', js.get('openCount') == 1, js.get('openCount'))
    st, js = req('GET', '/api/inquiries/mine', token=B['token'])
    check('D3 B 내 문의 → 0건 (남의 문의 안 보임)', st == 200 and js.get('count') == 0 and len(js.get('inquiries') or []) == 0, (st, js))

    # ── E. 관리자 목록 ──
    st, js = req('GET', '/api/admin/inquiries', token=ADM['token'])
    adm = (js or {}).get('inquiries') or []
    check('E1 관리자 전체 목록 → 1건', st == 200 and js.get('count') == 1 and len(adm) == 1, (st, js))
    a0 = adm[0] if adm else {}
    check('E2 회원 이름 · 전화 · 연락처 메모 포함',
          a0.get('userName') == '문의자에이' and a0.get('userPhone') == '01093000001'
          and a0.get('contactNote') == '오후 6시 이후 연락 가능' and a0.get('userId') == A['id'], a0)
    check('E3 건수: open 1 · answered 0 · closed 0 · total 1',
          js.get('counts') == {'open': 1, 'answered': 0, 'closed': 0, 'total': 1}, js.get('counts'))
    st, js = req('GET', '/api/admin/inquiries?status=open', token=ADM['token'])
    check('E4 status=open → 1건', st == 200 and js.get('count') == 1, (st, js))
    st, js = req('GET', '/api/admin/inquiries?status=answered', token=ADM['token'])
    check('E5 status=answered → 0건', st == 200 and js.get('count') == 0 and js.get('inquiries') == [], (st, js))
    st, js = req('GET', '/api/admin/inquiries?status=closed', token=ADM['token'])
    check('E6 status=closed → 0건', st == 200 and js.get('count') == 0, (st, js))
    st, js = req('GET', '/api/admin/inquiries?status=bogus', token=ADM['token'])
    check('E7 모르는 status 는 전체로 취급', st == 200 and js.get('count') == 1 and js.get('status') == '', (st, js))

    # ── F. 답변 저장 ──
    st, js = req('POST', '/api/admin/inquiries/%s/reply' % q1id, body={'reply': ''}, token=ADM['token'])
    check('F1 빈 답변 → 400', st == 400, (st, js))
    st, js = req('POST', '/api/admin/inquiries/%s/reply' % q1id, body={'reply': '가' * 3001}, token=ADM['token'])
    check('F2 답변 3001자 → 400', st == 400, (st, js))
    st, js = req('POST', '/api/admin/inquiries/inq_0000000000000000/reply', body={'reply': '없는 문의'}, token=ADM['token'])
    check('F3 없는 문의 → 404', st == 404, (st, js))
    st, js = req('POST', '/api/admin/inquiries/%s/reply' % q1id, body={'reply': '아이디 찾기에서 휴대폰 인증을 다시 해 주세요.'}, token=A['token'])
    check('F4 일반 회원 답변 시도 → 403', st == 403, (st, js))

    reply_text = '안녕하세요, 라임 운영팀이에요.\n마이 → 로그인 화면에서 휴대폰 번호로 다시 인증하면 바로 들어갈 수 있어요.'
    st, js = req('POST', '/api/admin/inquiries/%s/reply' % q1id, body={'reply': reply_text}, token=ADM['token'])
    after = (js or {}).get('inquiry') or {}
    check('F5 관리자 답변 저장 → 200 · answered', st == 200 and js.get('ok') and js.get('status') == 'answered', (st, js))
    check('F6 응답 문의: adminReply · repliedAt · statusLabel 답변 완료',
          after.get('adminReply') == reply_text and isinstance(after.get('repliedAt'), int) and after.get('statusLabel') == '답변 완료', after)
    dbrow = db_one('SELECT status, admin_reply, replied_at FROM inquiries WHERE id = ?', (q1id,))
    check('F7 D1: status answered · admin_reply · replied_at', dbrow is not None and dbrow[0] == 'answered' and dbrow[1] == reply_text and dbrow[2] > 0, dbrow)
    nrow = db_one("SELECT title, body FROM notices WHERE user_id = ? AND title = '1:1 문의에 답변이 도착했어요' ORDER BY created_at DESC LIMIT 1", (A['id'],))
    check('F8 작성자에게 앱 알림(notices) 기록', nrow is not None and '로그인이 안 돼요' in (nrow[1] or ''), nrow)
    lrow = db_one("SELECT action, target_type, target_id FROM admin_logs WHERE action = 'inquiry.reply' AND target_id = ? LIMIT 1", (q1id,))
    check('F9 admin_logs inquiry.reply 기록', lrow is not None and lrow[1] == 'inquiry' and lrow[2] == q1id, lrow)

    st, js = req('GET', '/api/inquiries/mine', token=A['token'])
    m0 = ((js or {}).get('inquiries') or [{}])[0]
    check('F10 내 문의에 답변 표시: answered · adminReply · repliedAt',
          m0.get('status') == 'answered' and m0.get('answered') is True and m0.get('adminReply') == reply_text and m0.get('repliedAt', 0) > 0, m0)
    check('F11 openCount 0', js.get('openCount') == 0, js.get('openCount'))
    st, js = req('GET', '/api/admin/inquiries', token=ADM['token'])
    check('F12 건수: open 0 · answered 1 · total 1', js.get('counts') == {'open': 0, 'answered': 1, 'closed': 0, 'total': 1}, js.get('counts'))

    # 답변 수정 (두 번째 저장)
    st, js = req('POST', '/api/admin/inquiries/%s/reply' % q1id, body={'adminReply': '수정된 답변입니다.'}, token=ADM['token'])
    check('F13 adminReply 키로도 답변 수정 → 200', st == 200 and ((js.get('inquiry') or {}).get('adminReply') == '수정된 답변입니다.'), (st, js))

    # ── G. 상태 변경 ──
    st, js = req('PATCH', '/api/admin/inquiries/%s' % q1id, body={'status': 'nope'}, token=ADM['token'])
    check('G1 모르는 상태 → 400', st == 400, (st, js))
    st, js = req('PATCH', '/api/admin/inquiries/inq_0000000000000000', body={'status': 'closed'}, token=ADM['token'])
    check('G2 없는 문의 → 404', st == 404, (st, js))
    st, js = req('PATCH', '/api/admin/inquiries/%s' % q1id, body={'status': 'closed'}, token=ADM['token'])
    check('G3 종료 → 200 · closed', st == 200 and js.get('status') == 'closed' and ((js.get('inquiry') or {}).get('statusLabel') == '종료'), (st, js))
    dbrow = db_one('SELECT status, admin_reply FROM inquiries WHERE id = ?', (q1id,))
    check('G4 종료해도 답변 글은 남는다', dbrow is not None and dbrow[0] == 'closed' and dbrow[1] == '수정된 답변입니다.', dbrow)
    st, js = req('GET', '/api/inquiries/mine', token=A['token'])
    m0 = ((js or {}).get('inquiries') or [{}])[0]
    check('G5 내 문의: 종료 · 답변 유지', m0.get('status') == 'closed' and m0.get('statusLabel') == '종료' and m0.get('adminReply') == '수정된 답변입니다.', m0)
    st, js = req('PATCH', '/api/admin/inquiries/%s' % q1id, body={'status': 'open'}, token=ADM['token'])
    check('G6 다시 열기 → open', st == 200 and js.get('status') == 'open', (st, js))
    st, js = req('PATCH', '/api/admin/inquiries/%s' % q1id, body={'status': 'answered'}, token=ADM['token'])
    check('G7 답변이 있으면 answered 로 되돌리기 → 200', st == 200 and js.get('status') == 'answered', (st, js))

    # 답변 없는 새 문의는 answered 로 못 바꾼다
    st, js = req('POST', '/api/inquiries', body={'category': '오류/버그', 'title': '3D 스캔이 멈춰요', 'body': '스캔 중간에 앱이 꺼져요.'}, token=A['token'])
    q2id = ((js or {}).get('inquiry') or {}).get('id')
    check('G8 A 두 번째 문의 등록 → 201', st == 201 and q2id, (st, js))
    st, js = req('PATCH', '/api/admin/inquiries/%s' % q2id, body={'status': 'answered'}, token=ADM['token'])
    check('G9 답변 없는 문의를 answered 로 → 400 reply_required', st == 400 and js and js.get('code') == 'bad_request', (st, js))

    # ── H. 다른 회원 · 건수 · 정렬(대기 먼저) ──
    st, js = req('POST', '/api/inquiries', body={'category': '공고/지원', 'title': '지원한 공고가 안 보여요', 'body': '지원 내역에서 사라졌어요.'}, token=B['token'])
    q3id = ((js or {}).get('inquiry') or {}).get('id')
    check('H1 B 문의 등록 → 201', st == 201 and q3id, (st, js))
    st, js = req('GET', '/api/admin/inquiries', token=ADM['token'])
    ids = [x['id'] for x in (js.get('inquiries') or [])]
    check('H2 관리자 전체 → 3건 · 답변 대기(open)가 먼저', st == 200 and js.get('count') == 3 and ids[0] == q3id, ids)
    check('H3 건수: open 2 · answered 1 · closed 0 · total 3', js.get('counts') == {'open': 2, 'answered': 1, 'closed': 0, 'total': 3}, js.get('counts'))
    st, js = req('GET', '/api/admin/inquiries?status=open', token=ADM['token'])
    check('H4 status=open → 2건', st == 200 and js.get('count') == 2, (st, js))
    st, js = req('GET', '/api/admin/inquiries', token=B['token'])
    check('H5 일반 회원 전체 목록 → 403', st == 403, (st, js))
    st, js = req('GET', '/api/inquiries/mine', token=A['token'])
    check('H6 A 내 문의 → 2건 (B 문의 안 섞임)', st == 200 and js.get('count') == 2 and all(x['id'] != q3id for x in js.get('inquiries') or []), (st, js))
    st, js = req('GET', '/api/inquiries/mine', token=B['token'])
    check('H7 B 내 문의 → 1건', st == 200 and js.get('count') == 1 and js['inquiries'][0]['id'] == q3id, (st, js))

    # ── I. 운영 현황판 ──
    st, js = req('GET', '/api/admin/stats', token=ADM['token'])
    s = (js or {}).get('stats') or {}
    check('I1 운영 현황판 inquiriesPending 2 · inquiriesTotal 3',
          st == 200 and s.get('inquiriesPending') == 2 and s.get('inquiriesTotal') == 3, (st, {k: s.get(k) for k in ('inquiriesPending', 'inquiriesTotal')}))

    # ── 결과 ──
    passed = sum(1 for _, ok in RESULTS if ok)
    total = len(RESULTS)
    print('\n=== %d / %d passed ===' % (passed, total))
    sys.exit(0 if passed == total else 1)


if __name__ == '__main__':
    main()
