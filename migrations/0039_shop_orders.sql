-- 2027-01-02 라임 프리미엄 자재 편집샵 — 주문/견적 요청 접수 (모두 멱등 IF NOT EXISTS)
--  · shop_orders : 주문/견적 요청 한 건 — 주문번호(LM-YYYYMMDD-XXXX)가 기본키
--  · 실제 결제(PG) 없음 · 모든 단가는 참고가(예시) · is_sample_price 는 항상 1
--  · 기존 테이블은 건드리지 않는다 — functions/_lib/shop.ts ensureShopSchema 의 DDL 도 같은 표를 지연 생성한다(마이그레이션 전 DB 도 동작).
CREATE TABLE IF NOT EXISTS shop_orders (
  order_no TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested',
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  company_name TEXT NOT NULL DEFAULT '',
  site_address TEXT NOT NULL DEFAULT '',
  memo TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  line_count INTEGER NOT NULL DEFAULT 0,
  subtotal_krw INTEGER NOT NULL DEFAULT 0,
  is_sample_price INTEGER NOT NULL DEFAULT 1,
  ip_hash TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_shop_orders_ip_created ON shop_orders(ip_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_shop_orders_created ON shop_orders(created_at DESC);
