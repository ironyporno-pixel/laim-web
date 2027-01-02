-- 2027-01-02 자재 편집샵 주문 관리 — 상태 흐름 · 변경 기록 · 결제 자리 (0040)
--  · shop_orders 에 상태 변경 시각·사유와 토스페이먼츠 연동 자리(결제 없으면 'none')를 더한다.
--  · shop_order_events : 상태 변경 기록(누가·언제·무엇으로·사유) — 한 번 바꿀 때마다 한 줄.
--  · 기존 주문(0039)은 그대로 남고 새 컬럼은 기본값으로 채워진다. functions/_lib/shop.ts ensureShopSchema 와 같은 표.
ALTER TABLE shop_orders ADD COLUMN status_updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shop_orders ADD COLUMN status_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE shop_orders ADD COLUMN payment_key TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN payment_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shop_orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN paid_at INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS shop_order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL,
  from_status TEXT NOT NULL DEFAULT '',
  to_status TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  admin_id TEXT NOT NULL DEFAULT '',
  admin_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shop_order_events_order ON shop_order_events(order_no, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_orders_status ON shop_orders(status, created_at DESC);
