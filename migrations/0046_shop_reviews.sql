-- 2027-01-02 (6차) 자재 편집샵 시공 사진 리뷰
--  · 상품(product_id=sku) · 주문(order_id=주문번호)마다 리뷰 1건 (삭제 안 된 글 기준 부분 유니크)
--  · 작성 자격: 그 상품을 실제 주문하고 배송 완료(status='completed')된 주문의 주문자
--  · status: pending(승인 대기 · 기본) → published(승인 · 공개) / hidden(숨김). 공개 목록은 published 만.
CREATE TABLE IF NOT EXISTS shop_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  author_name TEXT NOT NULL DEFAULT '',
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT NOT NULL DEFAULT '',
  photo_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'hidden')),
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_reviews_order_product ON shop_reviews(order_id, product_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_shop_reviews_product ON shop_reviews(product_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_reviews_status ON shop_reviews(status, created_at DESC);
