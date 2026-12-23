-- 회원 유형: 작업자(시공) 외에 인테리어 업체·건축가/설계자·디자이너도 가입
ALTER TABLE users ADD COLUMN account_type TEXT NOT NULL DEFAULT '작업자';
