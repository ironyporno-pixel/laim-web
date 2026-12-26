import { ensurePlatformSchema, logAdminAction, requireAdmin } from '../../../_lib/admin';
import { badRequest, conflict, json, notFound, readJson } from '../../../_lib/http';
import { infoRowToAdmin, normalizeCategory, normalizePublishedAt } from '../../../_lib/info';
import type { InfoItemRow } from '../../../_lib/info';
import type { PagesContext } from '../../../_lib/types';

function textField(value: unknown, name: string, max: number, min = 0): string {
  if (typeof value !== 'string') throw badRequest(`${name}은(는) 문자열이어야 해요.`);
  const s = value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length < min) throw badRequest(`${name}을(를) 입력해 주세요.`);
  if (s.length > max) throw badRequest(`${name}은(는) ${max}자 이하로 입력해 주세요.`);
  return s;
}

function boolField(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

async function loadRow(env: PagesContext['env'], id: string): Promise<InfoItemRow> {
  const row = await env.DB.prepare(
    'SELECT id, title, summary, category, source, url, published_at, pinned, hidden, created_at FROM info_items WHERE id = ?',
  )
    .bind(id)
    .first<InfoItemRow>();
  if (!row) throw notFound('정보 항목을 찾을 수 없어요.');
  return row;
}

/**
 * PATCH /api/admin/info/:id — 고정/숨김 전환 · 제목/요약/분류/출처/링크/게시일 수정 (관리자 전용)
 *   보낸 필드만 바꾼다. 예) { pinned: true } · { hidden: true } · { title, summary, category }
 */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const row = await loadRow(env, params.id);
  const body = await readJson(request);

  const next = {
    title: row.title,
    summary: row.summary,
    category: row.category,
    source: row.source,
    url: row.url,
    published_at: row.published_at,
    pinned: Number(row.pinned) === 1,
    hidden: Number(row.hidden) === 1,
  };

  if (body.title !== undefined) next.title = textField(body.title, '제목', 120, 1);
  if (body.summary !== undefined) next.summary = textField(body.summary, '요약', 400, 0);
  if (body.source !== undefined) next.source = textField(body.source, '출처', 80, 0);
  if (body.category !== undefined) {
    const cat = normalizeCategory(body.category);
    if (!cat) throw badRequest('분류는 자격증 · 교육 · 훈련 · 채용 · 정책 중 하나여야 해요.');
    next.category = cat;
  }
  if (body.url !== undefined) {
    const raw = textField(body.url, '원문 링크', 600, 1);
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw badRequest('원문 링크가 올바른 주소가 아니에요.');
    }
    if (parsed.protocol !== 'https:') throw badRequest('원문 링크는 https 주소여야 해요.');
    const url = parsed.toString();
    if (url !== row.url) {
      const dup = await env.DB.prepare('SELECT id FROM info_items WHERE url = ? AND id <> ? LIMIT 1')
        .bind(url, row.id)
        .first<{ id: string }>();
      if (dup) throw conflict('같은 링크(url)를 쓰는 항목이 이미 있어요.', 'duplicate_url');
      next.url = url;
    }
  }
  if (body.publishedAt !== undefined) next.published_at = normalizePublishedAt(body.publishedAt);
  if (body.pinned !== undefined) next.pinned = boolField(body.pinned);
  if (body.hidden !== undefined) next.hidden = boolField(body.hidden);

  await env.DB.prepare(
    `UPDATE info_items
        SET title = ?, summary = ?, category = ?, source = ?, url = ?, published_at = ?, pinned = ?, hidden = ?
      WHERE id = ?`,
  )
    .bind(
      next.title,
      next.summary,
      next.category,
      next.source,
      next.url,
      next.published_at,
      next.pinned ? 1 : 0,
      next.hidden ? 1 : 0,
      row.id,
    )
    .run();

  const changed = Object.keys(body).filter((k) => k !== 'id');
  await logAdminAction(env.DB, admin, {
    action: 'info.edit',
    targetType: 'info_item',
    targetId: row.id,
    detail: `${next.title} · ${changed.join(', ') || '변경 없음'}`,
  });

  const updated = await loadRow(env, row.id);
  return json({ ok: true, item: infoRowToAdmin(updated) });
};

/** DELETE /api/admin/info/:id — 항목 삭제 (관리자 전용) */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const row = await loadRow(env, params.id);
  await env.DB.prepare('DELETE FROM info_items WHERE id = ?').bind(row.id).run();
  await logAdminAction(env.DB, admin, {
    action: 'info.delete',
    targetType: 'info_item',
    targetId: row.id,
    detail: row.title,
  });
  return json({ ok: true, id: row.id, deleted: true });
};
