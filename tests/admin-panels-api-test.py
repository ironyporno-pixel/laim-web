#!/usr/bin/env python3
"""관리자 콘솔 3패널 API 통합 검증 (로컬 wrangler pages dev + D1 + 목 GPU/Salad)

확인 항목
  1) 3D·GPU (/api/admin/splat)
     · 비로그인 401 · 비관리자 403
     · GET 목록 — GPU 상태(ready) · 작업 상태별 개수 · 보관 결과 용량 · 조각 길이 · 최근 실패 사유 · 소유자 표시
     · PATCH 취소(queued/running → failed '관리자 취소') · 완료 잡 취소 409
     · DELETE 결과 삭제(결과·조각·작업 행 정리) · 진행 중 409 · 없는 id 404
     · POST /api/admin/splat/server — 진행 중 작업 있으면 409 · 없으면 GPU 끄기(목 Salad /stop 호출) · 이미 꺼짐
  2) 차단·정지 (/api/admin/blocks)
     · GET — 정지 회원 · 회원 간 차단 · seed- 필터 · 신고 처리완료 기록
     · DELETE 차단 해제(행 삭제) · 없는 행 404 · 인자 없음 400
     · 정지 해제는 기존 PATCH /api/admin/users/:id { banned:false }
  3) 도구 사용 (/api/usage/tool · /api/admin/usage)
     · 잘못된 tool_id 400 · 정상 POST 20회(토큰·익명·별칭) 200
     · GET 통계 — 총·오늘·최근 7일·도구별·최근 30일·최근 기록
     · IP 해시 기준 분당 60회 초과 429
  4) /api/admin/stats — 운영 현황판 카드용 새 지표(bannedUsers · blocks · splatState · splatActive · usageToday · usageTotal)

실행: bash tests/admin-panels-runlocal.sh
"""
import glob
import hashlib
import json
import os
import sqlite3
import time
import urllib.error
import urllib.request

BASE = os.environ.get('AP_TEST_BASE', 'http://127.0.0.1:8795')
PERSIST = os.environ.get('AP_TEST_PERSIST', '/workspace/tmp/admin-panels-persist')
MOCK = os.environ.get('AP_TEST_MOCK', 'http://127.0.0.1:8899')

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


def req(method, path, body=None, token=None, extra=None, timeout=40):
    url = BASE + path
    data = None
    headers = {'Accept': 'application/json'}
    if body is not None:
        data = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    if token:
        headers['Authorization'] = 'Bearer ' + token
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


def mock_ctl(path, body=None):
    data = json.dumps(body or {}).encode()
    r = urllib.request.Request(MOCK + path, data=data, headers={'Content-Type': 'application/json'}, method='POST')
    with urllib.request.urlopen(r, timeout=10) as res:
        return json.loads(res.read().decode() or '{}')


def mock_calls():
    with urllib.request.urlopen(MOCK + '/__control/calls', timeout=10) as res:
        return json.loads(res.read().decode())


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


def register(phone, name):
    st, js = req('POST', '/api/auth/register', {'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js.get('ok'), f'register {name}: {st} {js}'
    row = q1('SELECT id FROM users WHERE phone = ?', (phone,))
    return {'token': js['token'], 'id': row['id'], 'name': name}


def main():
    now = int(time.time() * 1000)

    # ── 사용자 준비 ──
    admin = register('01094978540', '테스트관리자')
    u_a = register('01011112222', '차단테스터')
    u_b = register('01033334444', '신고테스터')

    # seed- 샘플 회원 하나 직접 삽입
    q(
        "INSERT OR REPLACE INTO users (id, phone, pin_hash, pin_salt, name, initial, created_at) "
        "VALUES ('seed-u-01', '01099990001', 'x', 'y', '샘플회원', '샘', ?)",
        (now,),
    )

    # ── 1) 3D·GPU ──
    print('\n[1] 3D 스캔 · GPU 현황')
    st, js = req('GET', '/api/admin/splat')
    check('splat GET 비로그인 401', st == 401, f'{st} {js}')
    st, js = req('GET', '/api/admin/splat', token=u_b['token'])
    check('splat GET 비관리자 403', st == 403, f'{st} {js}')
    st, js = req('POST', '/api/admin/splat/server', {}, token=u_b['token'])
    check('splat 서버 끄기 비관리자 403', st == 403, f'{st} {js}')

    J_QUEUED = 'a' * 24
    J_RUNNING = 'b' * 24
    J_DONE = 'c' * 24
    J_FAILED = 'd' * 24
    for jid, status, quality, frames, err, owner in [
        (J_QUEUED, 'queued', 'standard', 30, None, None),
        (J_RUNNING, 'running', 'quality', 60, None, None),
        (J_DONE, 'done', 'standard', 45, None, u_b['id']),
        (J_FAILED, 'failed', 'fast', 12, 'gpu_oom', None),
    ]:
        q(
            "INSERT OR REPLACE INTO splat_jobs (job_id, status, quality, frames, created_at, updated_at, finished_at, stored_at, error, owner_user_id, notified_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (jid, status, quality, frames, now - 5000, now - 1000,
             now - 1000 if status in ('done', 'failed') else None,
             now - 900 if status == 'done' else None,
             err, owner, now - 800 if status == 'done' else None),
        )
    q(
        "INSERT OR REPLACE INTO splat_results (job_id, splat_bytes, ply_bytes, gaussians, storage, splat_chunks, ply_chunks, stored_at) "
        "VALUES (?, 500000, 30000, 123456, 'd1', 2, 0, ?)",
        (J_DONE, now - 900),
    )
    q("INSERT OR REPLACE INTO splat_result_chunks (job_id, format, seq, data) VALUES (?, 'splat', 0, ?)", (J_DONE, 'A' * 100))
    q("INSERT OR REPLACE INTO splat_result_chunks (job_id, format, seq, data) VALUES (?, 'splat', 1, ?)", (J_DONE, 'B' * 50))
    q(
        "INSERT OR REPLACE INTO splat_server (id, state, awake_at, ready_at, last_activity_at, lease_until, stop_requested_at, stop_reason, updated_at) "
        "VALUES (1, 'ready', ?, ?, ?, ?, NULL, NULL, ?)",
        (now - 60000, now - 50000, now - 1000, now + 600000, now - 1000),
    )
    mock_ctl('/__control/state', {'gateway_ready': True, 'group_status': 'running'})

    st, js = req('GET', '/api/admin/splat', token=admin['token'])
    check('splat GET 200', st == 200 and js.get('ok'), f'{st} {js}')
    if st == 200:
        sv = js.get('server') or {}
        sm = js.get('summary') or {}
        jobs = js.get('jobs') or []
        check('GPU 상태 ready', sv.get('state') == 'ready', sv.get('state'))
        check('자동 전원 · 저장 D1', sv.get('autoPower') is True and sv.get('storage') == 'd1', sv)
        check('임대 남음', (sv.get('leaseLeftSec') or 0) > 0, sv.get('leaseLeftSec'))
        check('행 값 포함', (sv.get('row') or {}).get('state') == 'ready', sv.get('row'))
        check('활성 잡 ID', sv.get('activeJobId') in (J_QUEUED, J_RUNNING), sv.get('activeJobId'))
        check('요약 — 대기1 실행1 완료1 실패1', (sm.get('queued'), sm.get('running'), sm.get('done'), sm.get('failed')) == (1, 1, 1, 1), sm)
        check('요약 — 활성 2', sm.get('active') == 2, sm.get('active'))
        check('보관 결과 용량 합계', sm.get('resultCount') == 1 and sm.get('resultSplatBytes') == 500000 and sm.get('resultPlyBytes') == 30000, sm)
        check('D1 조각 길이 합계 150', sm.get('chunkCount') == 2 and sm.get('chunkChars') == 150, sm)
        rf = sm.get('recentFailed') or []
        check('최근 실패 사유', len(rf) == 1 and rf[0]['jobId'] == J_FAILED and rf[0]['error'] == 'gpu_oom', rf)
        check('작업 목록 4건', len(jobs) == 4, len(jobs))
        jmap = {j['jobId']: j for j in jobs}
        check('완료 잡 소유자 · 알림 · 결과', jmap[J_DONE]['ownerName'] == '신고테스터' and jmap[J_DONE]['notifiedAt'] and (jmap[J_DONE]['result'] or {}).get('splatBytes') == 500000, jmap[J_DONE])
        check('익명 잡 소유자 null', jmap[J_QUEUED]['ownerUserId'] is None and jmap[J_QUEUED]['ownerName'] is None, jmap[J_QUEUED])
        check('프레임 수', jmap[J_RUNNING]['frames'] == 60, jmap[J_RUNNING]['frames'])

    # 진행 중 작업이 있으면 GPU 끄기 409
    st, js = req('POST', '/api/admin/splat/server', {}, token=admin['token'])
    check('진행 중 작업 있으면 GPU 끄기 409', st == 409 and js.get('code') == 'job_active', f'{st} {js}')

    # 잘못된 action · 없는 id
    st, js = req('PATCH', f'/api/admin/splat/{J_QUEUED}', {'action': 'nope'}, token=admin['token'])
    check('모르는 action 400', st == 400, f'{st} {js}')
    st, js = req('PATCH', '/api/admin/splat/' + 'f' * 24, {'action': 'cancel'}, token=admin['token'])
    check('없는 작업 취소 404', st == 404, f'{st} {js}')
    st, js = req('PATCH', '/api/admin/splat/not-a-job', {'action': 'cancel'}, token=admin['token'])
    check('형식이 틀린 작업 id 404', st == 404, f'{st} {js}')

    # 취소 — queued → failed
    st, js = req('PATCH', f'/api/admin/splat/{J_QUEUED}', {'action': 'cancel'}, token=admin['token'])
    check('진행 중 작업 취소 200', st == 200 and js.get('status') == 'failed', f'{st} {js}')
    row = q1('SELECT status, error, finished_at FROM splat_jobs WHERE job_id = ?', (J_QUEUED,))
    check('취소 → failed · 관리자 취소', row['status'] == 'failed' and row['error'] == '관리자 취소' and row['finished_at'], row)

    # 완료 잡 취소 409
    st, js = req('PATCH', f'/api/admin/splat/{J_DONE}', {'action': 'cancel'}, token=admin['token'])
    check('완료 잡 취소 409', st == 409, f'{st} {js}')

    # 진행 중 작업 삭제 409
    st, js = req('DELETE', f'/api/admin/splat/{J_RUNNING}', token=admin['token'])
    check('진행 중 작업 삭제 409', st == 409, f'{st} {js}')

    # 취소한 작업 기록 삭제 200
    st, js = req('DELETE', f'/api/admin/splat/{J_QUEUED}', token=admin['token'])
    check('취소한 작업 기록 삭제 200', st == 200 and (js.get('deleted') or {}).get('job') == 1, f'{st} {js}')
    check('splat_jobs 행 삭제됨', q1('SELECT job_id FROM splat_jobs WHERE job_id = ?', (J_QUEUED,)) is None)

    # running 취소 후 삭제
    st, js = req('PATCH', f'/api/admin/splat/{J_RUNNING}', {'action': 'cancel'}, token=admin['token'])
    check('running 작업 취소 200', st == 200, f'{st} {js}')
    st, js = req('DELETE', f'/api/admin/splat/{J_RUNNING}', token=admin['token'])
    check('취소한 running 작업 삭제 200', st == 200, f'{st} {js}')

    # 완료 잡 결과 삭제 — 결과 · 조각 · 작업 행 정리
    st, js = req('DELETE', f'/api/admin/splat/{J_DONE}', token=admin['token'])
    check('완료 잡 결과 삭제 200', st == 200, f'{st} {js}')
    if st == 200:
        d = js.get('deleted') or {}
        check('삭제 결과 — 결과1 조각2 작업1', (d.get('result'), d.get('chunks'), d.get('job')) == (1, 2, 1), d)
    check('splat_results 삭제됨', q1('SELECT job_id FROM splat_results WHERE job_id = ?', (J_DONE,)) is None)
    check('splat_result_chunks 삭제됨', (q1('SELECT COUNT(*) AS n FROM splat_result_chunks WHERE job_id = ?', (J_DONE,)) or {}).get('n') == 0)
    st, js = req('DELETE', f'/api/admin/splat/{J_DONE}', token=admin['token'])
    check('이미 지운 작업 삭제 404', st == 404, f'{st} {js}')

    # 이제 활성 작업 없음 → GPU 끄기 200 + 목 Salad /stop 호출
    mock_call_before = mock_calls()['stop']
    st, js = req('POST', '/api/admin/splat/server', {}, token=admin['token'])
    check('GPU 끄기 200', st == 200 and js.get('stopping') is True, f'{st} {js}')
    calls = mock_calls()
    check('목 Salad /stop 호출됨', calls['stop'] == mock_call_before + 1, calls)
    row = q1('SELECT state, stop_requested_at, stop_reason, lease_until FROM splat_server WHERE id = 1')
    check('splat_server → stopping · admin_stop', row['state'] == 'stopping' and row['stop_reason'] == 'admin_stop' and row['lease_until'] == 0, row)
    log = q1("SELECT detail FROM admin_logs WHERE action = 'splat.server_stop' ORDER BY id DESC LIMIT 1")
    check('관리자 로그 splat.server_stop', bool(log), log)

    # 이미 꺼져 있으면 alreadyStopped
    mock_ctl('/__control/state', {'gateway_ready': False, 'group_status': 'stopped'})
    st, js = req('POST', '/api/admin/splat/server', {}, token=admin['token'])
    check('이미 꺼짐 → alreadyStopped', st == 200 and js.get('alreadyStopped') is True, f'{st} {js}')

    # ── 2) 차단 · 정지 ──
    print('\n[2] 차단 · 정지 회원')
    st, js = req('GET', '/api/admin/blocks')
    check('blocks GET 비로그인 401', st == 401, f'{st} {js}')
    st, js = req('GET', '/api/admin/blocks', token=u_b['token'])
    check('blocks GET 비관리자 403', st == 403, f'{st} {js}')

    # 차단: A → B (API), seed-u-01 → B (샘플 · 필터 대상)
    st, js = req('POST', '/api/blocks', {'blockedId': u_b['id']}, token=u_a['token'])
    check('회원 차단 생성 201', st == 201, f'{st} {js}')
    q('INSERT OR REPLACE INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)', ('seed-u-01', u_b['id'], now - 100))

    # 정지: A 7일 정지 · seed-u-01 영구 정지
    st, js = req('PATCH', f'/api/admin/users/{u_a["id"]}', {'banned': True, 'bannedDays': 7, 'bannedReason': '테스트 정지'}, token=admin['token'])
    check('회원 정지 PATCH 200', st == 200 and (js.get('user') or {}).get('banned') is True, f'{st} {js}')
    q('UPDATE users SET banned_at = ?, banned_until = NULL, banned_reason = ? WHERE id = ?', (now - 500, '샘플 정지', 'seed-u-01'))

    # 신고 처리완료 기록
    q(
        "INSERT OR REPLACE INTO reports (id, reporter_id, target_type, target_id, reason, detail, status, created_at) "
        "VALUES ('rep_test_done', ?, 'user', ?, '비매너', '욕설 반복', '처리완료', ?)",
        (u_b['id'], u_a['id'], now - 300),
    )

    st, js = req('GET', '/api/admin/blocks', token=admin['token'])
    check('blocks GET 200', st == 200 and js.get('ok'), f'{st} {js}')
    if st == 200:
        c = js.get('counts') or {}
        check('정지 1명 · 차단 1건 · 샘플 차단 1건 · 샘플 정지 1명', (c.get('banned'), c.get('blocks'), c.get('seedBlocks'), c.get('seedBanned')) == (1, 1, 1, 1), c)
        check('신고 처리완료 1건', c.get('reportsDone') == 1, c)
        bu = js.get('bannedUsers') or []
        check('정지 회원 목록 — A · 사유 · 7일', len(bu) == 1 and bu[0]['name'] == '차단테스터' and bu[0]['bannedReason'] == '테스트 정지' and bu[0]['bannedUntil'], bu)
        bl = js.get('blocks') or []
        check('차단 목록 — A→B · 이름 · 마스킹 전화', len(bl) == 1 and bl[0]['blockerName'] == '차단테스터' and bl[0]['blockedName'] == '신고테스터' and '****' in bl[0]['blockedPhoneMasked'], bl)
        rd = js.get('reportsDone') or []
        check('신고 처리완료 기록', len(rd) == 1 and rd[0]['targetType'] == 'user' and rd[0]['reason'] == '비매너' and rd[0]['reporterName'] == '신고테스터', rd)

    # 차단 해제
    st, js = req('DELETE', '/api/admin/blocks', token=admin['token'])
    check('차단 해제 인자 없음 400', st == 400, f'{st} {js}')
    st, js = req('DELETE', f'/api/admin/blocks?blocker={u_a["id"]}&blocked={u_b["id"]}', token=admin['token'])
    check('차단 해제 200 · removed 1', st == 200 and js.get('removed') == 1, f'{st} {js}')
    check('user_blocks 행 삭제됨', q1('SELECT blocker_id FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?', (u_a['id'], u_b['id'])) is None)
    st, js = req('DELETE', f'/api/admin/blocks?blocker={u_a["id"]}&blocked={u_b["id"]}', token=admin['token'])
    check('없는 차단 해제 404', st == 404, f'{st} {js}')
    log = q1("SELECT detail FROM admin_logs WHERE action = 'block.remove' ORDER BY id DESC LIMIT 1")
    check('관리자 로그 block.remove', bool(log), log)

    # 정지 해제(기존 PATCH)
    st, js = req('PATCH', f'/api/admin/users/{u_a["id"]}', {'banned': False}, token=admin['token'])
    check('정지 해제 PATCH 200', st == 200 and (js.get('user') or {}).get('banned') is False, f'{st} {js}')
    st, js = req('GET', '/api/admin/blocks', token=admin['token'])
    check('정지 해제 후 정지 회원 0명', st == 200 and (js.get('counts') or {}).get('banned') == 0, js.get('counts'))

    # ── 3) 도구 사용 ──
    print('\n[3] 도구 사용 통계')
    st, js = req('GET', '/api/admin/usage')
    check('usage GET 비로그인 401', st == 401, f'{st} {js}')
    st, js = req('GET', '/api/admin/usage', token=u_b['token'])
    check('usage GET 비관리자 403', st == 403, f'{st} {js}')
    st, js = req('POST', '/api/usage/tool', {'toolId': 'unknown_tool'})
    check('잘못된 tool_id 400', st == 400, f'{st} {js}')
    st, js = req('POST', '/api/usage/tool', {})
    check('tool_id 없음 400', st == 400, f'{st} {js}')

    # 정상 20회 — 토큰 10(scan) · 익명 5(pay) + 3(calc, 별칭 1) + 2(level, laser 별칭) = 익명 10
    ok_count = 0
    for _ in range(10):
        st, js = req('POST', '/api/usage/tool', {'toolId': 'scan', 'source': 'app'}, token=u_b['token'])
        ok_count += (st == 200 and js.get('ok') is True)
    for _ in range(5):
        st, js = req('POST', '/api/usage/tool', {'toolId': 'pay', 'source': 'app'})
        ok_count += (st == 200 and js.get('ok') is True)
    for i in range(3):
        st, js = req('POST', '/api/usage/tool', {'toolId': 'calculator' if i == 0 else 'calc', 'source': 'web'})
        ok_count += (st == 200 and js.get('ok') is True)
    for i in range(2):
        st, js = req('POST', '/api/usage/tool', {'toolId': 'laser' if i == 0 else 'level'})
        ok_count += (st == 200 and js.get('ok') is True)
    check('정상 POST 20회 모두 200', ok_count == 20, ok_count)

    # 저장 확인 — 별칭 정리 · 토큰/익명 구분
    rows = q("SELECT tool_id, COUNT(*) AS n FROM tool_usage GROUP BY tool_id ORDER BY tool_id")
    counts = {r['tool_id']: r['n'] for r in rows}
    check('별칭 정리 — scan10 · pay5 · calc3 · level2', counts == {'calc': 3, 'level': 2, 'pay': 5, 'scan': 10}, counts)
    anon = q1("SELECT COUNT(*) AS n FROM tool_usage WHERE user_id IS NULL")
    mine = q1("SELECT COUNT(*) AS n FROM tool_usage WHERE user_id = ?", (u_b['id'],))
    check('토큰 10건 user_id 저장 · 익명 10건 NULL', anon['n'] == 10 and mine['n'] == 10, (anon, mine))

    st, js = req('GET', '/api/admin/usage', token=admin['token'])
    check('usage GET 200', st == 200 and js.get('ok'), f'{st} {js}')
    if st == 200:
        sm = js.get('summary') or {}
        check('총 20 · 오늘 20 · 최근 7일 20 · 30일 20', (sm.get('total'), sm.get('today'), sm.get('last7'), sm.get('last30')) == (20, 20, 20, 20), sm)
        by = {t['toolId']: t for t in (js.get('byTool') or [])}
        check('도구별 — scan10(오늘10) · pay5 · calc3 · level2', by.get('scan', {}).get('count') == 10 and by.get('scan', {}).get('today') == 10 and by.get('pay', {}).get('count') == 5 and by.get('calc', {}).get('count') == 3 and by.get('level', {}).get('count') == 2, by)
        check('도구명 한국어 라벨', by.get('scan', {}).get('label') == '3D 스캔' and by.get('pay', {}).get('label') == '일당 · 정산', by)
        daily = js.get('daily') or []
        check('최근 30일 30칸 · 오늘 값 20', len(daily) == 30 and daily[-1]['count'] == 20, (len(daily), daily[-1] if daily else None))
        recent = js.get('recent') or []
        check('최근 기록 20건 — 익명 · 회원 이름', len(recent) == 20 and any(r['userName'] == '익명' for r in recent) and any(r['userName'] == '신고테스터' for r in recent), (len(recent), recent[:2]))

    # IP 해시 기준 분당 60회 — 다른 IP 로 61회 보내 61번째 429
    ip_hdr = {'CF-Connecting-IP': '203.0.113.7'}
    first60 = []
    for _ in range(60):
        st, js = req('POST', '/api/usage/tool', {'toolId': 'scan'}, extra=ip_hdr)
        first60.append(st)
    check('같은 IP 1분 60회까지 200', first60.count(200) == 60, {s: first60.count(s) for s in set(first60)})
    st, js = req('POST', '/api/usage/tool', {'toolId': 'scan'}, extra=ip_hdr)
    check('61번째 429 tool_usage_rate_limited', st == 429 and js.get('code') == 'tool_usage_rate_limited', f'{st} {js}')

    # ── 4) 운영 현황판 지표 ──
    print('\n[4] /api/admin/stats 추가 지표')
    st, js = req('GET', '/api/admin/stats', token=admin['token'])
    check('stats 200', st == 200 and js.get('ok'), f'{st} {js}')
    if st == 200:
        s = js.get('stats') or {}
        check('stats — bannedUsers 0 · blocks 0 (해제 후)', s.get('bannedUsers') == 0 and s.get('blocks') == 0, s)
        check('stats — splatState · splatActive 0', isinstance(s.get('splatState'), str) and s.get('splatActive') == 0, s)
        check('stats — 도구 사용 오늘 80 · 누적 80', s.get('usageToday') == 80 and s.get('usageTotal') == 80, (s.get('usageToday'), s.get('usageTotal')))

    print(f'\n결과: PASS {PASS} / FAIL {FAIL}')
    if FAIL:
        for f in FAILS:
            print('  -', f)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
