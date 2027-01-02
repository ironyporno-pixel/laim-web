// 실행: /workspace/.tools/node/bin/node --experimental-strip-types --test tests/shop-qna-reviews-unit.test.mjs
// 상품 Q&A(5차) · 시공 사진 리뷰(6차) 순수 함수 단위 테스트 (2027-01-02)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  SHOP_QNA_LIMITS,
  cleanQnaText,
  maskQnaAuthor,
  toAdminQnaDto,
  toPublicQnaDto,
  toQnaAnswerDto,
} from '../functions/_lib/shopQna.ts';
import {
  SHOP_REVIEW_LIMITS,
  cleanReviewBody,
  maskReviewAuthor,
  orderHasSku,
  parseShopRating,
  reviewPhoneDigits,
  reviewPhoneMatches,
  shopRatingText,
  shopReviewSummary,
  toAdminReviewDto,
  toPublicReviewDto,
  validateReviewPhoto,
} from '../functions/_lib/shopReviews.ts';

test('Q&A — 글 다듬기 · 이름 가림 · 공개/관리자 DTO (비밀글은 공개에서 본문 숨김)', () => {
  assert.equal(cleanQnaText('  안녕\r\n하세요  ', 100), '안녕\n하세요');
  assert.equal(cleanQnaText('가'.repeat(600), SHOP_QNA_LIMITS.bodyMax), '가'.repeat(500));
  assert.equal(maskQnaAuthor('김구매'), '김○○');
  assert.equal(maskQnaAuthor('강경민대표님'), '강○○○');
  assert.equal(maskQnaAuthor(''), '현장인');
  assert.equal(maskQnaAuthor('김'), '김');
  const row = { id: 7, product_id: 'LM-HW-01', user_id: 'u1', author_name: '김구매', body: '재고 있나요?', is_secret: 0, status: 'answered', created_at: 1000, deleted_at: null };
  const ans = { id: 3, question_id: 7, author: 'admin', author_name: '테스트관리자', body: '네 있어요', created_at: 2000 };
  assert.deepEqual(toQnaAnswerDto(ans), { id: 3, author: 'admin', authorName: '테스트관리자', body: '네 있어요', createdAt: 2000 });
  const pub = toPublicQnaDto(row, [ans]);
  assert.equal(pub.authorName, '김○○');
  assert.equal(pub.status, 'answered');
  assert.equal(pub.answerCount, 1);
  assert.equal(pub.answers[0].body, '네 있어요');
  assert.equal(pub.secretHidden, false);
  assert.equal(pub.isSecret, false);
  // 비밀글 — 공개 DTO 는 본문·답변을 비운다
  const secret = toPublicQnaDto({ ...row, is_secret: 1, status: 'open' }, [ans], { secretHidden: true });
  assert.equal(secret.secretHidden, true);
  assert.equal(secret.body, '');
  assert.equal(secret.answerCount, 0);
  assert.deepEqual(secret.answers, []);
  assert.equal(secret.isSecret, true);
  // 관리자 DTO 는 원래 이름·본문 그대로
  const adm = toAdminQnaDto({ ...row, is_secret: 1 }, [ans]);
  assert.equal(adm.authorName, '김구매');
  assert.equal(adm.body, '재고 있나요?');
  assert.equal(adm.answers[0].author, 'admin');
  assert.equal(adm.deletedAt, 0);
});

test('리뷰 — 별점 · 평균 · 이름 가림 · 사진 검증', () => {
  assert.equal(parseShopRating(5), 5);
  assert.equal(parseShopRating('4'), 4);
  assert.equal(parseShopRating(0), 0);
  assert.equal(parseShopRating(6), 0);
  assert.equal(parseShopRating(3.7), 3);
  assert.equal(parseShopRating('abc'), 0);
  assert.deepEqual(shopReviewSummary([5, 3]), { average: 4, count: 2 });
  assert.deepEqual(shopReviewSummary([5, 4, 4]), { average: 4.3, count: 3 });
  assert.deepEqual(shopReviewSummary([5, 5, 4, 4, 4]), { average: 4.4, count: 5 });
  assert.deepEqual(shopReviewSummary([]), { average: 0, count: 0 });
  assert.deepEqual(shopReviewSummary([0, 9, 5]), { average: 5, count: 1 }, '범위 밖 별점은 뺀다');
  assert.equal(shopRatingText(4.5), '4.5');
  assert.equal(shopRatingText(5), '5.0');
  assert.equal(maskReviewAuthor('김구매'), '김○○');
  assert.equal(maskReviewAuthor('박다른'), '박○○');
  assert.equal(maskReviewAuthor(''), '현장인');

  const tiny = 'data:image/jpeg;base64,' + 'A'.repeat(40);
  assert.deepEqual(validateReviewPhoto(''), { ok: true, value: '' });
  assert.deepEqual(validateReviewPhoto(tiny), { ok: true, value: tiny });
  assert.deepEqual(validateReviewPhoto('https://laim.co.kr/shop/img/a.webp'), { ok: true, value: 'https://laim.co.kr/shop/img/a.webp' });
  assert.equal(validateReviewPhoto('http://insecure.example/a.jpg').ok, false, 'https 만');
  assert.equal(validateReviewPhoto('data:text/html;base64,AAAA').ok, false);
  assert.equal(validateReviewPhoto('data:image/jpeg;base64,' + 'A'.repeat(SHOP_REVIEW_LIMITS.photoMaxChars)).ok, false, '사진 글자 수 상한');
  assert.ok(validateReviewPhoto('data:image/jpeg;base64,' + 'A'.repeat(SHOP_REVIEW_LIMITS.photoMaxChars)).error.includes('너무 커요'));
  assert.equal(cleanReviewBody('  좋아요\r\n  잘 왔어요  '), '좋아요\n  잘 왔어요');
  assert.equal(cleanReviewBody('가'.repeat(600)).length, SHOP_REVIEW_LIMITS.bodyMax);
});

test('리뷰 — 공개/관리자 DTO · 주문 자격 도우미', () => {
  const row = { id: 4, product_id: 'LM-HW-01', order_id: 'LM-20270102-ABCD', user_id: 'u1', author_name: '김구매', rating: 5, body: '질감이 좋아요', photo_url: 'https://x/y.jpg', status: 'published', created_at: 1000, deleted_at: null };
  const pub = toPublicReviewDto(row);
  assert.equal(pub.authorName, '김○○');
  assert.equal(pub.verifiedPurchase, true);
  assert.equal(pub.rating, 5);
  assert.equal('orderId' in pub, false, '공개에는 주문번호 없음');
  assert.equal('order_id' in pub, false);
  const adm = toAdminReviewDto(row);
  assert.equal(adm.orderId, 'LM-20270102-ABCD');
  assert.equal(adm.statusLabel, '게시됨');
  assert.equal(adm.authorName, '김구매');

  const items = JSON.stringify([{ sku: 'LM-HW-01', qty: 2 }, { sku: 'lm-tl-01', qty: 1 }]);
  assert.equal(orderHasSku(items, 'LM-HW-01'), true);
  assert.equal(orderHasSku(items, 'LM-TL-01'), true, '대소문자 무시');
  assert.equal(orderHasSku(items, 'LM-SW-01'), false);
  assert.equal(orderHasSku('not json', 'LM-HW-01'), false);
  assert.equal(orderHasSku('[]', ''), false);

  assert.equal(reviewPhoneDigits('010-6666-0001'), '01066660001');
  assert.equal(reviewPhoneMatches('010-6666-0001', '01066660001'), true);
  assert.equal(reviewPhoneMatches('01066660001', '+82 10-6666-0001'), true);
  assert.equal(reviewPhoneMatches('010-6666-0001', '010-6666-0002'), false);
  assert.equal(reviewPhoneMatches('', '01066660001'), false);
});

test('005·6차 마이그레이션 · 콘솔 — 표·컬럼·탭 확인 (지우는 문 없음)', () => {
  const m45 = fs.readFileSync(new URL('../migrations/0045_shop_qna.sql', import.meta.url), 'utf8');
  for (const col of ['product_id', 'user_id', 'author_name', 'body', 'is_secret', "status TEXT NOT NULL DEFAULT 'open'", 'created_at', 'deleted_at', 'question_id', "author TEXT NOT NULL DEFAULT 'admin'", 'idx_shop_qna_product']) {
    assert.ok(m45.includes(col), `0045: ${col}`);
  }
  assert.ok(!/DROP\s+TABLE|DELETE\s+FROM/i.test(m45.replace(/^--.*$/gm, '')));
  const m46 = fs.readFileSync(new URL('../migrations/0046_shop_reviews.sql', import.meta.url), 'utf8');
  for (const col of ['product_id', 'order_id', 'user_id', 'author_name', 'rating', 'body', 'photo_url', "status TEXT NOT NULL DEFAULT 'pending'", 'created_at', 'deleted_at', 'idx_shop_reviews_product']) {
    assert.ok(m46.includes(col), `0046: ${col}`);
  }
  assert.ok(!/DROP\s+TABLE|DELETE\s+FROM/i.test(m46.replace(/^--.*$/gm, '')));
  const html = fs.readFileSync(new URL('../ops-k9m2/index.html', import.meta.url), 'utf8');
  for (const s of ['data-panel="shopqna"', 'data-panel="shopreviews"', 'shopQnaTabBadge', 'shopReviewTabBadge', 'loadShopQna', 'loadShopReviews', '/ops/shop/qna', '/ops/shop/reviews', 'data-qnaanswer', 'data-revact', 'qnaAdminAction', 'reviewAdminAction', '상품 정보(옵션 · 가격 · 배송비 · 반품 규정)에서 확인되는 내용만']) {
    assert.ok(html.includes(s), `console: ${s}`);
  }
});
