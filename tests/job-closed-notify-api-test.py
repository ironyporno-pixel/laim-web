#!/usr/bin/env python3
"""채용 완료 알림 — 다른 지원자 통합 검증 (로컬 wrangler pages dev + D1)

확인 항목
  1) 작업 확정(공고 마감) 시: 그 공고에 지원했던 다른 지원자에게만
     '채용이 완료됐어요' (kind=hired) 알림 — 공고주 · 확정된 지원자는 제외
  2) 같은 공고의 작업 완료 때: 다른 지원자에게 중복 알림이 가지 않는다 (공고당 1회)
  3) 작업 확정이 취소되고 다시 확정해도 이미 보낸 공고는 다시 보내지 않는다
  4) 알림 표시(closed_notified_at)가 없는 채로 '작업 완료'를 맞은 공고는 완료 시점에 한 번 보낸다
  5) 다른 지원자가 없는 공고는 알림을 만들지 않고, 표시도 남기지 않는다
  6) 앱이 보는 /api/notices · /api/sync 에 알림이 들어온다 (kind · title · body)

실행: bash tests/job-closed-notify-runlocal.sh
"""
import glob
import json
import os
import sqlite3
import urllib.error
import urllib.request

BASE = os.environ.get('JOB_CLOSED_TEST_BASE', 'http://127.0.0.1:8791')
PERSIST = os.environ.get('JOB_CLOSED_TEST_PERSIST', '/workspace/tmp/job-closed-persist')

CLOSED_TITLE = '채용이 완료됐어요'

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


def db():
    con = sqlite3.connect(db_file(), timeout=15)
    con.row_factory = sqlite3.Row
    return con


def q(sql, args=()):
    con = db()
    rows = con.execute(sql, args).fetchall()
    con.close()
    return [dict(r) for r in rows]


def q1(sql, args=()):
    rows = q(sql, args)
    return rows[0] if rows else None


def run(sql, args=()):
    con = db()
    con.execute(sql, args)
    con.commit()
    con.close()


def register(phone, name):
    st, js = req('POST', '/api/auth/register', {'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js.get('ok'), f'register {name}: {st} {js}'
    uid = q1('SELECT id FROM users WHERE phone = ?', (phone,))['id']
    return {'token': js['token'], 'id': uid, 'name': name}


def post_job(owner, title, dong='잠실동'):
    st, js = req('POST', '/api/jobs', {
        'process': '목공', 'role': '기공', 'title': title, 'payType': '일당', 'payAmount': 200000,
        'dongName': dong, 'memo': '채용 알림 테스트', 'startInDays': 1, 'periodDays': 1,
    }, token=owner['token'])
    assert st == 201 and js.get('ok'), f'post_job: {st} {js}'
    return js['job']


def apply(user, job_id):
    st, js = req('POST', f'/api/jobs/{job_id}/apply', {'message': '지원합니다', 'available': '내일부터'}, token=user['token'])
    assert st == 201 and js.get('ok'), f'apply: {st} {js}'
    return js['roomId']


def confirm(owner, room_id, token=None):
    return req('POST', f'/api/rooms/{room_id}/confirm', {
        'card': {'dateLabel': '12월 30일', 'timeLabel': '08:00', 'address': '잠실동 현장', 'payLabel': '일당 20만원'},
    }, token=(token or owner)['token'])


def complete(user, room_id):
    return req('POST', f'/api/rooms/{room_id}/complete', {}, token=user['token'])


def closed_notices(uid, body_like=None):
    if body_like is None:
        return q('SELECT kind, title, body FROM notices WHERE user_id = ? AND title = ?', (uid, CLOSED_TITLE))
    return q('SELECT kind, title, body FROM notices WHERE user_id = ? AND title = ? AND body LIKE ?',
             (uid, CLOSED_TITLE, f'%{body_like}%'))


def job_row(job_id):
    return q1('SELECT status, confirmed_with, closed_notified_at FROM jobs WHERE id = ?', (job_id,))


def main():
    print('== 사용자 준비 ==')
    owner = register('01011110001', '강대표')
    app_a = register('01011110002', '박확정')
    app_b = register('01011110003', '김지원')
    app_c = register('01011110004', '이지원')

    # ─────────────────────────────────────────────────────────────
    print('== Job1: 작업 확정 시 다른 지원자에게 알림 · 완료 시 중복 없음 ==')
    t1 = '채용완료 알림 테스트 공고 1'
    j1 = post_job(owner, t1)
    room_a = apply(app_a, j1['id'])
    apply(app_b, j1['id'])
    apply(app_c, j1['id'])

    st, js = confirm(owner, room_a)
    check('확정 200', st == 200 and js.get('ok'), f'{st} {js}')
    # 확장 컬럼(jobs.closed_notified_at)은 마이그레이션 없이 첫 확정 요청에서 지연 보강된다
    cols = [r['name'] for r in q('PRAGMA table_info(jobs)')]
    check('jobs.closed_notified_at 컬럼 지연 보강', 'closed_notified_at' in cols, cols)

    b_closed = closed_notices(app_b['id'], t1)
    c_closed = closed_notices(app_c['id'], t1)
    check('다른 지원자 B — 채용 완료 알림 1건', len(b_closed) == 1, b_closed)
    check('다른 지원자 C — 채용 완료 알림 1건', len(c_closed) == 1, c_closed)
    check('알림 kind=hired', b_closed and b_closed[0]['kind'] == 'hired', b_closed)
    check('알림 본문 = "제목 · 동네"', b_closed and b_closed[0]['body'] == f'{t1} · 잠실동', b_closed)
    check('확정된 지원자 A — 채용 완료 알림 없음', len(closed_notices(app_a['id'], t1)) == 0,
          closed_notices(app_a['id'], t1))
    check('공고주 — 채용 완료 알림 없음', len(closed_notices(owner['id'], t1)) == 0)
    a_notices = q('SELECT title FROM notices WHERE user_id = ?', (app_a['id'],))
    check('확정된 지원자 A — 기존 "작업이 확정됐어요" 알림은 그대로',
          any(n['title'] == '작업이 확정됐어요' for n in a_notices), a_notices)
    r1 = job_row(j1['id'])
    check('공고 마감 + closed_notified_at 기록', r1['status'] == '마감' and r1['closed_notified_at'] is not None, r1)

    st, js = req('GET', '/api/notices', token=app_b['token'])
    hit = [n for n in (js.get('notices') or []) if n.get('title') == CLOSED_TITLE and t1 in n.get('body', '')]
    check('GET /api/notices (지원자 B) — 알림 목록에 1건 · kind hired · 읽지 않음',
          st == 200 and len(hit) == 1 and hit[0]['kind'] == 'hired' and hit[0]['read'] is False, hit)

    st, js = req('GET', '/api/notices', token=app_c['token'])
    hit = [n for n in (js.get('notices') or []) if n.get('title') == CLOSED_TITLE and t1 in n.get('body', '')]
    check('GET /api/notices (지원자 C) — 알림 목록에 1건', st == 200 and len(hit) == 1, hit)

    st, js = req('GET', '/api/sync', token=app_b['token'])
    hit = [n for n in (js.get('notices') or []) if n.get('title') == CLOSED_TITLE and t1 in n.get('body', '')]
    check('GET /api/sync (지원자 B) — 알림 목록에 포함', st == 200 and len(hit) == 1, hit)

    st, js = complete(owner, room_a)
    check('작업 완료 200', st == 200 and js.get('ok'), f'{st} {js}')
    check('작업 완료 뒤에도 다른 지원자 B 알림 1건 그대로', len(closed_notices(app_b['id'], t1)) == 1,
          closed_notices(app_b['id'], t1))
    check('작업 완료 뒤에도 다른 지원자 C 알림 1건 그대로', len(closed_notices(app_c['id'], t1)) == 1,
          closed_notices(app_c['id'], t1))
    check('확정된 지원자 A — 채용 완료 알림 없음', len(closed_notices(app_a['id'], t1)) == 0,
          closed_notices(app_a['id'], t1))
    a_complete = q("SELECT title FROM notices WHERE user_id = ? AND title = '작업이 완료됐어요'", (app_a['id'],))
    check('확정된 지원자 A — "작업이 완료됐어요" 알림은 그대로', len(a_complete) == 1, a_complete)
    r1 = job_row(j1['id'])
    check('공고 완료', r1['status'] == '완료', r1)

    # ─────────────────────────────────────────────────────────────
    print('== Job2: 확정 취소 → 다시 확정해도 같은 공고는 다시 알리지 않는다 ==')
    t2 = '채용완료 알림 테스트 공고 2'
    j2 = post_job(owner, t2, dong='가락동')
    room_b2 = apply(app_b, j2['id'])
    room_c2 = apply(app_c, j2['id'])

    st, js = confirm(owner, room_b2)
    check('Job2 확정 200', st == 200, f'{st} {js}')
    check('Job2 다른 지원자 C — 채용 완료 알림 1건', len(closed_notices(app_c['id'], t2)) == 1,
          closed_notices(app_c['id'], t2))
    check('Job2 확정된 지원자 B — 채용 완료 알림 없음', len(closed_notices(app_b['id'], t2)) == 0)

    st, js = req('POST', f'/api/rooms/{room_b2}/cancel', {'reason': '일정이 바뀌었어요', 'kind': 'cancel'}, token=owner['token'])
    check('Job2 확정 취소 200', st == 200 and js.get('ok'), f'{st} {js}')
    check('Job2 취소 뒤 공고 다시 모집중', job_row(j2['id'])['status'] == '모집중', job_row(j2['id']))

    st, js = confirm(owner, room_c2)
    check('Job2 다른 지원자와 재확정 200', st == 200 and js.get('ok'), f'{st} {js}')
    check('Job2 재확정 뒤 C — 채용 완료 알림 여전히 1건 (중복 없음)', len(closed_notices(app_c['id'], t2)) == 1,
          closed_notices(app_c['id'], t2))
    check('Job2 재확정 때 새로 "작업이 확정됐어요" 를 받은 C — 알림은 정상',
          len(q("SELECT 1 FROM notices WHERE user_id = ? AND title = '작업이 확정됐어요'", (app_c['id'],))) == 1)
    check('Job2 재확정 뒤에도 B — 채용 완료 알림 0건 (공고당 한 번)', len(closed_notices(app_b['id'], t2)) == 0,
          closed_notices(app_b['id'], t2))

    # ─────────────────────────────────────────────────────────────
    print('== Job3: 알림 표시 없이 작업 완료를 맞으면(예: 기능 배포 전 확정된 공고) 완료 때 한 번 보낸다 ==')
    t3 = '채용완료 알림 테스트 공고 3'
    j3 = post_job(owner, t3, dong='천호동')
    room_b3 = apply(app_b, j3['id'])
    room_c3 = apply(app_c, j3['id'])
    st, js = confirm(owner, room_b3)
    check('Job3 확정 200', st == 200, f'{st} {js}')
    # 배포 전 확정된 공고처럼 만든다 — 보낸 표시와 알림을 지운다
    run('UPDATE jobs SET closed_notified_at = NULL WHERE id = ?', (j3['id'],))
    run('DELETE FROM notices WHERE user_id = ? AND title = ? AND body LIKE ?', (app_c['id'], CLOSED_TITLE, f'%{t3}%'))
    check('Job3 준비 — C 알림 0건 · 표시 없음',
          len(closed_notices(app_c['id'], t3)) == 0 and job_row(j3['id'])['closed_notified_at'] is None)

    st, js = complete(owner, room_b3)
    check('Job3 작업 완료 200', st == 200 and js.get('ok'), f'{st} {js}')
    c3 = closed_notices(app_c['id'], t3)
    check('Job3 완료 시점 — C 채용 완료 알림 1건', len(c3) == 1, c3)
    check('Job3 완료 알림 본문 = "제목 · 천호동"', c3 and c3[0]['body'] == f'{t3} · 천호동' and c3[0]['kind'] == 'hired', c3)
    check('Job3 완료 뒤 closed_notified_at 기록', job_row(j3['id'])['closed_notified_at'] is not None, job_row(j3['id']))
    check('Job3 확정된 지원자 B — 채용 완료 알림 없음', len(closed_notices(app_b['id'], t3)) == 0)

    # ─────────────────────────────────────────────────────────────
    print('== Job4: 다른 지원자가 없으면 알림도, 표시도 남기지 않는다 ==')
    t4 = '채용완료 알림 테스트 공고 4'
    j4 = post_job(owner, t4, dong='성수동')
    room_b4 = apply(app_b, j4['id'])
    st, js = confirm(owner, room_b4)
    check('Job4 확정 200', st == 200, f'{st} {js}')
    all4 = q('SELECT user_id FROM notices WHERE title = ? AND body LIKE ?', (CLOSED_TITLE, f'%{t4}%'))
    check('Job4 채용 완료 알림 0건', len(all4) == 0, all4)
    check('Job4 closed_notified_at 비어 있음', job_row(j4['id'])['closed_notified_at'] is None, job_row(j4['id']))

    # ─────────────────────────────────────────────────────────────
    print()
    print(f'RESULT {PASS}/{PASS + FAIL} passed, {FAIL} failed')
    if FAILS:
        for f in FAILS:
            print('  - ' + f)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
