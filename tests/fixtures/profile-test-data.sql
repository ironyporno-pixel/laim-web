-- 공개 프로필 API 검증용 최소 데이터
--  · 공고 2(둘 다 모집중 · seed-co-11) · 구직글 3 · 커뮤니티 글 3(익명 1 포함) · 채팅방 3 · 후기 3
PRAGMA defer_foreign_keys = TRUE;

INSERT OR IGNORE INTO jobs (id, owner_id, urgent, process, role, title, short_title, site, dong, lat, lng,
  start_date, period_days, time_range, pay_type, pay_amount, memo, image_key, status, created_at, kind)
VALUES ('job_test_001', 'seed-co-11', 0, '도배', '기공', '잠실 아파트 24평 도배', '잠실 24평 도배', '잠실 리센츠', '잠실동',
  37.5133, 127.1, '2027-01-05', 1, '08:00~17:00', '일당', 240000, '실크 도배 24평', NULL, '모집중', 1798000000000, 'job');

INSERT OR IGNORE INTO jobs (id, owner_id, urgent, process, role, title, short_title, site, dong, lat, lng,
  start_date, period_days, time_range, pay_type, pay_amount, memo, image_key, status, created_at, kind)
VALUES ('job_test_002', 'seed-co-11', 0, '필름', '기공', '가락 상가 20평 도배·필름', '가락 20평 필름', '가락 시장 상가', '가락동',
  37.4954, 127.1189, '2027-01-07', 2, '08:00~17:00', '도급', 1500000, '주방 필름 + 벽 도배', NULL, '모집중', 1798000050000, 'job');

INSERT OR IGNORE INTO applications (id, job_id, applicant_id, message, available, status, created_at, source)
VALUES ('app_test_001', 'job_test_001', 'seed-u-21', '도배 8년차입니다.', '1/5 가능', '작업완료', 1798000100000, 'apply');
INSERT OR IGNORE INTO applications (id, job_id, applicant_id, message, available, status, created_at, source)
VALUES ('app_test_002', 'job_test_002', 'seed-u-21', '필름 시공도 자주 합니다.', '1/7 가능', '작업완료', 1798000120000, 'apply');
INSERT OR IGNORE INTO applications (id, job_id, applicant_id, message, available, status, created_at, source)
VALUES ('app_test_003', 'job_test_001', 'seed-u-22', '타일도 같이 가능합니다.', '1/5 가능', '작업완료', 1798000130000, 'apply');

INSERT OR IGNORE INTO rooms (id, job_id, application_id, contractor_id, applicant_id, status, kind, created_at, updated_at)
VALUES ('room_test_001', 'job_test_001', 'app_test_001', 'seed-co-11', 'seed-u-21', '작업완료', 'job', 1798000200000, 1798000300000);
INSERT OR IGNORE INTO rooms (id, job_id, application_id, contractor_id, applicant_id, status, kind, created_at, updated_at)
VALUES ('room_test_002', 'job_test_002', 'app_test_002', 'seed-co-11', 'seed-u-21', '작업완료', 'job', 1798000210000, 1798000310000);
INSERT OR IGNORE INTO rooms (id, job_id, application_id, contractor_id, applicant_id, status, kind, created_at, updated_at)
VALUES ('room_test_003', 'job_test_001', 'app_test_003', 'seed-co-11', 'seed-u-22', '작업완료', 'job', 1798000220000, 1798000320000);

INSERT OR IGNORE INTO reviews (id, room_id, reviewer_id, reviewee_id, tags, delta, note, message_id, created_at)
VALUES ('rv_test_001', 'room_test_001', 'seed-co-11', 'seed-u-21', '["마감이 깔끔해요","시간 약속을 잘 지켜요"]', 1.5, '벽지 이음매가 깔끔했어요', NULL, 1798000300000);
INSERT OR IGNORE INTO reviews (id, room_id, reviewer_id, reviewee_id, tags, delta, note, message_id, created_at)
VALUES ('rv_test_002', 'room_test_002', 'seed-co-11', 'seed-u-21', '["다시 부르고 싶어요","뒷정리가 좋아요"]', 1.2, '필름 재단이 정확했고 현장 정리도 좋았어요', NULL, 1798000310000);
INSERT OR IGNORE INTO reviews (id, room_id, reviewer_id, reviewee_id, tags, delta, note, message_id, created_at)
VALUES ('rv_test_003', 'room_test_003', 'seed-u-22', 'seed-co-11', '["현장 소통이 빨라요","시간 약속을 잘 지켜요"]', 1.0, '일정 안내가 정확했어요', NULL, 1798000320000);

INSERT OR IGNORE INTO seeker_posts (id, user_id, process, role, title, body, pay_type, pay_amount, available, created_at)
VALUES ('seek_test_001', 'seed-co-12', '도배', '기공', '도배·필름 팀 일감 구합니다', '송파·강남 도배·필름 현장 환영합니다.', '일당', 260000, '평일 가능', 1798000400000);
INSERT OR IGNORE INTO seeker_posts (id, user_id, process, role, title, body, pay_type, pay_amount, available, created_at)
VALUES ('seek_test_002', 'seed-u-21', '도배', '기공', '도배·필름 시공 들어갑니다', '잠실·송파·강동 도배·필름 현장 들어갑니다. 2인 팀 가능.', '일당', 250000, '이번 주 가능', 1798000410000);
INSERT OR IGNORE INTO seeker_posts (id, user_id, process, role, title, body, pay_type, pay_amount, available, created_at)
VALUES ('seek_test_003', 'seed-co-11', '목공', '기공', '목공·도배 팀원 상시 모집', '송파·강동 아파트 리모델링 함께할 기공분 상시 찾습니다.', '일당', 270000, '협의', 1798000420000);

INSERT OR IGNORE INTO community_posts (id, author_id, cat, process, title, body, images_json, likes, created_at, anon)
VALUES ('cp_test_001', 'seed-u-24', 'tip', '페인트', '수성 도장 이음매 남는 이유', '롤러 이음 시간차를 두면 덜 보입니다.', '[]', 3, 1798000500000, 0);
INSERT OR IGNORE INTO community_posts (id, author_id, cat, process, title, body, images_json, likes, created_at, anon)
VALUES ('cp_test_002', 'seed-u-23', 'review', '디자인', '상가 현장 미수금 이야기', '정산이 늦어질 때 대처한 방법입니다.', '[]', 1, 1798000600000, 1);
INSERT OR IGNORE INTO community_posts (id, author_id, cat, process, title, body, images_json, likes, created_at, anon)
VALUES ('cp_test_003', 'seed-u-21', 'review', '도배', '잠실 24평 도배 이틀 완료 후기', '실크 도배 24평 이틀에 끝냈습니다. 보양부터 정리까지 마쳤어요.', '[]', 5, 1798000700000, 0);
INSERT OR IGNORE INTO community_posts (id, author_id, cat, process, title, body, images_json, likes, created_at, anon)
VALUES ('cp_test_004', 'seed-co-11', 'promo', '목공', '송파·강동 아파트 리모델링 팀 소개', '목공·도배·타일·전기 팀을 운영합니다.', '[]', 4, 1798000800000, 0);
