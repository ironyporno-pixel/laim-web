-- 2027-01-02 자재 편집샵 필수 기본기 6가지 (0043)
--  1) 배송비 · 무료배송 기준 — shop_orders(shipping_fee · total_krw) · shop_settings(shipping_fee · free_shipping_threshold, 기본 3,000원 · 100,000원 이상 무료)
--  2) 세금계산서 · 현금영수증 신청 — shop_orders(tax_type · tax_biz_no · tax_biz_name · tax_email · cash_identify · cash_usage)
--  3) 택배사 · 송장번호 — shop_orders(carrier · tracking_no · shipped_at) · 주문 상태에 'shipping'(배송 중) 추가
--  4) 품절 표시 — shop_products(is_sold_out)
--  5) 다른 기기 주문번호 조회(GET /api/shop/orders?orderNo=&phone=) · 6) 개인정보처리방침 보강은 코드만(표 변경 없음)
--  · 기존 주문은 그대로 남고 새 컬럼은 기본값으로 채워진다(옛 주문은 total_krw=0 → subtotal_krw 로 읽는다).
--  · functions/_lib/shop.ts SHOP_ORDERS_DDL · SHOP_PRODUCTS_DDL · SHOP_SETTINGS_DDL 과 같은 표(마이그레이션 전 DB 도 지연 생성으로 동작).
ALTER TABLE shop_orders ADD COLUMN shipping_fee INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shop_orders ADD COLUMN total_krw INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shop_orders ADD COLUMN tax_type TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN tax_biz_no TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN tax_biz_name TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN tax_email TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN cash_identify TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN cash_usage TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN carrier TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN tracking_no TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN shipped_at INTEGER NOT NULL DEFAULT 0;

ALTER TABLE shop_products ADD COLUMN is_sold_out INTEGER NOT NULL DEFAULT 0;

ALTER TABLE shop_settings ADD COLUMN shipping_fee INTEGER NOT NULL DEFAULT 3000;
ALTER TABLE shop_settings ADD COLUMN free_shipping_threshold INTEGER NOT NULL DEFAULT 100000;
