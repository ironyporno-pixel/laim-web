/**
 * 운영 콘솔 · 플랫폼 확장 스키마를 지연 보강(lazy ensure)한다.
 *
 * 마이그레이션 파일(migrations/0012_admin_enhancements.sql · 0013_platform_features.sql)을
 * 손으로 먼저 돌리지 않아도, 첫 요청에서 필요한 컬럼/테이블을 안전하게 만든다.
 *
 *  · users.banned_at / banned_until / banned_reason   — 회원 정지 (banned_until NULL + banned_at 있음 = 영구 정지)
 *  · reports.evidence_url                             — 신고 증거 사진 (data URL · https URL)
 *  · rooms.cancelled_at / cancel_kind / cancel_reason / cancelled_by
 *  · applications.cancelled_at                        — 작업 확정 취소 · 노쇼
 *  · jobs.closed_notified_at                          — 채용(작업 확정/완료) 공고의 다른 지원자에게 채용 완료 알림을 보낸 시각 (공고당 1회)
 *      ※ rooms.status · applications.status 는 CHECK 제약으로 '취소' 값을 받지 못한다(D1 에서는 CHECK 를 바꾸려면
 *        테이블을 다시 만들어야 하고, 부모 테이블 DROP 시 ON DELETE CASCADE 로 메시지까지 지워진다).
 *        그래서 상태 자체는 그대로 두고 cancelled_at 으로 취소를 표시하며, API 응답(DTO)에서 status 를 '취소' 로 내려준다.
 *  · admin_logs                                       — 관리자 작업 로그
 *  · admin_login_attempts                             — 관리자 로그인 실패 횟수 제한
 *  · verification_requests                            — 사업자/자격 인증 서류 접수
 *  · user_blocks                                      — 차단 목록
 *  · community_posts                                  — 커뮤니티 글 (+ process · market_category · price · hidden_at · hidden_report_id)
 *  · community_comments                               — 커뮤니티 댓글 (+ deleted_at · hidden_at · hidden_report_id)
 *  · seeker_posts.hidden_at / hidden_report_id        — 신고 처리완료로 전체 숨김
 *  · info_items                                       — 현장 정보 헤드라인 (자격증 · 교육 · 훈련 · 채용 · 정책)
 */

import type { D1Database } from './types';

let ensured = false;

async function ensureColumns(db: D1Database, table: string, cols: [string, string][]): Promise<void> {
  try {
    const res = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
    const names = new Set((res.results ?? []).map((c) => c.name));
    for (const [name, type] of cols) {
      if (names.has(name)) continue;
      try {
        await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`).run();
      } catch {
        // 다른 요청이 먼저 추가했을 수 있다 — 계속 진행
      }
    }
  } catch {
    // 테이블이 아직 없으면 그냥 지나간다
  }
}

const DDL: string[] = [
  // ── 설정 (스킨 · 홈 화면 구성) — migrations/0003, 0015 ──
  `CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,

  // ── 관리자 작업 로그 ──
  `CREATE TABLE IF NOT EXISTS admin_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id TEXT NOT NULL,
    admin_name TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    target_type TEXT NOT NULL DEFAULT '',
    target_id TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_admin_logs_created ON admin_logs(created_at DESC)',

  // ── 관리자 로그인 실패 횟수 제한 (IP 해시별 실패 시각) ──
  `CREATE TABLE IF NOT EXISTS admin_login_attempts (
    ip_hash TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_admin_login_attempts_ip ON admin_login_attempts(ip_hash, at)',

  // ── 사업자/자격 인증 서류 접수 ──
  `CREATE TABLE IF NOT EXISTS verification_requests (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'biz',
    doc_data_url TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '대기',
    admin_note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    reviewed_at INTEGER,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  'CREATE INDEX IF NOT EXISTS idx_verification_requests_status ON verification_requests(status, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_verification_requests_user ON verification_requests(user_id, created_at DESC)',

  // ── 차단 목록 ──
  `CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_id TEXT NOT NULL,
    blocked_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id),
    FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  'CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks(blocked_id)',

  // ── 커뮤니티 글 ──
  `CREATE TABLE IF NOT EXISTS community_posts (
    id TEXT PRIMARY KEY,
    author_id TEXT NOT NULL,
    cat TEXT NOT NULL DEFAULT 'review',
    process TEXT DEFAULT '',
    market_category TEXT DEFAULT '',
    price INTEGER,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    images_json TEXT NOT NULL DEFAULT '[]',
    likes INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER,
    hidden_at INTEGER,
    hidden_report_id TEXT,
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  'CREATE INDEX IF NOT EXISTS idx_community_posts_created ON community_posts(created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_community_posts_author ON community_posts(author_id, created_at DESC)',

  // ── 커뮤니티 댓글 (migrations/0020_community_comments_and_report_policy.sql) ──
  `CREATE TABLE IF NOT EXISTS community_comments (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER,
    hidden_at INTEGER,
    hidden_report_id TEXT,
    FOREIGN KEY (post_id) REFERENCES community_posts(id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  'CREATE INDEX IF NOT EXISTS idx_community_comments_post ON community_comments(post_id, created_at ASC)',
  'CREATE INDEX IF NOT EXISTS idx_community_comments_author ON community_comments(author_id, created_at DESC)',

  // ── 커뮤니티 좋아요 — 사람마다 글 하나에 한 번 (migrations/0032_community_likes.sql) ──
  `CREATE TABLE IF NOT EXISTS community_likes (
    post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (post_id, user_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_community_likes_user ON community_likes(user_id, created_at DESC)',

  // ── 커뮤니티 글 찜 — 좋아요와 별개의 북마크, 사람마다 글 하나에 한 번 (migrations/0035_community_favorites.sql) ──
  `CREATE TABLE IF NOT EXISTS community_favorites (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, post_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_community_favorites_user ON community_favorites(user_id, created_at DESC)',

  // ── 구직글 찜 (migrations/0033_seeker_proposals.sql) ──
  `CREATE TABLE IF NOT EXISTS seeker_favorites (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    seeker_id TEXT NOT NULL REFERENCES seeker_posts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, seeker_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_seeker_favorites_user ON seeker_favorites(user_id, created_at DESC)',

  // ── 키워드·공정 알림 기준 (migrations/0034_alert_rules.sql) ──
  `CREATE TABLE IF NOT EXISTS alert_rules (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL DEFAULT 'jobs' CHECK (scope IN ('jobs', 'community')),
    keyword TEXT NOT NULL DEFAULT '',
    process TEXT NOT NULL DEFAULT '전체',
    radius_km INTEGER NOT NULL DEFAULT 0,
    within_days INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_alert_rules_user ON alert_rules(user_id, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_alert_rules_scope ON alert_rules(scope, enabled)',

  // ── 현장 정보 헤드라인 (migrations/0014_info_items.sql) ──
  `CREATE TABLE IF NOT EXISTS info_items (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '교육' CHECK (category IN ('자격증', '교육', '훈련', '채용', '정책')),
    source TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL,
    published_at TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_info_items_url ON info_items(url)',
  'CREATE INDEX IF NOT EXISTS idx_info_items_created ON info_items(created_at DESC)',

  // ── 앱 내 1:1 음성 통화 (migrations/0016_calls.sql · functions/_lib/calls.ts 의 ensureCallsTable 과 같은 내용) ──
  `CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    caller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    callee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'ringing'
      CHECK (status IN ('ringing', 'active', 'rejected', 'canceled', 'ended', 'missed')),
    created_at INTEGER NOT NULL,
    accepted_at INTEGER,
    ended_at INTEGER,
    duration_ms INTEGER,
    ended_by TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_calls_room ON calls(room_id, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_calls_status ON calls(status, created_at)',

  // ── 회원 탈퇴 · 30일 유예 · 복구 · 자동 파기 (migrations/0037_member_withdrawals.sql) ──
  `CREATE TABLE IF NOT EXISTS member_withdrawals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT,
    phone TEXT,
    name_masked TEXT NOT NULL DEFAULT '',
    phone_masked TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'admin', 'mail')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'restored', 'purged')),
    requested_at INTEGER NOT NULL,
    purge_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolved_by TEXT,
    note TEXT NOT NULL DEFAULT ''
  )`,
  'CREATE INDEX IF NOT EXISTS idx_member_withdrawals_status ON member_withdrawals(status, purge_at)',
  'CREATE INDEX IF NOT EXISTS idx_member_withdrawals_phone ON member_withdrawals(phone)',
  'CREATE INDEX IF NOT EXISTS idx_member_withdrawals_user ON member_withdrawals(user_id, requested_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_member_withdrawals_requested ON member_withdrawals(requested_at DESC)',
  `CREATE TABLE IF NOT EXISTS withdraw_tickets (
    ticket_hash TEXT PRIMARY KEY,
    withdrawal_id TEXT NOT NULL REFERENCES member_withdrawals(id) ON DELETE CASCADE,
    phone TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_withdraw_tickets_expires ON withdraw_tickets(expires_at)',

  // ── 소셜 로그인 (migrations/0024_oauth_social.sql · functions/_lib/oauth.ts) ──
  `CREATE TABLE IF NOT EXISTS oauth_identities (
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT,
    email_verified INTEGER NOT NULL DEFAULT 0,
    name TEXT,
    picture TEXT,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER NOT NULL,
    PRIMARY KEY (provider, subject)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_oauth_identities_user ON oauth_identities(user_id)',
  `CREATE TABLE IF NOT EXISTS oauth_tickets (
    ticket_hash TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    email TEXT,
    email_verified INTEGER NOT NULL DEFAULT 0,
    name TEXT,
    picture TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_oauth_tickets_expires ON oauth_tickets(expires_at)',

  // ── 개인 프로필 페이지 v2 (migrations/0038_profile_page_v2.sql) ──
  `CREATE TABLE IF NOT EXISTS user_profile_meta (
    user_id TEXT PRIMARY KEY,
    cover_url TEXT,
    headline TEXT NOT NULL DEFAULT '',
    specialties_json TEXT NOT NULL DEFAULT '[]',
    self_project_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS user_portfolio_items (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    caption TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  'CREATE INDEX IF NOT EXISTS idx_user_portfolio_items_user ON user_portfolio_items(user_id, deleted_at, sort_order, created_at DESC)',
];

/** 확장 스키마 보강 — 격리 프로세스당 한 번만 실제로 확인한다 */
export async function ensurePlatformSchema(db: D1Database): Promise<void> {
  if (ensured) return;
  try {
    await ensureColumns(db, 'users', [
      ['banned_at', 'INTEGER'],
      ['banned_until', 'INTEGER'],
      ['banned_reason', 'TEXT'],
      // 소셜 로그인 (migrations/0024) — 공급자가 검증한 이메일만 email_verified = 1
      ['email', 'TEXT'],
      ['email_verified', 'INTEGER'],
      // 회원 탈퇴 · 30일 유예 (migrations/0036)
      ['withdraw_status', 'TEXT'],
      ['withdrawn_at', 'INTEGER'],
      ['purge_at', 'INTEGER'],
      ['withdraw_reason', 'TEXT'],
      ['last_login_at', 'INTEGER'],
    ]);
    await ensureColumns(db, 'reports', [['evidence_url', 'TEXT']]);
    await ensureColumns(db, 'rooms', [
      ['cancelled_at', 'INTEGER'],
      ['cancel_kind', 'TEXT'],
      ['cancel_reason', 'TEXT'],
      ['cancelled_by', 'TEXT'],
    ]);
    await ensureColumns(db, 'applications', [['cancelled_at', 'INTEGER']]);
    await ensureColumns(db, 'jobs', [
      ['closed_notified_at', 'INTEGER'],
      // 2026-12-30 내 공고 관리 — 올린 사람이 삭제(소프트 삭제)한 시각
      ['deleted_at', 'INTEGER'],
    ]);
    // 커뮤니티 글 — 공정·중고장터 분류·가격, 신고 처리완료 숨김 (migrations/0020)
    await ensureColumns(db, 'community_posts', [
      ['process', 'TEXT'],
      ['market_category', 'TEXT'],
      ['price', 'INTEGER'],
      ['hidden_at', 'INTEGER'],
      ['hidden_report_id', 'TEXT'],
      // 2026-12-30 커뮤니티 8대 메뉴 — 익명 글 (현장톡 · 단가·일당 · 주의·미수금)
      ['anon', 'INTEGER NOT NULL DEFAULT 0'],
      // 2026-12-30 장터·나눔 거래완료 표시 시각 (NULL = 거래중)
      ['closed_at', 'INTEGER'],
    ]);
    // 구직글 — 신고 처리완료 숨김
    await ensureColumns(db, 'seeker_posts', [
      ['hidden_at', 'INTEGER'],
      ['hidden_report_id', 'TEXT'],
    ]);
    // 알림 — 누르면 열 앱 화면 경로 (migrations/0031)
    await ensureColumns(db, 'notices', [['link', 'TEXT']]);
    // 구직 제안 채팅 · 구직글 찜 (migrations/0033)
    await ensureColumns(db, 'rooms', [
      ['kind', "TEXT NOT NULL DEFAULT 'job'"],
      ['seeker_post_id', 'TEXT'],
    ]);
    await ensureColumns(db, 'applications', [['source', "TEXT NOT NULL DEFAULT 'apply'"]]);
    await ensureColumns(db, 'jobs', [['kind', "TEXT NOT NULL DEFAULT 'job'"]]);
    // 댓글 — 이미 만들어진 DB 에도 안전하게 (DDL 이 먼저 만들어도 무해)
    await ensureColumns(db, 'community_comments', [
      ['deleted_at', 'INTEGER'],
      ['hidden_at', 'INTEGER'],
      ['hidden_report_id', 'TEXT'],
    ]);

    for (const sql of DDL) {
      try {
        await db.prepare(sql).run();
      } catch {
        // 하나가 실패해도 나머지는 진행
      }
    }
    ensured = true;
  } catch {
    // 다음 요청에서 다시 시도
  }
}
