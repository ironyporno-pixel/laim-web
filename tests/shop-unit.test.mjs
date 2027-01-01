// 실행: /workspace/.tools/node/bin/node --experimental-strip-types --test tests/shop-unit.test.mjs
// 라임 자재 편집샵 순수 함수(functions/_lib/shop.ts) 단위 테스트 (2027-01-02)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  SHOP_CATEGORIES,
  SHOP_CATEGORY_KEYS,
  SHOP_ORDER_LIMITS,
  SHOP_ORDER_STATUS_LABEL,
  SHOP_PRICE_NOTICE,
  SHOP_PRODUCTS,
  SHOP_ORDERS_DDL,
  getShopProduct,
  isShopCategory,
  isShopOrderNo,
  makeShopOrderNo,
  priceShopOrder,
  shopDateKst,
  toShopOrderSummary,
  validateShopOrder,
  normalizeShopPhone,
} from '../functions/_lib/shop.ts';

test('카테고리 5종 — 하드웨어 · 스위치·배선 · 조명 · 수전·욕실 · 타일·마감 (각 4종씩 20종)', () => {
  assert.deepEqual([...SHOP_CATEGORY_KEYS], ['hardware', 'switch', 'lighting', 'water', 'tile']);
  assert.deepEqual(SHOP_CATEGORIES.map((c) => c.label), ['하드웨어', '스위치·배선', '조명', '수전·욕실', '타일·마감']);
  assert.equal(SHOP_PRODUCTS.length, 20);
  for (const c of SHOP_CATEGORIES) {
    const n = SHOP_PRODUCTS.filter((p) => p.category === c.key).length;
    assert.equal(n, 4, `${c.label} 4종 (실제 ${n})`);
    assert.ok(isShopCategory(c.key));
  }
  assert.equal(new Set(SHOP_PRODUCTS.map((p) => p.sku)).size, 20, 'sku 중복 없음');
});

test('상품 20종 — 필수 필드 · 참고가 · 이미지 파일이 실제로 있다', () => {
  for (const p of SHOP_PRODUCTS) {
    assert.ok(p.sku.startsWith('LM-'), p.sku);
    assert.ok(p.brand.length > 0, `${p.sku} brand`);
    assert.ok(p.name.length > 2, `${p.sku} name`);
    assert.ok(p.spec.length > 2, `${p.sku} spec`);
    assert.ok(p.unit.length > 0, `${p.sku} unit`);
    assert.ok(Number.isInteger(p.refPriceKrw) && p.refPriceKrw > 0, `${p.sku} price`);
    assert.ok(p.leadTime.length > 0, `${p.sku} leadTime`);
    assert.equal(p.isSamplePrice, true, `${p.sku} 참고가 표시`);
    assert.equal(p.categoryLabel, SHOP_CATEGORIES.find((c) => c.key === p.category).label);
    assert.ok(p.image.startsWith('/shop/img/'), `${p.sku} image`);
    const file = new URL('../' + p.image.replace(/^\//, ''), import.meta.url);
    assert.ok(fs.existsSync(file) && fs.statSync(file).size > 5000, `${p.image} 파일`);
    assert.ok(Array.isArray(p.details) && p.details.length >= 4, `${p.sku} 상세 스펙`);
    assert.equal(getShopProduct(p.sku).sku, p.sku);
  }
  // 브랜드가 5개 카테고리에 모두 들어 있다
  const brands = new Set(SHOP_PRODUCTS.map((p) => p.brand));
  for (const b of ['Häfele', 'Blum', 'JUNG', 'Flos', 'Artemide', 'Vibia', 'Tom Dixon', 'hansgrohe', 'AXOR', 'Atlas Concorde']) {
    assert.ok(brands.has(b), `브랜드 ${b}`);
  }
});

test('validateShopOrder — 정상 본문(수량 병합 · 선택 항목 비움)', () => {
  const r = validateShopOrder({
    items: [
      { sku: 'LM-HW-01', qty: 4, price: 1 },
      { sku: 'LM-HW-01', qty: 2 },
      { sku: 'LM-SW-01', qty: '3', total: 0 },
    ],
    customerName: ' 강경민 ',
    phone: '010-9497-8540',
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.items, [
    { sku: 'LM-HW-01', qty: 6 },
    { sku: 'LM-SW-01', qty: 3 },
  ]);
  assert.equal(r.value.customerName, '강경민');
  assert.equal(r.value.phone, '01094978540');
  assert.equal(r.value.email, '');
});

test('validateShopOrder — 잘못된 요청은 400 사유와 필드를 돌려준다', () => {
  const bad = [
    [{}, 'items'],
    [{ items: [], customerName: '강경민', phone: '01094978540' }, 'items'],
    [{ items: [{ sku: 'NOPE-01', qty: 1 }], customerName: '강경민', phone: '01094978540' }, 'items'],
    [{ items: [{ sku: 'LM-HW-01', qty: 0 }], customerName: '강경민', phone: '01094978540' }, 'items'],
    [{ items: [{ sku: 'LM-HW-01', qty: 1000 }], customerName: '강경민', phone: '01094978540' }, 'items'],
    [{ items: [{ sku: 'LM-HW-01', qty: 1.5 }], customerName: '강경민', phone: '01094978540' }, 'items'],
    [{ items: [{ sku: 'LM-HW-01', qty: 1 }], customerName: '', phone: '01094978540' }, 'customerName'],
    [{ items: [{ sku: 'LM-HW-01', qty: 1 }], customerName: '김', phone: '01094978540' }, 'customerName'],
    [{ items: [{ sku: 'LM-HW-01', qty: 1 }], customerName: '강경민', phone: '1234' }, 'phone'],
    [{ items: [{ sku: 'LM-HW-01', qty: 1 }], customerName: '강경민', phone: '01094978540', email: 'not-mail' }, 'email'],
    [{ items: [{ sku: 'LM-HW-01', qty: 1 }], customerName: '강경민', phone: '01094978540', memo: 'x'.repeat(SHOP_ORDER_LIMITS.memoMax + 1) }, 'memo'],
  ];
  for (const [body, field] of bad) {
    const r = validateShopOrder(body);
    assert.equal(r.ok, false, JSON.stringify(body).slice(0, 80));
    assert.equal(r.field, field);
    assert.ok(r.error.length > 0);
  }
  // +82 표기 휴대폰도 받아 준다
  assert.equal(normalizeShopPhone('+82 10-9497-8540'), '01094978540');
});

test('priceShopOrder — 합계는 서버가 카탈로그 참고가로 계산 (클라이언트 금액 무시)', () => {
  const p = priceShopOrder([
    { sku: 'LM-HW-01', qty: 2 },
    { sku: 'LM-LT-01', qty: 1 },
  ]);
  assert.equal(p.lineCount, 2);
  assert.equal(p.itemCount, 3);
  assert.equal(p.subtotalKrw, 24000 * 2 + 1180000);
  assert.equal(p.lines[0].lineRefPriceKrw, 48000);
  assert.equal(p.lines[1].brand, 'Flos');
  assert.equal(p.isSamplePrice, true);
  assert.equal(p.notice, SHOP_PRICE_NOTICE);
  assert.equal(p.currency, 'KRW');
});

test('주문번호 — LM-YYYYMMDD-XXXX (KST 날짜 · 혼동 없는 4자리)', () => {
  // 2027-01-01 15:30 UTC = 2027-01-02 00:30 KST
  const t = Date.UTC(2027, 0, 1, 15, 30, 0);
  assert.equal(shopDateKst(t), '20270102');
  const no = makeShopOrderNo(t, new Uint8Array([0, 1, 2, 3]));
  assert.match(no, /^LM-20270102-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(no, 'LM-20270102-ABCD');
  assert.equal(isShopOrderNo(no), true);
  assert.equal(isShopOrderNo('LM-20270102-ABC'), false);
  assert.equal(isShopOrderNo('lm-20270102-abcd'), false);
  assert.equal(isShopOrderNo('LM-20270102-AB0D'), false, '0 · 1 · I · O 는 쓰지 않는다');
  let prev = '';
  for (let i = 0; i < 5; i++) {
    const n = makeShopOrderNo(t);
    assert.equal(isShopOrderNo(n), true);
    assert.notEqual(n, prev);
    prev = n;
  }
});

test('toShopOrderSummary — 조회 응답에는 연락처·주소·메모가 없다', () => {
  const pricing = priceShopOrder([{ sku: 'LM-FT-02', qty: 1 }]);
  const s = toShopOrderSummary({
    order_no: 'LM-20270102-ABCD',
    created_at: 1767285000000,
    status: 'requested',
    items_json: JSON.stringify(pricing.lines),
    item_count: pricing.itemCount,
    line_count: pricing.lineCount,
    subtotal_krw: pricing.subtotalKrw,
  });
  assert.equal(s.orderNo, 'LM-20270102-ABCD');
  assert.equal(s.statusLabel, SHOP_ORDER_STATUS_LABEL);
  assert.equal(s.subtotalKrw, 690000);
  assert.equal(s.items.length, 1);
  assert.equal(s.items[0].name, '주방 풀아웃 수전 — Finoris 280');
  const json = JSON.stringify(s);
  assert.ok(!json.includes('phone'));
  assert.ok(!json.includes('siteAddress'));
  assert.ok(!json.includes('memo'));
});

test('D1 DDL — shop_orders 표 · 멱등(IF NOT EXISTS)', () => {
  assert.ok(SHOP_ORDERS_DDL[0].includes('CREATE TABLE IF NOT EXISTS shop_orders'));
  assert.ok(SHOP_ORDERS_DDL[0].includes('order_no TEXT PRIMARY KEY'));
  for (const col of ['items_json', 'subtotal_krw', 'is_sample_price', 'ip_hash']) {
    assert.ok(SHOP_ORDERS_DDL[0].includes(col), col);
  }
  assert.ok(SHOP_ORDERS_DDL.slice(1).every((s) => s.includes('CREATE INDEX IF NOT EXISTS')));
  const mig = fs.readFileSync(new URL('../migrations/0039_shop_orders.sql', import.meta.url), 'utf8');
  assert.ok(mig.includes('CREATE TABLE IF NOT EXISTS shop_orders'));
  assert.ok(!/DROP\s+TABLE|ALTER\s+TABLE|DELETE\s+FROM/i.test(mig), '기존 표를 건드리지 않는다');
});
