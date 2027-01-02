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
  csvSafeCell,
  toShopOrdersCsv,
  SHOP_ORDERS_CSV_HEADER,
} from '../functions/_lib/shop.ts';
import {
  SHOP_ALIMTALK_KINDS,
  buildShopAlimtalkMessage,
  resetShopAlimtalkDedupe,
  sendShopAlimtalk,
  shopAligoStatus,
} from '../functions/_lib/shopAlimtalk.ts';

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
  // 옵션을 안 보낸 구버전 본문 — 기본 옵션(각 그룹 첫 선택지)으로 채워진다 (호환)
  assert.deepEqual(r.value.items, [
    { sku: 'LM-HW-01', qty: 6, options: { finish: 'steel', size: '192' } },
    { sku: 'LM-SW-01', qty: 3, options: { color: 'alpine-white' } },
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
  // 새로 더하는 문은 CREATE INDEX IF NOT EXISTS · CREATE TABLE IF NOT EXISTS(shop_order_events) · ADD COLUMN(0040 새 컬럼)
  assert.ok(SHOP_ORDERS_DDL.slice(1).every((s) => /^(CREATE (INDEX|TABLE) IF NOT EXISTS|ALTER TABLE shop_orders ADD COLUMN)/.test(s)));
  assert.ok(!SHOP_ORDERS_DDL.some((s) => /DROP\s+TABLE|DELETE\s+FROM/i.test(s)));
  const mig = fs.readFileSync(new URL('../migrations/0039_shop_orders.sql', import.meta.url), 'utf8');
  assert.ok(mig.includes('CREATE TABLE IF NOT EXISTS shop_orders'));
  assert.ok(!/DROP\s+TABLE|ALTER\s+TABLE|DELETE\s+FROM/i.test(mig), '기존 표를 건드리지 않는다');
  const mig40 = fs.readFileSync(new URL('../migrations/0040_shop_order_status.sql', import.meta.url), 'utf8');
  assert.ok(mig40.includes('CREATE TABLE IF NOT EXISTS shop_order_events'));
  for (const col of ['status_updated_at', 'status_reason', 'payment_status', 'paid_at']) assert.ok(mig40.includes(col), col);
});


/* ───────────── 옵션 · 추가금 · 상태 흐름 · 매출 요약 (2027-01-02) ───────────── */

import {
  SHOP_ORDER_STATUSES,
  SHOP_ORDER_STATUS_META,
  SHOP_REVENUE_STATUSES,
  formatShopOptionsText,
  isShopOrderStatus,
  resolveShopOptions,
  shopDefaultOptions,
  shopLineOptionKey,
  shopOrderNextStatuses,
  shopOrderStatusLabel,
  shopSalesBounds,
  summarizeShopSales,
  toAdminShopOrder,
} from '../functions/_lib/shop.ts';

test('옵션 — 선택 그룹이 의미 있는 상품에만 붙는다 (20종 중 12종 · 8종은 옵션 없음)', () => {
  const withOpts = SHOP_PRODUCTS.filter((p) => p.options.length > 0);
  assert.equal(withOpts.length, 12, `옵션 상품 ${withOpts.length}`);
  for (const p of SHOP_PRODUCTS) {
    assert.ok(Array.isArray(p.options), `${p.sku} options 배열`);
    for (const g of p.options) {
      assert.ok(g.id && g.label, `${p.sku} 그룹 id/label`);
      assert.ok(g.choices.length >= 2, `${p.sku}.${g.id} 선택지 2개 이상`);
      assert.equal(new Set(g.choices.map((c) => c.id)).size, g.choices.length, `${p.sku}.${g.id} 선택지 id 중복 없음`);
      assert.equal(g.choices[0].priceDeltaKrw, 0, `${p.sku}.${g.id} 첫 선택지(기본)는 추가금 0`);
      for (const c of g.choices) {
        assert.ok(Number.isInteger(c.priceDeltaKrw) && c.priceDeltaKrw >= 0, `${p.sku}.${g.id}.${c.id} 추가금 0 이상`);
      }
    }
    assert.equal(new Set(p.options.map((g) => g.id)).size, p.options.length, `${p.sku} 그룹 id 중복 없음`);
  }
  // 타일 4종은 옵션 없이도 동작
  for (const sku of ['LM-TL-01', 'LM-TL-02', 'LM-TL-03', 'LM-TL-04']) assert.equal(getShopProduct(sku).options.length, 0);
  // 손잡이 — 마감 3 · 규격 2
  const hw01 = getShopProduct('LM-HW-01');
  assert.deepEqual(hw01.options.map((g) => g.id), ['finish', 'size']);
  assert.deepEqual(hw01.options[0].choices.map((c) => c.label), ['브러시드 스테인리스', '무광 블랙', '브러시드 브라스']);
});

test('resolveShopOptions — 기본값 · 추가금 · 모르는 옵션 거절', () => {
  const p = getShopProduct('LM-FT-01'); // 마감(크롬 0 / 매트 블랙 +45,000 / 브라스 +70,000) · 주둥이(160 0 / 200 +35,000)
  assert.deepEqual(shopDefaultOptions(p), { finish: 'chrome', spout: '160' });
  const d = resolveShopOptions(p, undefined);
  assert.equal(d.ok, true);
  assert.equal(d.deltaKrw, 0);
  assert.equal(d.groups.length, 2);
  const hi = resolveShopOptions(p, { finish: 'matte-black', spout: '200' });
  assert.equal(hi.ok, true);
  assert.equal(hi.deltaKrw, 80000);
  // 금액을 옵션인 척 보내면 모르는 옵션으로 거절된다 (금액은 선택지가 아니다)
  assert.equal(resolveShopOptions(p, { priceDeltaKrw: '0' }).ok, false);
  assert.equal(formatShopOptionsText(hi.groups), '마감: 매트 블랙 (+45,000원) · 주둥이 길이: 200mm (+35,000원)');
  const part = resolveShopOptions(p, { finish: 'brass' });
  assert.equal(part.ok, true);
  assert.equal(part.selection.spout, '160', '빠진 그룹은 기본값');
  assert.equal(part.deltaKrw, 70000);
  const badGroup = resolveShopOptions(p, { color: 'red' });
  assert.equal(badGroup.ok, false);
  const badChoice = resolveShopOptions(p, { finish: 'gold' });
  assert.equal(badChoice.ok, false);
  assert.equal(resolveShopOptions(p, ['chrome']).ok, false);
  // 옵션 없는 상품 — 보낸 옵션은 모두 모르는 옵션
  const tile = getShopProduct('LM-TL-01');
  assert.equal(resolveShopOptions(tile, { finish: 'chrome' }).ok, false);
  assert.equal(resolveShopOptions(tile, undefined).deltaKrw, 0);
});

test('priceShopOrder — 옵션 추가금이 단가·줄 금액·합계에 반영된다', () => {
  const pr = priceShopOrder([
    { sku: 'LM-FT-01', qty: 2, options: { finish: 'matte-black', spout: '200' } },
    { sku: 'LM-HW-01', qty: 3, options: { finish: 'brass', size: '192' } },
    { sku: 'LM-TL-01', qty: 4 },
  ]);
  // 620,000 + 80,000 = 700,000 × 2 = 1,400,000
  assert.equal(pr.lines[0].unitRefPriceKrw, 700000);
  assert.equal(pr.lines[0].lineRefPriceKrw, 1400000);
  assert.equal(pr.lines[0].unitOptionDeltaKrw, 80000);
  assert.equal(pr.lines[0].optionsText, '마감: 매트 블랙 (+45,000원) · 주둥이 길이: 200mm (+35,000원)');
  assert.equal(pr.lines[0].options.length, 2);
  // 24,000 + 6,000 = 30,000 × 3 = 90,000
  assert.equal(pr.lines[1].unitRefPriceKrw, 30000);
  assert.equal(pr.lines[1].lineRefPriceKrw, 90000);
  // 타일은 옵션 없음
  assert.equal(pr.lines[2].options.length, 0);
  assert.equal(pr.lines[2].optionsText, '');
  assert.equal(pr.subtotalKrw, 1400000 + 90000 + 136000);
  assert.equal(pr.itemCount, 9);
});

test('validateShopOrder — 같은 SKU 라도 옵션이 다르면 별도 줄 · 같으면 합친다 · 모르는 옵션 400', () => {
  const base = { customerName: '강경민', phone: '010-9497-8540' };
  const r = validateShopOrder({
    ...base,
    items: [
      { sku: 'LM-HW-01', qty: 1, options: { finish: 'matte-black', size: '192' } },
      { sku: 'LM-HW-01', qty: 2, options: { finish: 'matte-black', size: '192' } },
      { sku: 'LM-HW-01', qty: 1, options: { size: '192', finish: 'steel' } },
      { sku: 'LM-HW-01', qty: 1 }, // 기본값 = steel/192 → 위 줄과 합쳐진다
    ],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.items, [
    { sku: 'LM-HW-01', qty: 3, options: { finish: 'matte-black', size: '192' } },
    { sku: 'LM-HW-01', qty: 2, options: { finish: 'steel', size: '192' } },
  ]);
  const bad = validateShopOrder({ ...base, items: [{ sku: 'LM-HW-01', qty: 1, options: { finish: 'gold' } }] });
  assert.equal(bad.ok, false);
  assert.equal(bad.field, 'items');
  const bad2 = validateShopOrder({ ...base, items: [{ sku: 'LM-HW-02', qty: 1, options: { finish: 'steel' } }] });
  assert.equal(bad2.ok, false, '옵션 없는 상품(경첩)에 옵션을 보내면 거절');
});

test('주문 요약·관리자 DTO — 옵션 글자가 들어가고 상태 라벨이 상태를 따른다', () => {
  const pricing = priceShopOrder([{ sku: 'LM-HW-01', qty: 2, options: { finish: 'matte-black', size: '192' } }]);
  const itemsJson = JSON.stringify(pricing.lines);
  const row = {
    order_no: 'LM-20270102-ABCD',
    created_at: 1767285000000,
    status: 'paid',
    items_json: itemsJson,
    item_count: 2,
    line_count: 1,
    subtotal_krw: pricing.subtotalKrw,
    customer_name: '강경민',
    phone: '01094978540',
    email: '',
    company_name: '수공간',
    site_address: '서울',
    memo: '빠른 배송',
    is_sample_price: 1,
    ip_hash: 'x',
    status_updated_at: 1767286000000,
    status_reason: '계좌 입금 확인',
  };
  const s = toShopOrderSummary(row);
  assert.equal(s.statusLabel, SHOP_ORDER_STATUS_META.paid.label);
  assert.equal(s.items[0].optionsText, '마감: 무광 블랙 (+2,000원) · 규격: 192mm (센터 160mm)');
  assert.equal(s.items[0].options.length, 2);
  assert.ok(!JSON.stringify(s).includes('01094978540'));
  const a = toAdminShopOrder(row);
  assert.equal(a.customerName, '강경민');
  assert.equal(a.phone, '01094978540');
  assert.equal(a.isRevenue, true);
  assert.equal(a.subtotalKrw, 52000);
  assert.deepEqual(a.nextStatuses, ['ordered', 'cancelled']);
  const legacy = toShopOrderSummary({
    order_no: 'LM-20270102-ABCD', created_at: 1, status: 'requested',
    items_json: JSON.stringify([{ sku: 'LM-TL-01', qty: 1, brand: 'Atlas Concorde', name: '포세린', qty: 1 }]),
    item_count: 1, line_count: 1, subtotal_krw: 34000,
  });
  assert.equal(legacy.items[0].optionsText, '');
  assert.equal(legacy.items[0].options.length, 0);
});

test('상태 흐름 — 접수 → 확인 → 입금대기 → 입금확인 → 발주 → 배송 중 → 완료 / 취소', () => {
  assert.deepEqual([...SHOP_ORDER_STATUSES], ['requested', 'confirmed', 'awaiting_payment', 'paid', 'ordered', 'shipping', 'completed', 'cancelled']);
  assert.deepEqual(shopOrderNextStatuses('requested'), ['confirmed', 'cancelled']);
  assert.deepEqual(shopOrderNextStatuses('confirmed'), ['awaiting_payment', 'cancelled']);
  assert.deepEqual(shopOrderNextStatuses('awaiting_payment'), ['paid', 'cancelled']);
  assert.deepEqual(shopOrderNextStatuses('paid'), ['ordered', 'cancelled']);
  assert.deepEqual(shopOrderNextStatuses('ordered'), ['shipping', 'cancelled']);
  assert.deepEqual(shopOrderNextStatuses('shipping'), ['completed', 'cancelled']);
  assert.deepEqual(shopOrderNextStatuses('completed'), []);
  assert.deepEqual(shopOrderNextStatuses('cancelled'), []);
  assert.ok(isShopOrderStatus('paid') && isShopOrderStatus('shipping') && !isShopOrderStatus('shipped'));
  assert.equal(shopOrderStatusLabel('shipping'), '배송 중');
  assert.deepEqual([...SHOP_REVENUE_STATUSES], ['paid', 'ordered', 'shipping', 'completed']);
  assert.equal(shopOrderStatusLabel('requested'), SHOP_ORDER_STATUS_LABEL);
  assert.equal(shopOrderStatusLabel('weird'), SHOP_ORDER_STATUS_LABEL);
});

test('매출 요약 — 입금확인 이상만 매출 · 오늘/이번 주/이번 달 경계(KST)', () => {
  // 2027-01-02(토) 11:00 KST = 2027-01-02T02:00:00Z
  const now = Date.UTC(2027, 0, 2, 2, 0, 0);
  const b = shopSalesBounds(now);
  assert.equal(b.dayStart, Date.UTC(2027, 0, 1, 15, 0, 0), 'KST 1/2 00:00');
  assert.equal(b.weekStart, Date.UTC(2026, 11, 27, 15, 0, 0), 'KST 월요일 12/28 00:00');
  assert.equal(b.monthStart, Date.UTC(2026, 11, 31, 15, 0, 0), 'KST 1/1 00:00');
  const H = 3600_000;
  const rows = [
    { created_at: now - 1 * H, status: 'requested', subtotal_krw: 100000 }, // 오늘(01:00 KST) · 접수
    { created_at: now - 2 * H, status: 'cancelled', subtotal_krw: 50000 }, // 오늘(00:30 KST) · 취소 (매출 아님)
    { created_at: now - 3 * H, status: 'paid', subtotal_krw: 200000 }, // 오늘(23:30 KST 1/1 → 11:00 KST 1/2 기준 3시간 전 = 08:00 KST) · 입금 확인 (매출)
    { created_at: now - 20 * H, status: 'completed', subtotal_krw: 300000 }, // 어제(이번 주·이번 달) · 완료 (매출)
    { created_at: now - 24 * 40 * H, status: 'ordered', subtotal_krw: 400000 }, // 지난달 이전 (전체에만)
  ];
  const s = summarizeShopSales(rows, now);
  assert.equal(s.today.orderCount, 3);
  assert.equal(s.today.orderAmountKrw, 350000);
  assert.equal(s.today.revenueCount, 1);
  assert.equal(s.today.revenueKrw, 200000);
  assert.equal(s.week.orderCount, 4);
  assert.equal(s.week.revenueKrw, 500000);
  assert.equal(s.month.orderCount, 4);
  assert.equal(s.month.revenueKrw, 500000);
  assert.equal(s.totalOrders, 5);
  assert.equal(s.totalRevenueKrw, 900000);
  const paid = s.byStatus.find((x) => x.status === 'paid');
  assert.equal(paid.count, 1);
  assert.equal(paid.amountKrw, 200000);
  assert.equal(paid.isRevenue, true);
  const cancelled = s.byStatus.find((x) => x.status === 'cancelled');
  assert.equal(cancelled.isRevenue, false);
  assert.equal(s.byStatus.length, 8, 'shipping 추가');
  const ship = s.byStatus.find((x) => x.status === 'shipping');
  assert.equal(ship.isRevenue, true, '배송 중도 매출(입금 확인 이상)');
  assert.equal(summarizeShopSales([], now).today.revenueKrw, 0, '주문이 없으면 0');
  assert.ok(s.rule.includes('입금 확인'));
  assert.ok(!/수수료.*원/.test(s.rule), '수수료 추정치 없음');
});

test('shopLineOptionKey — 옵션 다르면 다른 키 · 없으면 SKU 그대로', () => {
  assert.equal(shopLineOptionKey('LM-HW-01'), 'LM-HW-01');
  assert.equal(shopLineOptionKey('LM-HW-01', {}), 'LM-HW-01');
  assert.equal(shopLineOptionKey('LM-HW-01', { size: '192', finish: 'steel' }), 'LM-HW-01#finish=steel&size=192');
  assert.notEqual(
    shopLineOptionKey('LM-HW-01', { finish: 'steel', size: '192' }),
    shopLineOptionKey('LM-HW-01', { finish: 'matte-black', size: '192' }),
  );
});

/* ───────────── 주문 취소 · 반품/교환 요청 (2027-01-02 · 0042) ───────────── */
import {
  SHOP_CLAIM_KINDS,
  SHOP_CLAIM_KIND_LABEL,
  SHOP_CLAIM_STATUSES,
  SHOP_CLAIM_STATUS_LABEL,
  SHOP_CLAIM_REASONS,
  SHOP_CLAIM_CANCEL_BLOCKED_MESSAGE,
  SHOP_CLAIM_LIMITS,
  SHOP_CLAIMS_DDL,
  shopDirectCancelAllowed,
  shopClaimAllowedKinds,
  shopClaimNextStatuses,
  shopClaimKindLabel,
  shopClaimStatusLabel,
  shopPhoneMatches,
  validateShopDirectCancel,
  validateShopClaimInput,
  toShopClaim,
  toShopClaimSummary,
} from '../functions/_lib/shop.ts';

test('취소·반품·교환 요청 — 종류 · 상태 · 사유 목록', () => {
  assert.deepEqual([...SHOP_CLAIM_KINDS], ['cancel', 'return', 'exchange']);
  assert.deepEqual(SHOP_CLAIM_KIND_LABEL, { cancel: '취소 요청', return: '반품 요청', exchange: '교환 요청' });
  assert.deepEqual([...SHOP_CLAIM_STATUSES], ['requested', 'approved', 'rejected', 'completed']);
  assert.deepEqual(SHOP_CLAIM_STATUS_LABEL, { requested: '접수됨', approved: '승인됨', rejected: '거절됨', completed: '처리 완료' });
  assert.deepEqual([...SHOP_CLAIM_REASONS], ['단순 변심', '옵션·수량 변경', '배송 지연', '상품 파손·하자', '오배송', '기타']);
  assert.equal(shopClaimKindLabel('return'), '반품 요청');
  assert.equal(shopClaimKindLabel('nope'), '');
  assert.equal(shopClaimStatusLabel('approved'), '승인됨');
  assert.equal(SHOP_CLAIM_LIMITS.detailMax, 500);
  assert.ok(SHOP_CLAIM_CANCEL_BLOCKED_MESSAGE.includes('입금 확인·발주 이후에는 취소 요청 또는 반품/교환'));
});

test('상태별 허용 — 입금 전 직접 취소 · paid/ordered 취소 요청 · completed 반품/교환', () => {
  assert.equal(shopDirectCancelAllowed('requested'), true);
  assert.equal(shopDirectCancelAllowed('confirmed'), true);
  assert.equal(shopDirectCancelAllowed('awaiting_payment'), true);
  for (const st of ['paid', 'ordered', 'completed', 'cancelled', 'weird']) assert.equal(shopDirectCancelAllowed(st), false, st);
  assert.deepEqual(shopClaimAllowedKinds('paid'), ['cancel']);
  assert.deepEqual(shopClaimAllowedKinds('ordered'), ['cancel']);
  assert.deepEqual(shopClaimAllowedKinds('completed'), ['return', 'exchange']);
  for (const st of ['requested', 'confirmed', 'awaiting_payment', 'cancelled']) assert.deepEqual(shopClaimAllowedKinds(st), [], st);
  assert.deepEqual(shopClaimNextStatuses('requested'), ['approved', 'rejected']);
  assert.deepEqual(shopClaimNextStatuses('approved'), ['completed']);
  assert.deepEqual(shopClaimNextStatuses('rejected'), []);
  assert.deepEqual(shopClaimNextStatuses('completed'), []);
});

test('shopPhoneMatches — 전체 번호 · +82 · 뒷자리 4자리만 통과', () => {
  assert.equal(shopPhoneMatches('01094978540', '010-9497-8540'), true);
  assert.equal(shopPhoneMatches('01094978540', '+82 10-9497-8540'), true);
  assert.equal(shopPhoneMatches('01094978540', '8540'), true);
  assert.equal(shopPhoneMatches('01094978540', '01094978541'), false);
  assert.equal(shopPhoneMatches('01094978540', '8541'), false);
  assert.equal(shopPhoneMatches('01094978540', ''), false);
  assert.equal(shopPhoneMatches('', '8540'), false);
});

test('validateShopDirectCancel — 휴대폰 필수 · 사유 선택(40자)', () => {
  const ok = validateShopDirectCancel({ phone: '010-9497-8540' });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.reason, '');
  const withReason = validateShopDirectCancel({ phone: '8540', reason: '  단순 변심  ' });
  assert.equal(withReason.ok, true);
  assert.equal(withReason.value.reason, '단순 변심');
  const noPhone = validateShopDirectCancel({});
  assert.equal(noPhone.ok, false);
  assert.equal(noPhone.field, 'phone');
  const shortPhone = validateShopDirectCancel({ phone: '12' });
  assert.equal(shortPhone.ok, false);
  const longReason = validateShopDirectCancel({ phone: '8540', reason: 'x'.repeat(41) });
  assert.equal(longReason.ok, false);
  assert.equal(longReason.field, 'reason');
});

test('validateShopClaimInput — 종류 · 사유(목록 필수) · 상세 500자 · 휴대폰', () => {
  const base = { kind: 'return', reason: '단순 변심', detail: '포장 그대로예요', phone: '01094978540' };
  const ok = validateShopClaimInput(base);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, base);
  assert.equal(validateShopClaimInput({ ...base, kind: 'refund' }).field, 'kind');
  assert.equal(validateShopClaimInput({ ...base, reason: '' }).field, 'reason');
  assert.equal(validateShopClaimInput({ ...base, reason: '그냥요' }).field, 'reason');
  assert.equal(validateShopClaimInput({ ...base, detail: 'x'.repeat(501) }).field, 'detail');
  assert.equal(validateShopClaimInput({ ...base, detail: 'x'.repeat(500) }).ok, true);
  assert.equal(validateShopClaimInput({ ...base, phone: '' }).field, 'phone');
  assert.equal(validateShopClaimInput({ ...base, kind: 'cancel' }).ok, true);
  assert.equal(validateShopClaimInput({ ...base, kind: 'exchange' }).ok, true);
});

test('toShopClaim · toShopClaimSummary — 요약에 개인정보 없음 · 주문 요약에 최신 요청', () => {
  const row = {
    id: 7, order_no: 'LM-20270102-ABCD', kind: 'exchange', reason: '배송 지연', detail: '다른 색으로',
    status: 'requested', admin_note: '', created_at: 1000, updated_at: 1000,
  };
  const full = toShopClaim(row);
  assert.equal(full.kindLabel, '교환 요청');
  assert.equal(full.statusLabel, '접수됨');
  assert.equal(full.statusAdminLabel, '접수');
  assert.equal(full.detail, '다른 색으로');
  assert.deepEqual(full.nextStatuses, ['approved', 'rejected']);
  const sum = toShopClaimSummary(row);
  assert.equal(sum.kindLabel, '교환 요청');
  assert.equal('detail' in sum, false);
  assert.equal('adminNote' in sum, false);
  const order = toShopOrderSummary(
    { order_no: 'LM-20270102-ABCD', created_at: 1, status: 'completed', items_json: '[]', item_count: 1, line_count: 1, subtotal_krw: 34000 },
    row,
  );
  assert.equal(order.claim.kind, 'exchange');
  assert.equal(order.claim.reason, '배송 지연');
  assert.equal(order.claim.createdAt, 1000);
  const noClaim = toShopOrderSummary(
    { order_no: 'LM-20270102-ABCD', created_at: 1, status: 'requested', items_json: '[]', item_count: 1, line_count: 1, subtotal_krw: 34000 },
  );
  assert.equal(noClaim.claim, null);
});

test('0042 마이그레이션 · SHOP_CLAIMS_DDL — 멱등 · 지우는 문 없음', () => {
  assert.ok(SHOP_CLAIMS_DDL[0].includes('CREATE TABLE IF NOT EXISTS shop_order_claims'));
  assert.ok(SHOP_CLAIMS_DDL.slice(1).every((s) => s.includes('CREATE INDEX IF NOT EXISTS')));
  assert.ok(!SHOP_CLAIMS_DDL.some((s) => /DROP\s+TABLE|DELETE\s+FROM/i.test(s)));
  const mig = fs.readFileSync(new URL('../migrations/0042_shop_order_claims.sql', import.meta.url), 'utf8');
  assert.ok(mig.includes('CREATE TABLE IF NOT EXISTS shop_order_claims'));
  for (const col of ['order_no', 'kind', 'reason', 'detail', 'status', 'admin_note', 'created_at', 'updated_at']) assert.ok(mig.includes(col), col);
  assert.ok(!/DROP\s+TABLE|DELETE\s+FROM/i.test(mig.replace(/^--.*$/gm, '')));
});

test('CSV 칸 — 수식 인젝션 방지(= + - @ 앞에 작은따옴표) · 쉼표·따옴표 감싸기 · 줄바꿈 접기', () => {
  assert.equal(csvSafeCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvSafeCell('+1+2'), "'+1+2");
  assert.equal(csvSafeCell('-2+3'), "'-2+3");
  assert.equal(csvSafeCell('@cmd'), "'@cmd");
  assert.equal(csvSafeCell('  =1'), "'=1", '앞 공백을 지운 뒤에도 수식이면 막는다');
  assert.equal(csvSafeCell('010-1234-5678'), '010-1234-5678', '전화번호의 하이픈은 건드리지 않는다');
  assert.equal(csvSafeCell(48000), '48000');
  assert.equal(csvSafeCell('a,b'), '"a,b"');
  assert.equal(csvSafeCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvSafeCell('line1\nline2'), 'line1 line2');
  assert.equal(csvSafeCell('line1\r\nline2'), 'line1 line2');
  assert.equal(csvSafeCell(null), '');
  assert.equal(csvSafeCell('=1,2'), '"\'=1,2"');
});

test('주문 CSV — BOM · 헤더 18칸 · 금액 · 증빙 · 배송 · 최신 클레임 · 수식 차단', () => {
  assert.equal(SHOP_ORDERS_CSV_HEADER.length, 18);
  const row = {
    order_no: 'LM-20270102-CSVX',
    created_at: Date.UTC(2027, 0, 2, 3, 40), // 12:40 KST
    status: 'shipping',
    customer_name: '=HYPERLINK("http://evil")',
    phone: '010-7777-0001',
    email: 'a@b.co',
    company_name: '수공간',
    site_address: '[04634] 서울시 중랑구 용마산로 670 3층',
    memo: '@cmd\n둘째 줄',
    items_json: JSON.stringify([{ sku: 'LM-HW-01', name: '가구 손잡이', qty: 2, optionsText: '마감: 무광 블랙' }]),
    item_count: 2,
    line_count: 1,
    subtotal_krw: 48000,
    shipping_fee: 3000,
    total_krw: 51000,
    tax_type: 'tax_invoice',
    tax_biz_no: '1234567890',
    tax_biz_name: '수공간',
    tax_email: 'tax@laim.co.kr',
    cash_identify: '',
    cash_usage: '',
    carrier: 'cj',
    tracking_no: '1234-5678-9012',
    shipped_at: 1,
  };
  const claims = new Map([
    ['LM-20270102-CSVX', [{ id: 1, order_no: 'LM-20270102-CSVX', kind: 'return', reason: '상품 파손·하자', detail: '', status: 'requested', admin_note: '', created_at: 1, updated_at: 1 }]],
  ]);
  const csv = toShopOrdersCsv([row], claims);
  assert.equal(csv.charCodeAt(0), 0xfeff, 'UTF-8 BOM');
  const lines = csv.slice(1).split('\r\n').filter(Boolean);
  assert.equal(lines.length, 2, '헤더 + 1행');
  assert.equal(lines[0], SHOP_ORDERS_CSV_HEADER.join(','));
  assert.ok(lines[1].includes("'=HYPERLINK"), '이름 수식 차단');
  assert.ok(!lines[1].includes(',=HYPERLINK'), '맨 수식 없음');
  assert.ok(lines[1].includes("'@cmd 둘째 줄"), '메모 수식 차단 + 줄바꿈 접기');
  for (const v of ['LM-20270102-CSVX', '배송 중', '2027-01-02 12:40', '010-7777-0001', '수공간', '48000', '3000', '51000', '세금계산서', '1234567890 수공간 tax@laim.co.kr', 'CJ대한통운', '1234-5678-9012', '반품 요청 · 접수됨 · 상품 파손·하자', '가구 손잡이 (마감: 무광 블랙) × 2']) {
    assert.ok(lines[1].includes(v), v);
  }
  // 증빙 없는 주문 · 총금액 비어 있는 옛 주문(총 = 상품 + 배송비)
  const plain = toShopOrdersCsv([{ ...row, tax_type: '', carrier: '', tracking_no: '', total_krw: 0, shipping_fee: 0, memo: '' }]);
  const l2 = plain.slice(1).split('\r\n').filter(Boolean)[1];
  assert.ok(l2.includes('신청 안 함') && l2.includes(',48000,0,48000,'), l2);
  const l3 = toShopOrdersCsv([{ ...row, total_krw: 0, shipping_fee: 3000, tax_type: '' }]).slice(1).split('\r\n').filter(Boolean)[1];
  assert.ok(l3.includes('51000'), '총금액이 비어 있으면 상품 + 배송비로 계산: ' + l3);
});

test('알림톡 골격 — 키·템플릿 없으면 준비 중 (가짜 발송 성공 없음)', async () => {
  const empty = shopAligoStatus({});
  assert.equal(empty.enabled, false);
  assert.equal(empty.reason, '준비 중 (키·템플릿 설정 필요)');
  for (const k of ['ALIGO_API_KEY', 'ALIGO_USER_ID', 'ALIGO_SENDER_KEY', 'ALIGO_SENDER_PHONE', 'ALIGO_TPL_ORDERED', 'ALIGO_TPL_PAID', 'ALIGO_TPL_SHIPPING', 'ALIGO_TPL_CLAIM']) {
    assert.ok(empty.missing.includes(k), k);
  }
  const fullEnv = {
    ALIGO_API_KEY: 'k', ALIGO_USER_ID: 'u', ALIGO_SENDER_KEY: 'sk', ALIGO_SENDER_PHONE: '0212345678',
    ALIGO_TPL_ORDERED: 'T1', ALIGO_TPL_PAID: 'T2', ALIGO_TPL_SHIPPING: 'T3', ALIGO_TPL_CLAIM: 'T4',
  };
  assert.equal(shopAligoStatus(fullEnv).enabled, true);
  assert.equal(shopAligoStatus({ ...fullEnv, ALIGO_TPL_SHIPPING: '' }).enabled, false, '템플릿 하나라도 없으면 꺼짐');
  assert.deepEqual([...SHOP_ALIMTALK_KINDS], ['ordered', 'paid', 'shipping', 'claim']);

  assert.equal(buildShopAlimtalkMessage({ kind: 'ordered', orderNo: 'LM-20270102-ABCD' }), '[라임 자재 편집샵] 주문/견적 요청이 접수됐어요. 주문번호 LM-20270102-ABCD');
  assert.ok(buildShopAlimtalkMessage({ kind: 'paid', orderNo: 'X' }).includes('입금이 확인'));
  assert.ok(buildShopAlimtalkMessage({ kind: 'shipping', orderNo: 'X', variables: { carrierName: 'CJ대한통운', trackingNo: '1234' } }).includes('CJ대한통운 1234'));
  assert.ok(buildShopAlimtalkMessage({ kind: 'claim', orderNo: 'X', variables: { claimLabel: '반품 요청' } }).includes('반품 요청 요청'));

  // 키 없음 → 호출하지 않고 not_configured
  assert.deepEqual(await sendShopAlimtalk({}, { kind: 'ordered', orderNo: 'LM-20270102-ABCD', phone: '01077770001' }), { sent: false, reason: 'not_configured' });
  // 템플릿만 빠짐
  assert.equal((await sendShopAlimtalk({ ...fullEnv, ALIGO_TPL_PAID: '' }, { kind: 'paid', orderNo: 'A', phone: '01077770001' })).reason, 'template_missing');

  // 실제 호출 — fetch 를 가로채 본문 확인 · 같은 알림은 한 번만
  resetShopAlimtalkDedupe();
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: String(init && init.body) });
    return new Response(JSON.stringify({ code: '0', message: 'success' }), { status: 200 });
  };
  try {
    const r1 = await sendShopAlimtalk(fullEnv, { kind: 'shipping', orderNo: 'LM-20270102-ABCD', phone: '010-7777-0002', variables: { carrierName: 'CJ대한통운', trackingNo: '1234' } });
    assert.deepEqual(r1, { sent: true, reason: 'ok' });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith('/akv10/alimtalk/send/'));
    const body = new URLSearchParams(calls[0].body);
    assert.equal(body.get('apikey'), 'k');
    assert.equal(body.get('userid'), 'u');
    assert.equal(body.get('senderkey'), 'sk');
    assert.equal(body.get('sender'), '0212345678');
    assert.equal(body.get('tpl_code'), 'T3');
    assert.equal(body.get('receiver_1'), '01077770002');
    assert.ok(body.get('message_1').includes('CJ대한통운 1234'));
    const r2 = await sendShopAlimtalk(fullEnv, { kind: 'shipping', orderNo: 'LM-20270102-ABCD', phone: '010-7777-0002' });
    assert.equal(r2.sent, false);
    assert.equal(r2.reason, 'already_sent');
    assert.equal(calls.length, 1, '중복 발송 없음');
    // 알리고 실패 코드 → sent false · 중복 기록 지워 재시도 가능
    globalThis.fetch = async () => new Response(JSON.stringify({ code: '300', message: 'fail' }), { status: 200 });
    const r3 = await sendShopAlimtalk(fullEnv, { kind: 'ordered', orderNo: 'LM-20270102-ABCD', phone: '01077770003' });
    assert.deepEqual(r3, { sent: false, reason: 'aligo_300' });
    // 잘못된 번호
    assert.equal((await sendShopAlimtalk(fullEnv, { kind: 'ordered', orderNo: 'LM-20270102-ABCD', phone: '123' })).reason, 'bad_phone');
  } finally {
    globalThis.fetch = origFetch;
    resetShopAlimtalkDedupe();
  }
});

test('0043 마이그레이션 — 컬럼만 더한다 (지우는 문 없음) · ALTER TABLE shop_orders 열', () => {
  const mig = fs.readFileSync(new URL('../migrations/0043_shop_essentials.sql', import.meta.url), 'utf8');
  for (const col of ['shipping_fee', 'total_krw', 'tax_type', 'tax_biz_no', 'tax_biz_name', 'tax_email', 'cash_identify', 'cash_usage', 'carrier', 'tracking_no', 'shipped_at']) {
    assert.ok(mig.includes(`ALTER TABLE shop_orders ADD COLUMN ${col}`), col);
  }
  assert.ok(mig.includes('ALTER TABLE shop_products ADD COLUMN is_sold_out'));
  assert.ok(mig.includes('ALTER TABLE shop_settings ADD COLUMN shipping_fee') && mig.includes('ALTER TABLE shop_settings ADD COLUMN free_shipping_threshold'));
  assert.ok(!/DROP\s+TABLE|DELETE\s+FROM/i.test(mig.replace(/^--.*$/gm, '')));
});
