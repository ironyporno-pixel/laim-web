#!/usr/bin/env python3
"""소셜 로그인(네이티브 SDK) 서버 검증용 목(mock) 공급자.

  · GET  /apple/keys                 — Apple JWKS (RS256 공개키)
  · GET  /google/certs               — Google JWKS
  · POST /_sign                      — 테스트용 RS256 JWT 발급 {kind, claims, badKey}
  · GET  /kakao/v1/user/access_token_info — 토큰 정보(app_id)
  · GET  /kakao/v2/user/me           — 카카오 사용자 정보
  · GET  /naver/v1/nid/me            — 네이버 사용자 정보

실제 공급자 주소는 functions/_lib/oauth.ts 의 테스트용 환경변수(APPLE_JWKS_URL · GOOGLE_JWKS_URL ·
KAKAO_API_BASE · NAVER_API_BASE)로 이 목 주소를 가리킨다.
"""
import argparse
import base64
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa


def b64u(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode('ascii')


def make_key(kid):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    nums = key.public_key().public_numbers()

    def i2b(n):
        return n.to_bytes((n.bit_length() + 7) // 8, 'big')

    jwk = {
        'kty': 'RSA',
        'kid': kid,
        'use': 'sig',
        'alg': 'RS256',
        'n': b64u(i2b(nums.n)),
        'e': b64u(i2b(nums.e)),
    }
    return key, jwk


APPLE_KEY, APPLE_JWK = make_key('apple-test-key')
GOOGLE_KEY, GOOGLE_JWK = make_key('google-test-key')

GOOGLE_AUD = 'test-ios-client.apps.googleusercontent.com'


def sign(key, kid, claims):
    header = {'alg': 'RS256', 'kid': kid, 'typ': 'JWT'}
    h = b64u(json.dumps(header, separators=(',', ':')).encode('utf-8'))
    p = b64u(json.dumps(claims, separators=(',', ':')).encode('utf-8'))
    sig = key.sign(f'{h}.{p}'.encode('ascii'), padding.PKCS1v15(), hashes.SHA256())
    return f'{h}.{p}.{b64u(sig)}'


KAKAO_TOKENS = {
    # 이메일 동의 없이(또는 미인증) — 닉네임·사진만
    'kakao-new': {
        'id': 700001,
        'kakao_account': {
            'profile': {
                'nickname': '카카오신규',
                'profile_image_url': 'https://img.example/kakao.png',
            }
        },
    },
    # 이메일 동의 + 검증됨
    'kakao-email': {
        'id': 700002,
        'kakao_account': {
            'email': 'kakao.user@example.com',
            'is_email_valid': True,
            'is_email_verified': True,
            'profile': {'nickname': '카카오메일'},
        },
    },
    # 이메일은 있지만 검증되지 않음 → 서버는 이메일을 받으면 안 된다
    'kakao-unverified-email': {
        'id': 700003,
        'kakao_account': {
            'email': 'unverified@example.com',
            'is_email_valid': True,
            'is_email_verified': False,
            'profile': {'nickname': '카카오미인증'},
        },
    },
    # 다른 카카오 앱에서 발급된 토큰 (app_id 가 우리 앱 123456 이 아님)
    'kakao-other-app': {
        'id': 700004,
        'kakao_account': {'profile': {'nickname': '남의앱사용자'}},
    },
}

NAVER_TOKENS = {
    'naver-new': {
        'resultcode': '00',
        'message': 'success',
        'response': {
            'id': 'naver-701001',
            'email': 'naver.user@example.com',
            'name': '김네이버',
            'nickname': '네이버신규',
            'profile_image': 'https://img.example/naver.png',
        },
    },
}


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):  # 조용히
        pass

    def send_json(self, status, payload):
        raw = json.dumps(payload).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/apple/keys':
            return self.send_json(200, {'keys': [APPLE_JWK]})
        if path == '/google/certs':
            return self.send_json(200, {'keys': [GOOGLE_JWK]})

        auth = self.headers.get('Authorization', '')
        token = auth[7:].strip() if auth.startswith('Bearer ') else ''

        if path == '/kakao/v1/user/access_token_info':
            if token in KAKAO_TOKENS:
                app_id = 999999 if token == 'kakao-other-app' else 123456
                return self.send_json(200, {'id': KAKAO_TOKENS[token]['id'], 'expires_in': 3600, 'app_id': app_id})
            return self.send_json(401, {'msg': 'invalid token', 'code': -401})

        if path == '/kakao/v2/user/me':
            if token in KAKAO_TOKENS:
                return self.send_json(200, KAKAO_TOKENS[token])
            return self.send_json(401, {'msg': 'invalid token', 'code': -401})

        if path == '/naver/v1/nid/me':
            if token in NAVER_TOKENS:
                return self.send_json(200, NAVER_TOKENS[token])
            return self.send_json(401, {'resultcode': '024', 'message': 'Authentication failed'})

        return self.send_json(404, {'error': 'not found'})

    def do_POST(self):
        path = self.path.split('?')[0]
        if path != '/_sign':
            return self.send_json(404, {'error': 'not found'})
        length = int(self.headers.get('Content-Length', '0'))
        body = json.loads(self.rfile.read(length).decode('utf-8') or '{}')
        kind = body.get('kind', 'apple')
        claims = dict(body.get('claims') or {})
        now = int(time.time())
        if kind == 'apple':
            claims.setdefault('iss', 'https://appleid.apple.com')
            claims.setdefault('aud', 'kr.co.laim.app')
            claims.setdefault('iat', now)
            claims.setdefault('exp', now + 600)
            key, kid = (GOOGLE_KEY, 'apple-test-key') if body.get('badKey') else (APPLE_KEY, 'apple-test-key')
        else:
            claims.setdefault('iss', 'https://accounts.google.com')
            claims.setdefault('aud', GOOGLE_AUD)
            claims.setdefault('iat', now)
            claims.setdefault('exp', now + 600)
            key, kid = (APPLE_KEY, 'google-test-key') if body.get('badKey') else (GOOGLE_KEY, 'google-test-key')
        return self.send_json(200, {'token': sign(key, kid, claims)})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=8897)
    args = ap.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    print(f'[oauth-mock] listening on 127.0.0.1:{args.port}', flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
