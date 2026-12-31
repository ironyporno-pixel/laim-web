#!/usr/bin/env python3
"""구인 100건 · 구직 100건 시드(scripts/seed-jobs-100.sql) 로컬 검증 — DB 단계 + API 단계

  python3 tests/seed-jobs-api-test.py --phase db    # wrangler pages dev 띄우기 전, D1 에 직접 질의
  python3 tests/seed-jobs-api-test.py --phase api   # 로컬 pages dev 에 붙어 /api/jobs · /api/seekers · /p/:id 확인

확인 항목
  DB  : 구인 100 · 구직 100 · 회원 100 그대로 / 동네 15곳 이상·최다 15% 이하 / 빈 필수값 0 / 금지어 0
        좌표가 동네 중심 ±1km 안 / 시작일 0~14일 뒤 / 최신 등록 3시간 안 · 오래된 글 5일 이상 / 회원 1인 1글
  API : GET /api/jobs?limit=200 → 100건 · 필드 형태 · 필터(process/role/urgent/q) · 상세 /api/jobs/:id (200·404)
        GET /api/seekers → 100건 · 필드 형태 · 상세 /api/seekers/:id (200·404)
        공유 페이지 /p/seed-job-... · /p/seed-seeker-... 200 + 제목 표시

실행: bash tests/seed-jobs-runlocal.sh
"""
from __future__ import annotations

import datetime
import json
import math
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

PHASE = 'api'
for i, a in enumerate(sys.argv):
    if a == '--phase' and i + 1 < len(sys.argv):
        PHASE = sys.argv[i + 1]

BASE = os.environ.get('CF_TEST_BASE', 'http://127.0.0.1:8794')
NODE = os.environ.get('NODE_BIN', '/workspace/tools/node/bin/node')
WRANGLER = os.environ.get('WRANGLER_CLI', '/workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js')
PERSIST = os.environ.get('SEED_JOBS_TEST_PERSIST', '/workspace/tmp/seed-jobs-persist')
WT = os.environ.get('SEED_JOBS_TEST_WT', os.getcwd())
KST = datetime.timezone(datetime.timedelta(hours=9))

PASS = 0
FAIL = 0
FAILS: list[str] = []


def check(name: str, cond: bool, detail: str = '') -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f'  PASS  {name}')
    else:
        FAIL += 1
        FAILS.append(f'{name} — {detail}')
        print(f'  FAIL  {name}  {str(detail)[:300]}')


def finish() -> None:
    print(f'\n[{PHASE}] PASS {PASS} · FAIL {FAIL}')
    if FAILS:
        for f in FAILS:
            print('  - ' + f)
    sys.exit(0 if FAIL == 0 else 1)


# ── 도메인 상수 (functions/_lib/domain.ts · 앱 src/data/seed.ts 와 같은 값) ─────────
PROCESSES = ['목공', '전기', '타일', '도배', '설비', '철거', '필름', '페인트', '마루', '장판', '가구', '창호', '금속',
             '방수', '미장', '에어컨', '양중', '청소', '폐기물', '보양', '유리', '설계', '디자인', '기타']
ROLES = ['반장/팀', '기공', '준기공', '조공', '인부']
PAY_TYPES = ['일당', '도급', '팀', '협의']
PROCESS_IMAGE = {
    '목공': 'sub-mok-kitchen', '전기': 'sub-elec-light', '타일': 'sub-tile-bath', '도배': 'sub-paper-silk',
    '설비': 'sub-plumb-faucet', '철거': 'sub-demo-full', '필름': 'sub-film-kitchen', '페인트': 'sub-paper-hapji',
    '마루': 'sub-mok-floor', '장판': 'sub-mok-floor', '가구': 'sub-mok-door', '창호': 'sub-film-door',
    '금속': 'sub-mok-door', '방수': 'sub-plumb-leak', '미장': 'sub-paper-hapji', '에어컨': 'sub-elec-panel',
    '양중': 'sub-demo-waste', '청소': 'sub-demo-full', '폐기물': 'sub-demo-waste', '보양': 'sub-demo-full',
    '유리': 'sub-film-door', '설계': 'sub-mok-kitchen', '디자인': 'sub-film-kitchen',
}
IMAGE_KEYS = {'sub-mok-kitchen', 'sub-mok-ceiling', 'sub-mok-door', 'sub-mok-floor', 'sub-elec-light', 'sub-elec-panel',
              'sub-tile-bath', 'sub-tile-kitchen', 'sub-paper-silk', 'sub-paper-hapji', 'sub-plumb-faucet',
              'sub-plumb-leak', 'sub-demo-full', 'sub-demo-waste', 'sub-film-door', 'sub-film-kitchen'}
DONG_COORDS = {
    '잠실동': (37.5133, 127.1), '가락동': (37.4954, 127.1189), '천호동': (37.5385, 127.1235), '성내동': (37.53, 127.125),
    '삼성동': (37.5088, 127.0631), '대치동': (37.4945, 127.0627), '압구정동': (37.5273, 127.029),
    '역삼동': (37.5006, 127.0366), '반포동': (37.504, 127.004), '사당동': (37.4766, 126.9816),
    '한남동': (37.5345, 127.0037), '한강로동': (37.5295, 126.9648), '공덕동': (37.5445, 126.9514),
    '서교동': (37.5559, 126.9237), '여의도동': (37.5216, 126.9241), '관철동': (37.571, 126.985),
    '성수동': (37.5445, 127.056), '길음동': (37.603, 127.025), '상계동': (37.66, 127.073), '마곡동': (37.5601, 126.8294),
    '봉천동': (37.4822, 126.9418), '정자동': (37.366, 127.108), '자양동': (37.5345, 127.0825),
    '방배동': (37.484, 126.992), '당산동': (37.535, 126.902), '화곡동': (37.541, 126.84), '장항동': (37.66, 126.775),
    '영통동': (37.252, 127.055), '중동': (37.503, 126.766), '송도동': (37.382, 126.656), '판교동': (37.394, 127.111),
    '부평동': (37.49, 126.723),
}
FORBIDDEN_RE = re.compile(r'(가상|샘플|테스트|시드|더미|임시|예시|(?<![A-Za-z])AI(?![A-Za-z]))', re.I)
EXPECTED_SEEKER_USERS = {f'seed-u-{n:02d}' for n in range(1, 69)} | {f'seed-co-{n:02d}' for n in range(1, 33)}
TIME_RE = re.compile(r'^\d{2}:\d{2}~\d{2}:\d{2}$')
DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')


def forbidden_in(text: str) -> str | None:
    if not isinstance(text, str):
        return None
    m = FORBIDDEN_RE.search(text)
    return m.group(0) if m else None


def km(lat1, lng1, lat2, lng2):
    r = 6371
    p = math.pi / 180
    a = math.sin((lat2 - lat1) * p / 2) ** 2 + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin((lng2 - lng1) * p / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


# ── DB 단계 ───────────────────────────────────────────────────────────────────
def d1(sql: str):
    env = dict(os.environ, CLOUDFLARE_API_TOKEN='', CLOUDFLARE_ACCOUNT_ID='', WRANGLER_SEND_METRICS='false')
    p = subprocess.run(
        [NODE, '-r', '/workspace/zstd-shim.js', WRANGLER, 'd1', 'execute', 'laim-db', '--local',
         '--persist-to', PERSIST, '--json', '--command', sql],
        cwd=WT, env=env, capture_output=True, text=True, timeout=120)
    if p.returncode != 0:
        raise RuntimeError(f'wrangler d1 실패: {p.stderr[-400:]} {p.stdout[-300:]}')
    txt = p.stdout.strip()
    start = txt.find('[')
    data = json.loads(txt[start:])
    return data[0]['results']


def phase_db():
    now_ms = int(datetime.datetime.now(KST).timestamp() * 1000)
    today = datetime.datetime.now(KST).date()

    users = d1("SELECT COUNT(*) AS n FROM users WHERE id LIKE 'seed-%'")[0]['n']
    check('회원 seed-% 100명 그대로', users == 100, users)

    jobs = d1("SELECT * FROM jobs WHERE id LIKE 'seed-job-%' ORDER BY id")
    check('DB 구인 seed-job-% = 100건', len(jobs) == 100, len(jobs))
    check('DB 구인 전부 status=모집중 · kind=job · deleted_at NULL',
          all(j['status'] == '모집중' and (j.get('kind') or 'job') == 'job' and j.get('deleted_at') is None for j in jobs),
          sum(1 for j in jobs if j['status'] != '모집중'))
    ids = [j['id'] for j in jobs]
    check('구인 id = seed-job-001~099 + seed-job-124',
          set(ids) == {f'seed-job-{n:03d}' for n in range(1, 100)} | {'seed-job-124'}, sorted(set(ids))[:5])
    check('구인 id 중복 없음', len(set(ids)) == 100)

    # 필수값 비어 있음 0
    req_job = ['owner_id', 'process', 'role', 'title', 'short_title', 'site', 'dong', 'lat', 'lng', 'start_date',
               'period_days', 'time_range', 'pay_type', 'memo', 'created_at']
    empties = [(j['id'], k) for j in jobs for k in req_job if j.get(k) in (None, '')]
    check('구인 필수 필드 빈값·NULL 0', len(empties) == 0, empties[:6])

    # 도메인 값
    bad_proc = [j['id'] for j in jobs if j['process'] not in PROCESSES]
    check('구인 공정 24종 중 하나', not bad_proc, bad_proc[:5])
    bad_role = [j['id'] for j in jobs if not j['role'] or any(r.strip() not in ROLES for r in j['role'].split(','))]
    check('구인 역할 5종(쉼표 허용) 안', not bad_role, bad_role[:5])
    bad_pay = []
    for j in jobs:
        if j['pay_type'] not in PAY_TYPES:
            bad_pay.append((j['id'], j['pay_type']))
        elif j['pay_type'] == '협의':
            if j['pay_amount'] != 0:
                bad_pay.append((j['id'], '협의 금액'))
        elif not (10000 <= j['pay_amount'] <= 100_000_000):
            bad_pay.append((j['id'], j['pay_amount']))
    check('구인 지급 방식·금액 규칙', not bad_pay, bad_pay[:5])
    check('구인 제목 2~50자', all(2 <= len(j['title']) <= 50 for j in jobs),
          [(j['id'], len(j['title'])) for j in jobs if not (2 <= len(j['title']) <= 50)][:5])
    check('구인 현장명 ≤60자 · 본문 ≤1000자', all(len(j['site']) <= 60 and 1 <= len(j['memo']) <= 1000 for j in jobs))
    check('구인 작업시간 HH:MM~HH:MM', all(TIME_RE.match(j['time_range']) for j in jobs),
          [j['time_range'] for j in jobs if not TIME_RE.match(j['time_range'])][:5])
    check('구인 기간 1~60일', all(1 <= j['period_days'] <= 60 for j in jobs))
    check('구인 시작일 YYYY-MM-DD · 오늘 기준 0~14일 뒤',
          all(DATE_RE.match(j['start_date']) and 0 <= (datetime.date.fromisoformat(j['start_date']) - today).days <= 14 for j in jobs),
          [(j['id'], j['start_date']) for j in jobs if not (DATE_RE.match(j['start_date']) and 0 <= (datetime.date.fromisoformat(j['start_date']) - today).days <= 14)][:5])

    # 좌표 — 동네 중심 ±1km
    far = []
    for j in jobs:
        if j['dong'] not in DONG_COORDS:
            far.append((j['id'], '동네모름', j['dong']))
            continue
        c = DONG_COORDS[j['dong']]
        d = km(c[0], c[1], j['lat'], j['lng'])
        if d > 1.0:
            far.append((j['id'], j['dong'], round(d, 2)))
    check('구인 좌표가 동네 중심 1km 안', not far, far[:5])
    check('구인 동네 전부 DONG_LIST(32곳) 안', all(j['dong'] in DONG_COORDS for j in jobs))

    # 이미지 키
    bad_img = [(j['id'], j['image_key']) for j in jobs
               if (PROCESS_IMAGE.get(j['process']) != j['image_key'])]
    check('구인 image_key = 공정 대표 이미지(기타는 NULL)', not bad_img, bad_img[:5])

    # 금지어
    hits = []
    for j in jobs:
        for k in ('title', 'short_title', 'site', 'memo'):
            w = forbidden_in(j.get(k) or '')
            if w:
                hits.append((j['id'], k, w))
    check('구인 글 금지어 0', not hits, hits[:6])

    # 제목 중복
    titles = [j['title'] for j in jobs]
    check('구인 제목 100개 모두 다름', len(set(titles)) == 100, 100 - len(set(titles)))
    memos = [j['memo'] for j in jobs]
    check('구인 본문 100개 모두 다름', len(set(memos)) == 100, 100 - len(set(memos)))

    # 동네 분포
    dist: dict[str, int] = {}
    for j in jobs:
        dist[j['dong']] = dist.get(j['dong'], 0) + 1
    top = max(dist.values())
    check('동네 15곳 이상', len(dist) >= 15, len(dist))
    check('최다 동네 15% 이하 (≤15건)', top <= 15, f'{max(dist, key=dist.get)} {top}건')
    print('        동네: ' + ' · '.join(f'{k} {v}' for k, v in sorted(dist.items(), key=lambda x: (-x[1], x[0]))))

    # 작성자 분포
    owners = {}
    for j in jobs:
        owners[j['owner_id']] = owners.get(j['owner_id'], 0) + 1
    check('구인 작성자 40명 이상', len(owners) >= 40, len(owners))
    check('한 작성자 최다 4건 이하', max(owners.values()) <= 4, max(owners.values()))
    check('구인 작성자 모두 회원 seed-*(u·co)', all(re.match(r'^seed-(u|co)-\d{2}$', j['owner_id']) for j in jobs))
    check('급구 1건 이상 · 25건 이하', 1 <= sum(1 for j in jobs if j['urgent']) <= 25, sum(1 for j in jobs if j['urgent']))

    # 등록 시각 — 최신 글은 방금 전, 오래된 글은 며칠 전
    ages_h = [(now_ms - j['created_at']) / 3600000 for j in jobs]
    check('최신 구인 등록 3시간 안', min(ages_h) <= 3, round(min(ages_h), 2))
    check('가장 오래된 구인 5일 이상 전', max(ages_h) >= 120, round(max(ages_h), 1))
    check('구인 created_at 미래 없음', all(a >= -0.1 for a in ages_h), round(min(ages_h), 2))

    # ── 구직 ──
    seekers = d1("SELECT * FROM seeker_posts WHERE id LIKE 'seed-seeker-%' ORDER BY id")
    check('DB 구직 seed-seeker-% = 100건', len(seekers) == 100, len(seekers))
    check('구직 id = seed-seeker-001~100', set(s['id'] for s in seekers) == {f'seed-seeker-{n:03d}' for n in range(1, 101)})
    check('구직 전부 hidden_at NULL(숨김 0)', all(s.get('hidden_at') is None for s in seekers))
    req_sk = ['user_id', 'process', 'role', 'title', 'body', 'pay_type', 'available', 'created_at']
    empties = [(s['id'], k) for s in seekers for k in req_sk if s.get(k) in (None, '') and not (k == 'pay_amount')]
    check('구직 필수 필드 빈값·NULL 0', len(empties) == 0, empties[:6])
    su = [s['user_id'] for s in seekers]
    check('구직 작성자 100명 모두 다름 (1인 1글)', len(set(su)) == 100, len(set(su)))
    check('구직 작성자 = seed-u-01~68 + seed-co-01~32', set(su) == EXPECTED_SEEKER_USERS, sorted(EXPECTED_SEEKER_USERS - set(su))[:5])
    check('구직 공정 24종 안', all(s['process'] in PROCESSES for s in seekers))
    check('구직 역할 5종 안', all(s['role'] in ROLES for s in seekers))
    check('구직 제목 1~40자', all(1 <= len(s['title']) <= 40 for s in seekers),
          [(s['id'], len(s['title'])) for s in seekers if not 1 <= len(s['title']) <= 40][:5])
    check('구직 본문 1~300자', all(1 <= len(s['body']) <= 300 for s in seekers),
          [(s['id'], len(s['body'])) for s in seekers if not 1 <= len(s['body']) <= 300][:5])
    check('구직 가능일 1~40자', all(1 <= len(s['available']) <= 40 for s in seekers))
    bad_pay = []
    for s in seekers:
        if s['pay_type'] not in PAY_TYPES:
            bad_pay.append((s['id'], s['pay_type']))
        elif s['pay_type'] == '협의':
            if s['pay_amount'] != 0:
                bad_pay.append((s['id'], '협의 금액'))
        elif not (10000 <= s['pay_amount'] <= 100_000_000):
            bad_pay.append((s['id'], s['pay_amount']))
    check('구직 지급 방식·금액 규칙', not bad_pay, bad_pay[:5])
    hits = []
    for s in seekers:
        for k in ('title', 'body', 'available'):
            w = forbidden_in(s.get(k) or '')
            if w:
                hits.append((s['id'], k, w))
    check('구직 글 금지어 0', not hits, hits[:6])
    check('구직 제목 100개 모두 다름', len(set(s['title'] for s in seekers)) == 100)
    ages_h = [(now_ms - s['created_at']) / 3600000 for s in seekers]
    check('최신 구직 등록 3시간 안 · 오래된 글 5일 이상 전', min(ages_h) <= 3 and max(ages_h) >= 120, (round(min(ages_h), 1), round(max(ages_h), 1)))
    check('구직 작성자 모두 회원 테이블에 존재(JOIN 100)',
          d1("SELECT COUNT(*) AS n FROM seeker_posts s JOIN users u ON u.id = s.user_id WHERE s.id LIKE 'seed-seeker-%'")[0]['n'] == 100)
    finish()


# ── API 단계 ─────────────────────────────────────────────────────────────────
def req(method: str, path: str, timeout: int = 30):
    url = BASE + path
    r = urllib.request.Request(url, headers={'Accept': 'application/json'}, method=method)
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


JOB_KEYS = {'id', 'ownerId', 'urgent', 'process', 'role', 'title', 'shortTitle', 'site', 'dong', 'lat', 'lng',
            'startInDays', 'periodDays', 'timeRange', 'payType', 'payAmount', 'contractor', 'contractorTemp',
            'contractorBiz', 'contractorResponseRate', 'applicants', 'minsAgo', 'imageKey', 'memo', 'mine', 'status',
            'createdAt'}
SEEKER_KEYS = {'id', 'userId', 'name', 'initial', 'dong', 'careerYears', 'process', 'role', 'title', 'body',
               'payType', 'payAmount', 'available', 'temp', 'tagsCount', 'createdAt', 'mine'}


def phase_api():
    # ── GET /api/jobs ──
    st, body = req('GET', '/api/jobs?limit=200')
    check('GET /api/jobs 200 · ok', st == 200 and isinstance(body, dict) and body.get('ok') is True, st)
    jobs = body.get('jobs', []) if isinstance(body, dict) else []
    check('GET /api/jobs 100건 (count=100)', len(jobs) == 100 and body.get('count') == 100, (len(jobs), body.get('count') if isinstance(body, dict) else None))
    jids = [j.get('id') for j in jobs]
    check('API 구인 id 100개 모두 seed-job-* 고유', len(set(jids)) == 100 and all(str(i).startswith('seed-job-') for i in jids))
    check('API 구인 DTO 필드 빠짐 0', all(JOB_KEYS <= set(j.keys()) for j in jobs),
          sorted(JOB_KEYS - set(jobs[0].keys())) if jobs else 'jobs 없음')

    bad = []
    now_ms = int(datetime.datetime.now(KST).timestamp() * 1000)
    for j in jobs:
        i = j['id']
        if not (2 <= len(j['title']) <= 50): bad.append((i, 'title'))
        if not (1 <= len(j['shortTitle']) <= 24): bad.append((i, 'shortTitle'))
        if not (1 <= len(j['site']) <= 60): bad.append((i, 'site', len(j['site'])))
        if not (50 <= len(j['memo']) <= 1000): bad.append((i, 'memo'))
        if j['process'] not in PROCESSES: bad.append((i, 'process'))
        if j['role'] != ','.join(r.strip() for r in j['role'].split(',') if r.strip()): bad.append((i, 'role fmt'))
        if any(r.strip() not in ROLES for r in j['role'].split(',')): bad.append((i, 'role', j['role']))
        if j['payType'] not in PAY_TYPES: bad.append((i, 'payType'))
        if j['payType'] == '협의':
            if j['payAmount'] != 0: bad.append((i, '협의금액'))
        elif not (10000 <= j['payAmount'] <= 100_000_000): bad.append((i, 'payAmount'))
        if j['dong'] not in DONG_COORDS: bad.append((i, 'dong', j['dong']))
        elif km(*DONG_COORDS[j['dong']], j['lat'], j['lng']) > 1.0: bad.append((i, 'coord'))
        if not isinstance(j['startInDays'], int) or not (0 <= j['startInDays'] <= 14): bad.append((i, 'startInDays', j['startInDays']))
        if not (1 <= j['periodDays'] <= 60): bad.append((i, 'periodDays'))
        if not TIME_RE.match(j['timeRange']): bad.append((i, 'timeRange'))
        if j['imageKey'] != PROCESS_IMAGE.get(j['process']): bad.append((i, 'imageKey', j['imageKey']))
        if j['status'] != '모집중': bad.append((i, 'status'))
        if not j['contractor']: bad.append((i, 'contractor'))
        if not isinstance(j['urgent'], bool): bad.append((i, 'urgent'))
        if j['urgent'] and j['startInDays'] > 1: bad.append((i, 'urgent start'))
        if j.get('createdAt', 0) > now_ms + 60000: bad.append((i, 'createdAt future'))
        if j.get('minsAgo', -1) < 0: bad.append((i, 'minsAgo'))
        for k in ('title', 'shortTitle', 'site', 'memo'):
            w = forbidden_in(j[k])
            if w: bad.append((i, k, w))
    check('API 구인 100건 DTO 값·형태 검증', not bad, bad[:8])

    dist: dict[str, int] = {}
    for j in jobs:
        dist[j['dong']] = dist.get(j['dong'], 0) + 1
    check('API 동네 15곳 이상 · 최다 15건 이하', len(dist) >= 15 and max(dist.values()) <= 15,
          (len(dist), max(dist.values()) if dist else 0))
    check('API 구인 제목 100개 고유', len(set(j['title'] for j in jobs)) == 100)
    urgent_n = sum(1 for j in jobs if j['urgent'])
    check('API 급구 1~25건', 1 <= urgent_n <= 25, urgent_n)

    # 정렬 — 최신순
    cts = [j['createdAt'] for j in jobs]
    check('GET /api/jobs 최신순 정렬', all(cts[i] >= cts[i + 1] for i in range(len(cts) - 1)))

    # 필터
    st, b = req('GET', '/api/jobs?process=' + urllib.request.quote('목공') + '&limit=200')
    mk = b.get('jobs', []) if isinstance(b, dict) else []
    exp = sum(1 for j in jobs if j['process'] == '목공')
    check('필터 process=목공', st == 200 and len(mk) == exp and exp > 0 and all(j['process'] == '목공' for j in mk), (len(mk), exp))

    st, b = req('GET', '/api/jobs?role=' + urllib.request.quote('기공') + '&limit=200')
    rg = b.get('jobs', []) if isinstance(b, dict) else []
    exp = sum(1 for j in jobs if '기공' in [r.strip() for r in j['role'].split(',')])
    check('필터 role=기공', st == 200 and len(rg) == exp and exp >= 50 and all('기공' in j['role'].split(',') for j in rg), (len(rg), exp))

    st, b = req('GET', '/api/jobs?urgent=1&limit=200')
    ug = b.get('jobs', []) if isinstance(b, dict) else []
    check('필터 urgent=1', st == 200 and len(ug) == urgent_n and all(j['urgent'] for j in ug), (len(ug), urgent_n))

    st, b = req('GET', '/api/jobs?q=' + urllib.request.quote('리센츠') + '&limit=200')
    q = b.get('jobs', []) if isinstance(b, dict) else []
    exp = sum(1 for j in jobs if any('리센츠' in (j.get(k) or '') for k in ('title', 'site', 'dong', 'process')) or '리센츠' in j['contractor'])
    check('필터 q=리센츠', st == 200 and len(q) == exp and exp >= 1, (len(q), exp))

    st, b = req('GET', '/api/jobs?limit=10')
    check('limit=10 → 10건', st == 200 and len(b.get('jobs', [])) == 10, len(b.get('jobs', [])) if isinstance(b, dict) else st)

    # 상세
    by_id = {j['id']: j for j in jobs}
    for jid in ('seed-job-001', 'seed-job-074', 'seed-job-124'):
        st, b = req('GET', '/api/jobs/' + jid)
        jd = b.get('job') if isinstance(b, dict) else None
        same = jd is not None and all(jd.get(k) == by_id[jid].get(k) for k in JOB_KEYS - {'applicants', 'minsAgo'})
        check(f'구인 상세 /api/jobs/{jid} 200 · 목록과 같은 값', st == 200 and same, (st, None if jd is None else jd.get('title')))
    st, _ = req('GET', '/api/jobs/seed-job-100')
    check('지운 기존 id /api/jobs/seed-job-100 → 404', st == 404, st)
    st, _ = req('GET', '/api/jobs/seed-job-999')
    check('없는 구인 /api/jobs/seed-job-999 → 404', st == 404, st)

    # ── GET /api/seekers ──
    st, body = req('GET', '/api/seekers')
    check('GET /api/seekers 200 · ok', st == 200 and isinstance(body, dict) and body.get('ok') is True, st)
    sk = body.get('seekerPosts', []) if isinstance(body, dict) else []
    check('GET /api/seekers 100건', len(sk) == 100, len(sk))
    check('API 구직 DTO 필드 빠짐 0', all(SEEKER_KEYS <= set(s.keys()) for s in sk),
          sorted(SEEKER_KEYS - set(sk[0].keys())) if sk else 'seekers 없음')
    check('API 구직 id 100개 고유 · seed-seeker-*', len(set(s['id'] for s in sk)) == 100 and all(s['id'].startswith('seed-seeker-') for s in sk))
    check('API 구직 작성자 100명 고유 · seed-u-01~68 + seed-co-01~32', set(s['userId'] for s in sk) == EXPECTED_SEEKER_USERS, len(set(s['userId'] for s in sk)))
    bad = []
    for s in sk:
        i = s['id']
        if not (1 <= len(s['title']) <= 40): bad.append((i, 'title'))
        if not (40 <= len(s['body']) <= 300): bad.append((i, 'body'))
        if not (1 <= len(s['available']) <= 40): bad.append((i, 'avail'))
        if s['process'] not in PROCESSES: bad.append((i, 'process'))
        if s['role'] not in ROLES: bad.append((i, 'role'))
        if s['payType'] not in PAY_TYPES: bad.append((i, 'payType'))
        if s['payType'] == '협의':
            if s['payAmount'] != 0: bad.append((i, '협의금액'))
        elif not (10000 <= s['payAmount'] <= 100_000_000): bad.append((i, 'payAmount'))
        if not s['name'] or not s['dong'] or not isinstance(s['careerYears'], int): bad.append((i, 'profile'))
        if not isinstance(s['temp'], (int, float)) or not isinstance(s['tagsCount'], int): bad.append((i, 'temp/tags'))
        if s.get('createdAt', 0) > now_ms + 60000: bad.append((i, 'createdAt future'))
        for k in ('title', 'body', 'available', 'name'):
            w = forbidden_in(s[k])
            if w: bad.append((i, k, w))
    check('API 구직 100건 DTO 값·형태 검증', not bad, bad[:8])
    check('API 구직 제목 100개 고유', len(set(s['title'] for s in sk)) == 100)
    scs = [s['createdAt'] for s in sk]
    check('GET /api/seekers 최신순 정렬', all(scs[i] >= scs[i + 1] for i in range(len(scs) - 1)))
    check('API 구직 회원 프로필 정보 실림(이름·동네·경력)',
          all(s['name'] and s['dong'] and s['careerYears'] >= 0 for s in sk))

    by_sid = {s['id']: s for s in sk}
    for sid in ('seed-seeker-001', 'seed-seeker-050', 'seed-seeker-100'):
        st, b = req('GET', '/api/seekers/' + sid)
        sd = b.get('seekerPost') if isinstance(b, dict) else None
        same = sd is not None and all(sd.get(k) == by_sid[sid].get(k) for k in SEEKER_KEYS)
        check(f'구직 상세 /api/seekers/{sid} 200 · 목록과 같은 값', st == 200 and same, (st, None if sd is None else sd.get('title')))
    st, _ = req('GET', '/api/seekers/seed-seeker-101')
    check('없는 구직 /api/seekers/seed-seeker-101 → 404', st == 404, st)

    # 회원 프로필 쪽수 — 구직글 작성자가 실제 회원이고 공개 프로필이 열림
    st, b = req('GET', '/api/users/seed-u-21')
    check('구직 작성자 공개 프로필 /api/users/seed-u-21 200', st == 200 and isinstance(b, dict) and b.get('ok') is True, st)
    st, b = req('GET', '/api/users/seed-co-12')
    check('업체 회원 공개 프로필 /api/users/seed-co-12 200', st == 200 and isinstance(b, dict) and b.get('ok') is True, st)

    # ── 공유 페이지 /p/:id (상세를 밖에서 눌렀을 때 열리는 화면) ──
    st, html = req('GET', '/p/seed-job-001')
    check('/p/seed-job-001 200 · 제목·본문 표시', st == 200 and isinstance(html, str) and by_id['seed-job-001']['title'] in html and '작업 내용' in html, st)
    st, html = req('GET', '/p/seed-job-124')
    check('/p/seed-job-124 200 · 제목 표시', st == 200 and isinstance(html, str) and by_id['seed-job-124']['title'] in html, st)
    st, html = req('GET', '/p/seed-seeker-001')
    check('/p/seed-seeker-001 200 · 제목·본문 표시', st == 200 and isinstance(html, str) and by_sid['seed-seeker-001']['title'] in html and by_sid['seed-seeker-001']['body'][:30] in html, st)
    st, html = req('GET', '/p/seed-seeker-100')
    check('/p/seed-seeker-100 200 · 제목 표시', st == 200 and isinstance(html, str) and by_sid['seed-seeker-100']['title'] in html, st)
    st, html = req('GET', '/p/seed-job-100')
    check('/p/seed-job-100 (정리된 id) → 404 페이지', st == 404 or (isinstance(html, str) and '찾을 수 없' in html), st)

    finish()


if PHASE == 'db':
    phase_db()
else:
    phase_api()
