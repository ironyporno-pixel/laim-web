-- 실제 사용자가 seedc-% 글·댓글에 남긴 반응 (검증용)
--   걷어내기(clear-seed-community.sql) 뒤에는 seedc-% 대상 좋아요·찜·신고·댓글이 모두 사라져야 하고,
--   같은 실제 사용자가 실제 글(cp_local_real_001 · seed-post-001)에 남긴 반응은 남아 있어야 한다.
PRAGMA defer_foreign_keys = TRUE;
INSERT OR IGNORE INTO community_likes (post_id, user_id, created_at) VALUES ('seedc-post-001', 'u_local_real_001', (CAST(strftime('%s','now') AS INTEGER) * 1000 - 600000));
INSERT OR IGNORE INTO community_favorites (user_id, post_id, created_at) VALUES ('u_local_real_001', 'seedc-post-001', (CAST(strftime('%s','now') AS INTEGER) * 1000 - 600000));
INSERT OR IGNORE INTO reports (id, reporter_id, target_type, target_id, reason, detail, status, created_at)
VALUES ('rep_local_seedc_001', 'u_local_real_001', 'community', 'seedc-post-002', '기타', '걷어내기 확인용 신고', '접수', (CAST(strftime('%s','now') AS INTEGER) * 1000 - 600000));
INSERT OR IGNORE INTO reports (id, reporter_id, target_type, target_id, reason, detail, status, created_at)
VALUES ('rep_local_seedc_002', 'u_local_real_001', 'comment', 'seedc-cmt-001', '기타', '걷어내기 확인용 신고', '접수', (CAST(strftime('%s','now') AS INTEGER) * 1000 - 600000));
INSERT OR IGNORE INTO community_comments (id, post_id, author_id, body, created_at, deleted_at)
VALUES ('cc_local_real_seedc_001', 'seedc-post-003', 'u_local_real_001', '글 잘 봤습니다.', (CAST(strftime('%s','now') AS INTEGER) * 1000 - 300000), NULL);
