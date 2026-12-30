#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""라임(LAIM) 배포 전 자동 흐름 점검 — 실제 화면을 눌러 보는 E2E.

tests/run-flows.sh 가 로컬 wrangler pages dev(웹·API·D1)와 laim-app 웹 빌드를 띄운 뒤 이 스크립트를 돌린다.

  · 로그인한 테스트 계정 두 개(발주자·지원자)로 핵심 동선을 끝까지 눌러 본다.
  · 각 동선은 따로 실패하고 「어디: 무엇이 안 됐다」 한 줄을 남긴다.
  · 아직 없는 화면은 실패로 세지 않고 건너뜀(SKIP · 아직 없음)으로 표시한다.
  · 실패 화면 스크린샷은 FLOW_SHOT_DIR(기본 /workspace/tmp/flow-check/shots)에 남긴다.
  · 테스트 계정·공고·글은 이 실행용 임시 D1 안에서만 만들고, 실행이 끝나면 run-flows.sh 가 지운다.

환경 변수: FLOW_BASE · FLOW_SHOT_DIR · FLOW_PERSIST
"""
import glob
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request

from playwright.sync_api import sync_playwright

BASE = os.environ.get('FLOW_BASE', 'http://127.0.0.1:8799').rstrip('/')
SHOT_DIR = os.environ.get('FLOW_SHOT_DIR', '/workspace/tmp/flow-check/shots')
PERSIST = os.environ.get('FLOW_PERSIST', '/workspace/tmp/flow-check/persist')
MOBILE = {'width': 390, 'height': 844}


# ─────────────────────────────────────────────────────────── 결과 기록
class SkipFlow(Exception):
    """아직 없는 화면 — 실패로 세지 않는다"""


class FailFlow(Exception):
    """동선이 끊김 — 어디: 무엇이 안 됐다"""


RESULTS = []  # (status, name, detail)


def record(status, name, detail=''):
    RESULTS.append((status, name, detail))
    tag = {'PASS': '✔ 통과  ', 'FAIL': '✘ 실패  ', 'SKIP': '– 건너뜀'}[status]
    line = f'{tag}  {name}'
    if detail:
        line += f' — {detail}'
    print(line, flush=True)


def need(cond, where, what):
    if not cond:
        raise FailFlow(f'{where}: {what}')


def run_flow(name, slug, fn, pg=None):
    """동선 하나를 돌린다. 실패하면 스크린샷을 남기고 FAIL 한 줄을 찍는다."""
    try:
        fn()
        record('PASS', name)
    except SkipFlow as e:
        record('SKIP', name, f'아직 없음 — {e}')
    except FailFlow as e:
        shot(pg, slug)
        record('FAIL', name, str(e))
    except Exception as e:  # 선택자·타임아웃 등 예상 밖 오류도 한 줄로
        shot(pg, slug)
        msg = str(e).strip().splitlines()[0][:180] if str(e).strip() else repr(e)
        record('FAIL', name, f'{name}: 화면을 누르다 멈췄어요 ({type(e).__name__}: {msg})')


# ─────────────────────────────────────────────────────────── 공통 도구
def shot(pg, slug):
    if pg is None:
        return
    try:
        os.makedirs(SHOT_DIR, exist_ok=True)
        pg.screenshot(path=os.path.join(SHOT_DIR, f'fail-{slug}.png'))
    except Exception:
        pass


def http(method, path, body=None, token=None, raw=None, timeout=90, follow=True):
    """로컬 API 호출 → (status, json|None, headers, raw bytes)"""
    headers = {'Accept': '*/*' if raw is not None else 'application/json'}
    data = None
    if raw is not None:
        data = raw
        headers['Content-Type'] = 'application/octet-stream'
    elif body is not None:
        data = json.dumps(body).encode('utf-8')
        headers['Content-Type'] = 'application/json'
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    if follow:
        opener = urllib.request.build_opener()
    else:
        class _NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **k):
                return None
        opener = urllib.request.build_opener(_NoRedirect())
    try:
        with opener.open(req, timeout=timeout) as res:
            b = res.read()
            st = res.status
            hdr = dict(res.headers)
    except urllib.error.HTTPError as e:
        b = e.read()
        st = e.code
        hdr = dict(e.headers)
    try:
        js = json.loads(b.decode('utf-8')) if b else None
    except Exception:
        js = None
    return st, js, hdr, b


def db():
    """이 실행용 임시 D1(sqlite) 연결 — 서버에 실제로 저장됐는지 확인할 때만 쓴다"""
    files = [
        p for p in glob.glob(os.path.join(PERSIST, 'v3', 'd1', 'miniflare-D1DatabaseObject', '*.sqlite'))
        if not p.endswith('metadata.sqlite')
    ]
    if not files:
        raise FailFlow(f'임시 D1 파일을 찾지 못했어요 ({PERSIST})')
    con = sqlite3.connect(files[0], timeout=15)
    con.row_factory = sqlite3.Row
    return con


def db_one(sql, args=()):
    con = db()
    try:
        row = con.execute(sql, args).fetchone()
        return dict(row) if row else None
    finally:
        con.close()


def find_chromium():
    pats = [
        '/workspace/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell',
        '/workspace/.cache/ms-playwright/chromium-*/chrome-linux*/chrome',
    ]
    for pat in pats:
        hits = sorted(glob.glob(pat))
        if hits:
            return hits[-1]
    return None


# ── 브라우저 도우미 ─────────────────────────────────────────
def body(pg):
    return pg.locator('body').inner_text()


def wait_for(pg, needle, timeout=8000):
    end = time.time() + timeout / 1000.0
    while time.time() < end:
        try:
            if needle in body(pg):
                return True
        except Exception:
            pass
        pg.wait_for_timeout(150)
    return False


def tap_text(pg, text, exact=False, timeout=8000):
    """화면에 보이는 같은 문구 중 마지막(맨 위 화면) 것을 누른다"""
    end = time.time() + timeout / 1000.0
    while time.time() < end:
        loc = pg.get_by_text(text, exact=exact).filter(visible=True)
        try:
            n = loc.count()
        except Exception:
            n = 0
        for i in range(n - 1, -1, -1):
            try:
                loc.nth(i).click(timeout=1200)
                return True
            except Exception:
                continue
        pg.wait_for_timeout(200)
    return False


def tap_label(pg, label, timeout=8000):
    """aria-label 이 정확히 같은 버튼을 누른다 (마지막 것부터 시도)"""
    end = time.time() + timeout / 1000.0
    while time.time() < end:
        loc = pg.locator(f'[role="button"][aria-label="{label}"]')
        try:
            n = loc.count()
        except Exception:
            n = 0
        for i in range(n - 1, -1, -1):
            try:
                loc.nth(i).click(timeout=1200)
                return True
            except Exception:
                continue
        pg.wait_for_timeout(200)
    return False


def tap_tab(pg, name):
    loc = pg.get_by_role('tab', name=name)
    for i in range(loc.count() - 1, -1, -1):
        try:
            loc.nth(i).click(timeout=2000)
            return True
        except Exception:
            continue
    return False


def card_action(pg, title, label):
    """내 공고 목록 카드(제목 포함) 안의 버튼(수정·조기 마감·삭제)을 누른다"""
    xp = (
        f'xpath=(//div[text()={json.dumps(title, ensure_ascii=False)}])[last()]'
        f'/ancestor::div[.//div[text()={json.dumps(label, ensure_ascii=False)}]][1]'
        f'//div[text()={json.dumps(label, ensure_ascii=False)}]'
    )
    loc = pg.locator(xp)
    need(loc.count() > 0, '내 공고', f'「{title}」 카드에서 「{label}」 버튼을 찾지 못했어요')
    loc.last.click(timeout=5000)


def close_overlay(pg):
    """알림 시트가 열려 있으면 종(알림 닫기)을 눌러 닫는다"""
    loc = pg.locator('[aria-label="알림 닫기"]')
    if loc.count():
        try:
            loc.last.click(timeout=1500)
            pg.wait_for_timeout(500)
        except Exception:
            pass


def open_bell(pg):
    """헤더의 알림 종을 눌러 알림함(오버레이)을 연다"""
    loc = pg.locator('[role="button"][aria-label$="알림 열기"]')
    for i in range(loc.count() - 1, -1, -1):
        try:
            loc.nth(i).click(timeout=1500)
            return True
        except Exception:
            continue
    return False


def login_ui(pg, phone):
    """휴대폰 번호 + 인증번호(로컬 devCode)로 로그인한다"""
    r = pg.goto(BASE + '/app/', wait_until='load')
    need(r is not None and r.status == 200, '앱 첫 화면', f'/app/ 응답 {r.status if r else "없음"}')
    pg.wait_for_timeout(2200)
    if '/app/home' in pg.url:
        return
    need(tap_text(pg, '휴대폰 번호로 로그인', exact=False, timeout=6000), '로그인', '웰컴 화면에서 「휴대폰 번호로 로그인」을 찾지 못했어요')
    pg.wait_for_timeout(500)
    field = pg.get_by_label('휴대폰 번호', exact=True).filter(visible=True)
    need(field.count() > 0, '로그인', '휴대폰 번호 입력칸이 없어요')
    field.last.fill(phone)
    pg.wait_for_timeout(200)
    need(tap_text(pg, '인증번호 받기', exact=True, timeout=6000), '로그인', '「인증번호 받기」 버튼을 찾지 못했어요')
    try:
        pg.wait_for_selector('[aria-label="인증번호 넣기"]', timeout=10000)
    except Exception:
        raise FailFlow('로그인: 인증번호 자동 넣기 버튼이 뜨지 않았어요 (로컬 devCode 응답이 오지 않음)')
    pg.locator('[aria-label="인증번호 넣기"]').last.click()
    pg.wait_for_timeout(300)
    need(tap_text(pg, '인증번호 확인', exact=True, timeout=6000), '로그인', '「인증번호 확인」 버튼을 찾지 못했어요')
    ok = wait_for(pg, '구인구직', 9000) and '/app/home' in pg.url
    need(ok, '로그인', f'인증번호 확인 뒤 홈 화면으로 가지 않았어요 ({pg.url})')


def meta_prop(html, prop):
    m = re.search(r'<meta\s+property="' + re.escape(prop) + r'"\s+content="([^"]*)"', html)
    return m.group(1) if m else ''


def url_path(u):
    m = re.match(r'^https?://[^/]+(/.*)?$', u or '')
    return (m.group(1) or '/') if m else (u or '')


# ─────────────────────────────────────────────────────────── 준비 (테스트 자료)
class World:
    A = None      # 발주자 (공고·글 글쓴이)
    B = None      # 지원자 (지원·댓글)
    job1 = None   # 지원 동선용 공고
    job2 = None   # 내 공고 관리(수정·조기 마감·삭제)용 공고
    post = None   # 커뮤니티 글
    room_id = None
    comment = None
    job2_title2 = None


W = World()


def setup_data():
    suffix = str(int(time.time()))[-7:]
    for who, tail, name in (('A', '1', '점검발주자'), ('B', '2', '점검지원자')):
        phone = '010' + suffix + tail
        st, js, _, _ = http('POST', '/api/auth/register', {'phone': phone, 'name': name, 'pin': '1234'})
        if st != 201 or not (js and js.get('ok')):
            raise SystemExit(f'[준비 실패] 테스트 계정을 만들지 못했어요 ({phone}: {st} {js})')
        row = db_one('SELECT id FROM users WHERE phone = ?', (phone,))
        setattr(W, who, {'token': js['token'], 'id': row['id'], 'name': name, 'phone': phone})

    def post_job(title, process='목공'):
        st, js, _, _ = http('POST', '/api/jobs', {
            'process': process, 'role': '기공', 'title': title, 'payType': '일당', 'payAmount': 220000,
            'dongName': '잠실동', 'memo': '자동 흐름 점검용 공고입니다', 'startInDays': 1, 'periodDays': 1,
            'site': '점검현장',
        }, token=W.A['token'])
        if st != 201 or not (js and js.get('ok')):
            raise SystemExit(f'[준비 실패] 점검용 공고를 만들지 못했어요 ({st} {js})')
        return js['job']

    W.job1 = post_job(f'점검 공고 {suffix}')
    W.job2 = post_job(f'점검 관리공고 {suffix}', process='전기')
    W.job2_title2 = f'점검 관리공고 {suffix} 수정'
    W.comment = '자동 점검에서 남긴 댓글이에요'

    st, js, _, _ = http('POST', '/api/community', {
        'cat': 'review', 'title': f'점검 글 {suffix}', 'body': '자동 흐름 점검용 글입니다', 'process': '목공',
    }, token=W.A['token'])
    if st != 201 or not (js and js.get('ok')):
        raise SystemExit(f'[준비 실패] 점검용 커뮤니티 글을 만들지 못했어요 ({st} {js})')
    W.post = js['post']


# ─────────────────────────────────────────────────────────── 1. 서버에서 바로 확인

def flow_share_page():
    """공유 웹 페이지(/p/<id>) — 카톡·문자 미리보기 헤더(og:title·og:image)와 앱 없이 열리는 페이지"""
    cases = (
        ('공고', W.job1['id'], W.job1['title'], '/app/job/'),
        ('커뮤니티 글', W.post['id'], W.post['title'], '/app/post/'),
    )
    for label, oid, expect, app_href in cases:
        st, _, hdr, raw = http('GET', f'/p/{oid}')
        if st == 404 and not raw:
            raise SkipFlow('공유 웹 페이지(/p/:id)가 아직 없어요')
        html = raw.decode('utf-8', 'replace')
        need(st == 200 and 'text/html' in (hdr.get('Content-Type') or ''), f'공유 페이지({label})', f'/p/{oid} 응답 {st}')
        need(expect in html, f'공유 페이지({label})', '공유 페이지에 글 제목이 보이지 않아요')
        need('라임' in html, f'공유 페이지({label})', '라임 브랜드가 페이지에 없어요')
        need(app_href in html, f'공유 페이지({label})', f'앱으로 이어지는 버튼({app_href})이 없어요')
        title, image = meta_prop(html, 'og:title'), meta_prop(html, 'og:image')
        need(bool(title) and expect in title, f'공유 페이지({label})', f'og:title 이 없거나 제목과 달라요 ({title})')
        need('/api/share-image/' in image, f'공유 페이지({label})', f'og:image 가 공유 이미지 주소가 아니에요 ({image})')
        st2, _, hdr2, _ = http('GET', url_path(image), follow=False)
        need(st2 in (200, 302), f'공유 페이지({label})', f'og:image({url_path(image)}) 응답 {st2}')


def flow_health():
    st, js, _, _ = http('GET', '/api/health')
    need(st == 200, '서버 상태', f'/api/health 응답 {st}')
    need(bool(js and js.get('ok')), '서버 상태', 'health 응답에 ok 가 없어요')
    need(js.get('db') == 'ok', '서버 상태', f'DB 연결이 정상이 아니에요 ({js.get("db")})')


def flow_profile_api():
    st, js, _, raw = http('GET', f'/api/users/{W.A["id"]}', token=W.B['token'])
    if st == 404 and isinstance(js, dict) and js.get('code') in ('not_found',):
        # 화면·API 모두 아직 없는 경우와 구분: 라우트 자체가 없으면 SPA/404
        raise SkipFlow('공개 프로필 API(/api/users/:id)가 아직 없어요')
    need(st == 200 and js and js.get('ok'), '공개 프로필 API', f'/api/users/:id 응답 {st}')
    text = raw.decode('utf-8', 'replace')
    need(W.A['name'] in text, '공개 프로필 API', '응답에 상대 이름이 없어요')
    need('phone' not in text and W.A['phone'] not in text, '공개 프로필 API', '전화번호 같은 개인 정보가 함께 내려왔어요')


def flow_share_og():
    # 1) 견적서 공유(/q/<id>) — 수공간 견적 링크 미리보기
    st, js, _, _ = http('POST', '/api/quote/publish', {
        'quote': {'site': '점검 현장', 'processes': [{'name': '목공'}]},
    })
    need(st in (200, 201) and js and js.get('id'), '견적 공유', f'/api/quote/publish 응답 {st}')
    st, _, _, raw = http('GET', f'/q/{js["id"]}')
    html = raw.decode('utf-8', 'replace')
    need(st == 200, '견적 공유 페이지', f'/q/{js["id"]} 응답 {st}')
    title, image = meta_prop(html, 'og:title'), meta_prop(html, 'og:image')
    need(bool(title), '견적 공유 페이지', 'og:title 메타가 없어요')
    need(bool(image), '견적 공유 페이지', 'og:image 메타가 없어요')
    need('점검 현장' in title, '견적 공유 페이지', f'og:title 에 현장 이름이 없어요 ({title})')
    st2, _, _, _ = http('GET', url_path(image))
    need(st2 == 200, '견적 공유 페이지', f'og:image({url_path(image)}) 응답 {st2}')

    # 2) 3D 스캔 공유(/s/<토큰>) — USDZ 공유 링크
    data = bytes((i * 13) % 251 for i in range(20000))
    st, js, _, _ = http('POST', '/api/scans/shares', {'bytes': len(data), 'label': '점검 3D 스캔'}, token=W.A['token'])
    need(st == 201 and js and js.get('token'), '3D 스캔 공유', f'공유 링크를 만들지 못했어요 ({st})')
    tok = js['token']
    try:
        st, _, _, _ = http('POST', f'/api/scans/shares/{tok}/chunk?seq=0', raw=data, token=W.A['token'])
        need(st == 200, '3D 스캔 공유', f'스캔 파일 올리기 응답 {st}')
        st, js, _, _ = http('POST', f'/api/scans/shares/{tok}/complete', {}, token=W.A['token'])
        need(st == 200 and js and js.get('ok'), '3D 스캔 공유', f'공유 마감 응답 {st} {js}')
        st, _, hdr, raw = http('GET', f'/s/{tok}')
        html = raw.decode('utf-8', 'replace')
        need(st == 200, '3D 스캔 공유 페이지', f'/s/<토큰> 응답 {st}')
        need('text/html' in (hdr.get('Content-Type') or ''), '3D 스캔 공유 페이지', 'HTML 이 아니에요')
        need('점검 3D 스캔' in html, '3D 스캔 공유 페이지', '붙인 이름이 페이지에 보이지 않아요')
        title, image = meta_prop(html, 'og:title'), meta_prop(html, 'og:image')
        need(bool(title), '3D 스캔 공유 페이지', 'og:title 메타가 없어요')
        need(bool(image), '3D 스캔 공유 페이지', 'og:image 메타가 없어요')
        st2, _, _, _ = http('GET', url_path(image))
        need(st2 == 200, '3D 스캔 공유 페이지', f'og:image({url_path(image)}) 응답 {st2}')
        need('noindex' in (hdr.get('X-Robots-Tag') or ''), '3D 스캔 공유 페이지', '검색에 노출되지 않게 하는 헤더(noindex)가 없어요')
    finally:
        http('DELETE', f'/api/scans/shares/{tok}', token=W.A['token'])


# ─────────────────────────────────────────────────────────── 2. 로그인한 화면 동선
def flow_login(pg, phone):
    login_ui(pg, phone)


def flow_apply(pg):
    """홈 → 구인 목록 → 공고 상세 → 지원 → 채팅방이 생김"""
    need(tap_tab(pg, '구인구직'), '구인 목록', '아래 「구인구직」 탭을 누르지 못했어요')
    pg.wait_for_timeout(1200)
    need('/app/jobs' in pg.url, '구인 목록', f'구인구직 주소가 아니에요 ({pg.url})')
    need(wait_for(pg, W.job1['title'], 8000), '구인 목록', f'점검용 공고가 목록에 보이지 않아요')
    need(tap_label(pg, W.job1['title']), '구인 목록', '공고 카드를 누르지 못했어요')
    pg.wait_for_timeout(1600)
    need('/app/job/' in pg.url, '공고 상세', f'공고 상세가 열리지 않았어요 ({pg.url})')
    need(wait_for(pg, '지원하기', 6000), '공고 상세', '「지원하기」 버튼이 없어요')
    need(tap_text(pg, '지원하기', exact=True), '공고 상세', '「지원하기」를 누르지 못했어요')
    pg.wait_for_timeout(1200)
    need(wait_for(pg, '지원 보내기', 6000), '지원하기 시트', '「지원 보내기」 버튼이 없어요')
    need(tap_text(pg, '지원 보내기', exact=True), '지원하기 시트', '「지원 보내기」를 누르지 못했어요')
    need(wait_for(pg, '지원 완료 · 채팅 보기', 9000), '지원', '지원 뒤 「지원 완료 · 채팅 보기」가 보이지 않아요 (지원이 저장되지 않음)')

    row = db_one(
        'SELECT r.id AS room_id FROM applications a JOIN rooms r ON r.application_id = a.id '
        'WHERE a.job_id = ? AND a.applicant_id = ?', (W.job1['id'], W.B['id']))
    need(row is not None, '지원', '서버에 지원·채팅방이 만들어지지 않았어요')
    W.room_id = row['room_id']

    need(tap_text(pg, '지원 완료 · 채팅 보기', exact=True), '공고 상세', '「지원 완료 · 채팅 보기」를 누르지 못했어요')
    pg.wait_for_timeout(1800)
    need(f'/app/room/{W.room_id}' in pg.url, '채팅방', f'지원 뒤 채팅방이 열리지 않았어요 ({pg.url})')
    need(wait_for(pg, W.job1['title'], 6000), '채팅방', '채팅방 화면에 공고 제목이 보이지 않아요')


def flow_comment(pg):
    """커뮤니티 글 → 댓글 등록 → 글쓴이에게 알림"""
    pg.goto(BASE + '/app/community', wait_until='load')
    pg.wait_for_timeout(2200)
    need(wait_for(pg, W.post['title'], 8000), '커뮤니티 목록', '점검용 글이 목록에 보이지 않아요')
    need(tap_label(pg, f'{W.post["title"]} 상세 보기'), '커뮤니티 목록', '글 카드를 누르지 못했어요')
    pg.wait_for_timeout(1600)
    need(f'/app/post/{W.post["id"]}' in pg.url, '커뮤니티 글', f'글 상세가 열리지 않았어요 ({pg.url})')
    inp = pg.locator('[aria-label="댓글 입력"]').last
    need(inp.count() > 0, '커뮤니티 글', '댓글 입력칸이 없어요')
    inp.fill(W.comment)
    pg.wait_for_timeout(300)
    pg.locator('[aria-label="댓글 등록"]').last.click()
    need(wait_for(pg, W.comment, 7000), '댓글 등록', '댓글이 목록에 나타나지 않았어요')

    row = db_one(
        "SELECT kind, title, body, link FROM notices WHERE user_id = ? AND kind = 'community' ORDER BY rowid DESC LIMIT 1",
        (W.A['id'],))
    need(row is not None, '댓글 알림', '글쓴이에게 댓글 알림이 만들어지지 않았어요')
    need(row['link'] == f'/post/{W.post["id"]}', '댓글 알림', f'댓글 알림을 누르면 갈 곳이 글 상세가 아니에요 ({row["link"]})')


def flow_notice_room(pg):
    """알림함 목록 → 지원 알림 항목 탭 → 채팅방으로 이동"""
    pg.goto(BASE + '/app/home', wait_until='load')
    pg.wait_for_timeout(2200)
    need(open_bell(pg), '알림함', '헤더의 알림 종을 찾지 못했어요')
    pg.wait_for_timeout(1000)
    need(wait_for(pg, '새 지원자가 왔어요', 6000), '알림함', '알림 목록에 「새 지원자가 왔어요」가 없어요')
    need(tap_label(pg, '새 지원자가 왔어요 — 열기'), '알림함', '지원 알림이 목적지 화면으로 이어지지 않아요 (눌러도 열기가 없음)')
    pg.wait_for_timeout(1800)
    need(f'/app/room/{W.room_id}' in pg.url, '알림함 → 지원 알림', f'채팅방이 열리지 않았어요 ({pg.url})')
    close_overlay(pg)


def flow_notice_post(pg):
    """알림함 목록 → 댓글 알림 항목 탭 → 커뮤니티 글로 이동"""
    pg.goto(BASE + '/app/home', wait_until='load')
    pg.wait_for_timeout(2200)
    need(open_bell(pg), '알림함', '헤더의 알림 종을 찾지 못했어요')
    pg.wait_for_timeout(1000)
    need(wait_for(pg, '새 댓글이 달렸어요', 6000), '알림함', '알림 목록에 「새 댓글이 달렸어요」가 없어요')
    need(tap_label(pg, '새 댓글이 달렸어요 — 열기'), '알림함', '댓글 알림이 목적지 화면으로 이어지지 않아요')
    pg.wait_for_timeout(1800)
    need(f'/app/post/{W.post["id"]}' in pg.url, '알림함 → 댓글 알림', f'커뮤니티 글이 열리지 않았어요 ({pg.url})')
    need(wait_for(pg, W.post['title'], 5000), '알림함 → 댓글 알림', '글 화면에 글이 보이지 않아요')
    close_overlay(pg)


def flow_manage(pg):
    """내 공고 → 수정 → 조기 마감 → 삭제"""
    pg.goto(BASE + '/app/jobs', wait_until='load')
    pg.wait_for_timeout(2200)
    need(tap_label(pg, '내 공고 관리'), '구인구직', '「내 공고」 버튼을 누르지 못했어요')
    pg.wait_for_timeout(1600)
    need('/app/work' in pg.url, '내 공고', f'내 공고 관리 화면으로 가지 않았어요 ({pg.url})')
    need(wait_for(pg, W.job2['title'], 7000), '내 공고', '올린 공고가 목록에 보이지 않아요')

    # ── 수정
    card_action(pg, W.job2['title'], '수정')
    pg.wait_for_timeout(1600)
    need(f'/app/register?edit={W.job2["id"]}' in pg.url, '내 공고 → 수정', f'공고 수정 화면이 열리지 않았어요 ({pg.url})')
    ttl = pg.get_by_placeholder('예) 아파트 거실 간접등 박스 시공 2일').last
    need(ttl.count() > 0, '내 공고 → 수정', '제목 입력칸이 없어요')
    ttl.fill(W.job2_title2)
    pg.wait_for_timeout(300)
    need(tap_text(pg, '수정 저장', exact=True), '내 공고 → 수정', '「수정 저장」을 누르지 못했어요')
    pg.wait_for_timeout(2200)
    need(wait_for(pg, W.job2_title2, 7000), '내 공고 → 수정', '저장 뒤 화면에 바뀐 제목이 보이지 않아요')
    row = db_one('SELECT title FROM jobs WHERE id = ?', (W.job2['id'],))
    need(row and row['title'] == W.job2_title2, '내 공고 → 수정', '서버에 바뀐 제목이 저장되지 않았어요')

    # ── 조기 마감
    pg.goto(BASE + '/app/work?seg=posted', wait_until='load')
    pg.wait_for_timeout(1800)
    need(wait_for(pg, W.job2_title2, 6000), '내 공고', '바뀐 제목의 공고가 목록에 보이지 않아요')
    card_action(pg, W.job2_title2, '조기 마감')
    pg.wait_for_timeout(1000)
    need(wait_for(pg, '공고를 조기 마감할까요?', 5000), '내 공고 → 조기 마감', '확인 시트가 뜨지 않았어요')
    pg.get_by_text('조기 마감', exact=True).filter(visible=True).last.click()
    pg.wait_for_timeout(2200)
    row = db_one('SELECT status FROM jobs WHERE id = ?', (W.job2['id'],))
    need(row and row['status'] == '마감', '내 공고 → 조기 마감', f'공고 상태가 마감으로 바뀌지 않았어요 ({row["status"] if row else None})')

    # ── 삭제
    pg.goto(BASE + '/app/work?seg=posted', wait_until='load')
    pg.wait_for_timeout(1800)
    need(wait_for(pg, W.job2_title2, 6000), '내 공고', '마감한 공고가 목록에 보이지 않아요')
    card_action(pg, W.job2_title2, '삭제')
    pg.wait_for_timeout(1000)
    need(wait_for(pg, '이 공고를 삭제할까요?', 5000), '내 공고 → 삭제', '확인 시트가 뜨지 않았어요')
    pg.get_by_text('삭제', exact=True).filter(visible=True).last.click()
    pg.wait_for_timeout(2200)
    row = db_one('SELECT deleted_at FROM jobs WHERE id = ?', (W.job2['id'],))
    need(row and row['deleted_at'] is not None, '내 공고 → 삭제', '서버에서 공고가 삭제되지 않았어요')
    pg.goto(BASE + '/app/work?seg=posted', wait_until='load')
    pg.wait_for_timeout(1800)
    need(W.job2_title2 not in body(pg), '내 공고 → 삭제', '삭제한 공고가 내 공고 목록에 아직 보여요')


def flow_profile_screen(pg):
    """상대 공개 프로필(/user/[id] 계열) — 화면이 아직 없으면 건너뜀"""
    for path in (f'/app/user/{W.A["id"]}', f'/app/users/{W.A["id"]}', f'/app/profile/{W.A["id"]}'):
        pg.goto(BASE + path, wait_until='load')
        pg.wait_for_timeout(2200)
        txt = body(pg)
        if W.A['name'] in txt or '공개 프로필' in txt:
            need(W.A['name'] in txt, '상대 공개 프로필', '프로필 화면에 상대 이름이 보이지 않아요')
            return
    raise SkipFlow('앱에 상대 공개 프로필 화면이 아직 없어요')


def flow_tour_viewer(pg):
    """/s/<토큰> 자동 로드뷰 투어 뷰어 — 테스트용 토큰을 만들어 열고 지운다"""
    p0 = bytes((i * 7) % 251 for i in range(4000))
    p1 = bytes((i * 11) % 251 for i in range(4500))
    manifest = {'v': 1, 'title': '점검 로드뷰', 'spots': [
        {'name': '거실', 'bytes': len(p0), 'links': [{'to': 1, 'yaw': 0, 'label': '주방'}]},
        {'name': '주방', 'bytes': len(p1), 'links': [{'to': 0, 'yaw': 180, 'label': '거실'}]},
    ]}
    st, js, _, _ = http('POST', '/api/scans/tours', {'label': '점검 투어', 'manifest': manifest}, token=W.A['token'])
    need(st == 201 and js and js.get('token'), '투어 공유', f'투어 공유 링크를 만들지 못했어요 ({st})')
    tok = js['token']
    try:
        for i, part in enumerate((p0, p1)):
            st, _, _, _ = http('POST', f'/api/scans/tours/{tok}/photo?i={i}&seq=0', raw=part, token=W.A['token'])
            need(st == 200, '투어 공유', f'{i + 1}번째 지점 사진 올리기 응답 {st}')
        st, js, _, _ = http('POST', f'/api/scans/tours/{tok}/complete', {}, token=W.A['token'])
        need(st == 200 and js and js.get('ok'), '투어 공유', f'투어 마감 응답 {st}')

        st, _, hdr, raw = http('GET', f'/s/{tok}')
        html = raw.decode('utf-8', 'replace')
        need(st == 200, '투어 페이지', f'/s/<토큰> 응답 {st}')
        need('점검 투어' in html, '투어 페이지', '투어 이름이 페이지에 없어요')
        has_title = bool(meta_prop(html, 'og:title'))
        need(has_title, '투어 페이지', 'og:title 메타가 없어요')
        if not meta_prop(html, 'og:image'):
            record('SKIP', '투어 공유 페이지 og:image', '아직 없음 — 투어 뷰어(/s/<토큰>) 페이지에 og:image 메타가 없어요')

        r = pg.goto(BASE + f'/s/{tok}', wait_until='load')
        need(r is not None and r.status == 200, '투어 뷰어', f'페이지 응답 {r.status if r else "없음"}')
        pg.wait_for_timeout(3500)
        txt = body(pg)
        need('점검 투어' in txt, '투어 뷰어', '뷰어 화면에 투어 이름이 보이지 않아요')
        need('거실' in txt and '주방' in txt, '투어 뷰어', '지점 칩(거실·주방)이 보이지 않아요')
        need(pg.locator('.pnlm-render-container').count() > 0 or pg.locator('canvas').count() > 0,
             '투어 뷰어', '360 뷰어가 뜨지 않았어요 (Pannellum 렌더 영역 없음)')
    finally:
        http('DELETE', f'/api/scans/tours/{tok}', token=W.A['token'])
    st, _, _, _ = http('GET', f'/s/{tok}')
    need(st == 404, '투어 정리', f'지운 투어 링크가 아직 열려요 ({st})')


# ─────────────────────────────────────────────────────────── 3. 로그아웃 앱 스모크
def flow_app_welcome(pg):
    r = pg.goto(BASE + '/app/', wait_until='load')
    need(r is not None and r.status == 200, '앱 첫 화면', f'/app/ 응답 {r.status if r else "없음"}')
    pg.wait_for_timeout(2500)
    need(wait_for(pg, '둘러보기', 6000), '앱 첫 화면', '웰컴 화면이 뜨지 않았어요')
    need(tap_text(pg, '둘러보기', exact=True), '앱 첫 화면', '「둘러보기」를 누르지 못했어요')
    pg.wait_for_timeout(1600)
    need('/app/home' in pg.url, '앱 첫 화면', f'둘러보기 뒤 홈으로 가지 않았어요 ({pg.url})')
    need(len(body(pg).strip()) > 80, '앱 첫 화면', '홈 화면이 비어 있어요')


def flow_app_tabs(pg):
    tabs = [
        ('구인구직', '/app/jobs', ('지금 진행 중인 구인 목록', '구인')),
        ('커뮤니티', '/app/community', ('전체', '커뮤니티')),
        ('도구', '/app/tools', ('3D 스캔', '도구')),
        ('채팅', '/app/chats', ('채팅',)),
        ('마이', '/app/my', ('프로필', '로그인', '마이')),
        ('홈', '/app/home', ('구인',)),
    ]
    for name, route, anchors in tabs:
        need(tap_tab(pg, name), '아래 탭', f'「{name}」 탭을 누르지 못했어요')
        pg.wait_for_timeout(1100)
        need(route in pg.url, f'{name} 탭', f'주소가 {route} 가 아니에요 ({pg.url})')
        txt = body(pg)
        need(len(txt.strip()) > 40 and any(a in txt for a in anchors), f'{name} 탭', '화면이 비어 있어요 (흰 화면)')


def flow_app_job_detail(pg):
    need(tap_tab(pg, '구인구직'), '아래 탭', '「구인구직」 탭을 누르지 못했어요')
    pg.wait_for_timeout(1300)
    need('/app/jobs' in pg.url, '구인구직', f'구인구직 주소가 아니에요 ({pg.url})')
    # 공고 카드(안에 「찜하기」가 들어 있는 버튼 · aria-label = 공고 제목) 하나를 골라 누른다
    cards = pg.evaluate("""() => [...document.querySelectorAll('[role="button"][aria-label]')]
      .filter(e => e.querySelector('[aria-label="찜하기"], [aria-label="찜 해제"]'))
      .map(e => e.getAttribute('aria-label'))""")
    need(len(cards) > 0, '구인구직 목록', '공고 카드를 찾지 못했어요')
    title = cards[-1]
    need(tap_label(pg, title), '구인구직 목록', f'공고 카드(「{title}」)를 누르지 못했어요')
    pg.wait_for_timeout(1600)
    need('/app/job/' in pg.url, '공고 상세', f'공고 상세가 열리지 않았어요 ({pg.url})')
    need(wait_for(pg, title, 5000) or wait_for(pg, '지원', 3000), '공고 상세', '상세 화면이 비어 있어요')
    pg.go_back()
    pg.wait_for_timeout(1500)
    need('/app/jobs' in pg.url, '뒤로 가기', f'뒤로 가기로 목록에 돌아오지 못했어요 ({pg.url})')


# ─────────────────────────────────────────────────────────── 실행
def main():
    print('라임 배포 전 자동 흐름 점검', flush=True)
    st, js, _, _ = http('GET', '/api/health')
    if st != 200:
        print(f'✘ 실패  서버 상태 — 로컬 서버가 응답하지 않아요 ({st})')
        return 1
    setup_data()
    print(f'  (점검용 계정 {W.A["phone"]} · {W.B["phone"]} — 이 실행용 임시 DB 안에서만 씁니다)\n', flush=True)

    exe = find_chromium()
    if not exe:
        print('✘ 실패  브라우저 실행 — Playwright Chromium 을 찾지 못했어요')
        return 1

    page_errors = []

    def new_page(browser, **extra):
        ctx = browser.new_context(viewport=MOBILE, device_scale_factor=2, locale='ko-KR', **extra)
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: page_errors.append(str(e)))
        return ctx, pg

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'], executable_path=exe)

        print('── 서버에서 바로 확인 ──')
        run_flow('서버 상태 (/api/health · DB)', 'health', flow_health)
        run_flow('공개 프로필 API (/api/users/:id)', 'profile-api', flow_profile_api)
        run_flow('공유 웹 페이지 (/p/:id) — 미리보기 헤더 (og:title · og:image)', 'share-page', flow_share_page)
        run_flow('공유 페이지 미리보기 헤더 (og:title · og:image)', 'share-og', flow_share_og)

        print('\n── 로그인한 화면 동선 ──')
        ctx_b, pg_b = new_page(browser)
        run_flow('로그인 (휴대폰 인증번호) → 홈', 'login', lambda: flow_login(pg_b, W.B['phone']), pg_b)
        run_flow('홈 → 구인 목록 → 공고 상세 → 지원 → 채팅방', 'apply', lambda: flow_apply(pg_b), pg_b)
        run_flow('커뮤니티 글 → 댓글 등록 → 글쓴이에게 알림', 'comment', lambda: flow_comment(pg_b), pg_b)

        ctx_a, pg_a = new_page(browser)
        run_flow('로그인 (글쓴이·발주자 계정)', 'login-a', lambda: flow_login(pg_a, W.A['phone']), pg_a)
        run_flow('알림함 → 지원 알림 탭 → 채팅방으로 이동', 'notice-room', lambda: flow_notice_room(pg_a), pg_a)
        run_flow('알림함 → 댓글 알림 탭 → 커뮤니티 글로 이동', 'notice-post', lambda: flow_notice_post(pg_a), pg_a)
        run_flow('내 공고 → 수정 → 조기 마감 → 삭제', 'manage', lambda: flow_manage(pg_a), pg_a)
        run_flow('상대 공개 프로필 화면 열기', 'profile-screen', lambda: flow_profile_screen(pg_b), pg_b)

        ctx_g, pg_g = new_page(browser)
        run_flow('투어 뷰어 (/s/<토큰>) 화면 열기', 'tour-viewer', lambda: flow_tour_viewer(pg_g), pg_g)

        print('\n── 로그아웃 앱 스모크 ──')
        ctx_s, pg_s = new_page(browser)
        run_flow('앱 첫 화면(웰컴) → 둘러보기 → 홈', 'app-welcome', lambda: flow_app_welcome(pg_s), pg_s)
        run_flow('아래 탭 6개 이동 (홈·구인구직·커뮤니티·도구·채팅·마이)', 'app-tabs', lambda: flow_app_tabs(pg_s), pg_s)
        run_flow('구인구직 목록 → 공고 상세 → 뒤로 가기', 'app-job', lambda: flow_app_job_detail(pg_s), pg_s)
        run_flow('화면 오류 없음 (스크립트 오류 0)', 'app-errors',
                 lambda: need(len(page_errors) == 0, '화면 오류',
                              f'{len(page_errors)}건 — ' + (page_errors[0][:160] if page_errors else '')))
        browser.close()

    passed = sum(1 for s, _, _ in RESULTS if s == 'PASS')
    skipped = sum(1 for s, _, _ in RESULTS if s == 'SKIP')
    failed = sum(1 for s, _, _ in RESULTS if s == 'FAIL')
    print(f'\n결과: 통과 {passed} · 건너뜀 {skipped} · 실패 {failed}')
    if failed:
        print('실패한 동선:')
        for s, name, detail in RESULTS:
            if s == 'FAIL':
                print(f'  · {name} — {detail}')
    return 1 if failed else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as e:  # 준비 단계 등에서 예상 못 한 오류
        print(f'✘ 실패  흐름 점검 실행 — {type(e).__name__}: {e}')
        sys.exit(1)
