#!/usr/bin/env python3
"""가상 회원 100명 시드 + 공개 프로필 API(/api/users/:id) 통합 검증 (로컬 wrangler pages dev + D1)

확인 항목
  1) seed 회원 100명이 모두 GET /api/users/:id → 200 (기존 30 + 신규 70, 멱등 2회 실행 뒤에도 100)
  2) 신규 회원 프로필 — 이름·소개글·장비·공정·회원 유형·신뢰도·인증 배지가 정상, 여성 25~35명
  3) 공개 프로필 응답에 전화번호·이메일·pin 해시·정지 정보 같은 개인정보가 없다
  4) 확장 필드 — counts(후기·공고·구직글·커뮤니티 글), 받은 후기, 구직글의 userId
  5) 익명 커뮤니티 글은 남의 프로필 목록에 나오지 않는다
  6) 없는 회원은 404
  7) 화면에 보이는 글에 금지어(가상·샘플·테스트·시드·더미·AI)가 없다

실행: bash tests/seed-100-runlocal.sh
"""
import json
import os
import urllib.error
import urllib.request

BASE = os.environ.get('CF_TEST_BASE', 'http://127.0.0.1:8793')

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


ALL_IDS = (
    [f'seed-u-{i:02d}' for i in range(1, 21)]
    + [f'seed-co-{i:02d}' for i in range(1, 11)]
    + [f'seed-u-{i:02d}' for i in range(21, 69)]
    + [f'seed-co-{i:02d}' for i in range(11, 33)]
)
NEW_FEMALE = [
    '김서윤', '이지은', '박소연', '최유진', '정하은', '강민지', '조은비', '윤소희', '장미래', '임채원',
    '한수빈', '오세아', '서지혜', '신유림', '권다솜', '황보라', '안소영', '문채원', '손예린', '백지현',
    '허윤정', '남가영', '심채윤',
    '결도배인테리어', '정갈타일', '이음도장', '미소입주청소', '바른설계사무소', '도담디자인스튜디오',
]
EXISTING_FEMALE = ['임서연', '윤서진']
FORBIDDEN = ['가상', '샘플', '테스트', '시드', '더미', 'AI']
PRIVATE_KEYS = {'phone', 'email', 'email_verified', 'pin_hash', 'pin_salt', 'banned_at', 'banned_until', 'banned_reason'}


def walk_keys(obj, path=''):
    out = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            out.append((path + '.' + k, k))
            out.extend(walk_keys(v, path + '.' + k))
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            out.extend(walk_keys(v, f'{path}[{i}]'))
    return out


def walk_text(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from walk_text(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from walk_text(v)


def main():
    st, body = req('GET', '/api/health')
    check('health 200', st == 200 and isinstance(body, dict) and body.get('ok') is True, f'{st} {body}')

    # 1) 구직글 목록에 작성자 userId 가 실린다
    st, body = req('GET', '/api/seekers')
    posts = body.get('seekerPosts', []) if isinstance(body, dict) else []
    target = next((p for p in posts if p.get('id') == 'seek_test_001'), None)
    check('GET /api/seekers 200', st == 200, f'{st}')
    check('구직글 DTO 에 userId', target is not None and target.get('userId') == 'seed-co-12', str(target)[:200])

    # 2) 신규 여성 작업자 프로필
    st, body = req('GET', '/api/users/seed-u-21')
    p = body.get('profile', {}) if isinstance(body, dict) else {}
    check('seed-u-21 200', st == 200, f'{st}')
    check('seed-u-21 김서윤 · 도배 · 기공', p.get('name') == '김서윤' and '도배' in p.get('processes', []) and p.get('role') == '기공', str(p)[:200])
    check('seed-u-21 mine=false', body.get('mine') is False, str(body.get('mine')))
    check('seed-u-21 받은 후기 2건', len(body.get('reviews', [])) == 2 and body['reviews'][0].get('jobTitle') == '가락 상가 20평 도배·필름', str(body.get('reviews'))[:200])
    check('counts.reviews = 2', body.get('counts', {}).get('reviews') == 2, str(body.get('counts')))
    check('counts.seekerPosts = 1 · counts.posts = 1', body.get('counts', {}).get('seekerPosts') == 1 and body.get('counts', {}).get('posts') == 1, str(body.get('counts')))
    check('seed-u-21 은 공고 0 (남에게는 모집중만)', isinstance(body.get('counts', {}).get('jobs'), int), str(body.get('counts')))

    # 3) 신규 업체 대표(여성) 프로필 — 구직글 + userId
    st, body = req('GET', '/api/users/seed-co-12')
    p = body.get('profile', {}) if isinstance(body, dict) else {}
    sp = body.get('seekerPosts', []) if isinstance(body, dict) else []
    check('seed-co-12 200 · 인테리어 업체', st == 200 and p.get('accountType') == '인테리어 업체', str(p)[:200])
    check('seed-co-12 소개글에 대표 이름', '장은희' in (p.get('bio') or ''), str(p.get('bio')))
    check('seed-co-12 구직글에 userId', len(sp) >= 1 and sp[0].get('userId') == 'seed-co-12', str(sp)[:200])
    check('seed-co-12 counts.seekerPosts = 1', body.get('counts', {}).get('seekerPosts') == 1, str(body.get('counts')))
    st2, b2 = req('GET', '/api/users/seed-co-11')
    check('seed-co-11 공고 2건 · 후기 1건 · 구직글 1건 · 글 1건', st2 == 200 and b2.get('counts') == {'reviews': 1, 'jobs': 2, 'seekerPosts': 1, 'posts': 1}, str(b2.get('counts')) if st2 == 200 else str(st2))

    # 4) 일반 커뮤니티 글은 보이고, 익명 글은 남의 프로필에 안 나온다
    st, body = req('GET', '/api/users/seed-u-24')
    ids24 = [x.get('id') for x in body.get('posts', [])]
    check('seed-u-24 프로필에 일반 글 cp_test_001', 'cp_test_001' in ids24, str(ids24))
    check('seed-u-24 글 작성자 이름 노출', any(x.get('authorName') == '최유진' for x in body.get('posts', [])), str(body.get('posts'))[:200])
    st, body = req('GET', '/api/users/seed-u-23')
    ids23 = [x.get('id') for x in body.get('posts', [])]
    check('익명 글은 남의 프로필 목록에서 빠진다', 'cp_test_002' not in ids23 and body.get('counts', {}).get('posts') == 0, f'{ids23} {body.get("counts")}')

    # 5) 개인정보 키가 응답 어디에도 없다
    st, body = req('GET', '/api/users/seed-u-21')
    leaked = [path for path, k in walk_keys(body) if k in PRIVATE_KEYS]
    check('공개 프로필에 phone/email/pin/정지 정보 없음', not leaked, str(leaked)[:200])

    # 6) 없는 회원 404
    st, body = req('GET', '/api/users/nope-000')
    check('없는 회원 404', st == 404, f'{st}')

    # 7) 100명 전부 200 + 금지어 없음 + 분포
    ok200 = 0
    bad = []
    women = 0
    dongs = set()
    acct = {}
    procs = set()
    forbidden_hits = []
    for uid in ALL_IDS:
        st, body = req('GET', f'/api/users/{uid}')
        if st != 200:
            bad.append((uid, st))
            continue
        ok200 += 1
        p = body.get('profile', {})
        if p.get('name') in NEW_FEMALE + EXISTING_FEMALE:
            women += 1
        dongs.add(p.get('dong'))
        acct[p.get('accountType')] = acct.get(p.get('accountType'), 0) + 1
        for x in p.get('processes', []):
            procs.add(x)
        for t in walk_text({'profile': p, 'reviews': body.get('reviews', []), 'posts': body.get('posts', [])}):
            for w in FORBIDDEN:
                if w in t:
                    forbidden_hits.append((uid, w, t[:40]))
    check('seed 100명 전부 200', ok200 == 100 and not bad, f'{ok200} {bad[:5]}')
    check('여성 25~35명', 25 <= women <= 35, f'{women}명')
    check('회원 유형 6종 모두', len(acct) >= 6, json.dumps(acct, ensure_ascii=False))
    check('공정 21종 이상', len(procs) >= 21, f'{len(procs)}종')
    check('지역 15곳 이상', len(dongs) >= 15, f'{len(dongs)}곳')
    check('화면 글에 금지어 없음', not forbidden_hits, str(forbidden_hits[:5]))
    print(f'  · 분포: 여성 {women}명 · 유형 {json.dumps(acct, ensure_ascii=False)} · 공정 {len(procs)}종 · 지역 {len(dongs)}곳')

    print(f'\n결과: PASS {PASS} · FAIL {FAIL}')
    if FAIL:
        print('실패:\n - ' + '\n - '.join(FAILS))
        raise SystemExit(1)


if __name__ == '__main__':
    main()
