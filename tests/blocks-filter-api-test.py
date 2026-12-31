#!/usr/bin/env python3
"""차단(user_blocks)이 커뮤니티 목록뿐 아니라 채팅·공고에도 적용되는지 통합 검증 (로컬 wrangler pages dev + D1)

확인 항목
  1) POST /api/blocks — 401 · 본인 400 · 없는 회원 404 · 중복 409 · 성공 201
  2) GET /api/blocks — 차단한 회원 이름·id 목록
  3) 차단 뒤(양방향)
     · 채팅: /api/sync · /api/rooms 목록에서 방이 사라지고, 방 단건 404, 메시지 보내기 403 blocked
     · 공고: 목록에서 상대 공고가 빠지고, 상세 404 (내 공고는 그대로)
     · 커뮤니티: 상대 글 목록에서 빠짐
     · 제3자(carol)에게는 그대로 보인다
  4) DELETE /api/blocks/:id 로 해제하면 방·공고·메시지가 다시 보인다

실행: bash tests/blocks-filter-runlocal.sh
"""
import json
import os
import urllib.error
import urllib.request

BASE = os.environ.get('CF_TEST_BASE', 'http://127.0.0.1:8791')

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


def register(phone, name):
    st, js = req('POST', '/api/auth/register', {'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js.get('ok'), f'register {name}: {st} {js}'
    return {'token': js['token'], 'name': name}


def create_job(user, title, process='목공'):
    st, js = req('POST', '/api/jobs', {
        'process': process, 'role': '기공', 'title': title, 'payType': '일당', 'payAmount': 200000,
        'dongName': '잠실동', 'startInDays': 1, 'site': '테스트 현장', 'memo': '차단 필터 테스트',
    }, token=user['token'])
    assert st == 201 and js.get('ok'), f'create_job: {st} {js}'
    return js['job']


def main():
    alice = register('01093330001', '앨리스발주')   # 발주자
    bob = register('01093330002', '밥지원자')       # 지원자 (차단한 사람)
    carol = register('01093330003', '캐롤구경')     # 제3자

    job_a = create_job(alice, '앨리스 목공 공고')
    alice_id = job_a['ownerId']
    job_b = create_job(bob, '밥 전기 공고', process='전기')
    bob_id = job_b['ownerId']
    check('계정 id 확보 — 공고 ownerId', bool(alice_id) and bool(bob_id) and alice_id != bob_id, f'{alice_id} {bob_id}')

    # bob 이 alice 공고에 지원 → 채팅방 R
    st, js = req('POST', f'/api/jobs/{job_a["id"]}/apply', {'message': '지원합니다', 'available': '내일부터'}, token=bob['token'])
    check('지원 → 채팅방 생성 201', st == 201 and js.get('ok') and (js.get('application') or {}).get('roomId'), f'{st} {js}')
    room_id = (js.get('application') or {}).get('roomId') or js.get('roomId')
    if not room_id:
        st, js2 = req('GET', '/api/sync', token=bob['token'])
        room_id = (js2.get('rooms') or [{}])[0].get('id')
    check('채팅방 id 확보', bool(room_id), str(room_id))

    # 차단 전 커뮤니티 글
    st, js = req('POST', '/api/community', {'cat': 'tip', 'title': '밥의 시공 팁', 'body': '차단 필터 커뮤니티 글', 'process': '전기'},
                 token=bob['token'])
    assert st == 201 and js.get('ok'), f'community: {st} {js}'
    post_b = js['post']

    print('\n[1] 차단 전 — 다 보인다')
    st, js = req('GET', '/api/sync', token=alice['token'])
    check('alice sync — 방 있음 · 밥 공고 있음', any(r['id'] == room_id for r in js.get('rooms', []))
          and any(j['id'] == job_b['id'] for j in js.get('jobs', [])), f"{st} rooms={[r['id'] for r in js.get('rooms', [])]}")
    st, js = req('GET', '/api/community', token=alice['token'])
    check('alice 커뮤니티 — 밥 글 있음', any(p['id'] == post_b['id'] for p in js.get('posts', [])), str(st))

    print('\n[2] 차단 검증')
    st, js = req('POST', '/api/blocks', {'blockedId': alice_id})
    check('비로그인 차단 401', st == 401, f'{st} {js}')
    st, js = req('POST', '/api/blocks', {'blockedId': bob_id}, token=bob['token'])
    check('본인 차단 400', st == 400, f'{st} {js}')
    st, js = req('POST', '/api/blocks', {'blockedId': 'u_없는사람'}, token=bob['token'])
    check('없는 회원 차단 404', st == 404, f'{st} {js}')
    st, js = req('POST', '/api/blocks', {'blockedId': alice_id}, token=bob['token'])
    check('bob → alice 차단 201', st == 201 and js.get('ok') and js.get('blockedId') == alice_id, f'{st} {js}')
    st, js = req('POST', '/api/blocks', {'blockedId': alice_id}, token=bob['token'])
    check('중복 차단 409', st == 409, f'{st} {js}')
    st, js = req('GET', '/api/blocks', token=bob['token'])
    check('차단 목록 — alice 1명', st == 200 and js.get('count') == 1 and js['blocks'][0]['blockedId'] == alice_id
          and js['blocks'][0]['name'] == alice['name'], f'{st} {js}')

    print('\n[3] 차단 뒤 — 채팅이 사라지고 메시지가 막힌다 (양방향)')
    st, js = req('GET', '/api/sync', token=alice['token'])
    check('alice sync — 방 사라짐', not any(r['id'] == room_id for r in js.get('rooms', [])), str([r['id'] for r in js.get('rooms', [])]))
    st, js = req('GET', '/api/sync', token=bob['token'])
    check('bob(차단한 사람) sync — 방도 사라짐', not any(r['id'] == room_id for r in js.get('rooms', [])), str([r['id'] for r in js.get('rooms', [])]))
    st, js = req('GET', '/api/rooms', token=alice['token'])
    check('GET /api/rooms — alice 방 없음', st == 200 and not any(r['id'] == room_id for r in js.get('rooms', [])), f'{st}')
    st, js = req('GET', f'/api/rooms/{room_id}', token=alice['token'])
    check('방 단건 404 (alice)', st == 404, f'{st} {js}')
    st, js = req('GET', f'/api/rooms/{room_id}', token=bob['token'])
    check('방 단건 404 (bob)', st == 404, f'{st} {js}')
    st, js = req('POST', f'/api/rooms/{room_id}/messages', {'text': '안녕하세요'}, token=alice['token'])
    check('alice 메시지 → 403 blocked', st == 403 and js.get('code') == 'blocked', f'{st} {js}')
    st, js = req('POST', f'/api/rooms/{room_id}/messages', {'text': '안녕하세요'}, token=bob['token'])
    check('bob 메시지 → 403 blocked', st == 403 and js.get('code') == 'blocked', f'{st} {js}')

    print('\n[4] 차단 뒤 — 공고·커뮤니티 필터')
    st, js = req('GET', '/api/jobs', token=alice['token'])
    check('alice 공고 목록 — 밥 공고 빠짐 · 내 공고는 있음', not any(j['id'] == job_b['id'] for j in js.get('jobs', []))
          and any(j['id'] == job_a['id'] for j in js.get('jobs', [])), f'{st}')
    st, js = req('GET', '/api/sync', token=alice['token'])
    check('alice sync jobs — 밥 공고 빠짐', not any(j['id'] == job_b['id'] for j in js.get('jobs', [])), f'{st}')
    st, js = req('GET', f'/api/jobs/{job_b["id"]}', token=alice['token'])
    check('밥 공고 상세 404 (alice)', st == 404, f'{st} {js}')
    st, js = req('GET', f'/api/jobs/{job_a["id"]}', token=alice['token'])
    check('내 공고 상세는 그대로 200 (alice)', st == 200 and js.get('ok'), f'{st}')
    st, js = req('GET', f'/api/jobs/{job_a["id"]}', token=bob['token'])
    check('차단당한 bob 에게도 alice 공고 상세 404', st == 404, f'{st} {js}')
    st, js = req('GET', f'/api/jobs/{job_b["id"]}', token=bob['token'])
    check('bob 자기 공고는 200', st == 200 and js.get('ok'), f'{st}')
    st, js = req('GET', '/api/jobs', token=carol['token'])
    check('제3자 carol — 밥 공고 그대로 보임', any(j['id'] == job_b['id'] for j in js.get('jobs', [])), f'{st}')
    st, js = req('GET', f'/api/jobs/{job_b["id"]}', token=carol['token'])
    check('제3자 carol — 밥 공고 상세 200', st == 200, f'{st}')
    st, js = req('GET', '/api/community', token=alice['token'])
    check('alice 커뮤니티 — 밥 글 빠짐', not any(p['id'] == post_b['id'] for p in js.get('posts', [])), f'{st}')
    st, js = req('GET', '/api/community', token=carol['token'])
    check('제3자 carol 커뮤니티 — 밥 글 그대로', any(p['id'] == post_b['id'] for p in js.get('posts', [])), f'{st}')

    print('\n[5] 차단 해제 — 다시 보인다')
    st, js = req('DELETE', f'/api/blocks/{alice_id}', token=bob['token'])
    check('DELETE /api/blocks/:id — removed 1', st == 200 and js.get('ok') and js.get('removed') == 1, f'{st} {js}')
    st, js = req('GET', '/api/blocks', token=bob['token'])
    check('차단 목록 비었음', st == 200 and js.get('count') == 0, f'{st} {js}')
    st, js = req('GET', '/api/sync', token=alice['token'])
    check('alice sync — 방·밥 공고 다시 보임', any(r['id'] == room_id for r in js.get('rooms', []))
          and any(j['id'] == job_b['id'] for j in js.get('jobs', [])), f"{st}")
    st, js = req('GET', f'/api/jobs/{job_b["id"]}', token=alice['token'])
    check('밥 공고 상세 다시 200', st == 200 and js.get('ok'), f'{st} {js}')
    st, js = req('POST', f'/api/rooms/{room_id}/messages', {'text': '다시 인사드려요'}, token=alice['token'])
    check('메시지 다시 전송 201', st == 201 and js.get('ok'), f'{st} {js}')

    print(f'\n=== PASS {PASS} · FAIL {FAIL} ===')
    if FAILS:
        for f in FAILS:
            print('  ✗', f)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
