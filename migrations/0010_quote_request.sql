-- 견적서 공유 링크에서 고객이 보내는 상담 신청(함께 고민할 부분 메모 포함) 저장소.
--  · share_id  : 고객이 보고 있는 견적서의 공유 id (quote_share.id)
--  · ip_hash   : 신청한 기기 IP 의 해시 — 같은 견적서·같은 기기에서 다시 보내면 덮어쓰기 위함(원래 IP 는 저장하지 않음)
--  · payload   : { site, unit, customer, note, grade, gradeName, options, total, summary } JSON
CREATE TABLE IF NOT EXISTS quote_request (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  share_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_request_share_ip ON quote_request(share_id, ip_hash);
CREATE INDEX IF NOT EXISTS idx_quote_request_updated ON quote_request(updated_at);
