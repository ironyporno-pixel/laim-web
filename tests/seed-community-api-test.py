#!/usr/bin/env python3
"""커뮤니티 가상 글 100건(기존 30 손질 + 새 글 70) · 댓글 344건 · 걷어내기 통합 검증 (로컬 wrangler pages dev + D1)

 phase seed  : /api/community?limit=100 → 100건 · 분류/공정·작성자 공정 일치 · 사진 · 금지어 0 · 글마다 댓글 2~5 · 좋아요 수 일치 · 여성/동네 분포
 phase clear : 걷어낸 뒤 → seedc-% 0건, 기존 seed-post-* 30건 · 실제 글 1건 유지, 회원 100명 유지
실행: bash tests/seed-community-runlocal.sh
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get('CF_TEST_BASE', 'http://127.0.0.1:8795')
WT = os.environ.get('CF_TEST_WT', '')
OUT = os.environ.get('CF_TEST_OUT', '/workspace/tmp/seed-community-test')
PHASE = sys.argv[1] if len(sys.argv) > 1 else 'seed'

PASS = 0
FAIL = 0
FAILS = []

FORBIDDEN_WORDS = ['가상', '샘플', '테스트', '시드', '더미', '임시', '예시']
FORBIDDEN_RE = re.compile(r'(가상|샘플|테스트|시드|더미|임시|예시|\bAI\b)', re.I)

CATS = ['review', 'pay', 'warn', 'sos', 'tip', 'market', 'promo']
ANON_CATS = ['review', 'pay', 'warn']
MARKET_CATS = ['남은 자재', '중고 공구', '기타']

FEMALE_IDS = set(
    ['seed-u-08', 'seed-u-19']
    + [f'seed-u-{i:02d}' for i in range(21, 44)]
    + ['seed-co-12', 'seed-co-13', 'seed-co-17', 'seed-co-19', 'seed-co-20', 'seed-co-21']
)
TARGET_DONGS = ['잠실동', '성수동', '대치동', '가락동', '천호동', '성내동', '삼성동', '역삼동', '반포동', '서교동',
                '합정동', '영등포동', '일산동', '중계동', '당산동', '문정동', '사당동', '자양동', '방배동', '망원동',
                '판교동', '정자동', '영통동', '부평동', '마곡동', '상계동']
EXPECT_CATS = {'tip': 25, 'review': 22, 'pay': 9, 'warn': 8, 'sos': 7, 'market': 18, 'promo': 11}


def check(name, cond, detail=''):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f'  PASS  {name}')
    else:
        FAIL += 1
        FAILS.append(f'{name} — {detail}')
        print(f'  FAIL  {name}  {detail}')


def req(method, path, timeout=30):
    r = urllib.request.Request(BASE + path, headers={'Accept': 'application/json'}, method=method)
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


def load(name):
    with open(os.path.join(OUT, name), encoding='utf-8') as f:
        return json.load(f)


def bad_text(s):
    s = s or ''
    if any(w in s for w in FORBIDDEN_WORDS):
        return True
    return bool(FORBIDDEN_RE.search(s))


def walk_strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from walk_strings(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from walk_strings(v)


def phase_seed():
    st, body = req('GET', '/api/health')
    check('health 200', st == 200 and isinstance(body, dict) and body.get('ok') is True, f'{st}')

    st, body = req('GET', '/api/community?limit=200')
    check('GET /api/community?limit=200 → 200', st == 200 and body.get('ok') is True, f'{st}')
    posts = body.get('posts', [])
    check('커뮤니티 글 전체 101건 (가상 100 + 실제 사용자 글 1)', body.get('count') == 101 and len(posts) == 101, f"count={body.get('count')}")
    ids = [p['id'] for p in posts]
    check('실제 사용자 글 1건 함께 있음', 'cp_local_real_001' in ids)
    new_ids = sorted(i for i in ids if i.startswith('seedc-post-'))
    old_ids = sorted(i for i in ids if i.startswith('seed-post-'))
    check('새 글 seedc-post-001~070 (70건)', new_ids == [f'seedc-post-{i:03d}' for i in range(1, 71)], f'{len(new_ids)}')
    check('기존 글 seed-post-001~030 (30건)', old_ids == [f'seed-post-{i:03d}' for i in range(1, 31)], f'{len(old_ids)}')

    db_posts = {p['id']: p for p in load('db-posts.json')}
    db_users = {u['id']: u for u in load('db-users.json')}
    db_comments = load('db-comments.json')
    db_likes = {}
    for r in load('db-likes.json'):
        db_likes[r['post_id']] = db_likes.get(r['post_id'], 0) + 1

    # 분류 분포 (가상 100건 = 기존 30 + 새 글 70)
    sim = [p for p in posts if p['id'] != 'cp_local_real_001']
    dist = {}
    for p in sim:
        dist[p['cat']] = dist.get(p['cat'], 0) + 1
    check('분류 7종 모두 + 분포 일치', dist == EXPECT_CATS, json.dumps(dist, ensure_ascii=False))
    check('분류 값이 서버 enum 안', all(p['cat'] in CATS for p in posts))

    # 제목·본문 서로 겹침 없음
    titles = [p['title'] for p in posts]
    bodies = [p['body'] for p in posts]
    sim = [p for p in posts if p['id'] != 'cp_local_real_001']
    check('가상 글 100건 제목 모두 다름', len({p['title'] for p in sim}) == 100, f"unique={len({p['title'] for p in sim})}")
    check('가상 글 100건 본문 모두 다름', len({p['body'] for p in sim}) == 100, f"unique={len({p['body'] for p in sim})}")
    check('제목 50자 이내', all(len(t) <= 50 for t in titles), str(max(len(t) for t in titles)))

    # 금지어 — API 문자열 전체 + 제목/본문/작성자/사진 URL
    all_text = '\n'.join(s for s in walk_strings(posts))
    hit = [w for w in FORBIDDEN_WORDS if w in all_text] + (['AI'] if FORBIDDEN_RE.search(all_text.replace('AI', 'AI')) and re.search(r'\bAI\b', all_text, re.I) else [])
    check('글 목록 API 전체 금지어 0건', not hit and not FORBIDDEN_RE.search(all_text), str(hit))
    bad_titles = [p['id'] for p in posts if bad_text(p['title']) or bad_text(p['body']) or bad_text(p['authorName'])]
    check('제목·본문·작성자 표시 금지어 0건', not bad_titles, str(bad_titles[:5]))

    # 글별 구조 — 공정·작성자·익명·장터·사진·좋아요·댓글수
    probs = []
    anon_posts = []
    for p in sim:
        d = db_posts[p['id']]
        # 작성자 공정 ↔ 글 공정 일치
        try:
            aps = json.loads(d.get('author_processes') or '[]')
        except Exception:
            aps = []
        if not p.get('process'):
            probs.append(f"{p['id']} 공정 태그 없음")
        elif p['process'] not in aps:
            probs.append(f"{p['id']} 작성자 공정 불일치 {p['process']} vs {aps}")
        if p['process'] != d.get('process'):
            probs.append(f"{p['id']} DB/API 공정 다름")
        if d.get('author_dong') not in TARGET_DONGS and d.get('author_dong') not in TARGET_DONGS:
            pass
        # 댓글 수 2~5 (seedc-post-003 은 실제 사용자가 단 댓글 1개가 더해져 6)
        maxc = 6 if p['id'] == 'seedc-post-003' else 5
        if not (2 <= p['comments'] <= maxc):
            probs.append(f"{p['id']} 댓글 수 {p['comments']}")
        # 좋아요 수 = community_likes 행 수
        if p['likes'] != db_likes.get(p['id'], 0):
            probs.append(f"{p['id']} 좋아요 {p['likes']} vs likes행 {db_likes.get(p['id'], 0)}")
        # 사진
        for img in p.get('images', []):
            if not img.startswith('https://laim.co.kr/img/'):
                probs.append(f"{p['id']} 이미지 주소 규칙 밖 {img[:50]}")
            elif WT and not os.path.exists(os.path.join(WT, 'img', img[len('https://laim.co.kr/img/'):])):
                probs.append(f"{p['id']} 이미지 파일 없음 {img}")
        if len(p.get('images', [])) > 10:
            probs.append(f"{p['id']} 사진 10장 초과")
        # 익명
        if p.get('anon'):
            anon_posts.append(p)
            if p['cat'] not in ANON_CATS:
                probs.append(f"{p['id']} 익명 불가 분류 {p['cat']}")
            if p.get('authorId') is not None:
                probs.append(f"{p['id']} 익명인데 authorId 노출")
            if not re.match(r'^익명의 .+ 작업자$', p['authorName']):
                probs.append(f"{p['id']} 익명 표시 이름 {p['authorName']}")
        else:
            if not p.get('authorId') or p['authorId'] != d.get('author_id'):
                probs.append(f"{p['id']} authorId {p.get('authorId')}")
        # 장터
        if p['cat'] == 'market':
            if p.get('marketCategory') not in MARKET_CATS:
                probs.append(f"{p['id']} 장터 분류 {p.get('marketCategory')}")
            if not isinstance(p.get('price'), int) or p['price'] < 0:
                probs.append(f"{p['id']} 장터 가격 {p.get('price')}")
        elif p.get('marketCategory') or p.get('price') not in (None, ''):
            probs.append(f"{p['id']} 장터 아닌데 분류/가격 있음")
        # 작성 시각 범위(최근 30일 안)
        if not (time.time() * 1000 - 30 * 86400000 < p['createdAt'] < time.time() * 1000 + 5000):
            probs.append(f"{p['id']} createdAt 범위 밖")
    check('글 100건 구조 검사(공정 일치·댓글 2~5·좋아요·사진·장터·익명·시각)', not probs, '; '.join(probs[:8]))
    check('익명 글 7건 · 현장톡/단가/주의 에서만', len(anon_posts) == 7 and all(p['cat'] in ANON_CATS for p in anon_posts), str(len(anon_posts)))

    # 새 글 작성 시각 — 최근(가장 최신 2시간 안) ~ 18일 전
    new_posts = [p for p in posts if p['id'].startswith('seedc-post-')]
    ages_h = sorted((time.time() * 1000 - p['createdAt']) / 3600000 for p in new_posts)
    check('새 글 최신글이 2시간 안', ages_h[0] < 2, f'{ages_h[0]:.2f}h')
    check('새 글 가장 오래된 글이 18일 안', ages_h[-1] <= 18 * 24, f'{ages_h[-1] / 24:.1f}d')

    # 사진 — 대표 노하우 3건은 생성 사진 2장씩
    for fid, prefix in [('seedc-post-001', '목수'), ('seedc-post-002', '타일'), ('seedc-post-003', '도배')]:
        p = next(x for x in posts if x['id'] == fid)
        ok = p['title'].startswith(prefix) and len(p.get('images', [])) == 2 and all('/img/community/' in i for i in p['images'])
        check(f'대표 노하우 글 {fid} ({prefix}) 제목·사진 2장', ok, f"{p['title']} / {p.get('images')}")

    # 댓글 전수 확인 (100건 모두)
    total_comments = 0
    new_c = old_c = 0
    c_probs = []
    commenters = set()
    now_ms = time.time() * 1000
    real_c = 0
    for p in posts:
        st, cb = req('GET', f"/api/community/{p['id']}/comments")
        if st != 200 or not isinstance(cb, dict):
            c_probs.append(f"{p['id']} comments {st}")
            continue
        cs = cb.get('comments', [])
        if cb.get('count') != p['comments'] or len(cs) != p['comments']:
            c_probs.append(f"{p['id']} 댓글 수 불일치 api={p['comments']} db={cb.get('count')}")
        for c in cs:
            total_comments += 1
            commenters.add(c.get('authorId'))
            if c['id'].startswith('seedc-cmt-'):
                new_c += 1
            elif c['id'].startswith('seed-cmt-'):
                old_c += 1
            elif c['id'].startswith('cc_local_'):
                real_c += 1
                continue  # 실제 사용자(검증용)가 단 댓글 — 금지어·시각 규칙 검사 제외
            else:
                c_probs.append(f"{p['id']} 댓글 id 규칙 밖 {c['id']}")
            if bad_text(c['body']) or bad_text(c.get('authorName')):
                c_probs.append(f"{c['id']} 금지어")
            if not (p['createdAt'] < c['createdAt'] < now_ms + 5000):
                c_probs.append(f"{c['id']} 댓글 시각이 글과 어긋남")
            if not c.get('authorId'):
                c_probs.append(f"{c['id']} authorId 없음")
    check('댓글 전수 조회(101건 모두 200)', not [x for x in c_probs if 'comments' in x and '불일치' not in x], '; '.join([x for x in c_probs if 'comments' in x][:5]))
    check('댓글 총 346건 (새 268 + 기존 76 + 실제 2) · 새 댓글 268 · 기존 76', total_comments == 346 and new_c == 268 and old_c == 76 and real_c == 2, f'{total_comments}/{new_c}/{old_c}/{real_c}')
    check('댓글 내용·시각 검사(금지어 0 · 글보다 뒤 · 작성자)', not c_probs, '; '.join(c_probs[:8]))

    # 좋아요 분포
    like_vals = [p['likes'] for p in sim]
    check('글마다 좋아요 자연스럽게 다름 (1~30, 서로 다른 값 6가지 이상)', min(like_vals) >= 1 and max(like_vals) <= 30 and len(set(like_vals)) >= 6, f'{min(like_vals)}~{max(like_vals)} distinct={len(set(like_vals))}')
    check('좋아요 0인 글 없음', all(v > 0 for v in like_vals))

    # 작성자 — 공정·여성·동네 분포
    author_ids = [db_posts[p['id']]['author_id'] for p in sim]
    female_post_authors = {a for a in author_ids if a in FEMALE_IDS}
    female_commenters = {c for c in commenters if c in FEMALE_IDS}
    check('여성 회원 글 작성 20명 이상', len(female_post_authors) >= 20, str(len(female_post_authors)))
    check('여성 회원 댓글 참여 24명 이상', len(female_commenters) >= 24, str(len(female_commenters)))
    dongs = [db_posts[p['id']]['author_dong'] for p in sim]
    ddist = {}
    for d in dongs:
        ddist[d] = ddist.get(d, 0) + 1
    check('글 작성자 동네 20곳 이상', len(ddist) >= 20, f'{len(ddist)}곳: {sorted(ddist.items(), key=lambda x: -x[1])[:8]}')
    missing_dongs = [d for d in TARGET_DONGS if d not in ddist]
    check('서울·수도권 목표 동네 두루 등장 (잠실·성수·마포·영등포·노원·분산·일산 등)', not missing_dongs, f'빠진 동네: {missing_dongs}')
    check('한 동네 쏠림 없음 (최다 동네 30% 미만)', max(ddist.values()) <= 30, f'{ddist}')

    # 공정 종류
    proc_dist = {}
    for p in sim:
        proc_dist[p['process']] = proc_dist.get(p['process'], 0) + 1
    check('시공 공정 15종 이상 고루', len(proc_dist) >= 15, f'{len(proc_dist)}종: {json.dumps(proc_dist, ensure_ascii=False)}')

    print(f'  [요약] 글 101(가상 100+실제 1) · 댓글 {total_comments} · 분류 {json.dumps(dist, ensure_ascii=False)}')
    print(f'  [요약] 여성 글 작성 {len(female_post_authors)}명 · 여성 댓글 {len(female_commenters)}명 · 동네 {len(ddist)}곳 · 공정 {len(proc_dist)}종')
    print(f'  [요약] 새 글 나이: 최근 {ages_h[0]:.2f}h ~ {ages_h[-1] / 24:.1f}일 · 좋아요 {min(like_vals)}~{max(like_vals)}')


def phase_clear():
    counts = load('after-clear-counts.json')
    expect = {
        'seedcPosts': 0, 'seedcComments': 0, 'seedcLikes': 0, 'seedcFavorites': 0, 'seedcReports': 0,
        'seedUsers': 100, 'seedPosts': 30, 'seedComments': 76, 'realUsers': 2, 'realPosts': 1, 'realComments': 1,
        'totalPosts': 31, 'totalComments': 77, 'totalLikes': 291, 'totalFavorites': 1, 'totalReports': 1,
    }
    for k, v in expect.items():
        check(f'걷어낸 뒤 DB {k} = {v}', counts.get(k) == v, f"got {counts.get(k)}")

    st, body = req('GET', '/api/community?limit=200')
    posts = body.get('posts', []) if isinstance(body, dict) else []
    check('걷어낸 뒤 GET /api/community → 200 · 31건', st == 200 and body.get('count') == 31, f"{st} count={body.get('count') if isinstance(body, dict) else body}")
    ids = sorted(p['id'] for p in posts)
    check('seedc-% 글 0건', not any(i.startswith('seedc-') for i in ids))
    check('기존 seed-post-001~030 모두 유지', [i for i in ids if i.startswith('seed-post-')] == [f'seed-post-{i:03d}' for i in range(1, 31)])
    check('실제 사용자 글 유지', 'cp_local_real_001' in ids)
    st, cb = req('GET', '/api/community/seed-post-001/comments')
    check('기존 글 seed-post-001 댓글 3건 유지', st == 200 and cb.get('count') == 3, f"{st} {cb.get('count') if isinstance(cb, dict) else cb}")
    st, cb = req('GET', '/api/community/cp_local_real_001/comments')
    check('실제 사용자 글 댓글 1건 유지', st == 200 and cb.get('count') == 1, f"{st}")
    st, _ = req('GET', '/api/community/seedc-post-001')
    check('걷어낸 새 글 상세 404', st == 404, str(st))
    like_vals = [p['likes'] for p in posts if p['id'].startswith('seed-post-')]
    check('기존 30건 좋아요 유지(1 이상)', min(like_vals) >= 1, f'{min(like_vals)}~{max(like_vals)}')


if PHASE == 'seed':
    phase_seed()
else:
    phase_clear()

print(f'\n=== {PHASE}: {PASS} PASS / {FAIL} FAIL ===')
if FAIL:
    print('\n'.join(FAILS))
    sys.exit(1)
