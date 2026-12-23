-- 역할 '양중' → '인부' 이름 변경 (기존 행 정리)
UPDATE users SET role = '인부' WHERE role = '양중';
UPDATE jobs SET role = REPLACE(role, '양중', '인부') WHERE role LIKE '%양중%';
UPDATE seeker_posts SET role = REPLACE(role, '양중', '인부') WHERE role LIKE '%양중%';
