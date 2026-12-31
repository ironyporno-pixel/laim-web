#!/usr/bin/env node
/**
 * 라임(LAIM) 구인 공고 100건 + 구직글 100건 시드 SQL 생성기 (2026-12-31)
 *
 * 실행:
 *   node scripts/generate-seed-jobs.mjs
 * 출력:
 *   scripts/seed-jobs-100.sql      — 구인 100건(upsert) + 구직 100건(upsert) + 정리(기존 시드 중 빠진 27건 삭제)
 *   scripts/clear-seed-jobs-100.sql — seed-job-% · seed-seeker-% 글만 걷어내기
 *
 * · 내부 id 는 seed-job-001~099 · seed-job-124 (100개) 와 seed-seeker-001~100 (100개) 그대로.
 *   기존 127건 중 99건을 유지하고(라이브 지원자가 달린 074·075·077·124 포함) 비어 있던 073 을 새로 채워 100건.
 *   기존 100~123·125~128 28건은 지운다.
 * · 시작일(start_date)과 등록 시각(created_at)은 SQL 을 실행하는 순간 기준 상대값이라
 *   언제 적용해도 "며칠 전에 올라온, 곧 시작하는" 공고처럼 보인다.
 * · 멱등: ON CONFLICT(id) DO UPDATE — 여러 번 실행해도 100건 그대로, 지원·찜 같은 연결은 id 로 유지된다.
 * · 화면에 보이는 글에는 금지어(가상·샘플·테스트·시드·더미·AI·임시·예시)가 한 글자도 없어야 한다(아래에서 검사).
 *
 * 이 파일의 동작만으로 원격 D1 에는 아무것도 쓰지 않는다(SQL 파일만 만든다).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DONG_COORDS, JOBS, PROCESS_IMAGE } from './seed-jobs-content.mjs';
import { SEEKERS } from './seed-seekers-content.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_SEED = path.join(HERE, 'seed-jobs-100.sql');
const OUT_CLEAR = path.join(HERE, 'clear-seed-jobs-100.sql');

const ROLE_NAMES = ['반장/팀', '기공', '준기공', '조공', '인부'];
const PAY_TYPES = ['일당', '도급', '팀', '협의'];
const FORBIDDEN_RE = /(가상|샘플|테스트|시드|더미|임시|예시|(?<![A-Za-z])AI(?![A-Za-z]))/i;

/* ── 회원 명단(기존 30 + 신규 70 = 100명) ───────────────────────── */
function readRoster() {
  const ids = [];
  const files = [
    path.join(HERE, '../tests/fixtures/seed-existing-30-users.sql'),
    path.join(HERE, 'seed-100-members.sql'),
  ];
  for (const f of files) {
    const txt = fs.readFileSync(f, 'utf8');
    for (const m of txt.matchAll(/INTO users \([^)]*\) VALUES \('(seed-[a-z]+-\d+)'/g)) ids.push(m[1]);
  }
  return ids;
}
const ROSTER = readRoster();
const ROSTER_SET = new Set(ROSTER);

const pad = (n, w) => String(n).padStart(w, '0');
const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;

/* ── 검사 ───────────────────────────────────────────────────────── */
const problems = [];
const bad = (msg) => problems.push(msg);

function checkText(where, text, { min = 0, max = 99999 } = {}) {
  if (typeof text !== 'string') return bad(`${where}: 문자열이 아님`);
  const len = [...text].length;
  if (len < min) bad(`${where}: 너무 짧음(${len} < ${min})`);
  if (len > max) bad(`${where}: 너무 김(${len} > ${max}) — "${text.slice(0, 30)}…"`);
  const m = FORBIDDEN_RE.exec(text);
  if (m) bad(`${where}: 금지어 "${m[0]}" — "${text.slice(Math.max(0, m.index - 12), m.index + 14)}"`);
}

function checkPay(where, [type, amount]) {
  if (!PAY_TYPES.includes(type)) return bad(`${where}: 지급 방식 ${type}`);
  if (type === '협의') {
    if (amount !== 0) bad(`${where}: 협의인데 금액 ${amount}`);
  } else if (!Number.isInteger(amount) || amount < 10000 || amount > 100_000_000) {
    bad(`${where}: 금액 ${amount}`);
  }
  return true;
}

const jobIds = new Set();
const jobTitles = new Set();
const jobShorts = new Set();
for (const j of JOBS) {
  const w = `job ${j.id}`;
  if (!/^seed-job-\d{3}$/.test(j.id)) bad(`${w}: id 형식`);
  if (jobIds.has(j.id)) bad(`${w}: id 중복`);
  jobIds.add(j.id);
  if (!ROSTER_SET.has(j.owner)) bad(`${w}: owner ${j.owner} 가 회원 명단에 없음`);
  if (!Object.hasOwn(PROCESS_IMAGE, j.proc)) bad(`${w}: 공정 ${j.proc}`);
  for (const r of String(j.role).split(',')) if (!ROLE_NAMES.includes(r.trim())) bad(`${w}: 역할 ${j.role}`);
  checkText(`${w} title`, j.title, { min: 2, max: 50 });
  checkText(`${w} short`, j.short, { min: 1, max: 24 });
  checkText(`${w} site`, j.site, { min: 1, max: 60 });
  checkText(`${w} memo`, j.memo, { min: 60, max: 1000 });
  if (!Object.hasOwn(DONG_COORDS, j.dong)) bad(`${w}: 동네 ${j.dong}`);
  checkPay(`${w} pay`, j.pay);
  if (!Number.isInteger(j.start) || j.start < 0 || j.start > 14) bad(`${w}: start ${j.start}`);
  if (!Number.isInteger(j.days) || j.days < 1 || j.days > 60) bad(`${w}: days ${j.days}`);
  if (!/^\d{2}:\d{2}~\d{2}:\d{2}$/.test(j.time)) bad(`${w}: time ${j.time}`);
  if (!Number.isInteger(j.ago) || j.ago < 0) bad(`${w}: ago ${j.ago}`);
  if (jobTitles.has(j.title)) bad(`${w}: 제목 중복 "${j.title}"`);
  jobTitles.add(j.title);
  if (jobShorts.has(j.short)) bad(`${w}: short 중복 "${j.short}"`);
  jobShorts.add(j.short);
  // 급구는 방금 올린 공고이고 바로 시작이어야 자연스럽다
  if (j.urgent && (j.start > 1 || j.ago > 240)) bad(`${w}: urgent 인데 start=${j.start} ago=${j.ago}`);
}
if (JOBS.length !== 100) bad(`구인 ${JOBS.length}건 (100 이어야 함)`);

const seekerIds = new Set();
const seekerUsers = new Set();
const seekerTitles = new Set();
const seekerUsersExpected = [];
for (let n = 1; n <= 100; n++) seekerUsersExpected.push(n <= 68 ? `seed-u-${pad(n, 2)}` : `seed-co-${pad(n - 68, 2)}`);

for (const s of SEEKERS) {
  const w = `seeker ${s.n}`;
  if (!Number.isInteger(s.n) || s.n < 1 || s.n > 100) bad(`${w}: 번호`);
  if (!Object.hasOwn(PROCESS_IMAGE, s.proc)) bad(`${w}: 공정 ${s.proc}`);
  if (!ROLE_NAMES.includes(s.role)) bad(`${w}: 역할 ${s.role}`);
  checkText(`${w} title`, s.title, { min: 1, max: 40 });
  checkText(`${w} body`, s.body, { min: 40, max: 300 });
  checkText(`${w} avail`, s.avail, { min: 1, max: 40 });
  checkPay(`${w} pay`, s.pay);
  if (!Number.isInteger(s.ago) || s.ago < 0) bad(`${w}: ago ${s.ago}`);
  if (seekerIds.has(s.n)) bad(`${w}: 번호 중복`);
  seekerIds.add(s.n);
  const userId = seekerUsersExpected[s.n - 1];
  if (seekerUsers.has(userId)) bad(`${w}: 작성자 ${userId} 중복(1인 1글이어야 함)`);
  seekerUsers.add(userId);
  if (seekerTitles.has(s.title)) bad(`${w}: 제목 중복 "${s.title}"`);
  seekerTitles.add(s.title);
}
if (SEEKERS.length !== 100) bad(`구직 ${SEEKERS.length}건 (100 이어야 함)`);
for (const u of seekerUsers) if (!ROSTER_SET.has(u)) bad(`구직 작성자 ${u} 가 회원 명단에 없음`);

/* ── 동네 분포 (한 곳이 15% 를 넘지 않게 · 15개 동네 이상) ────────── */
function distribution(items, key) {
  const m = new Map();
  for (const it of items) m.set(it[key], (m.get(it[key]) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko'));
}
const dongDist = distribution(JOBS, 'dong');
if (dongDist.length < 15) bad(`동네 ${dongDist.length}곳 (15곳 이상이어야 함)`);
if (dongDist[0][1] > 15) bad(`동네 편중: ${dongDist[0][0]} ${dongDist[0][1]}건 (15건 이하여야 함)`);

if (problems.length) {
  console.error(`[검사 실패 ${problems.length}건]`);
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}

/* ── 좌표: 동네 중심 + 고정 오프셋(±0.0025도 안쪽 ≈ 250m) ─────────── */
function coordFor(dong, id) {
  const [lat0, lng0] = DONG_COORDS[dong];
  const num = Number(id.replace(/\D/g, '')) || 1;
  const a = Math.sin(num * 12.9898) * 43758.5453;
  const b = Math.sin(num * 78.233 + 1.7) * 12543.281;
  const fx = (a - Math.floor(a)) - 0.5; // -0.5 ~ 0.5
  const fy = (b - Math.floor(b)) - 0.5;
  const lat = (lat0 + fy * 0.005).toFixed(4);
  const lng = (lng0 + fx * 0.005).toFixed(4);
  return [Number(lat), Number(lng)];
}

/* ── SQL ────────────────────────────────────────────────────────── */
const KEEP_JOB_IDS = JOBS.map((j) => j.id);
const ALL_JOB_IDS = [...KEEP_JOB_IDS];
const ALL_SEEKER_IDS = SEEKERS.map((s) => `seed-seeker-${pad(s.n, 3)}`);
// 기존 라이브 시드 127건(seed-job-001~128 중 073 없음) 중 유지 목록에 없는 것을 지운다.
const LEGACY = [...Array.from({ length: 128 }, (_, i) => `seed-job-${pad(i + 1, 3)}`)].filter((id) => id !== 'seed-job-073');
const DROP_JOB_IDS = LEGACY.filter((id) => !KEEP_JOB_IDS.includes(id));

const lines = [];
lines.push(`-- 라임(LAIM) 구인 공고 100건 · 구직글 100건 시드 (2026-12-31)`);
lines.push(`-- · 생성기: scripts/generate-seed-jobs.mjs (내용: scripts/seed-jobs-content.mjs · scripts/seed-seekers-content.mjs)`);
lines.push(`-- · 구인 id: seed-job-001~099 + seed-job-124 (100건) — 기존 127건 중 99개 id 를 그대로 쓰고 비어 있던 073 을 새로 채운다.`);
lines.push(`--   기존 id 중 빠지는 ${DROP_JOB_IDS.length}건: ${DROP_JOB_IDS.join(', ')}`);
lines.push(`-- · 구직 id: seed-seeker-001~100 (100건) — 회원 seed-u-01~68 · seed-co-01~32 가 각자 한 글씩 쓴다.`);
lines.push(`-- · 시작일·등록 시각은 실행 시점 기준 상대값(date('now','+9 hours', …) · strftime('%s','now')) — 언제 실행해도 최신 공고로 보인다.`);
lines.push(`-- · 멱등: ON CONFLICT(id) DO UPDATE. 지원·찜처럼 id 에 걸린 연결은 그대로 유지된다.`);
lines.push(`-- · 화면 글에는 금지어(가상·샘플·테스트·시드·더미·AI·임시·예시) 없음 — 생성기가 검사했다.`);
lines.push(`-- 실행: npx wrangler d1 execute laim-db --remote --file=scripts/seed-jobs-100.sql`);
lines.push(`-- 걷어내기: npx wrangler d1 execute laim-db --remote --file=scripts/clear-seed-jobs-100.sql`);
lines.push(`PRAGMA defer_foreign_keys = TRUE;`);
lines.push('');
lines.push(`-- 1) 기존 시드 공고 중 이번 100건에 없는 ${DROP_JOB_IDS.length}건 정리 (지원자가 달린 074·075·077·124 는 유지 목록에 있다 · 073 은 비어 있어 새로 들어간다)`);
lines.push(`DELETE FROM jobs WHERE id LIKE 'seed-job-%' AND id NOT IN (${KEEP_JOB_IDS.map(sqlStr).join(', ')});`);
lines.push(`DELETE FROM seeker_posts WHERE id LIKE 'seed-seeker-%' AND id NOT IN (${ALL_SEEKER_IDS.map(sqlStr).join(', ')});`);
lines.push('');
lines.push(`-- 2) 구인 100건`);
for (const j of JOBS) {
  const [lat, lng] = coordFor(j.dong, j.id);
  const startExpr = j.start === 0 ? `date('now','+9 hours')` : `date('now','+9 hours','+${j.start} days')`;
  const createdExpr = `(CAST(strftime('%s','now') AS INTEGER) * 1000 - ${j.ago * 60000})`;
  const img = PROCESS_IMAGE[j.proc] ?? null;
  lines.push(
    `INSERT INTO jobs (id, owner_id, urgent, process, role, title, short_title, site, dong, lat, lng, start_date, period_days, time_range, pay_type, pay_amount, memo, image_key, status, confirmed_with, created_at, kind) ` +
      `VALUES (${sqlStr(j.id)}, ${sqlStr(j.owner)}, ${j.urgent ? 1 : 0}, ${sqlStr(j.proc)}, ${sqlStr(j.role)}, ${sqlStr(j.title)}, ${sqlStr(j.short)}, ${sqlStr(j.site)}, ${sqlStr(j.dong)}, ${lat}, ${lng}, ${startExpr}, ${j.days}, ${sqlStr(j.time)}, ${sqlStr(j.pay[0])}, ${j.pay[1]}, ${sqlStr(j.memo)}, ${img ? sqlStr(img) : 'NULL'}, '모집중', NULL, ${createdExpr}, 'job') ` +
      `ON CONFLICT(id) DO UPDATE SET owner_id=excluded.owner_id, urgent=excluded.urgent, process=excluded.process, role=excluded.role, title=excluded.title, short_title=excluded.short_title, site=excluded.site, dong=excluded.dong, lat=excluded.lat, lng=excluded.lng, start_date=excluded.start_date, period_days=excluded.period_days, time_range=excluded.time_range, pay_type=excluded.pay_type, pay_amount=excluded.pay_amount, memo=excluded.memo, image_key=excluded.image_key, status='모집중', confirmed_with=NULL, created_at=excluded.created_at, deleted_at=NULL, closed_notified_at=NULL, kind='job';`,
  );
}
lines.push('');
lines.push(`-- 3) 구직글 100건 (회원 1인 1글)`);
for (const s of SEEKERS) {
  const id = `seed-seeker-${pad(s.n, 3)}`;
  const userId = seekerUsersExpected[s.n - 1];
  const createdExpr = `(CAST(strftime('%s','now') AS INTEGER) * 1000 - ${s.ago * 60000})`;
  lines.push(
    `INSERT INTO seeker_posts (id, user_id, process, role, title, body, pay_type, pay_amount, available, created_at) ` +
      `VALUES (${sqlStr(id)}, ${sqlStr(userId)}, ${sqlStr(s.proc)}, ${sqlStr(s.role)}, ${sqlStr(s.title)}, ${sqlStr(s.body)}, ${sqlStr(s.pay[0])}, ${s.pay[1]}, ${sqlStr(s.avail)}, ${createdExpr}) ` +
      `ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id, process=excluded.process, role=excluded.role, title=excluded.title, body=excluded.body, pay_type=excluded.pay_type, pay_amount=excluded.pay_amount, available=excluded.available, created_at=excluded.created_at;`,
  );
}
lines.push('');
lines.push(`-- 확인용: SELECT COUNT(*) FROM jobs WHERE id LIKE 'seed-job-%'; → 100`);
lines.push(`--          SELECT COUNT(*) FROM seeker_posts WHERE id LIKE 'seed-seeker-%'; → 100`);
lines.push('');
fs.writeFileSync(OUT_SEED, lines.join('\n'), 'utf8');

/* ── 걷어내기 ────────────────────────────────────────────────────── */
const clear = `-- 라임(LAIM) 구인 공고·구직글 시드(seed-job-% · seed-seeker-%)만 걷어내기 (2026-12-31)
--
-- 지우는 것 : 구인 100건(seed-job-%) · 구직 100건(seed-seeker-%)과 그 글에 딸린
--             지원(applications) · 채팅방(rooms, 메시지·읽음 포함) · 찜(favorites·seeker_favorites) · 현장사진(job_photos) · 신고(reports)
--             + 시드 구직글로 열린 '구직 제안' 방(rooms.kind='proposal')과 그 숨김 공고(jobs.kind='proposal')
-- 안 지우는 것: 회원 100명(seed-%) · 커뮤니티 글 · 실제 사용자가 쓴 공고·구직글 · 기존 job_·seek_ id 글
-- 실행: npx wrangler d1 execute laim-db --remote --file=scripts/clear-seed-jobs-100.sql
-- 멱등: 여러 번 실행해도 안전. seed-% 글이 이미 없으면 아무것도 지워지지 않는다.
PRAGMA defer_foreign_keys = TRUE;

-- 1) 시드 공고에 딸린 것들 (jobs 삭제 시 applications·rooms·job_photos·favorites 는 외래키 CASCADE 로도 지워지지만 먼저 명시적으로 지운다)
DELETE FROM favorites    WHERE job_id LIKE 'seed-job-%';
DELETE FROM job_photos   WHERE job_id LIKE 'seed-job-%';
DELETE FROM applications WHERE job_id LIKE 'seed-job-%';
DELETE FROM reports      WHERE target_id LIKE 'seed-job-%' OR target_id LIKE 'seed-seeker-%';

-- 2) 시드 구직글로 열린 제안 채팅방 + 제안용 숨김 공고 (jobs → applications → rooms → messages CASCADE)
DELETE FROM jobs WHERE kind = 'proposal' AND id IN (SELECT job_id FROM rooms WHERE seeker_post_id LIKE 'seed-seeker-%');
DELETE FROM seeker_favorites WHERE seeker_id LIKE 'seed-seeker-%';
DELETE FROM seeker_posts     WHERE id LIKE 'seed-seeker-%';

-- 3) 시드 공고·구직글
DELETE FROM jobs WHERE id LIKE 'seed-job-%';

-- 확인 (모두 0 이어야 함):
--   SELECT COUNT(*) FROM jobs         WHERE id LIKE 'seed-job-%';
--   SELECT COUNT(*) FROM seeker_posts WHERE id LIKE 'seed-seeker-%';
--   SELECT COUNT(*) FROM favorites    WHERE job_id LIKE 'seed-job-%';
-- 그대로 남아 있어야 함:
--   SELECT COUNT(*) FROM users WHERE id LIKE 'seed-%';  → 100
`;
fs.writeFileSync(OUT_CLEAR, clear, 'utf8');

/* ── 요약 출력 ───────────────────────────────────────────────────── */
const procDist = distribution(JOBS, 'proc');
const payDist = distribution(JOBS.map((j) => ({ t: j.pay[0] })), 't');
const roleDist = distribution(JOBS.flatMap((j) => j.role.split(',').map((r) => ({ r: r.trim() }))), 'r');
const a = (nums) => Math.round((nums.reduce((x, y) => x + y, 0) / nums.length) * 10) / 10;

console.log(`[OK] 구인 ${JOBS.length}건 · 구직 ${SEEKERS.length}건 — 금지어 0 · 검사 통과`);
console.log(`동네 ${dongDist.length}곳 · 최다 ${dongDist[0][0]} ${dongDist[0][1]}건 (${dongDist[0][1]}%)`);
console.log('동네 분포: ' + dongDist.map(([k, v]) => `${k} ${v}`).join(' · '));
console.log('공정 분포: ' + procDist.map(([k, v]) => `${k} ${v}`).join(' · '));
console.log('역할 분포: ' + roleDist.map(([k, v]) => `${k} ${v}`).join(' · '));
console.log('지급 방식: ' + payDist.map(([k, v]) => `${k} ${v}`).join(' · '));
console.log(`구인 제목 ${a(JOBS.map((j) => [...j.title].length))}자 · 본문 ${a(JOBS.map((j) => [...j.memo].length))}자(최소 ${Math.min(...JOBS.map((j) => [...j.memo].length))} · 최대 ${Math.max(...JOBS.map((j) => [...j.memo].length))})`);
console.log(`구직 제목 ${a(SEEKERS.map((s) => [...s.title].length))}자 · 본문 ${a(SEEKERS.map((s) => [...s.body].length))}자(최소 ${Math.min(...SEEKERS.map((s) => [...s.body].length))} · 최대 ${Math.max(...SEEKERS.map((s) => [...s.body].length))})`);
console.log(`구인 작성자 ${new Set(JOBS.map((j) => j.owner)).size}명 · 한 사람 최다 ${Math.max(...[...new Set(JOBS.map((j) => j.owner))].map((o) => JOBS.filter((j) => j.owner === o).length))}건`);
console.log(`삭제 예정(기존 시드) ${DROP_JOB_IDS.length}건: ${DROP_JOB_IDS.join(', ')}`);
console.log(`→ ${path.relative(process.cwd(), OUT_SEED)} · ${path.relative(process.cwd(), OUT_CLEAR)}`);
