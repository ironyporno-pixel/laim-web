/**
 * /api/sites — 현장 노트 1단계 · 내 현장 목록 / 현장 만들기 (2026-12-29)
 *
 *  GET  /api/sites (로그인 필요)
 *       → { ok, sites: [ { id, title, address, area_pyeong, status, start_date, end_date, role,
 *                          counts: { splats, drawings, quotes, orders }, created_at, updated_at } ] }
 *       · 내가 사람(site_members)으로 들어 있는 현장만 — 지금은 만든 사람(owner) 1명씩
 *       · 정렬: 진행 중 → 견적 → 마감, 같은 상태면 최근 수정 순
 *
 *  POST /api/sites   JSON { title, address?, area_pyeong?, status?, start_date?, end_date? }
 *       → 201 { ok, site: 상세 } — 만든 사람이 자동으로 관리자(owner) 멤버가 된다
 *
 *  상태 코드: status = active(진행 중) | quote(견적) | closed(마감)
 */
import { requireUser } from '../../_lib/auth';
import { badRequest, json, readJson, vEnum, vStr } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';
import {
  SITE_STATUSES,
  checkSitePeriod,
  countSiteSchedules,
  countSiteSplats,
  ensureSitesSchema,
  listSiteDetails,
  newSiteId,
  normalizeAreaPyeong,
  normalizeSiteRole,
  siteSummary,
  validateSiteDate,
  type SiteRow,
  type SiteStatus,
  type SiteSummaryView,
} from '../../_lib/sites';

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);

  const res = await db
    .prepare(
      `SELECT s.*, m.role AS my_role
       FROM sites s JOIN site_members m ON m.site_id = s.id
       WHERE m.user_id = ?
       ORDER BY CASE s.status WHEN 'active' THEN 0 WHEN 'quote' THEN 1 ELSE 2 END, s.updated_at DESC`,
    )
    .bind(user.id)
    .all<SiteRow & { my_role: string }>();

  const rows = res.results ?? [];
  const countMap = await countSiteSplats(
    db,
    rows.map((r) => r.id),
  );
  const scheduleCountMap = await countSiteSchedules(
    db,
    rows.map((r) => r.id),
  );
  const sites: SiteSummaryView[] = rows.map((r) =>
    siteSummary(
      r,
      normalizeSiteRole(r.my_role) ?? 'worker',
      countMap.get(r.id) ?? 0,
      scheduleCountMap.get(r.id) ?? 0,
    ),
  );

  return json({ ok: true, sites });
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);

  const body = await readJson(request);
  const title = vStr(body.title, '현장 이름', { min: 1, max: 60 });
  const address = vStr(body.address, '주소', { min: 0, max: 120, optional: true });
  const areaPyeong = normalizeAreaPyeong(body.area_pyeong);
  const status: SiteStatus = body.status === undefined ? 'active' : vEnum(body.status, '상태', SITE_STATUSES);
  const startDate = validateSiteDate(body.start_date, '시작일');
  const endDate = validateSiteDate(body.end_date, '종료일');
  checkSitePeriod(startDate, endDate);

  const now = Date.now();
  const id = newSiteId();
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO sites (id, owner_user_id, title, address, area_pyeong, status, start_date, end_date, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, user.id, title, address, areaPyeong, status, startDate, endDate, now, now),
      db
        .prepare(
          `INSERT INTO site_members (site_id, user_id, role, created_at, updated_at) VALUES (?, ?, 'owner', ?, ?)`,
        )
        .bind(id, user.id, now, now),
    ]);
  } catch {
    throw badRequest('현장을 만들지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  const site: SiteRow = {
    id,
    owner_user_id: user.id,
    title,
    address,
    area_pyeong: areaPyeong,
    status,
    start_date: startDate,
    end_date: endDate,
    created_at: now,
    updated_at: now,
  };
  const detail = await listSiteDetails(db, site, 'owner');
  return json({ ok: true, site: detail }, 201);
};
