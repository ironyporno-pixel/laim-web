#!/usr/bin/env python3
"""커뮤니티 글 찜(북마크) 통합 검증 (로컬 wrangler pages dev + D1)

확인 항목
  1) 찜 토글 — POST /api/community/:id/favorite → { ok, favorited }, 사람마다 한 번
  2) 좋아요와 별개 — 좋아요 수(likes) 는 그대로, liked 와 favorited 가 따로 움직인다
  3) 목록·상세 DTO 의 favorited — 나에게만 true, 다른 사람에게는 false
  4) sync 응답의 communityFavorites — 최신 찜 먼저, 해제하면 빠진다
  5) 없는 글 404 · 비로그인 401 · 익명 글도 찜 가능

실행: bash tests/community-favorites-runlocal.sh
"""
import json
import os
import urllib.error
import urllib.request

BASE = os.environ.get('CF_TEST_BASE', 'http://127.0.0.1:8797')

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


def create_community(user, cat, title, body, **extra):
    payload = {'cat': cat, 'title': title, 'body': body}
    payload.update(extra)
    st, js = req('POST', '/api/community', payload, token=user['token'])
    assert st == 201 and js.get('ok'), f'create_community: {st} {js}'
    return js['post']


def find_post(posts, pid):
    return next((p for p in posts if p.get('id') == pid), None)


def main():
    author = register('01091110001', '글쓴이C')
    viewer = register('01091110002', '찜하는사람A')
    other = register('01091110003', '구경하는사람B')

    p1 = create_community(author, 'tip', '문틀 수평 팁', '수평계를 두 번 보세요', process='목공')
    p2 = create_community(author, 'review', '목공 마감 후기', '깔끔하게 끝냈습니다', process='목공')
    p3 = create_community(author, 'pay', '익명으로 올린 단가 이야기', '요즘 목공 일당은요', anon=True)

    print('\n[1] 찜 토글')
    st, js = req('POST', f'/api/community/{p1["id"]}/favorite', token=viewer['token'])
    check('찜하기 200 · favorited true', st == 200 and js.get('ok') is True and js.get('favorited') is True, f'{st} {js}')

    st, js = req('GET', f'/api/community/{p1["id"]}', token=viewer['token'])
    check('상세 DTO — 나에게 favorited true', st == 200 and js.get('post', {}).get('favorited') is True, f'{st} {js}')

    st, js = req('GET', f'/api/community/{p1["id"]}', token=other['token'])
    check('상세 DTO — 다른 사람에게 favorited false', st == 200 and js.get('post', {}).get('favorited') is False, f'{st} {js}')

    st, js = req('GET', '/api/community', token=viewer['token'])
    row = find_post(js.get('posts', []), p1['id'])
    check('목록 DTO — 나에게 favorited true', row is not None and row.get('favorited') is True, str(row))
    st, js = req('GET', '/api/community', token=other['token'])
    row = find_post(js.get('posts', []), p1['id'])
    check('목록 DTO — 다른 사람에게 favorited false', row is not None and row.get('favorited') is False, str(row))

    # 같은 글을 다른 사람도 따로 찜할 수 있다
    st, js = req('POST', f'/api/community/{p1["id"]}/favorite', token=other['token'])
    check('다른 사람도 같은 글 찜 가능', st == 200 and js.get('favorited') is True, f'{st} {js}')

    print('\n[2] 좋아요와 별개')
    st, js = req('GET', f'/api/community/{p1["id"]}', token=viewer['token'])
    likes_before = js['post']['likes']
    st, js = req('POST', f'/api/community/{p1["id"]}/like', token=viewer['token'])
    check('좋아요 → liked true · likes 1', st == 200 and js.get('liked') is True and js.get('likes') == 1, f'{st} {js}')
    st, js = req('GET', f'/api/community/{p1["id"]}', token=viewer['token'])
    check('좋아요 눌러도 찜은 그대로 true', js['post'].get('favorited') is True and js['post'].get('liked') is True, str(js.get('post')))
    check('좋아요 수는 찜과 무관하게 1', likes_before == 0 and js['post'].get('likes') == 1, str(js.get('post')))

    print('\n[3] sync — communityFavorites')
    st, js = req('POST', f'/api/community/{p2["id"]}/favorite', token=viewer['token'])
    check('두 번째 글 찜', st == 200 and js.get('favorited') is True, f'{st} {js}')
    st, js = req('GET', '/api/sync', token=viewer['token'])
    favs = js.get('communityFavorites')
    check('sync 에 communityFavorites — 최신 찜 먼저 2건', st == 200 and favs == [p2['id'], p1['id']], f'{st} {favs}')
    st, js = req('GET', '/api/sync', token=author['token'])
    check('sync — 찜 안 한 사람은 빈 배열', st == 200 and js.get('communityFavorites') == [], str(js.get('communityFavorites')))

    print('\n[4] 찜 해제')
    st, js = req('POST', f'/api/community/{p1["id"]}/favorite', token=viewer['token'])
    check('다시 누르면 찜 해제 · favorited false', st == 200 and js.get('favorited') is False, f'{st} {js}')
    st, js = req('GET', '/api/sync', token=viewer['token'])
    check('sync — 해제한 글은 빠진다 (1건)', js.get('communityFavorites') == [p2['id']], str(js.get('communityFavorites')))
    st, js = req('GET', f'/api/community/{p1["id"]}', token=viewer['token'])
    check('해제 후 상세 favorited false · 좋아요는 남아 있다', js['post'].get('favorited') is False and js['post'].get('liked') is True, str(js.get('post')))

    print('\n[5] 익명 글 · 경계')
    st, js = req('POST', f'/api/community/{p3["id"]}/favorite', token=viewer['token'])
    check('익명 글도 찜할 수 있다', st == 200 and js.get('favorited') is True, f'{st} {js}')
    st, js = req('GET', '/api/sync', token=viewer['token'])
    check('sync — 익명 글 id 도 들어온다', js.get('communityFavorites') == [p3['id'], p2['id']], str(js.get('communityFavorites')))

    st, js = req('POST', '/api/community/cp_nope/favorite', token=viewer['token'])
    check('없는 글 찜 → 404', st == 404, f'{st} {js}')
    st, js = req('POST', f'/api/community/{p1["id"]}/favorite')
    check('비로그인 찜 → 401', st == 401, f'{st} {js}')

    print(f'\n결과: PASS {PASS} · FAIL {FAIL}')
    if FAILS:
        for f in FAILS:
            print('  -', f)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
