-- 2027-01-02 (5차) 자재 편집샵 상품 Q&A — 질문 · 답변
--  · 질문: product_id(=상품 sku) · user_id · author_name · body · is_secret · status('open'|'answered') · created_at · deleted_at(숨김)
--  · 답변: question_id · author('admin'|'user') · author_name · body · created_at
--  · 비밀글(is_secret=1)은 글쓴이 본인과 관리자만 본다 — 공개 목록은 뺀다.
CREATE TABLE IF NOT EXISTS shop_qna_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  author_name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  is_secret INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered')),
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_shop_qna_product ON shop_qna_questions(product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_qna_status ON shop_qna_questions(status, created_at DESC);
CREATE TABLE IF NOT EXISTS shop_qna_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES shop_qna_questions(id) ON DELETE CASCADE,
  author TEXT NOT NULL DEFAULT 'admin' CHECK (author IN ('admin', 'user')),
  author_name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shop_qna_answers_question ON shop_qna_answers(question_id, created_at ASC);
