-- 견적서 공유 링크(고객에게 보내는 읽기 전용 견적서) 저장소.
-- 기존 테이블·데이터는 건드리지 않고 새 테이블만 추가한다.
--  · id            : 추측 불가능한 12자리 공유 id (링크의 ?id= 값)
--  · payload       : { v, quote, theme, contact } JSON — 발행한 견적 데이터 전체 + 디자인 템플릿(theme) + 상담 번호
--  · edit_key_hash : 같은 링크를 다시 발행(덮어쓰기)할 때 쓰는 비밀 키의 SHA-256 해시 (키 원문은 관리자 기기에만 보관)
--  · rev           : 갱신 횟수
--  · ip_hash       : 발행 요청 IP 의 해시 — 남용 방지 빈도 제한에만 사용(원래 IP 는 저장하지 않음)
CREATE TABLE IF NOT EXISTS quote_share (
  id TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  edit_key_hash TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quote_share_ip_created ON quote_share(ip_hash, created_at);
