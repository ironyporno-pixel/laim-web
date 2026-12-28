/**
 * POST /api/splat/uploads/:id/chunk — 나눠 올리기 한 묶음(1~8장 · 최대 10MB)을 D1 스테이징에 저장
 *
 *  요청: multipart/form-data — images 파일들 (파일 이름 frame_0001.jpg 꼴의 순번, 1~100)
 *  응답: 200 { ok, upload_id, received_count, frame_indices, total_bytes }
 *    · 같은 frame_0001.jpg 를 다시 보내면 덮어쓴다(idempotent — 재시도해도 사진이 겹치지 않는다)
 *    · 사진 한 장은 base64 450KB 조각으로 나눠 splat_upload_parts 에 저장 (D1 행 한도 2MB 아래)
 *  오류: 404 upload_not_found (만료·없음) · 409 upload_closed (이미 commit 중/완료) · 413 payload_too_large (상한 초과)
 */
import { ApiError, badRequest, json } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import { SPLAT_MAX_IMAGE_BYTES } from '../../../../_lib/splat';
import { ensureSplatSchema, touchUploadLease } from '../../../../_lib/splatPower';
import {
  SPLAT_UPLOAD_CHUNK_MAX_BYTES,
  SPLAT_UPLOAD_CHUNK_MAX_FRAMES,
  SPLAT_UPLOAD_MAX_BYTES,
  SPLAT_UPLOAD_MAX_FRAMES,
  getSplatUpload,
  listSplatUploadFrames,
  storeSplatUploadFrame,
  touchSplatUpload,
} from '../../../../_lib/splatUpload';

const ALLOWED_MIME = /^image\/(jpeg|jpg|png|webp)$/i;
const FRAME_NAME_RE = /^frame_(\d{1,4})\.(jpe?g|png|webp)$/i;

function uploadNotFound(): ApiError {
  return new ApiError(404, 'upload_not_found', '올리던 사진을 찾지 못했어요. 처음부터 다시 올려 주세요.');
}

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const uploadId = String(params.id ?? '');
  const db = env.DB;
  await ensureSplatSchema(db);

  const now = Date.now();
  const upload = await getSplatUpload(db, uploadId, now);
  if (!upload) throw uploadNotFound();
  if (upload.state !== 'open') {
    throw new ApiError(409, 'upload_closed', '이미 3D로 보내는 중이에요. 잠시만 기다려 주세요.');
  }

  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('multipart/form-data')) {
    throw badRequest('multipart/form-data 로 사진 묶음을 보내 주세요.');
  }
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > SPLAT_UPLOAD_CHUNK_MAX_BYTES + 512 * 1024) {
    throw new ApiError(413, 'payload_too_large', '한 번에 올리는 사진 묶음이 너무 커요. 장수를 나눠 주세요.');
  }

  await touchUploadLease(env, now);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw badRequest('사진 묶음을 읽지 못했어요. 다시 시도해 주세요.');
  }

  const files: File[] = [];
  for (const key of ['images', 'photos', 'files']) {
    for (const item of form.getAll(key)) {
      if (typeof item !== 'string') files.push(item as File);
    }
  }
  if (files.length === 0) throw badRequest('올릴 사진이 없어요.');
  if (files.length > SPLAT_UPLOAD_CHUNK_MAX_FRAMES) {
    throw new ApiError(413, 'payload_too_large', `한 묶음에는 ${SPLAT_UPLOAD_CHUNK_MAX_FRAMES}장까지 보낼 수 있어요.`);
  }

  const incoming: { index: number; mime: string; name: string; file: File }[] = [];
  const seen = new Set<number>();
  let incomingBytes = 0;
  for (const file of files) {
    if (!file || file.size === 0) continue;
    if (file.size > SPLAT_MAX_IMAGE_BYTES) {
      throw new ApiError(413, 'payload_too_large', '사진 한 장이 너무 커요(최대 25MB). 해상도를 낮춰 주세요.');
    }
    const mime = (file.type || 'image/jpeg').toLowerCase();
    if (!ALLOWED_MIME.test(mime)) {
      throw badRequest('사진은 JPEG · PNG · WebP 만 올릴 수 있어요.');
    }
    const name = String(file.name ?? '');
    const m = FRAME_NAME_RE.exec(name);
    if (!m) throw badRequest('사진 이름이 frame_0001.jpg 형식이 아니에요.');
    const index = Number(m[1]);
    if (!Number.isInteger(index) || index < 1 || index > SPLAT_UPLOAD_MAX_FRAMES) {
      throw new ApiError(413, 'payload_too_large', `사진은 ${SPLAT_UPLOAD_MAX_FRAMES}장까지 보낼 수 있어요.`);
    }
    if (seen.has(index)) throw badRequest('같은 번호의 사진이 한 묶음에 두 번 들어 있어요.');
    seen.add(index);
    incomingBytes += file.size;
    incoming.push({ index, mime, name, file });
  }
  if (incoming.length === 0) throw badRequest('올릴 사진이 없어요.');
  if (incomingBytes > SPLAT_UPLOAD_CHUNK_MAX_BYTES) {
    throw new ApiError(413, 'payload_too_large', '한 번에 올리는 사진 묶음이 너무 커요. 장수를 나눠 주세요.');
  }

  // 상한 검사 — 같은 번호를 덮어쓰는 경우 그 사진의 기존 바이트는 빼고 센다
  const existing = await listSplatUploadFrames(db, uploadId);
  const existingByIndex = new Map(existing.map((f) => [f.frame_index, f]));
  let projectedFrames = existing.length;
  let projectedBytes = Number(upload.total_bytes) || 0;
  for (const item of incoming) {
    const prev = existingByIndex.get(item.index);
    if (prev) projectedBytes -= Number(prev.bytes) || 0;
    else projectedFrames += 1;
    projectedBytes += item.file.size;
  }
  if (projectedFrames > SPLAT_UPLOAD_MAX_FRAMES) {
    throw new ApiError(413, 'payload_too_large', `사진은 ${SPLAT_UPLOAD_MAX_FRAMES}장까지 보낼 수 있어요.`);
  }
  if (projectedBytes > SPLAT_UPLOAD_MAX_BYTES) {
    throw new ApiError(413, 'payload_too_large', '사진 합계 용량이 커요. 장수를 줄이거나 해상도를 낮춰 주세요.');
  }

  let frameCount = existing.length;
  let totalBytes = Number(upload.total_bytes) || 0;
  for (const item of incoming) {
    const bytes = new Uint8Array(await item.file.arrayBuffer());
    const res = await storeSplatUploadFrame(db, {
      uploadId,
      frameIndex: item.index,
      mime: item.mime,
      name: item.name,
      bytes,
      now: Date.now(),
    });
    frameCount = res.frameCount;
    totalBytes = res.totalBytes;
  }
  await touchSplatUpload(db, uploadId, Date.now());

  return json({
    ok: true,
    upload_id: uploadId,
    received_count: frameCount,
    frame_indices: incoming.map((i) => i.index),
    total_bytes: totalBytes,
  });
};
