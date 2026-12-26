#!/usr/bin/env python3
"""걷며 3D 스캔 GPU 자동 켜기·끄기 테스트용 목(mock) 서버 — SaladCloud Public API + laim-splat-gpu 게이트웨이

  python3 tests/splat-autopower-mock.py --port 8897

같은 포트에서 두 가지를 흉내 낸다.
  · SaladCloud Public API : /salad/organizations/laim/projects/default/containers/laim-splat-gpu[/start|/stop]
  · GPU 게이트웨이         : /health · POST /jobs · GET /jobs/{id} · GET /jobs/{id}/result?format=splat|ply
    (게이트웨이가 꺼져 있을 때 실제 Salad 처럼 403 HTML 을 돌려준다)

테스트 제어(같은 포트):
  POST /__control/state   JSON — gateway_ready · group_status · salad_fail · start_fail · job{...}
  GET  /__control/calls   호출 카운트
  POST /__control/reset   호출 카운트 초기화
"""
import argparse
import json
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

STATE = {
    'gateway_ready': False,
    'group_status': 'stopped',   # pending | deploying | running | stopped | succeeded | failed
    'salad_fail': False,
    'start_fail': False,
    'jobs': {},                  # job_id -> dict
}
CALLS = {'start': 0, 'stop': 0, 'health': 0, 'jobs_post': 0, 'group_get': 0, 'job_get': 0, 'result_get': 0}
LOCK = threading.Lock()
GROUP_PATH = '/salad/organizations/laim/projects/default/containers/laim-splat-gpu'


def public_job(job_id, job):
    status = job.get('status', 'queued')
    out = {
        'job_id': job_id,
        'service': 'laim-splat-gpu',
        'version': '0.1.0',
        'status': status,
        'stage': job.get('stage'),
        'progress': job.get('progress', 0.0),
        'preset': job.get('preset', 'standard'),
        'error': job.get('error'),
        'created_at': job.get('created_at', 0),
        'updated_at': job.get('updated_at', 0),
        'finished_at': job.get('finished_at'),
        'meta': {'gaussians': job.get('gaussians')} if job.get('gaussians') is not None else {},
        'result': None,
    }
    if status == 'done':
        g = job.get('gaussians')
        out['result'] = {
            'gaussians': g,
            'splat': {'bytes': len(job.get('splat', b''))},
            'ply': {'bytes': len(job.get('ply', b''))},
        }
    return out


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):  # 조용히
        return

    def _send(self, status, body=b'', ctype='application/json', extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode('utf-8')
        elif isinstance(body, str):
            body = body.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _html403(self):
        self._send(403, '<!DOCTYPE html><html><head><title>403 Forbidden - SaladCloud</title></head><body>'
                        '<h1>403 Forbidden - SaladCloud</h1></body></html>', 'text/html; charset=utf-8')

    def _read_body(self):
        n = int(self.headers.get('Content-Length') or 0)
        return self.rfile.read(n) if n > 0 else b''

    # ── GET ──
    def do_GET(self):
        path = self.path.split('?', 1)[0]
        query = self.path.split('?', 1)[1] if '?' in self.path else ''
        with LOCK:
            if path == '/health':
                CALLS['health'] += 1
                if not STATE['gateway_ready']:
                    return self._html403()
                return self._send(200, {'ok': True, 'service': 'laim-splat-gpu', 'version': '0.1.0'})

            if path == '/__control/calls':
                return self._send(200, dict(CALLS))

            if path == '/__control/state':
                return self._send(200, {
                    'gateway_ready': STATE['gateway_ready'],
                    'group_status': STATE['group_status'],
                    'jobs': {k: {kk: (len(vv) if isinstance(vv, bytes) else vv)
                                 for kk, vv in v.items()} for k, v in STATE['jobs'].items()},
                })

            if path == GROUP_PATH:
                CALLS['group_get'] += 1
                if STATE['salad_fail']:
                    return self._send(500, {'title': 'internal error', 'detail': 'mock salad failure'})
                return self._send(200, {
                    'name': 'laim-splat-gpu',
                    'replicas': 1,
                    'current_state': {'status': STATE['group_status']},
                })

            if path.startswith('/jobs/') and path.endswith('/result'):
                CALLS['result_get'] += 1
                if not STATE['gateway_ready']:
                    return self._html403()
                job_id = path[len('/jobs/'):-len('/result')]
                job = STATE['jobs'].get(job_id)
                if not job:
                    return self._send(404, {'detail': 'job not found'})
                if job.get('status') != 'done':
                    return self._send(409, {'detail': 'job is %s' % job.get('status')})
                fmt = 'ply' if 'format=ply' in query else 'splat'
                data = job.get(fmt) or b''
                if not data:
                    return self._send(404, {'detail': 'result file missing: %s' % fmt})
                return self._send(200, data, 'application/octet-stream')

            if path.startswith('/jobs/'):
                CALLS['job_get'] += 1
                if not STATE['gateway_ready']:
                    return self._html403()
                job_id = path[len('/jobs/'):]
                job = STATE['jobs'].get(job_id)
                if not job:
                    return self._send(404, {'detail': 'job not found'})
                return self._send(200, public_job(job_id, job))

        return self._send(404, {'detail': 'not found'})

    # ── POST ──
    def do_POST(self):
        path = self.path.split('?', 1)[0]
        body = self._read_body()
        with LOCK:
            if path == '/__control/reset':
                for k in CALLS:
                    CALLS[k] = 0
                return self._send(200, {'ok': True})

            if path == '/__control/state':
                try:
                    patch = json.loads(body.decode('utf-8') or '{}')
                except Exception:
                    return self._send(400, {'detail': 'bad json'})
                for key in ('gateway_ready', 'group_status', 'salad_fail', 'start_fail'):
                    if key in patch:
                        STATE[key] = patch[key]
                if isinstance(patch.get('job'), dict):
                    j = dict(patch['job'])
                    jid = j.pop('id')
                    job = STATE['jobs'].setdefault(jid, {})
                    for k, v in j.items():
                        if k in ('splat_hex', 'ply_hex'):
                            job[k[:-4]] = bytes.fromhex(v) if v else b''
                        else:
                            job[k] = v
                    job.setdefault('created_at', int(time.time() * 1000))
                    job['updated_at'] = int(time.time() * 1000)
                return self._send(200, {'ok': True})

            if path == GROUP_PATH + '/start':
                CALLS['start'] += 1
                if STATE['start_fail']:
                    return self._send(500, {'title': 'internal error'})
                if STATE['group_status'] in ('stopped', 'succeeded', 'failed'):
                    STATE['group_status'] = 'pending'
                return self._send(202, b'', 'text/plain')

            if path == GROUP_PATH + '/stop':
                CALLS['stop'] += 1
                STATE['group_status'] = 'stopped'
                STATE['gateway_ready'] = False
                return self._send(202, b'', 'text/plain')

            if path == '/jobs':
                CALLS['jobs_post'] += 1
                if not STATE['gateway_ready']:
                    return self._html403()
                job_id = secrets.token_hex(12)
                STATE['jobs'][job_id] = {
                    'status': 'queued', 'stage': None, 'progress': 0.0,
                    'created_at': int(time.time() * 1000), 'updated_at': int(time.time() * 1000),
                }
                return self._send(202, {
                    'job_id': job_id, 'status': 'queued',
                    'status_url': '/jobs/%s' % job_id,
                    'result_url': '/jobs/%s/result?format=splat' % job_id,
                    'poll_interval_sec': 3,
                })

        return self._send(404, {'detail': 'not found'})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=8897)
    args = ap.parse_args()
    srv = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    print('[mock] listening on %d' % args.port, flush=True)
    srv.serve_forever()


if __name__ == '__main__':
    main()
