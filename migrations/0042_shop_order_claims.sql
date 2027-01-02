-- 2027-01-02 자재 편집샵 주문 취소·반품·교환 요청 (0042)
--  · shop_order_claims : 고객이 접수한 취소 요청 · 반품 · 교환 요청 한 건씩
--      kind   = 'cancel'(취소 요청) | 'return'(반품 요청) | 'exchange'(교환 요청)
--      status = 'requested'(접수) → 'approved'(승인) / 'rejected'(거절) / 'completed'(처리 완료)
--  · 입금 전(접수·확인·입금대기) 주문의 고객 취소는 이 표를 쓰지 않고 주문을 바로 cancelled 로 바꾼다
--    (shop_order_events · admin_logs 에 기록한다).
--  · 모두 멱등(IF NOT EXISTS). functions/_lib/shop.ts SHOP_CLAIMS_DDL 과 같은 표다(마이그레이션 전 DB 도 지연 생성으로 동작).
CREATE TABLE IF NOT EXISTS shop_order_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'requested',
  admin_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_shop_order_claims_order ON shop_order_claims(order_no, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_order_claims_status ON shop_order_claims(status, created_at DESC);
