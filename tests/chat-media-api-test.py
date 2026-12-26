#!/usr/bin/env python3
"""로컬 wrangler pages dev (D1 사본) 로 채팅 사진·영상 REST 흐름 검증

실행 예)
  CHAT_TEST_BASE=http://127.0.0.1:8798 \
  CHAT_TEST_DB=/workspace/tmp/chat-media-persist/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite \
  CHAT_TEST_R2=0|1 python3 tests/chat-media-api-test.py

  · CHAT_TEST_R2=0 : R2(CHAT_MEDIA) 바인딩 없이 — 사진(data URL) · 검증 · 거부 케이스
  · CHAT_TEST_R2=1 : 임시 wrangler.toml 에 [[r2_buckets]] CHAT_MEDIA 를 켜고 — 영상 업로드 · 재생(Range) · 만료
"""
import base64
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request
import uuid

BASE = os.environ.get('CHAT_TEST_BASE', 'http://127.0.0.1:8798')
DB = os.environ.get('CHAT_TEST_DB', '')
R2 = os.environ.get('CHAT_TEST_R2', '0') == '1'

ROOM = 'room_cd62c5b6-3a52-4da7-9668-ad4ab6bfcf51'       # 지원완료 — u_5c9e(발주자=WS발주자) · u_68b8(지원자=WS목공)
ROOM_DONE = 'room_9694767f-ce4c-4624-8a29-66719f8bb1b8'  # 작업완료 — u_4eae · u_a2ec
TOKEN_A = 'a' * 64   # u_5c9ebbd2 (contractor · WS발주자)
TOKEN_B = 'b' * 64   # u_68b82283 (applicant · WS목공)
TOKEN_C = 'c' * 64   # u_4eae7228 (other room)
TOKEN_D = 'd' * 64   # u_4eae7228 (라임 발주자 · ROOM_DONE)
TOKEN_E = 'e' * 64   # u_a2ecca03 (김목공 · ROOM_DONE)

results = []


def check(name, cond, detail=''):
    results.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ((' :: ' + str(detail)[:400]) if detail != '' else ''))


def call(method, path, token=None, body=None, raw=None, content_type=None):
    url = BASE + path
    data = None
    headers = {'Accept': 'application/json'}
    if raw is not None:
        data = raw
        headers['Content-Type'] = content_type or 'application/octet-stream'
    elif body is not None:
        data = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            payload = res.read()
            if method == 'HEAD':
                return res.status, dict(res.headers), b''
            try:
                return res.status, json.loads(payload.decode()), dict(res.headers)
            except Exception:
                return res.status, payload, dict(res.headers)
    except urllib.error.HTTPError as e:
        payload = e.read()
        try:
            return e.code, json.loads(payload.decode()), dict(e.headers)
        except Exception:
            return e.code, payload, dict(e.headers)


def db():
    con = sqlite3.connect(DB, timeout=10)
    con.row_factory = sqlite3.Row
    return con


def last_message(room_id):
    con = db()
    row = con.execute(
        'SELECT * FROM messages WHERE room_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', (room_id,)
    ).fetchone()
    con.close()
    return dict(row) if row else None


def msg_by_id(msg_id):
    con = db()
    row = con.execute('SELECT * FROM messages WHERE id = ?', (msg_id,)).fetchone()
    con.close()
    return dict(row) if row else None


def data_url(n_bytes):
    return 'data:image/jpeg;base64,' + base64.b64encode(b'x' * n_bytes).decode()


MSG_PATH = f'/api/rooms/{ROOM}/messages'
ROOM_PATH = f'/api/rooms/{ROOM}'
MEDIA_PATH = f'/api/rooms/{ROOM}/media'


def find_msg(res, msg_id):
    room = (res or {}).get('room') if isinstance(res, dict) else None
    for m in (room or {}).get('messages', []):
        if m.get('id') == msg_id:
            return m
    return None


print(f'== chat media REST test  base={BASE}  r2={R2} ==')

# ── 0) 설정 · 기준선 ────────────────────────────────────────────────────────
st, res, _ = call('GET', '/api/config')
check('GET /api/config → 200', st == 200 and isinstance(res, dict) and res.get('ok') is True, res)
if R2:
    check('config.chatVideo = true (CHAT_MEDIA 바인딩 켜짐)', isinstance(res, dict) and res.get('chatVideo') is True, res)
else:
    check('config.chatVideo = false (R2 미활성)', isinstance(res, dict) and res.get('chatVideo') is False, res)

# 스키마 지연 보강 — 첫 GET 이 messages.images_json / video_json · chat_media 를 만든다
st, res, _ = call('GET', MSG_PATH, TOKEN_A)
check('GET messages (token A) → 200', st == 200 and res.get('ok') is True, res)
con = db()
cols = {r['name'] for r in con.execute('PRAGMA table_info(messages)').fetchall()}
tbl = con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='chat_media'").fetchone()
con.close()
check('messages.images_json · video_json 컬럼 지연 생성됨', 'images_json' in cols and 'video_json' in cols, sorted(cols))
check('chat_media 테이블 지연 생성됨', tbl is not None)

# 글만 보내기 (기존 동작 회귀)
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'text': '글 메시지 회귀 확인'})
m_text = msg_by_id(res.get('messageId')) if isinstance(res, dict) else None
check('글만 보내기 → 201 · images_json NULL', st == 201 and m_text and m_text['images_json'] is None and m_text['video_json'] is None, res)

# ── 1) 사진 메시지 ──────────────────────────────────────────────────────────
img1 = data_url(1200)  # 작은 가짜 JPEG data URL
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'images': [img1]})
photo_id = res.get('messageId') if isinstance(res, dict) else None
m = msg_by_id(photo_id) if photo_id else None
dto_msg = find_msg(res, photo_id)
check('사진 1장(글 없음) → 201', st == 201 and dto_msg is not None, res if st != 201 else '')
check('응답 DTO 메시지에 images[0] · text "" · kind text', dto_msg and dto_msg.get('images') == [img1] and dto_msg.get('text') == '' and dto_msg.get('kind') == 'text', dto_msg and {k: v for k, v in dto_msg.items() if k != 'images'})
check('D1 images_json 에 data URL 저장', m and json.loads(m['images_json']) == [img1], m and m['images_json'][:40])

# 받는 사람(B) 관점 — from 'them' · 사진 그대로 · 안읽음에 포함
st, res_b, _ = call('GET', ROOM_PATH, TOKEN_B)
dto_b = find_msg(res_b, photo_id)
check('받는 사람 GET: 사진 메시지 from them · images 유지', st == 200 and dto_b and dto_b.get('from') == 'them' and dto_b.get('images') == [img1], dto_b)
check('받는 사람 unread ≥ 1 (사진 메시지도 안읽음에 센다)', isinstance(res_b, dict) and (res_b.get('room') or {}).get('unread', 0) >= 1, (res_b.get('room') or {}).get('unread') if isinstance(res_b, dict) else res_b)

# peer 알림 문구 — 사진만 있는 메시지는 "사진을 보냈어요"
con = db()
notice = con.execute(
    "SELECT body FROM notices WHERE user_id = 'u_68b82283-335c-405b-b4a6-4e68df14b7a6' ORDER BY created_at DESC LIMIT 1"
).fetchone()
con.close()
check('peer 알림 미리보기 "WS발주자: 사진을 보냈어요"', notice and notice['body'] == 'WS발주자: 사진을 보냈어요', notice and notice['body'])

# 글 + 사진 2장
img2 = data_url(800)
img3 = data_url(900)
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'text': '현장 사진입니다', 'images': [img2, img3]})
cap_id = res.get('messageId') if isinstance(res, dict) else None
dto_cap = find_msg(res, cap_id)
check('글 + 사진 2장 → 201 · text 유지 · images 2장', st == 201 and dto_cap and dto_cap.get('text') == '현장 사진입니다' and dto_cap.get('images') == [img2, img3], res if st != 201 else dto_cap and dto_cap.get('text'))
con = db()
notice = con.execute(
    "SELECT body FROM notices WHERE user_id = 'u_68b82283-335c-405b-b4a6-4e68df14b7a6' ORDER BY created_at DESC LIMIT 1"
).fetchone()
con.close()
check('peer 알림 미리보기는 글을 우선 사용', notice and notice['body'] == 'WS발주자: 현장 사진입니다', notice and notice['body'])

# 사진만 여러 장 — "사진 2장을 보냈어요"
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'images': [img2, img3]})
con = db()
notice = con.execute(
    "SELECT body FROM notices WHERE user_id = 'u_68b82283-335c-405b-b4a6-4e68df14b7a6' ORDER BY created_at DESC LIMIT 1"
).fetchone()
con.close()
check('사진 2장만 → 알림 "WS발주자: 사진 2장을 보냈어요"', st == 201 and notice and notice['body'] == 'WS발주자: 사진 2장을 보냈어요', notice and notice['body'])

# ── 2) 사진 검증 · 거부 케이스 ──────────────────────────────────────────────
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'images': [img1, img1, img1]})
check('사진 3장(최대) → 201', st == 201, res if st != 201 else '')
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'images': [img1, img1, img1, img1]})
check('사진 4장 → 400 "최대 3장"', st == 400 and '3장' in str(res.get('error', '')), (st, res))
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'images': 'data:image/jpeg;base64,AAAA'})
check('images 가 배열이 아님 → 400', st == 400, (st, res))
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'images': ['not-an-image']})
check('이미지가 아닌 문자열 → 400', st == 400 and '이미지' in str(res.get('error', '')), (st, res))
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'images': ['data:text/html;base64,AAAA']})
check('data:text/html → 400', st == 400, (st, res))
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'images': [data_url(450001)]})
check('사진 한 장 60만 자 초과 → 400 "한 장이 너무 커요"', st == 400 and '한 장' in str(res.get('error', '')), (st, str(res)[:200]))
big3 = [data_url(440000), data_url(440000), data_url(440000)]  # data URL 약 58.7만 자 × 3 = 176만 자 > 150만 자
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'images': big3})
check('합계 150만 자 초과(60만 자 × 3) → 400 "용량이 너무 커요"', st == 400 and '용량' in str(res.get('error', '')), (st, str(res)[:200]))
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {})
check('내용 없는 메시지 → 400', st == 400, (st, res))
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'text': '가' * 501, 'images': [img1]})
check('글 501자(사진 첨부) → 400', st == 400, (st, res))
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'text': '   '})
check('공백만 있는 글 → 400', st == 400, (st, res))
st, res, _ = call('POST', MSG_PATH, TOKEN_C, {'images': [img1]})
check('방 밖의 사람 사진 전송 → 403', st == 403, (st, res))
st, res, _ = call('POST', MSG_PATH, None, {'images': [img1]})
check('로그인 없음 → 401', st == 401, (st, res))
st, res, _ = call('POST', f'/api/rooms/{ROOM_DONE}/messages', TOKEN_D, {'images': [img1]})
check('작업완료 채팅방 사진 전송 → 409 room_closed', st == 409 and res.get('code') == 'room_closed', (st, res))
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'video': {'mediaId': 'not-a-media-id'}})
check('잘못된 mediaId → 400', st == 400, (st, res))
st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'video': {'mediaId': 'cm_' + str(uuid.uuid4())}})
check('없는 영상 mediaId → 400 "올린 영상을 찾을 수 없어요"', st == 400 and '올린 영상' in str(res.get('error', '')), (st, res))

# ── 3) R2 바인딩 꺼짐: 영상 경로는 503 ───────────────────────────────────────
if not R2:
    mp4 = b'\x00\x00\x00\x18ftypmp42' + b'\x00' * 1024
    st, res, _ = call('POST', MEDIA_PATH + '?durationMs=5000', TOKEN_A, raw=mp4, content_type='video/mp4')
    check('R2 없음: 영상 업로드 → 503 media_not_configured', st == 503 and res.get('code') == 'media_not_configured', (st, res))
    st, res, _ = call('GET', '/api/chat-media/cm_' + str(uuid.uuid4()))
    check('R2 없음: 영상 보기 → 503 media_not_configured', st == 503 and res.get('code') == 'media_not_configured', (st, res))
    st, res, _ = call('GET', '/api/chat-media/not-valid')
    check('잘못된 영상 주소 → 404', st == 404, (st, res))

# ── 4) R2 바인딩 켜짐: 업로드 → 메시지 첨부 → 재생(Range) → 만료 ─────────────
if R2:
    st, res, _ = call('POST', MEDIA_PATH, TOKEN_A, raw=b'', content_type='video/mp4')
    check('빈 영상 파일 → 400', st == 400, (st, res))
    st, res, _ = call('POST', MEDIA_PATH, TOKEN_A, raw=b'abc', content_type='image/jpeg')
    check('영상이 아닌 형식 → 400', st == 400, (st, res))
    st, res, _ = call('POST', MEDIA_PATH, TOKEN_C, raw=b'\x00' * 32, content_type='video/mp4')
    check('방 밖의 사람 영상 업로드 → 403', st == 403, (st, res))
    st, res, _ = call('POST', f'/api/rooms/{ROOM_DONE}/media', TOKEN_D, raw=b'\x00' * 32, content_type='video/mp4')
    check('작업완료 채팅방 영상 업로드 → 409 room_closed', st == 409 and res.get('code') == 'room_closed', (st, res))

    mp4 = b'\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom' + bytes(range(256)) * 512  # 131,108바이트
    st, res, _ = call('POST', MEDIA_PATH + '?durationMs=12345&width=1280&height=720', TOKEN_A, raw=mp4, content_type='video/mp4')
    media = res.get('media') if isinstance(res, dict) else None
    mid = media['id'] if media else ''
    check('영상 업로드(128KB · mp4) → 201', st == 201 and media and mid.startswith('cm_') and media.get('size') == len(mp4), res if st != 201 else media)
    check('응답 url = /api/chat-media/<id> · durationMs 12345', media and media.get('url') == f'/api/chat-media/{mid}' and media.get('durationMs') == 12345 and media.get('width') == 1280, media)
    con = db()
    row = con.execute('SELECT * FROM chat_media WHERE id = ?', (mid,)).fetchone()
    con.close()
    row = dict(row) if row else None
    now_ms = int(time.time() * 1000)
    check('chat_media 행: r2_key chat/<roomId>/<id>.mp4 · message_id NULL · 만료 ≈ 30일', row and row['r2_key'] == f'chat/{ROOM}/{mid}.mp4' and row['message_id'] is None and abs(row['expires_at'] - (now_ms + 30 * 24 * 3600 * 1000)) < 60000, row)

    # 메시지에 붙이기
    st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'text': '시공 전 영상입니다', 'video': {'mediaId': mid}})
    vid_msg_id = res.get('messageId') if isinstance(res, dict) else None
    dto_v = find_msg(res, vid_msg_id)
    check('영상 메시지 → 201 · DTO video.url · durationMs', st == 201 and dto_v and (dto_v.get('video') or {}).get('url') == f'/api/chat-media/{mid}' and (dto_v.get('video') or {}).get('durationMs') == 12345 and dto_v.get('text') == '시공 전 영상입니다', dto_v and {k: (v[:40] if k == 'text' else v) for k, v in dto_v.items()})
    mrow = msg_by_id(vid_msg_id) if vid_msg_id else None
    check('D1 video_json 에 영상 참조 저장', mrow and json.loads(mrow['video_json'])['id'] == mid and mrow['images_json'] is None, mrow and mrow['video_json'])
    con = db()
    mlink = con.execute('SELECT message_id FROM chat_media WHERE id = ?', (mid,)).fetchone()
    con.close()
    check('chat_media.message_id 연결됨', mlink and mlink['message_id'] == vid_msg_id, mlink and mlink['message_id'])
    st, res, _ = call('GET', ROOM_PATH, TOKEN_B)
    dto_vb = find_msg(res, vid_msg_id)
    check('받는 사람에게도 video.url 그대로', st == 200 and dto_vb and (dto_vb.get('video') or {}).get('url') == f'/api/chat-media/{mid}', dto_vb and dto_vb.get('video'))
    st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'video': {'mediaId': mid}})
    check('같은 mediaId 두 번 붙이기 → 400 "이미 보낸 영상"', st == 400 and '이미 보낸' in str(res.get('error', '')), (st, res))

    # 남이 올린 영상 훔쳐 붙이기 → 400
    st, res, _ = call('POST', MEDIA_PATH + '?durationMs=1000', TOKEN_B, raw=b'\x00' * 64, content_type='video/mp4')
    mid_b = (res.get('media') or {}).get('id') if isinstance(res, dict) else ''
    st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'video': {'mediaId': mid_b}})
    check('남이 올린 영상 붙이기 → 400', st == 400, (st, res))

    # 사진 + 영상 함께
    st, res, _ = call('POST', MEDIA_PATH + '?durationMs=2000', TOKEN_A, raw=b'\x00' * 256, content_type='video/mp4')
    mid_both = (res.get('media') or {}).get('id') if isinstance(res, dict) else ''
    st, res, _ = call('POST', MSG_PATH, TOKEN_A, {'images': [img1], 'video': {'mediaId': mid_both}})
    dto_both = find_msg(res, res.get('messageId')) if isinstance(res, dict) else None
    check('사진 + 영상 한 메시지 → 201', st == 201 and dto_both and dto_both.get('images') == [img1] and (dto_both.get('video') or {}).get('id') == mid_both, (st, dto_both and list(dto_both.keys())))

    # 보기 (인증 없음 · capability URL)
    st, body, hdr = call('GET', f'/api/chat-media/{mid}')
    check('GET 영상(인증 없음) → 200 · 원본 바이트 동일', st == 200 and body == mp4, (st, len(body) if isinstance(body, bytes) else body))
    check('Content-Type video/mp4 · Accept-Ranges bytes · Content-Length', hdr.get('Content-Type') == 'video/mp4' and hdr.get('Accept-Ranges') == 'bytes' and hdr.get('Content-Length') == str(len(mp4)), hdr)
    st, body, hdr = call('GET', f'/api/chat-media/{mid}', ) if False else call('GET', f'/api/chat-media/{mid}')
    # Range: 앞 10바이트
    req = urllib.request.Request(BASE + f'/api/chat-media/{mid}', headers={'Range': 'bytes=0-9'})
    with urllib.request.urlopen(req, timeout=20) as r:
        r_status = r.status
        r_body = r.read()
        r_hdr = dict(r.headers)
    check('Range bytes=0-9 → 206 · 10바이트 · Content-Range', r_status == 206 and r_body == mp4[:10] and r_hdr.get('Content-Range') == f'bytes 0-9/{len(mp4)}' and r_hdr.get('Content-Length') == '10', (r_status, r_hdr.get('Content-Range')))
    req = urllib.request.Request(BASE + f'/api/chat-media/{mid}', headers={'Range': 'bytes=100-'})
    with urllib.request.urlopen(req, timeout=20) as r:
        r_body = r.read()
        r_hdr = dict(r.headers)
    check('Range bytes=100- → 206 · 나머지 길이', r.status == 206 and r_body == mp4[100:] and r_hdr.get('Content-Range') == f'bytes 100-{len(mp4)-1}/{len(mp4)}', (r.status, r_hdr.get('Content-Range')))
    req = urllib.request.Request(BASE + f'/api/chat-media/{mid}', headers={'Range': f'bytes={len(mp4)+10}-'})
    try:
        urllib.request.urlopen(req, timeout=20)
        r416 = False
        hdr416 = {}
    except urllib.error.HTTPError as e:
        r416 = e.code == 416
        hdr416 = dict(e.headers)
    check('범위 밖 Range → 416 · Content-Range bytes */size', r416 and hdr416.get('Content-Range') == f'bytes */{len(mp4)}', (r416, hdr416.get('Content-Range')))
    st, hdr, _ = call('HEAD', f'/api/chat-media/{mid}')
    check('HEAD → 200 · Content-Length', st == 200 and hdr.get('Content-Length') == str(len(mp4)), (st, hdr.get('Content-Length')))
    st, res, _ = call('GET', '/api/chat-media/cm_' + str(uuid.uuid4()))
    check('없는 영상 id → 404', st == 404, (st, res))

    # 30MB 초과 → 413 (Content-Length 로 먼저 막는다)
    huge = b'\x00' * (30_000_001)
    st, res, _ = call('POST', MEDIA_PATH, TOKEN_A, raw=huge, content_type='video/mp4')
    check('30MB 초과 영상 → 413 payload_too_large', st == 413 and res.get('code') == 'payload_too_large', (st, res))
    del huge

    # 만료: expires_at 을 과거로 → GET 404 media_expired + 행 삭제
    con = db()
    con.execute('UPDATE chat_media SET expires_at = ? WHERE id = ?', (int(time.time() * 1000) - 1000, mid_b))
    con.commit()
    con.close()
    st, res, _ = call('GET', f'/api/chat-media/{mid_b}')
    check('만료된 영상 GET → 404 media_expired', st == 404 and res.get('code') == 'media_expired', (st, res))
    con = db()
    gone = con.execute('SELECT COUNT(*) AS n FROM chat_media WHERE id = ?', (mid_b,)).fetchone()['n']
    con.close()
    check('만료 영상 행 삭제됨', gone == 0, gone)
    st, res, _ = call('GET', f'/api/chat-media/{mid_b}')
    check('만료 정리 후 다시 GET → 404 not_found', st == 404 and res.get('code') == 'not_found', (st, res))

print()
passed = sum(1 for _, ok in results if ok)
print(f'== {passed}/{len(results)} passed ==')
sys.exit(0 if passed == len(results) else 1)
