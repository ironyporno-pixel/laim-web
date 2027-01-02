-- 2027-01-02 자재 편집샵 상품 표(shop_products) · 입금 계좌 설정 표(shop_settings) — 모두 멱등(IF NOT EXISTS)
--  · shop_products : 상품 20종을 코드(functions/_lib/shop.ts)에서 이 표로 옮긴다 — 첫 조회 때 ensureShopProductsSeeded 가 시드로 채운다.
--                    관리자 콘솔 '자재 상품'에서 등록·수정·숨김(status='hidden') → GET /api/shop/products 가 바로 반영(앱 OTA 불필요).
--  · shop_settings : 입금 계좌(은행·계좌번호·예금주) — 관리자가 넣기 전까지 행이 없으면 빈 계좌로 동작한다(가짜 계좌 없음).
CREATE TABLE IF NOT EXISTS shop_products (
  sku TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  brand TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  spec TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '개',
  ref_price_krw INTEGER NOT NULL DEFAULT 0,
  lead_time TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  details_json TEXT NOT NULL DEFAULT '[]',
  options_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  is_sample_price INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_shop_products_sort ON shop_products(status, sort_order, sku);

CREATE TABLE IF NOT EXISTS shop_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  bank_name TEXT NOT NULL DEFAULT '',
  bank_account_number TEXT NOT NULL DEFAULT '',
  bank_account_holder TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
