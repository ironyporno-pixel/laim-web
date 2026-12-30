/**
 * /api/scans/shares — 3D 스캔 USDZ 원격 공유 링크 (2026-12-30 · 빌드 25)
 *
 *  모두 로그인(Authorization: Bearer <앱 세션 토큰>) 필요 — 본인 스캔만 다룬다.
 *
 *  GET  /api/scans/shares
 *       → { ok, count, items: [ { token, url, label, bytes, chunks, state, views, created_at, updated_at } ] }
 *         · 내가 만든 공유 링크만, 최신순 최대 100건
 *
 *  POST /api/scans/shares   JSON { label?, bytes }
 *       → 201 { ok, token, url, label, bytes, chunk_bytes, total_chunks, max_bytes }
 *         · bytes: USDZ 원본 크기(1 ~ 60MB). 조각 수 = ceil(bytes / chunk_bytes)
 *         · 이후 앱은 POST /api/scans/shares/:token/chunk?seq=N 로 0번부터 나눠 올리고,
 *           POST /api/scans/shares/:token/complete 로 마감한다 → https://laim.co.kr/s/:token
 *         · label 은 사용자가 이름 붙인 경우만(없으면 링크 페이지는 '라임 3D 스캔').
 */

import { requireUser } from '../../../_lib/auth';
import { ApiError, badRequest, json, readJson } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import {
  SCAN_SHARE_CHUNK_BYTES,
  SCAN_SHARE_MAX_BYTES,
  createScanShare,
  ensureScanShareSchema,
  normalizeScanShareLabel,
  scanShareChunkCount,
  scanShareUrl,
  toScanShareMeta,
  type ScanShareRow,
} from '../../../_lib/scanShare';

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensureScanShareSchema(env.DB);
  const res = await env.DB.prepare(
    `SELECT token, owner_user_id, label, total_bytes, received_bytes, total_chunks, received_chunks, state, views, created_at, updated_at
     FROM scan_shares WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT 100`,
  )
    .bind(user.id)
    .all<ScanShareRow>();
  const items = (res.results ?? []).map((row) => ({
    ...toScanShareMeta(row),
    received_bytes: row.received_bytes,
    received_chunks: row.received_chunks,
  }));
  return json({ ok: true, count: items.length, items });
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const body = await readJson(request);
  const bytes = body.bytes;
  if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 1) {
    throw badRequest('3D 파일 크기(bytes)가 올바르지 않아요.', { bytes: 'invalid' });
  }
  if (bytes > SCAN_SHARE_MAX_BYTES) {
    throw new ApiError(
      413,
      'payload_too_large',
      '3D 파일이 너무 커요(최대 60MB). 더 가벼운 스캔을 공유해 주세요.',
    );
  }
  await ensureScanShareSchema(env.DB);
  const now = Date.now();
  const row = await createScanShare(env.DB, {
    ownerUserId: user.id,
    label: normalizeScanShareLabel(body.label),
    totalBytes: bytes,
    now,
  });
  return json(
    {
      ok: true,
      token: row.token,
      url: scanShareUrl(row.token),
      label: row.label,
      bytes: row.total_bytes,
      chunk_bytes: SCAN_SHARE_CHUNK_BYTES,
      total_chunks: scanShareChunkCount(row.total_bytes),
      max_bytes: SCAN_SHARE_MAX_BYTES,
      created_at: row.created_at,
    },
    201,
  );
};
