-- 공개 프로필 API 검증용 최소 데이터 (공고 1 · 지원 1 · 채팅방 1 · 후기 1 · 구직글 1 · 커뮤니티 글 2)
PRAGMA defer_foreign_keys = TRUE;

INSERT OR IGNORE INTO jobs (id, owner_id, urgent, process, role, title, short_title, site, dong, lat, lng,
  start_date, period_days, time_range, pay_type, pay_amount, memo, image_key, status, created_at, kind)
VALUES ('job_test_001', 'seed-co-11', 0, '도배', '기공', '잠실 아파트 24평 도배', '잠실 24평 도배', '잠실 리센츠', '잠실동',
  37.5133, 127.1, '2027-01-05', 1, '08:00~17:00', '일당', 240000, '실크 도배 24평', NULL, '모집중', 1798000000000, 'job');

INSERT OR IGNORE INTO applications (id, job_id, applicant_id, message, available, status, created_at, source)
VALUES ('app_test_001', 'job_test_001', 'seed-u-21', '도배 8년차입니다.', '1/5 가능', '작업완료', 1798000100000, 'apply');

INSERT OR IGNORE INTO rooms (id, job_id, application_id, contractor_id, applicant_id, status, kind, created_at, updated_at)
VALUES ('room_test_001', 'job_test_001', 'app_test_001', 'seed-co-11', 'seed-u-21', '작업완료', 'job', 1798000200000, 1798000300000);

INSERT OR IGNORE INTO reviews (id, room_id, reviewer_id, reviewee_id, tags, delta, note, message_id, created_at)
VALUES ('rv_test_001', 'room_test_001', 'seed-co-11', 'seed-u-21', '["마감이 깔끔해요","시간 약속을 잘 지켜요"]', 1.5, '벽지 이음매가 깔끔했어요', NULL, 1798000300000);

INSERT OR IGNORE INTO seeker_posts (id, user_id, process, role, title, body, pay_type, pay_amount, available, created_at)
VALUES ('seek_test_001', 'seed-co-12', '도배', '기공', '도배·필름 팀 일감 구합니다', '송파·강남 도배·필름 현장 환영합니다.', '일당', 260000, '평일 가능', 1798000400000);

INSERT OR IGNORE INTO community_posts (id, author_id, cat, process, title, body, images_json, likes, created_at, anon)
VALUES ('cp_test_001', 'seed-u-24', 'tip', '페인트', '수성 도장 이음매 남는 이유', '롤러 이음 시간차를 두면 덜 보입니다.', '[]', 3, 1798000500000, 0);

INSERT OR IGNORE INTO community_posts (id, author_id, cat, process, title, body, images_json, likes, created_at, anon)
VALUES ('cp_test_002', 'seed-u-23', 'review', '디자인', '상가 현장 미수금 이야기', '정산이 늦어질 때 대처한 방법입니다.', '[]', 1, 1798000600000, 1);
