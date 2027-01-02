#!/usr/bin/env python3
"""인증 센터 보강(4차 · 2027-01-02) 통합 검증 — 건설기초안전교육 이수증(safety) · 국세청 사업자 상태조회 골격

실행: bash tests/verifications-runlocal.sh
  · 로컬 wrangler pages dev (임시 D1 · NTS_API_KEY=test-nts-key · NTS_API_BASE=http://127.0.0.1:8791)
  · 국세청 API 는 이 파일이 띄우는 스텁 서버(127.0.0.1:8791)가 대신 응답한다 — 실제 공공데이터포털을 부르지 않는다.
  · NTS_API_KEY 가 없는 서버에서의 503 nts_not_configured 는 tests/shop-essentials-test.py [9] 에서 확인한다.
"""
import glob
import json
import os
import sqlite3
import threading
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.environ.get('VERIF_BASE', 'http://127.0.0.1:8793')
PERSIST = os.environ.get('VERIF_PERSIST', '/workspace/tmp/shop-verif-persist')
STUB_PORT = 8791

PASS = 0
FAIL = 0
FAILS = []
NTS_CALLS = []


def check(name, cond, detail=''):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f'  PASS  {name}')
    else:
        FAIL += 1
        FAILS.append(f'{name} — {detail}')
        print(f'  FAIL  {name}  {str(detail)[:400]}')


def req(method, path, body=None, token=None):
    data = None
    headers = {'Accept': 'application/json'}
    if body is not None:
        data = json.dumps(body).encode('utf-8')
        headers['Content-Type'] = 'application/json'
    if token:
        headers['Authorization'] = 'Bearer ' + token
    r = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=30) as res:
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
    paths = [p for p in glob.glob(os.path.join(PERSIST, 'v3', 'd1', 'miniflare-D1DatabaseObject', '*.sqlite')) if not p.endswith('metadata.sqlite')]
    if not paths:
        raise SystemExit('D1 sqlite not found: ' + PERSIST)
    return paths[0]


def q(sql, args=()):
    con = sqlite3.connect(db_file(), timeout=15)
    con.row_factory = sqlite3.Row
    rows = con.execute(sql, args).fetchall()
    con.commit()
    con.close()
    return [dict(r) for r in rows]


class NtsStub(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n).decode('utf-8', 'replace')
        try:
            body = json.loads(raw or '{}')
        except Exception:
            body = {}
        NTS_CALLS.append({'path': self.path, 'body': body})
        if '/status' in self.path:
            nos = [str(x) for x in (body.get('b_no') or [])]
            if any(x.startswith('9') for x in nos):
                self.send_response(500)
                self.end_headers()
                self.wfile.write(b'{"error":"upstream"}')
                return
            table = {
                '1234567890': ('01', '계속사업자', '일반과세자', ''),
                '2222222222': ('02', '휴업자', '간이과세자', ''),
                '1111111111': ('03', '폐업자', '일반과세자', '20250630'),
            }
            data = []
            for no in nos:
                if no in table:
                    cd, st, tx, end = table[no]
                    data.append({'b_no': no, 'b_stt': st, 'b_stt_cd': cd, 'tax_type': tx, 'end_dt': end})
                else:
                    data.append({'b_no': no, 'b_stt': '', 'b_stt_cd': '', 'tax_type': '', 'end_dt': ''})
            out = {'status_code': 'OK', 'match_cnt': len(data), 'request_cnt': len(nos), 'data': data}
            self._json(out)
            return
        if '/validate' in self.path:
            biz = (body.get('businesses') or [{}])[0]
            if str(biz.get('p_nm') or '') == '강경민':
                self._json({'status_code': 'OK', 'data': [{'b_no': biz.get('b_no'), 'valid': '01', 'valid_msg': '확인되었습니다.'}]})
            else:
                self._json({'status_code': 'OK', 'data': [{'b_no': biz.get('b_no'), 'valid': '02', 'valid_msg': '국세청에 등록되지 않은 사업자등록번호입니다.'}]})
            return
        self.send_response(404)
        self.end_headers()

    def _json(self, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def register(phone, name):
    st, js = req('POST', '/api/auth/register', {'phone': phone, 'name': name, 'pin': '1234'})
    assert st == 201 and js.get('ok'), (st, js)
    return js['token'], js.get('user') or js.get('profile') or {}


def main():
    srv = ThreadingHTTPServer(('127.0.0.1', STUB_PORT), NtsStub)
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    admin, _ = register('01094978540', '테스트관리자')
    user, _ = register('010-8888-0001', '이수증회원')
    user2, _ = register('010-8888-0002', '조회회원2')

    print('\n[1] 인증 종류 — 건설기초안전교육 이수증 (safety)')
    doc = 'data:image/jpeg;base64,' + ('A' * 64)
    st, v1 = req('POST', '/api/me/verify-request', {'kind': 'nope', 'docDataUrl': doc}, token=user)
    check('모르는 인증 종류 → 400', st == 400, (st, v1))
    st, v1 = req('POST', '/api/me/verify-request', {'kind': 'safety', 'docDataUrl': doc, 'note': '2026년 11월 이수'}, token=user)
    check('safety 접수 → 201 · kindLabel 건설기초안전교육 이수증', st == 201 and v1['request']['kind'] == 'safety' and v1['request']['kindLabel'] == '건설기초안전교육 이수증', (st, v1))
    V1 = v1['request']['id'] if isinstance(v1, dict) and 'request' in v1 else None
    row = q('SELECT kind, status, note FROM verification_requests WHERE id = ?', (V1,))[0]
    check('D1 verification_requests — kind safety · 대기 저장', row['kind'] == 'safety' and row['status'] == '대기', row)
    st, mine = req('GET', '/api/me/verify-request', token=user)
    check('내 신청 최신 — safety · 건설기초안전교육 이수증', st == 200 and mine['latest']['kind'] == 'safety' and mine['latest']['kindLabel'] == '건설기초안전교육 이수증', mine.get('latest') if isinstance(mine, dict) else mine)

    print('\n[2] 관리자 인증 심사 — 종류 필터 · 승인/반려 표시')
    st, lst = req('GET', '/api/admin/shop-orders', token=admin)  # sanity (admin token works)
    st, vl = req('GET', '/api/admin/verifications?status=' + urllib.parse.quote('대기') + '&kind=safety', token=admin)
    vk = (vl or {}).get('kinds') or []
    check('관리자 목록 — kinds 에 safety 포함', st == 200 and any(k.get('value') == 'safety' and k.get('label') == '건설기초안전교육 이수증' for k in vk), vk)
    check('kind=safety 필터 — safety 신청만 (kindLabel 포함)', st == 200 and vl['count'] == 1 and vl['requests'][0]['id'] == V1 and vl['requests'][0]['kindLabel'] == '건설기초안전교육 이수증', [r.get('kind') for r in vl.get('requests', [])])
    st, vl2 = req('GET', '/api/admin/verifications?status=' + urllib.parse.quote('대기') + '&kind=license', token=admin)
    check('kind=license 필터 — safety 신청 안 보임', st == 200 and vl2['count'] == 0, vl2.get('count') if isinstance(vl2, dict) else vl2)
    st, vl3 = req('GET', '/api/admin/verifications?status=' + urllib.parse.quote('대기'), token=admin)
    check('종류 필터 없으면 전체 (safety 포함)', st == 200 and any(r['id'] == V1 for r in vl3['requests']), vl3.get('count') if isinstance(vl3, dict) else vl3)
    st, rej = req('PATCH', f'/api/admin/verifications/{V1}', {'status': '반려', 'adminNote': '사진이 흐려요'}, token=admin)
    check('safety 반려 → 200', st == 200, (st, rej))
    st, mine2 = req('GET', '/api/me/verify-request', token=user)
    check('반려 안내 — 건설기초안전교육 이수증 서류가 반려됐어요', mine2['latest']['status'] == '반려' and mine2['latest']['adminNote'] == '사진이 흐려요' and mine2['latest']['kindLabel'] == '건설기초안전교육 이수증', mine2.get('latest'))
    # 다시 접수 → 승인
    st, v2 = req('POST', '/api/me/verify-request', {'kind': 'safety', 'docDataUrl': doc}, token=user)
    V2 = v2['request']['id'] if isinstance(v2, dict) and 'request' in v2 else None
    st, app = req('PATCH', f'/api/admin/verifications/{V2}', {'status': '승인'}, token=admin)
    st2, mine3 = req('GET', '/api/me/verify-request', token=user)
    check('safety 승인 → 200 · 내 신청 승인', st == 200 and mine3['latest']['status'] == '승인' and mine3['latest']['id'] == V2, (st, mine3.get('latest')))
    st, html = req('GET', '/ops-k9m2/')
    html = html if isinstance(html, str) else ''
    check('관리자 콘솔 — 인증 심사 종류 필터 · 건설기초안전교육 이수증 문구',
          'data-vkind="safety"' in html and '건설기초안전교육 이수증' in html and 'verifKind' in html and 'data-vkind' in html, '')
    st, html_terms = req('GET', '/api/admin/verifications?kind=biz', token=admin)
    check('관리자 API — kind=biz 필터 동작', st == 200 and all(r['kind'] == 'biz' for r in html_terms['requests']), '')

    print('\n[3] 국세청 사업자 상태조회 골격 (POST /api/verifications/check-biz · 스텁 국세청)')
    st, noauth = req('POST', '/api/verifications/check-biz', {'bizNo': '1234567890'})
    check('로그인 없이 → 401', st == 401, st)
    st, bad = req('POST', '/api/verifications/check-biz', {'bizNo': '123'}, token=user2)
    check('사업자번호 10자리 아님 → 400 fields.bizNo', st == 400 and 'bizNo' in (bad.get('fields') or {}), (st, bad))

    st, ok1 = req('POST', '/api/verifications/check-biz', {'bizNo': '123-45-67890'}, token=user2)
    check('계속사업자 — 200 · status 계속사업자 · statusCode 01 · valid true · general 과세유형 · source nts',
          st == 200 and ok1.get('ok') is True and ok1.get('bizNo') == '1234567890' and ok1.get('status') == '계속사업자' and ok1.get('statusCode') == '01'
          and ok1.get('active') is True and ok1.get('valid') is True and ok1.get('taxType') == '일반과세자' and ok1.get('source') == 'nts' and ok1.get('checkedAt', 0) > 0, (st, ok1))
    call = NTS_CALLS[-1]
    check('국세청 호출 — /status · serviceKey=test-nts-key · returnType JSON · b_no 10자리 숫자만',
          '/status' in call['path'] and 'serviceKey=test-nts-key' in call['path'] and 'returnType=JSON' in call['path'] and call['body'].get('b_no') == ['1234567890'], call)

    st, closed = req('POST', '/api/verifications/check-biz', {'bizNo': '1111111111'}, token=user2)
    check('폐업자 — 200 · status 폐업자 · valid false · endDate', st == 200 and closed.get('status') == '폐업자' and closed.get('statusCode') == '03' and closed.get('valid') is False and closed.get('endDate') == '20250630', closed)
    st, paused = req('POST', '/api/verifications/check-biz', {'bizNo': '2222222222'}, token=user2)
    check('휴업자 — 200 · active true · valid true', st == 200 and paused.get('status') == '휴업자' and paused.get('active') is True and paused.get('valid') is True, paused)
    st, unknown = req('POST', '/api/verifications/check-biz', {'bizNo': '3333333333'}, token=user2)
    check('국세청에 없는 번호 — 등록되지 않은 사업자 · valid false · statusCode 빈 값', st == 200 and unknown.get('status') == '등록되지 않은 사업자' and unknown.get('statusCode') == '' and unknown.get('valid') is False, unknown)

    st, val = req('POST', '/api/verifications/check-biz', {'bizNo': '1234567890', 'ownerName': '강경민', 'openedDate': '2020-01-01'}, token=user2)
    check('진위확인(대표자명·개업일자) — validate.valid true · 확인되었습니다.', st == 200 and (val.get('validate') or {}).get('valid') is True and '확인되었습니다' in ((val.get('validate') or {}).get('message') or ''), val)
    vcall = NTS_CALLS[-1]
    check('국세청 validate 호출 — p_nm · start_dt 8자리', '/validate' in vcall['path'] and (vcall['body'].get('businesses') or [{}])[0].get('p_nm') == '강경민' and (vcall['body'].get('businesses') or [{}])[0].get('start_dt') == '20200101', vcall)
    st, mism = req('POST', '/api/verifications/check-biz', {'bizNo': '1234567890', 'ownerName': '다른사람', 'openedDate': '20200101'}, token=user2)
    check('진위확인 불일치 — validate.valid false 안내문', st == 200 and (mism.get('validate') or {}).get('valid') is False and '등록되지 않은' in ((mism.get('validate') or {}).get('message') or ''), mism.get('validate') if isinstance(mism, dict) else mism)

    # 국세청 500 → 502 nts_error (다른 사용자)
    st, err = req('POST', '/api/verifications/check-biz', {'bizNo': '9000000000'}, token=user)
    check('국세청 오류(500) → 502 nts_error 안내', st == 502 and err.get('code') == 'nts_error' and '국세청 조회에 실패' in (err.get('error') or ''), (st, err))

    # 레이트 리밋 — user2 는 지금까지 성공 6회(계속·폐업·휴업·미등록·진위2) → 4번 더 부르면 10회, 다음은 429
    for i in range(4):
        st_i, _ = req('POST', '/api/verifications/check-biz', {'bizNo': '1234567890'}, token=user2)
        assert st_i == 200, ('rate prefill', i, st_i)
    st, lim = req('POST', '/api/verifications/check-biz', {'bizNo': '1234567890'}, token=user2)
    check('10분 10회 넘으면 429 biz_check_rate_limited', st == 429 and lim.get('code') == 'biz_check_rate_limited', (st, lim))
    ev = q('SELECT COUNT(*) AS n FROM biz_check_events WHERE created_at > 0')[0]['n']
    check('D1 biz_check_events 기록 (0044 표)', ev >= 11, ev)

    print(f'\n=== {PASS + FAIL} checks · {PASS} pass · {FAIL} fail ===')
    if FAILS:
        for f in FAILS:
            print('  FAIL:', f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
