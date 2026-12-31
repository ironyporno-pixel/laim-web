#!/usr/bin/env node
/**
 * 라임(LAIM) 커뮤니티 가상 글 100건(신규 70 + 기존 30 손질) · 댓글 생성기 (2026-12-31)
 *
 *  · 총 100건 = 기존 라이브 글 30건(seed-post-001~030, scripts/update-seed-community.sql 로 손질)
 *              + 새 글 70건(seedc-post-001~070, scripts/seed-community-posts.sql)
 *  · 댓글: 기존 76건(seed-cmt-001~076, 손질) + 새 댓글(seedc-cmt-001~…, 글마다 2~5개) — 100건 모두 댓글 2개 이상
 *  · 모든 글은 작성자 회원의 공정(users.processes)과 글의 공정(process)이 같다 (불일치 0건 자동 검사)
 *  · 내부 id 만 'seedc-' prefix → scripts/clear-seed-community.sql 로 새 글·댓글·좋아요만 한 번에 걷어낸다.
 *    (기존 seed-post-…·seed-cmt-…, 회원 100명, 공고·구직글, 실제 사용자 글은 건드리지 않는다)
 *  · 화면에 보이는 제목·본문·댓글에는 금지어(가상·샘플·테스트·시드·더미·AI·임시·예시) 0건 (자동 검사)
 *  · 작성 시각은 SQL 실행 시점 기준 상대 시각(최근 55분 ~ 16.8일 전) → 언제 적용해도 최신 글이 살아 있다.
 *  · 멱등: INSERT OR IGNORE / 고정 UPDATE — 여러 번 실행해도 같은 결과.
 *
 * 실행:
 *   node scripts/generate-seed-community.mjs
 * 출력:
 *   scripts/seed-community-posts.sql    (새 글 70 + 댓글 + 좋아요)
 *   scripts/update-seed-community.sql   (기존 30건 손질 + 동네 분산 + 기존 댓글 손질 + 기존 글 좋아요)
 *   scripts/clear-seed-community.sql    (seedc-% 새 글·댓글만 걷어내기)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { NEW_POSTS, UPDATE_POSTS, UPDATE_COMMENTS, DONG_MOVES, EXISTING_CATS } from './seed-community-data.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IMG_DIR = path.join(HERE, '../img');
const OUT_SEED = path.join(HERE, 'seed-community-posts.sql');
const OUT_UPDATE = path.join(HERE, 'update-seed-community.sql');
const OUT_CLEAR = path.join(HERE, 'clear-seed-community.sql');
const IMG_BASE = 'https://laim.co.kr/img/';

const COMMUNITY_CATS = ['review', 'pay', 'warn', 'sos', 'tip', 'market', 'promo'];
const ANON_CATS = ['review', 'pay', 'warn'];
const MARKET_CATEGORIES = ['남은 자재', '중고 공구', '기타'];
const FORBIDDEN_WORDS = ['가상', '샘플', '테스트', '시드', '더미', '임시', '예시'];
const FORBIDDEN_RE = /(가상|샘플|테스트|시드|더미|임시|예시|\bAI\b)/i;

/** 여성 회원 id — 기존 2명 + 신규 개인 23명(seed-u-21~43) + 여성 대표 업체 6곳 */
const FEMALE_IDS = new Set([
  'seed-u-08', 'seed-u-19',
  ...Array.from({ length: 23 }, (_, i) => `seed-u-${String(21 + i).padStart(2, '0')}`),
  'seed-co-12', 'seed-co-13', 'seed-co-17', 'seed-co-19', 'seed-co-20', 'seed-co-21',
]);

/** 기존 라이브 댓글 76건 — id → [글, 작성자] (원본: verify-laim/seed-laim-community-comments-20261228.sql) */
const EXISTING_COMMENT_AUTHORS = {
  'seed-cmt-001': ['seed-post-001', 'seed-co-01'], 'seed-cmt-002': ['seed-post-001', 'seed-u-09'],
  'seed-cmt-003': ['seed-post-001', 'seed-u-01'], 'seed-cmt-004': ['seed-post-002', 'seed-u-03'],
  'seed-cmt-005': ['seed-post-002', 'seed-u-12'], 'seed-cmt-006': ['seed-post-003', 'seed-u-05'],
  'seed-cmt-007': ['seed-post-003', 'seed-co-05'], 'seed-cmt-008': ['seed-post-003', 'seed-u-13'],
  'seed-cmt-009': ['seed-post-003', 'seed-u-20'], 'seed-cmt-010': ['seed-post-004', 'seed-u-02'],
  'seed-cmt-011': ['seed-post-004', 'seed-co-04'], 'seed-cmt-012': ['seed-post-005', 'seed-u-04'],
  'seed-cmt-013': ['seed-post-005', 'seed-u-11'], 'seed-cmt-014': ['seed-post-005', 'seed-u-14'],
  'seed-cmt-015': ['seed-post-006', 'seed-u-09'], 'seed-cmt-016': ['seed-post-006', 'seed-u-16'],
  'seed-cmt-017': ['seed-post-007', 'seed-co-06'], 'seed-cmt-018': ['seed-post-007', 'seed-u-01'],
  'seed-cmt-019': ['seed-post-007', 'seed-co-08'], 'seed-cmt-020': ['seed-post-008', 'seed-co-10'],
  'seed-cmt-021': ['seed-post-008', 'seed-u-15'], 'seed-cmt-022': ['seed-post-009', 'seed-co-02'],
  'seed-cmt-023': ['seed-post-009', 'seed-u-07'], 'seed-cmt-024': ['seed-post-010', 'seed-co-03'],
  'seed-cmt-025': ['seed-post-010', 'seed-u-04'], 'seed-cmt-026': ['seed-post-011', 'seed-u-01'],
  'seed-cmt-027': ['seed-post-011', 'seed-u-14'], 'seed-cmt-028': ['seed-post-011', 'seed-u-09'],
  'seed-cmt-029': ['seed-post-011', 'seed-u-06'], 'seed-cmt-030': ['seed-post-011', 'seed-co-01'],
  'seed-cmt-031': ['seed-post-012', 'seed-u-10'], 'seed-cmt-032': ['seed-post-012', 'seed-u-06'],
  'seed-cmt-033': ['seed-post-012', 'seed-co-04'], 'seed-cmt-034': ['seed-post-013', 'seed-u-13'],
  'seed-cmt-035': ['seed-post-013', 'seed-u-20'], 'seed-cmt-036': ['seed-post-013', 'seed-u-05'],
  'seed-cmt-037': ['seed-post-013', 'seed-co-05'], 'seed-cmt-038': ['seed-post-014', 'seed-u-03'],
  'seed-cmt-039': ['seed-post-014', 'seed-co-12'], 'seed-cmt-040': ['seed-post-014', 'seed-u-12'],
  'seed-cmt-041': ['seed-post-015', 'seed-u-14'], 'seed-cmt-042': ['seed-post-015', 'seed-u-06'],
  'seed-cmt-043': ['seed-post-016', 'seed-u-08'], 'seed-cmt-044': ['seed-post-016', 'seed-co-06'],
  'seed-cmt-045': ['seed-post-016', 'seed-u-16'], 'seed-cmt-046': ['seed-post-017', 'seed-u-07'],
  'seed-cmt-047': ['seed-post-017', 'seed-co-03'], 'seed-cmt-048': ['seed-post-017', 'seed-u-19'],
  'seed-cmt-049': ['seed-post-018', 'seed-u-11'], 'seed-cmt-050': ['seed-post-018', 'seed-u-04'],
  'seed-cmt-051': ['seed-post-019', 'seed-u-13'], 'seed-cmt-052': ['seed-post-019', 'seed-u-05'],
  'seed-cmt-053': ['seed-post-020', 'seed-u-01'], 'seed-cmt-054': ['seed-post-020', 'seed-u-09'],
  'seed-cmt-055': ['seed-post-021', 'seed-u-11'], 'seed-cmt-056': ['seed-post-021', 'seed-u-02'],
  'seed-cmt-057': ['seed-post-021', 'seed-u-10'], 'seed-cmt-058': ['seed-post-022', 'seed-u-06'],
  'seed-cmt-059': ['seed-post-022', 'seed-u-14'], 'seed-cmt-060': ['seed-post-023', 'seed-co-04'],
  'seed-cmt-061': ['seed-post-023', 'seed-u-16'], 'seed-cmt-062': ['seed-post-024', 'seed-u-04'],
  'seed-cmt-063': ['seed-post-024', 'seed-u-11'], 'seed-cmt-064': ['seed-post-025', 'seed-u-05'],
  'seed-cmt-065': ['seed-post-025', 'seed-u-13'], 'seed-cmt-066': ['seed-post-026', 'seed-u-03'],
  'seed-cmt-067': ['seed-post-026', 'seed-u-12'], 'seed-cmt-068': ['seed-post-027', 'seed-u-07'],
  'seed-cmt-069': ['seed-post-027', 'seed-u-15'], 'seed-cmt-070': ['seed-post-028', 'seed-u-15'],
  'seed-cmt-071': ['seed-post-028', 'seed-co-10'], 'seed-cmt-072': ['seed-post-028', 'seed-u-07'],
  'seed-cmt-073': ['seed-post-029', 'seed-u-12'], 'seed-cmt-074': ['seed-post-029', 'seed-co-09'],
  'seed-cmt-075': ['seed-post-030', 'seed-u-17'], 'seed-cmt-076': ['seed-post-030', 'seed-co-10'],
};

/** 기존 30건 사진 — 글이 바뀐 만큼 공정에 맞는 기존 사이트 에셋으로 바꾼다 */
const UPDATE_IMAGES = {
  'seed-post-001': ['sub-mok-kitchen.jpg', 'sub-mok-door.jpg'],
  'seed-post-002': ['sub-paper-silk.jpg'],
  'seed-post-003': ['sub-plumb-leak.jpg'],
  'seed-post-004': ['sub-elec-light.jpg'],
  'seed-post-005': ['sub-tile-bath.jpg'],
  'seed-post-006': ['sub-mok-floor.jpg'],
  'seed-post-007': ['sub-mok-kitchen.jpg', 'sub-mok-door.jpg'],
  'seed-post-008': ['sub-film-door.jpg'],
  'seed-post-009': ['sub-demo-full.jpg'],
  'seed-post-010': ['sub-plumb-leak.jpg'],
  'seed-post-011': ['sub-mok-door.jpg'],
  'seed-post-012': ['sub-elec-panel.jpg'],
  'seed-post-013': ['sub-plumb-leak.jpg'],
  'seed-post-014': ['sub-paper-silk.jpg'],
  'seed-post-015': [],
  'seed-post-016': [],
  'seed-post-017': ['sub-demo-waste.jpg'],
  'seed-post-018': ['sub-tile-bath.jpg'],
  'seed-post-019': [],
  'seed-post-020': ['sub-mok-floor.jpg'],
  'seed-post-021': [],
  'seed-post-022': ['sub-demo-full.jpg'],
  'seed-post-023': ['sub-mok-floor.jpg'],
  'seed-post-024': ['sub-tile-bath.jpg'],
  'seed-post-025': ['sub-plumb-faucet.jpg'],
  'seed-post-026': ['sub-paper-silk.jpg'],
  'seed-post-027': ['sub-demo-waste.jpg'],
  'seed-post-028': ['sub-demo-full.jpg'],
  'seed-post-029': ['sub-film-kitchen.jpg'],
  'seed-post-030': ['sub-film-door.jpg'],
};

// ── 100명 명단 읽기 (기존 30 + 신규 70) ────────────────────────────
function parseSqlValues(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /[\s,]/.test(s[i])) i += 1;
    if (i >= s.length) break;
    if (s[i] === "'") {
      let j = i + 1;
      let v = '';
      while (j < s.length) {
        if (s[j] === "'") {
          if (s[j + 1] === "'") { v += "'"; j += 2; continue; }
          break;
        }
        v += s[j];
        j += 1;
      }
      out.push(v);
      i = j + 1;
    } else {
      let j = i;
      while (j < s.length && s[j] !== ',') j += 1;
      out.push(s.slice(i, j).trim());
      i = j + 1;
    }
  }
  return out;
}
function readRoster() {
  const users = new Map();
  for (const f of [path.join(HERE, '../tests/fixtures/seed-existing-30-users.sql'), path.join(HERE, 'seed-100-members.sql')]) {
    const txt = fs.readFileSync(f, 'utf8');
    for (const m of txt.matchAll(/INSERT(?: OR IGNORE)? INTO users \(([^)]+)\) VALUES \((.*)\);/g)) {
      const cols = m[1].split(',').map((c) => c.trim());
      const vals = parseSqlValues(m[2]);
      const row = {};
      cols.forEach((c, idx) => { row[c] = vals[idx]; });
      users.set(row.id, {
        id: row.id,
        name: row.name,
        dong: DONG_MOVES[row.id] ?? row.dong,
        processes: JSON.parse(row.processes || '[]'),
        role: row.role,
        accountType: row.account_type,
        career: Number(row.career_years || 0),
      });
    }
  }
  return users;
}
const ROSTER = readRoster();
const ROSTER_IDS = [...ROSTER.keys()];

if (ROSTER.size !== 100) {
  console.error(`명단이 100명이 아님: ${ROSTER.size}`);
  process.exit(1);
}
for (const id of Object.keys(DONG_MOVES)) {
  if (!ROSTER.has(id)) {
    console.error(`DONG_MOVES 회원이 명단에 없음: ${id}`);
    process.exit(1);
  }
}

const errors = [];
const err = (msg) => errors.push(msg);

function checkText(text, where) {
  for (const w of FORBIDDEN_WORDS) if (text.includes(w)) err(`${where} 금지어 '${w}'`);
  if (FORBIDDEN_RE.test(text)) err(`${where} 금지어(AI 포함) 발견`);
}

function checkImg(img, where) {
  if (!img) return;
  const p = path.join(IMG_DIR, img);
  if (!fs.existsSync(p)) err(`${where} 없는 이미지: ${img}`);
}

// ── 검증 + 집계 ────────────────────────────────────────────────────
const stats = {
  newPosts: NEW_POSTS.length, newComments: 0, newLikes: 0,
  updPosts: UPDATE_POSTS.length, updComments: UPDATE_COMMENTS.length, updLikes: 0,
  byCat: {}, anon: 0, anonByCat: {},
  postAuthors: new Set(), commentAuthors: new Set(), femalePostAuthors: new Set(), femaleCommentAuthors: new Set(),
  femaleAnonAuthors: 0, occ: {}, ages: [], minGapMin: Infinity,
};
const bump = (m, k) => { m[k] = (m[k] ?? 0) + 1; };
const occ = (id) => { stats.occ[id] = (stats.occ[id] ?? 0) + 1; };

const newSeenP = new Set();
const newSeenC = new Set();
let cmtSeq = 0;
for (const post of NEW_POSTS) {
  const id = `seedc-post-${String(post.p).padStart(3, '0')}`;
  if (newSeenP.has(id)) err(`글 id 중복 ${id}`);
  newSeenP.add(id);
  if (!(post.p >= 1 && post.p <= 70)) err(`${id} 번호 범위 이상`);
  if (!COMMUNITY_CATS.includes(post.cat)) err(`${id} 분류 이상: ${post.cat}`);
  const author = ROSTER.get(post.a);
  if (!author) { err(`${id} 작성자가 100명 명단에 없음: ${post.a}`); continue; }
  if (!post.proc) err(`${id} 공정 없음`);
  if (post.proc && !author.processes.includes(post.proc)) {
    err(`${id} 작성자 공정 불일치 — 작성자 ${post.a}(${author.processes.join('/')}) vs 글 공정 ${post.proc}`);
  }
  if (post.anon && !ANON_CATS.includes(post.cat)) err(`${id} 익명 불가 분류 ${post.cat}`);
  if (post.cat === 'market') {
    if (!MARKET_CATEGORIES.includes(post.mc)) err(`${id} 장터 분류 이상 ${post.mc}`);
    if (typeof post.price !== 'number' || post.price < 0) err(`${id} 장터 가격 이상 ${post.price}`);
  } else if (post.mc !== undefined || post.price !== undefined) err(`${id} 장터 아닌데 mc/price 있음`);
  if (post.cat !== 'tip' && !post.proc) err(`${id} 공정 태그 없음`);
  if (post.t.length > 50) err(`${id} 제목 50자 초과(${post.t.length}): ${post.t}`);
  if (post.b.length > 2000) err(`${id} 본문 2000자 초과`);
  if (!(post.h >= 0.5 && post.h <= 18 * 24)) err(`${id} 작성 시각 범위 밖 ${post.h}h`);
  for (const im of post.img ?? []) checkImg(im, id);
  if ((post.img ?? []).length > 10) err(`${id} 사진 10장 초과`);
  checkText(post.t, `${id} 제목`);
  checkText(post.b, `${id} 본문`);

  bump(stats.byCat, post.cat);
  stats.ages.push(post.h);
  if (post.anon) { stats.anon += 1; bump(stats.anonByCat, post.cat); if (FEMALE_IDS.has(post.a)) stats.femaleAnonAuthors += 1; }
  stats.postAuthors.add(post.a); occ(post.a);
  if (FEMALE_IDS.has(post.a)) stats.femalePostAuthors.add(post.a);

  if (!Array.isArray(post.c) || post.c.length < 2 || post.c.length > 5) err(`${id} 댓글 수 2~5 밖: ${post.c?.length}`);
  let prev = 0;
  for (const [ca, afterMin, body] of post.c) {
    cmtSeq += 1;
    const cid = `seedc-cmt-${String(cmtSeq).padStart(3, '0')}`;
    if (newSeenC.has(cid)) err(`댓글 id 중복 ${cid}`);
    newSeenC.add(cid);
    if (!ROSTER.has(ca)) err(`${cid} 댓글 작성자가 명단에 없음 ${ca}`);
    if (!(afterMin > prev)) err(`${cid} 댓글 시간 순서 이상`);
    prev = afterMin;
    const postMin = post.h * 60;
    if (afterMin > postMin - 2) err(`${cid} 댓글이 글보다 먼저/동시 (${afterMin} >= ${postMin.toFixed(1)}분)`);
    stats.minGapMin = Math.min(stats.minGapMin, postMin - afterMin);
    if (!body || body.length > 500) err(`${cid} 댓글 길이 이상`);
    checkText(body, cid);
    stats.newComments += 1;
    stats.commentAuthors.add(ca); occ(ca);
    if (FEMALE_IDS.has(ca)) stats.femaleCommentAuthors.add(ca);
  }
}

// 기존 30건 손질 검증
const updSeen = new Set();
for (const post of UPDATE_POSTS) {
  if (updSeen.has(post.id)) err(`손질 글 id 중복 ${post.id}`);
  updSeen.add(post.id);
  if (EXISTING_CATS[post.id] !== post.cat) err(`${post.id} 분류 불일치 ${post.cat} vs ${EXISTING_CATS[post.id]}`);
  const author = ROSTER.get(post.a);
  if (!author) { err(`${post.id} 작성자가 명단에 없음: ${post.a}`); continue; }
  if (!author.processes.includes(post.proc)) {
    err(`${post.id} 작성자 공정 불일치 — ${post.a}(${author.processes.join('/')}) vs 글 공정 ${post.proc}`);
  }
  if (post.cat === 'market') {
    if (!MARKET_CATEGORIES.includes(post.mc)) err(`${post.id} 장터 분류 이상 ${post.mc}`);
    if (typeof post.price !== 'number' || post.price < 0) err(`${post.id} 장터 가격 이상`);
  } else if (post.mc !== undefined || post.price !== undefined) err(`${post.id} 장터 아닌데 mc/price 있음`);
  if (post.t.length > 50) err(`${post.id} 제목 50자 초과(${post.t.length}): ${post.t}`);
  if (post.b.length > 2000) err(`${post.id} 본문 2000자 초과`);
  for (const im of UPDATE_IMAGES[post.id] ?? []) checkImg(im, post.id);
  checkText(post.t, `${post.id} 제목`);
  checkText(post.b, `${post.id} 본문`);
  bump(stats.byCat, post.cat);
  stats.postAuthors.add(post.a); occ(post.a);
  if (FEMALE_IDS.has(post.a)) stats.femalePostAuthors.add(post.a);
}
if (updSeen.size !== 30) err(`손질 글 30건이 아님: ${updSeen.size}`);
for (const id of Object.keys(EXISTING_CATS)) if (!updSeen.has(id)) err(`손질 빠진 기존 글: ${id}`);

// 기존 댓글 76건 손질 검증
const updCSeen = new Set();
const perPost = {};
for (const [cid, pid, author, body] of UPDATE_COMMENTS) {
  if (updCSeen.has(cid)) err(`손질 댓글 id 중복 ${cid}`);
  updCSeen.add(cid);
  const exp = EXISTING_COMMENT_AUTHORS[cid];
  if (!exp) err(`모르는 기존 댓글 id ${cid}`);
  else {
    if (exp[0] !== pid) err(`${cid} 글 불일치 ${pid} vs ${exp[0]}`);
    if (exp[1] !== author) err(`${cid} 작성자 불일치 ${author} vs ${exp[1]}`);
  }
  if (!ROSTER.has(author)) err(`${cid} 작성자가 명단에 없음 ${author}`);
  if (!body || body.length > 500) err(`${cid} 댓글 길이 이상`);
  checkText(body, cid);
  bump(perPost, pid);
}
for (const [cid] of Object.entries(EXISTING_COMMENT_AUTHORS)) if (!updCSeen.has(cid)) err(`손질 빠진 기존 댓글 ${cid}`);
for (const pid of Object.keys(EXISTING_CATS)) {
  const n = perPost[pid] ?? 0;
  if (n < 2 || n > 5) err(`${pid} 기존 댓글 수 2~5 밖: ${n}`);
}

// ── 좋아요 (결정적 PRNG) ───────────────────────────────────────────
function prng(seedStr) {
  const h = crypto.createHash('sha256').update(seedStr).digest();
  let x = h.readUInt32BE(0) || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; };
}
const likeRows = { seedc: [], seedpost: [] };
const likeCount = {};
function planLikes(postId, authorId, baseLikes, capMax) {
  const rand = prng(`laim-seedc-like::${postId}`);
  const n = Math.max(1, Math.min(Math.round(baseLikes + rand() * 6), capMax, 18));
  likeCount[postId] = n;
  const pool = ROSTER_IDS.filter((id) => id !== authorId);
  const used = new Set();
  const picked = [];
  let cursor = Math.floor(rand() * pool.length);
  while (picked.length < n && used.size < pool.length) {
    const cand = pool[cursor % pool.length];
    cursor += 1 + Math.floor(rand() * 7);
    if (used.has(cand)) continue;
    used.add(cand);
    picked.push(cand);
  }
  return picked;
}
for (const post of NEW_POSTS) {
  const pid = `seedc-post-${String(post.p).padStart(3, '0')}`;
  const cap = Math.max(1, Math.floor(2 + post.h * 1.6));
  const picked = planLikes(pid, post.a, post.lk, cap);
  for (const uid of picked) likeRows.seedc.push([pid, uid, post.h]);
  stats.newLikes += picked.length;
}
for (const post of UPDATE_POSTS) {
  const picked = planLikes(post.id, post.a, post.lk, 18);
  for (const uid of picked) likeRows.seedpost.push([post.id, uid]);
  stats.updLikes += picked.length;
}

// ── SQL 만들기 ─────────────────────────────────────────────────────
function q(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  return "'" + String(v).replace(/'/g, "''") + "'";
}
/** 실행 시점 기준 N ms 전 */
function ago(ms) { return `(CAST(strftime('%s','now') AS INTEGER) * 1000 - ${Math.round(ms)})`; }

// 1) 새 글 70건 + 댓글 + 좋아요
const L = [];
L.push('-- 라임(LAIM) 커뮤니티 새 글 70건 · 댓글 ' + stats.newComments + '건 · 좋아요 ' + stats.newLikes + '건 (2026-12-31)');
L.push('-- · 기존 라이브 글 30건(seed-post-001~030)과 합쳐 커뮤니티 글 전체 100건.');
L.push('-- · 새 글·댓글의 내부 id 는 모두 seedc- prefix — scripts/clear-seed-community.sql 로 이것만 한 번에 걷어낸다.');
L.push('-- · 모든 글은 작성자 회원의 공정(users.processes)과 글의 공정(process)이 같다.');
L.push('-- · 작성 시각은 이 SQL 을 실행하는 순간 기준 상대 시각(최근 55분 ~ 16.8일 전) — 언제 적용해도 최신 글이 살아 있다.');
L.push('-- · 멱등(INSERT OR IGNORE): 여러 번 실행해도 중복되지 않는다.');
L.push('-- 생성기: scripts/generate-seed-community.mjs');
L.push('-- 실행: npx wrangler d1 execute laim-db --remote --file=scripts/seed-community-posts.sql');
L.push('PRAGMA defer_foreign_keys = TRUE;');
L.push('');
let seq = 0;
for (const post of NEW_POSTS) {
  const pid = `seedc-post-${String(post.p).padStart(3, '0')}`;
  const ageMs = Math.round(post.h * 3600 * 1000);
  const images = JSON.stringify((post.img ?? []).map((f) => IMG_BASE + f));
  L.push(
    'INSERT OR IGNORE INTO community_posts (id, author_id, cat, anon, process, market_category, price, title, body, images_json, likes, created_at, deleted_at, closed_at) VALUES (' +
      [q(pid), q(post.a), q(post.cat), post.anon ? 1 : 0, q(post.proc), post.mc ? q(post.mc) : 'NULL', post.price !== undefined ? String(post.price) : 'NULL',
        q(post.t), q(post.b), q(images), String(likeCount[pid]), ago(ageMs), 'NULL', 'NULL'].join(', ') + ');',
  );
}
L.push('');
L.push(`-- ── 새 댓글 ${stats.newComments}건 (seedc-cmt-001~${String(stats.newComments).padStart(3, '0')}) · 글마다 2~5개 ──`);
seq = 0;
for (const post of NEW_POSTS) {
  const pid = `seedc-post-${String(post.p).padStart(3, '0')}`;
  const ageMs = Math.round(post.h * 3600 * 1000);
  for (const [ca, afterMin, body] of post.c) {
    seq += 1;
    const cid = `seedc-cmt-${String(seq).padStart(3, '0')}`;
    L.push(`INSERT OR IGNORE INTO community_comments (id, post_id, author_id, body, created_at, deleted_at) VALUES (${q(cid)}, ${q(pid)}, ${q(ca)}, ${q(body)}, ${ago(ageMs - afterMin * 60000)}, NULL);`);
  }
}
L.push('');
L.push(`-- ── 새 글 좋아요 ${stats.newLikes}건 (community_likes · 글마다 사람별 1회) ──`);
for (const [pid, uid, h] of likeRows.seedc) {
  const rand = prng(`laim-seedc-liketime::${pid}::${uid}`);
  const frac = 0.05 + rand() * 0.9;
  const ageMs = Math.max(60000, Math.round(h * 3600 * 1000 * (1 - frac)));
  L.push(`INSERT OR IGNORE INTO community_likes (post_id, user_id, created_at) VALUES (${q(pid)}, ${q(uid)}, ${ago(ageMs)});`);
}
L.push('');
L.push("-- 확인: SELECT COUNT(*) FROM community_posts WHERE id LIKE 'seedc-%';    → 70");
L.push(`-- 확인: SELECT COUNT(*) FROM community_comments WHERE id LIKE 'seedc-%'; → ${stats.newComments}`);
L.push(`-- 확인: SELECT COUNT(*) FROM community_likes WHERE post_id LIKE 'seedc-%'; → ${stats.newLikes}`);

// 2) 기존 30건 손질 + 동네 분산 + 기존 댓글 손질 + 기존 글 좋아요
const U = [];
U.push('-- 라임(LAIM) 기존 커뮤니티 글 30건(seed-post-001~030) · 댓글 76건(seed-cmt-001~076) 손질 (2026-12-31)');
U.push('-- · 기존 글이 잠실·성수·대치에 몰려 있고 내용도 비슷비슷해서, 작성자·공정·제목·본문을 서울·수도권 여러 동네와 공정으로 다시 썼다.');
U.push('-- · 분류(cat) · 글 id · 작성 시각(created_at) · 댓글 id/작성자/시각은 그대로 둔다.');
U.push('-- · 모든 글의 공정(process)은 작성자 회원의 공정(users.processes)과 같다.');
U.push('-- · 기존 30건 좋아요(community_likes)도 새로 채운다 — 지금 목록에서 0으로 보이던 것을 살린다.');
U.push('-- 생성기: scripts/generate-seed-community.mjs');
U.push('-- 실행: npx wrangler d1 execute laim-db --remote --file=scripts/update-seed-community.sql');
U.push('PRAGMA defer_foreign_keys = TRUE;');
U.push('');
U.push('-- ── 1) 시드 회원 동네 분산 (잠실·성수·대치 쏠림 → 마포·영등포·노원·일산·광진·동작·서초·송파·분당) ──');
for (const [id, dong] of Object.entries(DONG_MOVES)) {
  U.push(`UPDATE users SET dong = ${q(dong)} WHERE id = ${q(id)};`);
}
U.push('');
U.push('-- ── 2) 기존 글 30건 — 작성자·공정·제목·본문·장터분류/가격·사진 손질 ──');
const updById = Object.fromEntries(UPDATE_POSTS.map((p) => [p.id, p]));
for (const id of Object.keys(EXISTING_CATS)) {
  const post = updById[id];
  const images = JSON.stringify((UPDATE_IMAGES[id] ?? []).map((f) => IMG_BASE + f));
  U.push(
    `UPDATE community_posts SET author_id = ${q(post.a)}, anon = 0, process = ${q(post.proc)}, market_category = ${post.mc ? q(post.mc) : 'NULL'}, price = ${post.price !== undefined ? post.price : 'NULL'}, title = ${q(post.t)}, body = ${q(post.b)}, images_json = ${q(images)}, likes = ${likeCount[id]} WHERE id = ${q(id)};`,
  );
}
U.push('');
U.push('-- ── 3) 기존 글 좋아요 초기화 후 다시 채우기 (seed 회원이 누른 것만) ──');
U.push("DELETE FROM community_likes WHERE post_id GLOB 'seed-post-*' AND user_id LIKE 'seed-%';");
for (const [pid, uid] of likeRows.seedpost) {
  U.push(`INSERT OR IGNORE INTO community_likes (post_id, user_id, created_at) VALUES (${q(pid)}, ${q(uid)}, (CAST(strftime('%s','now') AS INTEGER) * 1000 - ${(3 + (uid.charCodeAt(uid.length - 1) % 7)) * 86400000}));`);
}
U.push('');
U.push('-- ── 4) 기존 댓글 76건 본문 손질 (id·글·작성자·시각 유지) ──');
for (const [cid, pid, author, body] of UPDATE_COMMENTS) {
  U.push(`UPDATE community_comments SET body = ${q(body)} WHERE id = ${q(cid)};`);
}
U.push('');
U.push(`-- 확인: SELECT COUNT(*) FROM community_posts WHERE id GLOB 'seed-post-*'; → 30`);
U.push(`-- 확인: SELECT COUNT(*) FROM community_comments WHERE id GLOB 'seed-cmt-*'; → 76`);

// 3) 걷어내기 SQL
const C = [
  '-- 라임(LAIM) 커뮤니티 새 글·댓글(seedc-%)만 걷어내기 (2026-12-31)',
  '--',
  `-- 지우는 것  : 새로 깐 커뮤니티 글 70건(seedc-post-%) · 댓글 ${stats.newComments}건(seedc-cmt-%) · 좋아요 ${stats.newLikes}건(community_likes)`,
  '--              + seedc-% 글·댓글에 달린 신고(reports) · 찜(community_favorites)',
  '-- 안 지우는 것: 기존 커뮤니티 글 30건(seed-post-%)·댓글 76건(seed-cmt-%) · 회원 100명(seed-%) · 공고 · 구직글 · 실제 사용자 글/댓글/좋아요',
  '--',
  '-- 실행: npx wrangler d1 execute laim-db --remote --file=scripts/clear-seed-community.sql',
  '-- 멱등: 여러 번 실행해도 안전. seedc-% 가 이미 0건이면 아무것도 지워지지 않는다.',
  'PRAGMA defer_foreign_keys = TRUE;',
  '',
  '-- 1) seedc-% 글에 달린 좋아요 · 찜 · 신고',
  "DELETE FROM community_likes WHERE post_id LIKE 'seedc-%';",
  "DELETE FROM community_favorites WHERE post_id LIKE 'seedc-%';",
  "DELETE FROM reports WHERE (target_type = 'community' AND target_id LIKE 'seedc-%') OR (target_type = 'comment' AND target_id LIKE 'seedc-%');",
  '',
  '-- 2) seedc-% 댓글 (seedc-% 글에 달린 댓글이면 id 가 달라도 함께)',
  "DELETE FROM community_comments WHERE id LIKE 'seedc-%' OR post_id LIKE 'seedc-%';",
  '',
  '-- 3) seedc-% 글',
  "DELETE FROM community_posts WHERE id LIKE 'seedc-%';",
  '',
  '-- 확인 (모두 0 이어야 함):',
  "--   SELECT COUNT(*) FROM community_posts    WHERE id LIKE 'seedc-%';",
  "--   SELECT COUNT(*) FROM community_comments WHERE id LIKE 'seedc-%' OR post_id LIKE 'seedc-%';",
  "--   SELECT COUNT(*) FROM community_likes    WHERE post_id LIKE 'seedc-%';",
  '-- 그대로 남아 있어야 함:',
  "--   SELECT COUNT(*) FROM users              WHERE id LIKE 'seed-%';        → 100",
  "--   SELECT COUNT(*) FROM community_posts    WHERE id GLOB 'seed-post-*';  → 기존 30",
  "--   SELECT COUNT(*) FROM community_comments WHERE id GLOB 'seed-cmt-*';   → 기존 76",
];

if (errors.length) {
  console.error('검증 실패:\n - ' + errors.join('\n - '));
  process.exit(1);
}

fs.writeFileSync(OUT_SEED, L.join('\n') + '\n', 'utf8');
fs.writeFileSync(OUT_UPDATE, U.join('\n') + '\n', 'utf8');
fs.writeFileSync(OUT_CLEAR, C.join('\n') + '\n', 'utf8');

// ── 요약 ───────────────────────────────────────────────────────────
const totalPosts = 30 + NEW_POSTS.length;
const totalComments = 76 + stats.newComments;
const totalCats = { ...stats.byCat };
const allAuthors = new Set([...stats.postAuthors]);
const commentersAll = new Set([...stats.commentAuthors]);
for (const [, , a] of UPDATE_COMMENTS) commentersAll.add(a);
const covered = new Set([...allAuthors, ...commentersAll]);
const uncovered = ROSTER_IDS.filter((id) => !covered.has(id));
const occVals = Object.values(stats.occ);
const perPostNew = NEW_POSTS.map((p) => p.c.length);
const dist = {};
for (const n of perPostNew) dist[n] = (dist[n] ?? 0) + 1;
const photoPosts = NEW_POSTS.filter((p) => (p.img ?? []).length > 0).length + Object.values(UPDATE_IMAGES).filter((v) => v.length > 0).length;
console.log(`작성: ${OUT_SEED}`);
console.log(`작성: ${OUT_UPDATE}`);
console.log(`작성: ${OUT_CLEAR}`);
console.log(`커뮤니티 글 총 ${totalPosts}건 (기존 30 손질 + 새 글 ${NEW_POSTS.length}) · 댓글 총 ${totalComments}건 (기존 76 손질 + 새 댓글 ${stats.newComments})`);
console.log(`새 댓글 글당 분포: ${JSON.stringify(dist)} (평균 ${(stats.newComments / NEW_POSTS.length).toFixed(2)}개)`);
console.log('분류 분포(전체):', JSON.stringify({ ...totalCats, _기존retained: undefined }) && JSON.stringify(stats.byCat), '(기존 30 + 신규 70 합계)');
console.log(`사진 붙은 글 ${photoPosts}건 / 100 · 익명 글 ${stats.anon}건(${(stats.anon / NEW_POSTS.length * 100).toFixed(1)}% of 新) — ${JSON.stringify(stats.anonByCat)}`);
console.log(`작성 시각(새 글): 최근 ${Math.min(...stats.ages)}시간 ~ ${Math.max(...stats.ages)}시간 전 · 댓글-글 최소 간격 ${stats.minGapMin.toFixed(1)}분`);
console.log(`좋아요: 새 글 ${stats.newLikes}건 · 기존 글 ${stats.updLikes}건`);
console.log(`글 작성자 ${stats.postAuthors.size}명 (여성 ${stats.femalePostAuthors.size}명) · 새 댓글 작성자 ${stats.commentAuthors.size}명 (여성 ${stats.femaleCommentAuthors.size}명)`);
console.log(`100명 중 글·댓글 등장: ${100 - uncovered.length}명 / 미등장: ${uncovered.join(', ') || '(없음)'}`);
console.log(`1인당 작성(글+새 댓글) 수: 최다 ${Math.max(...occVals)}건 · 최소 ${Math.min(...occVals)}건`);
