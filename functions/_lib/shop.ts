/**
 * 라임(LAIM) 프리미엄 건축자재 편집샵 — 카탈로그 · 주문/견적 요청 검증 · D1 스키마 (2027-01-02)
 *
 *  · 공개 API: GET /api/shop/products · POST /api/shop/orders · GET /api/shop/orders?orderNo=
 *  · 모든 가격은 **참고가(예시)** 다 — 총판 도매 단가·PG 결제·통신판매업 변경신고 전이라 실제 결제를 받지 않는다.
 *    주문은 '주문/견적 요청 접수'이며, 합계는 언제나 서버가 카탈로그 단가로 다시 계산한다(클라이언트 합계 불신).
 *  · 순수 모듈 — 타입 전용 import 만 둔다(단위 테스트 tests/shop-unit.test.mjs 에서 그대로 불러 쓴다).
 */

import type { D1Database } from './types';

/* ───────────── 카테고리 ───────────── */

export const SHOP_CATEGORIES = [
  {
    key: 'hardware',
    label: '하드웨어',
    en: 'HARDWARE',
    brands: 'Häfele · Blum',
    blurb: '손잡이·경첩·레일·도어락 — 가구와 문을 움직이는 모든 금속.',
    image: '/shop/img/cat-hardware.webp',
  },
  {
    key: 'switch',
    label: '스위치·배선',
    en: 'SWITCH & WIRING',
    brands: 'JUNG',
    blurb: '벽면을 정리하는 독일 JUNG LS 990 시리즈.',
    image: '/shop/img/cat-switch.webp',
  },
  {
    key: 'lighting',
    label: '조명',
    en: 'LIGHTING',
    brands: 'Flos · Artemide · Vibia · Tom Dixon',
    blurb: '빛의 모양까지 고른 디자인 조명 셀렉트.',
    image: '/shop/img/cat-lighting.webp',
  },
  {
    key: 'water',
    label: '수전·욕실',
    en: 'FITTINGS & BATH',
    brands: 'hansgrohe · AXOR',
    blurb: '주방과 욕실의 물길을 완성하는 매립·레인 수전.',
    image: '/shop/img/cat-water.webp',
  },
  {
    key: 'tile',
    label: '타일·마감',
    en: 'TILE & FINISH',
    brands: 'Atlas Concorde',
    blurb: '큰 면적과 포인트를 함께 정리하는 이탈리아 포세린.',
    image: '/shop/img/cat-tile.webp',
  },
] as const;

export type ShopCategoryKey = (typeof SHOP_CATEGORIES)[number]['key'];

export const SHOP_CATEGORY_KEYS: readonly ShopCategoryKey[] = SHOP_CATEGORIES.map((c) => c.key);

export function isShopCategory(v: unknown): v is ShopCategoryKey {
  return typeof v === 'string' && (SHOP_CATEGORY_KEYS as readonly string[]).includes(v);
}

export function shopCategoryLabel(key: string): string {
  return SHOP_CATEGORIES.find((c) => c.key === key)?.label ?? key;
}

/* ───────────── 상품 카탈로그 (20종 · 5카테고리 × 4) ───────────── */

export interface ShopProductDetail {
  label: string;
  value: string;
}

export interface ShopProduct {
  sku: string;
  category: ShopCategoryKey;
  categoryLabel: string;
  brand: string;
  name: string;
  /** 카드에 한 줄로 보여 주는 짧은 규격 */
  spec: string;
  /** 주문 단위 (개 · 세트 · 장 …) */
  unit: string;
  /** 참고가(예시) — 원 */
  refPriceKrw: number;
  /** 입고·배송 예상 (참고) */
  leadTime: string;
  /** /shop/img/ 안의 제품 사진 경로 */
  image: string;
  /** 모든 가격이 예시(참고가)라는 표시 — 항상 true */
  isSamplePrice: true;
  description: string;
  details: ShopProductDetail[];
}

const P = (
  sku: string,
  category: ShopCategoryKey,
  brand: string,
  name: string,
  spec: string,
  unit: string,
  refPriceKrw: number,
  leadTime: string,
  image: string,
  description: string,
  details: [string, string][],
): ShopProduct => ({
  sku,
  category,
  categoryLabel: shopCategoryLabel(category),
  brand,
  name,
  spec,
  unit,
  refPriceKrw,
  leadTime,
  image,
  isSamplePrice: true,
  description,
  details: details.map(([label, value]) => ({ label, value })),
});

export const SHOP_PRODUCTS: ShopProduct[] = [
  /* 하드웨어 — Häfele · Blum */
  P(
    'LM-HW-01',
    'hardware',
    'Häfele',
    '가구 손잡이 — 아키텍처 바 풀 192',
    '브러시드 스테인리스 · 192mm · 센터 160mm',
    '개',
    24000,
    '2~3일',
    '/shop/img/p-hw-01.webp',
    '가구 전면에 한 줄의 긴장감을 주는 브러시드 스테인리스 바 손잡이. 주방·수납장 어디에나 어울리는 기본형입니다.',
    [
      ['재질', '브러시드 스테인리스'],
      ['길이', '192mm (센터 피치 160mm)'],
      ['단면', 'Ø12mm'],
      ['구성', '손잡이 1개 + 고정 나사 2개'],
      ['어울리는 곳', '주방 상·하부장, 수납장, 서재 가구'],
    ],
  ),
  P(
    'LM-HW-02',
    'hardware',
    'Blum',
    '소프트클로징 경첩 — CLIP top BLUMOTION 110°',
    '110° · BLUMOTION 댐핑 · 풀 오버레이',
    '개',
    9800,
    '2~3일',
    '/shop/img/p-hw-02.webp',
    '문이 닿기 직전 스스로 부드럽게 닫히는 BLUMOTION 댐핑 경첩. 기존 캐비닛의 표준 규격에 그대로 맞습니다.',
    [
      ['개방각', '110°'],
      ['오버레이', '풀 오버레이(Full)'],
      ['댐핑', 'BLUMOTION 내장'],
      ['장착', 'CLIP top 클립 온'],
      ['조절', '3방향(상하 · 좌우 · 앞뒤)'],
      ['구성', '경첩 본체 1개'],
    ],
  ),
  P(
    'LM-HW-03',
    'hardware',
    'Blum',
    '언더마운트 레일 — TANDEM 500mm',
    '500mm · 30kg · BLUMOTION 풀 익스텐션',
    '세트(좌우 1쌍)',
    48000,
    '3~4일',
    '/shop/img/p-hw-03.webp',
    '서랍장 바닥 아래 숨겨지는 풀 익스텐션 레일. 끝까지 열어도 부드럽게 닫히고 30kg까지 지지합니다.',
    [
      ['길이', '500mm'],
      ['하중', '최대 30kg'],
      ['익스텐션', '풀(Full)'],
      ['댐핑', 'BLUMOTION 내장'],
      ['구성', '좌 · 우 1쌍'],
      ['권장 서랍 폭', '250~600mm'],
    ],
  ),
  P(
    'LM-HW-04',
    'hardware',
    'Häfele',
    '전자 도어락 — DL7600 스마트 락',
    '지문 · 카드 · 비밀번호 · 매립형 · 실버/블랙',
    '대',
    390000,
    '5~7일',
    '/shop/img/p-hw-04.webp',
    '손이 젖어 있어도 열리는 반도체 지문 센서에 카드·비밀번호를 함께 담은 슬림형 전자 도어락입니다.',
    [
      ['인증', '지문(반도체식) · RF 카드 · 비밀번호 · 비상 키'],
      ['잠금 방식', '자동 잠금 모티스'],
      ['전원', 'AA 알카라인 4개(약 12개월)'],
      ['재질', '알루미늄 합금'],
      ['문 두께', '40~80mm'],
      ['구성', '본체 · 스트라이크 · 실린더 · 키 2개'],
    ],
  ),

  /* 스위치·배선 — JUNG */
  P(
    'LM-SW-01',
    'switch',
    'JUNG',
    'LS 990 화이트 스위치 — 1구',
    'LS 990 · 1구 · 16A 250V · 알파인 화이트',
    '개',
    21000,
    '3~5일',
    '/shop/img/p-sw-01.webp',
    '100년 가까이 이어온 JUNG의 대표 사각 프레임 스위치. 알파인 화이트의 무광 마감이 벽면에 조용히 얹힙니다.',
    [
      ['시리즈', 'LS 990'],
      ['구성', '1구 로커 스위치 + 프레임'],
      ['정격', '16A 250V'],
      ['마감', '알파인 화이트'],
      ['규격', '55×55mm'],
      ['설치', '매립형(표준 55mm 박스)'],
    ],
  ),
  P(
    'LM-SW-02',
    'switch',
    'JUNG',
    'LS 990 블랙 콘센트 — 2구',
    'LS 990 · 2구 · 16A · 매트 블랙',
    '개',
    26000,
    '3~5일',
    '/shop/img/p-sw-02.webp',
    '매트 블랙 프레임 위에 두 개의 원형 소켓이 정갈하게 놓인 LS 990 콘센트. 어두운 벽면의 포인트가 됩니다.',
    [
      ['시리즈', 'LS 990'],
      ['구성', '2구 접지 콘센트 + 프레임'],
      ['정격', '16A 250V'],
      ['마감', '매트 블랙'],
      ['규격', '55×55mm'],
      ['접지', '2P + E 접지형'],
    ],
  ),
  P(
    'LM-SW-03',
    'switch',
    'JUNG',
    'LS 990 USB-C 충전 콘센트 — 2포트',
    'LS 990 · USB-C 2포트 · 3A · 알파인 화이트',
    '개',
    68000,
    '5~7일',
    '/shop/img/p-sw-03.webp',
    '어댑터 없이 선 하나로 태블릿과 휴대폰을 충전하는 벽면 USB-C 모듈. 침실·책상 옆에 두기 좋습니다.',
    [
      ['시리즈', 'LS 990'],
      ['출력', 'USB-C 2포트 합계 최대 3A(15W)'],
      ['입력', '220V'],
      ['마감', '알파인 화이트'],
      ['규격', '55×55mm'],
      ['구성', 'USB 모듈 + 프레임'],
    ],
  ),
  P(
    'LM-SW-04',
    'switch',
    'JUNG',
    'LS 990 로터리 디머 — LED 겸용',
    'LS 990 · 로터리 · 20~400W · 알파인 화이트',
    '개',
    85000,
    '5~7일',
    '/shop/img/p-sw-04.webp',
    '돌리면 은은하게 밝아지는 원형 노브 디머. LED와 할로겐을 함께 쓸 수 있어 다운라이트 조절에 좋습니다.',
    [
      ['시리즈', 'LS 990'],
      ['방식', '로터리(회전식) 디머'],
      ['부하', '20~400W (LED 5~100W)'],
      ['마감', '알파인 화이트'],
      ['규격', '55×55mm'],
      ['구성', '디머 모듈 + 프레임 + 노브'],
    ],
  ),

  /* 조명 — Flos · Artemide · Vibia · Tom Dixon */
  P(
    'LM-LT-01',
    'lighting',
    'Flos',
    '펜던트 조명 — IC Lights S',
    '오팔 글라스 · 브러시드 브라스 · Ø200mm',
    '개',
    1180000,
    '7~10일',
    '/shop/img/p-lt-01.webp',
    '빛을 품은 오팔 글라스 구가 가는 황동 프레임 위에 떠 있는 아이코닉 펜던트. 식탁 위나 현관에 한 개만 걸어도 공간이 달라집니다.',
    [
      ['글라스', '오팔 화이트'],
      ['프레임', '브러시드 브라스'],
      ['크기', 'Ø200 × 약 320mm'],
      ['광원', 'E14 1구 (전구 별매)'],
      ['케이블', '2,000mm (길이 조절 가능)'],
      ['설치', '천장 커버 포함'],
    ],
  ),
  P(
    'LM-LT-02',
    'lighting',
    'Artemide',
    '벽부등 — Tolomeo Parete',
    '알루미늄 · 암 340mm · E27',
    '개',
    690000,
    '7~10일',
    '/shop/img/p-lt-02.webp',
    '필요한 곳에만 빛을 데려다 놓는, 움직이는 암(Arm)의 벽부등. 침실 머리맡과 서재 벽면에 잘 맞습니다.',
    [
      ['시리즈', 'Tolomeo'],
      ['재질', '알루미늄'],
      ['암 길이', '약 340mm'],
      ['광원', 'E27 1구 (전구 별매)'],
      ['마감', '알루미늄 실버'],
      ['스위치', '본체 장착'],
    ],
  ),
  P(
    'LM-LT-03',
    'lighting',
    'Vibia',
    '매입 스포트라이트 — Ø70',
    'Ø70mm · 8W 2700K · 화이트',
    '개',
    145000,
    '7~10일',
    '/shop/img/p-lt-03.webp',
    '천장에 납작하게 들어가 벽을 부드럽게 씻어 내는 매입 스포트. 미술품이나 커튼 뒤를 은은하게 밝힙니다.',
    [
      ['크기', 'Ø70mm (컷아웃 Ø65mm)'],
      ['광원', '8W LED 일체형'],
      ['색온도', '2700K'],
      ['연색성', 'CRI 90'],
      ['빔각', '36°'],
      ['마감', '화이트'],
    ],
  ),
  P(
    'LM-LT-04',
    'lighting',
    'Tom Dixon',
    '테이블 램프 — Melt Portable',
    '글로시 블랙·골드 · Ø240mm · LED 6W',
    '개',
    540000,
    '7~10일',
    '/shop/img/p-lt-04.webp',
    '녹은 유리처럼 일그러진 돔에서 빛이 은은하게 퍼지는 테이블 램프. 충전식이라 테이블과 선반 어디든 옮겨 놓을 수 있습니다.',
    [
      ['크기', 'Ø240 × 260mm'],
      ['재질', '글로시 폴리카보네이트 · 메탈'],
      ['광원', 'LED 6W'],
      ['색온도', '2700K'],
      ['전원', 'USB-C 충전(약 8시간 사용)'],
      ['마감', '글로시 블랙 · 골드'],
    ],
  ),

  /* 수전·욕실 — hansgrohe · AXOR */
  P(
    'LM-FT-01',
    'water',
    'AXOR',
    '매립 세면 수전 — 벽매립 2홀',
    '벽매립 2홀 · 160mm · 크롬',
    '세트',
    620000,
    '5~7일',
    '/shop/img/p-ft-01.webp',
    '세면대 위를 비워 주는 벽매립 수전. 짧은 주둥이와 레버 핸들이 돌·도기 세면대와 잘 어울립니다.',
    [
      ['형식', '2홀 벽매립(온·냉수)'],
      ['주둥이 길이', '160mm'],
      ['마감', '크롬'],
      ['밸브', '세라믹 카트리지'],
      ['최소 수압', '1.0bar'],
      ['구성', '수전 본체 · 레버 핸들 세트'],
    ],
  ),
  P(
    'LM-FT-02',
    'water',
    'hansgrohe',
    '주방 풀아웃 수전 — Finoris 280',
    '풀아웃 1-Jet · 높이 280mm · 매트 블랙',
    '개',
    690000,
    '4~6일',
    '/shop/img/p-ft-02.webp',
    '싱크대 구석까지 닿는 풀아웃 헤드와 높은 곡선 넥. 설거지와 채소 손질이 편해지는 주방의 중심 수전입니다.',
    [
      ['형식', '풀아웃(인출식) 싱글 레버'],
      ['높이', '280mm'],
      ['스프레이', '1-Jet'],
      ['마감', '매트 블랙'],
      ['분사량', '8L/min (절수)'],
      ['구성', '본체 · 연결 호스 · 고정 부품'],
    ],
  ),
  P(
    'LM-FT-03',
    'water',
    'hansgrohe',
    '레인 샤워 세트 — Croma E 280',
    '오버헤드 Ø280 · 온도 조절 밸브 · 크롬',
    '세트',
    1480000,
    '5~7일',
    '/shop/img/p-ft-03.webp',
    '머리 위에서 쏟아지는 Ø280 레인 헤드와 온도를 한 손으로 고정하는 온도 조절 밸브를 한 세트로. 매일의 샤워를 조금 더 특별하게.',
    [
      ['오버헤드 샤워', 'Ø280mm'],
      ['핸드 샤워', '3-Jet'],
      ['밸브', '온도 조절(thermostatic) 밸브'],
      ['마감', '크롬'],
      ['샤워 암', '포함'],
      ['구성', '오버헤드 · 핸드샤워 · 밸브 · 호스 · 암'],
    ],
  ),
  P(
    'LM-FT-04',
    'water',
    'AXOR',
    '휴지걸이 — Universal Circular',
    '브러시드 스테인리스 · 벽면 부착',
    '개',
    185000,
    '4~6일',
    '/shop/img/p-ft-04.webp',
    '원형 하나로 완성된 브러시드 스테인리스 휴지걸이. 욕실의 작은 금속들이 서로 같은 톤으로 이어지게 합니다.',
    [
      ['시리즈', 'AXOR Universal Circular'],
      ['재질', '브러시드 스테인리스'],
      ['크기', '약 135×110mm'],
      ['부착', '벽면 나사 고정(부속 포함)'],
      ['마감', '브러시드 스테인리스'],
    ],
  ),

  /* 타일·마감 — Atlas Concorde */
  P(
    'LM-TL-01',
    'tile',
    'Atlas Concorde',
    '포세린 타일 — 600×1200 라이트 그레이',
    '600×1200mm · 9mm · 매트 · 1장',
    '장',
    34000,
    '7~14일',
    '/shop/img/p-tl-01.webp',
    '큰 면적을 한 장으로 정리하는 600×1200 포세린. 밝은 회색 매트 표면이 빛을 부드럽게 흩어 놓습니다.',
    [
      ['크기', '600×1200mm'],
      ['두께', '9mm'],
      ['표면', '매트'],
      ['재질', '포세린(도자기질)'],
      ['면적', '1장 0.72㎡'],
      ['줄눈', '2mm 권장'],
    ],
  ),
  P(
    'LM-TL-02',
    'tile',
    'Atlas Concorde',
    '트래버틴 타일 — 600×1200 베이지',
    '600×1200mm · 9.5mm · 매트 · 1장',
    '장',
    39000,
    '7~14일',
    '/shop/img/p-tl-02.webp',
    '천연 트래버틴 결을 그대로 담아낸 포세린 타일. 거실·욕실 어디에나 따뜻한 베이지 톤을 더합니다.',
    [
      ['크기', '600×1200mm'],
      ['두께', '9.5mm'],
      ['표면', '매트'],
      ['재질', '포세린'],
      ['면적', '1장 0.72㎡'],
      ['색상', '트래버틴 베이지'],
    ],
  ),
  P(
    'LM-TL-03',
    'tile',
    'Atlas Concorde',
    '테라조 타일 — 600×600 포인트',
    '600×600mm · 9mm · 폴리시드 · 1장',
    '장',
    28000,
    '7~14일',
    '/shop/img/p-tl-03.webp',
    '베이지와 차콜 골재가 고르게 박힌 테라조. 현관이나 바닥 한 면만 포인트로 깔아 보세요.',
    [
      ['크기', '600×600mm'],
      ['두께', '9mm'],
      ['표면', '폴리시드'],
      ['재질', '포세린 테라조'],
      ['면적', '1장 0.36㎡'],
      ['골재', '베이지 · 차콜'],
    ],
  ),
  P(
    'LM-TL-04',
    'tile',
    'Atlas Concorde',
    '모자이크 타일 — 300×300 스톤',
    '300×300mm · 8mm · 무광 · 1장',
    '장',
    22000,
    '7~14일',
    '/shop/img/p-tl-04.webp',
    '작은 사각 조각이 모여 미세한 그라데이션을 만드는 스톤 모자이크 시트. 샤워 부스 바닥과 벽면 포인트에 좋습니다.',
    [
      ['시트 크기', '300×300mm'],
      ['두께', '8mm'],
      ['표면', '무광'],
      ['구성', '25×25mm 모자이크 시트 1장'],
      ['재질', '포세린'],
      ['색상', '베이지 · 웜 그레이'],
    ],
  ),
];

const PRODUCT_BY_SKU: Map<string, ShopProduct> = new Map(SHOP_PRODUCTS.map((p) => [p.sku, p]));

export function getShopProduct(sku: string): ShopProduct | undefined {
  return PRODUCT_BY_SKU.get(sku);
}

/* ───────────── 공통 문구 · 한도 ───────────── */

export const SHOP_PRICE_NOTICE = '참고가(예시) 기준 · 확정 견적 별도 안내';
export const SHOP_PAYMENT_NOTE = '아직 온라인 결제는 받지 않습니다. 요청을 주시면 확인 후 확정 견적과 입금·배송 방법을 안내드립니다.';
export const SHOP_ORDER_STATUS = 'requested';
export const SHOP_ORDER_STATUS_LABEL = '접수됨 · 확정 견적 안내 예정';

export const SHOP_ORDER_LIMITS = {
  maxLines: 40,
  maxQtyPerLine: 999,
  maxTotalQty: 2000,
  nameMin: 2,
  nameMax: 40,
  phoneMinDigits: 9,
  phoneMaxDigits: 11,
  emailMax: 120,
  companyMax: 60,
  addressMax: 200,
  memoMax: 500,
  /** 같은 IP 해시에서 한 시간에 접수할 수 있는 주문 요청 수 */
  maxOrdersPerHour: 20,
  /** 같은 IP 해시에서 10분에 조회할 수 있는 주문 번호 조회 수 */
  maxLookupsPer10Min: 30,
} as const;

/* ───────────── 주문/견적 요청 검증 · 금액 계산 ───────────── */

export interface ShopOrderLineInput {
  sku: string;
  qty: number;
}

export interface ShopOrderCustomer {
  customerName: string;
  phone: string;
  email: string;
  companyName: string;
  siteAddress: string;
  memo: string;
}

export interface PricedShopLine extends ShopOrderLineInput {
  brand: string;
  name: string;
  unit: string;
  unitRefPriceKrw: number;
  lineRefPriceKrw: number;
  leadTime: string;
  image: string;
}

export interface ShopOrderPricing {
  lines: PricedShopLine[];
  lineCount: number;
  itemCount: number;
  subtotalKrw: number;
  currency: 'KRW';
  isSamplePrice: true;
  notice: string;
}

export type ShopOrderValidation =
  | { ok: true; value: ShopOrderCustomer & { items: ShopOrderLineInput[] } }
  | { ok: false; error: string; field: string };

function cleanText(v: unknown, max: number): string {
  return String(v == null ? '' : v).replace(/\r\n/g, '\n').trim().slice(0, max);
}

/** 휴대폰·유선 번호 숫자만 남긴다 (+82 → 0) */
export function normalizeShopPhone(raw: unknown): string {
  let digits = String(raw == null ? '' : raw).replace(/[^0-9]/g, '');
  if (digits.startsWith('82')) digits = `0${digits.slice(2)}`;
  return digits;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isShopEmail(v: string): boolean {
  return v.length <= SHOP_ORDER_LIMITS.emailMax && EMAIL_RE.test(v);
}

/**
 * 주문/견적 요청 본문 검증 — 클라이언트가 보낸 가격·합계는 읽지 않는다.
 * 반환: 검증된 고객 정보 + [{sku, qty}] (가격은 priceShopOrder 가 카탈로그로 계산).
 */
export function validateShopOrder(raw: unknown): ShopOrderValidation {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const L = SHOP_ORDER_LIMITS;

  const rawItems = Array.isArray(body.items) ? body.items : null;
  if (!rawItems || rawItems.length === 0) {
    return { ok: false, error: '장바구니가 비어 있어요. 자재를 하나 이상 담아 주세요.', field: 'items' };
  }
  if (rawItems.length > L.maxLines) {
    return { ok: false, error: `한 번에 요청할 수 있는 품목은 ${L.maxLines}종까지예요.`, field: 'items' };
  }

  const merged = new Map<string, number>();
  for (const it of rawItems) {
    const o = it && typeof it === 'object' && !Array.isArray(it) ? (it as Record<string, unknown>) : {};
    const sku = typeof o.sku === 'string' ? o.sku.trim() : '';
    if (!sku || !PRODUCT_BY_SKU.has(sku)) {
      return { ok: false, error: `취급하지 않는 품목이에요: ${sku || '(빈 코드)'}`, field: 'items' };
    }
    const qtyRaw = o.qty;
    const qty = typeof qtyRaw === 'number' ? qtyRaw : Number(String(qtyRaw ?? '').replace(/[^0-9]/g, ''));
    if (!Number.isInteger(qty) || qty < 1) {
      return { ok: false, error: '수량은 1 이상의 정수여야 해요.', field: 'items' };
    }
    if (qty > L.maxQtyPerLine) {
      return { ok: false, error: `품목당 수량은 ${L.maxQtyPerLine}개까지예요.`, field: 'items' };
    }
    merged.set(sku, Math.min(L.maxQtyPerLine, (merged.get(sku) ?? 0) + qty));
  }
  const items: ShopOrderLineInput[] = [...merged.entries()].map(([sku, qty]) => ({ sku, qty }));
  const totalQty = items.reduce((s, i) => s + i.qty, 0);
  if (totalQty > L.maxTotalQty) {
    return { ok: false, error: `한 번에 요청할 수 있는 총 수량은 ${L.maxTotalQty}개까지예요.`, field: 'items' };
  }

  const customerName = cleanText(body.customerName, L.nameMax + 20);
  if (customerName.length < L.nameMin) {
    return { ok: false, error: '주문하시는 분 이름을 2자 이상 입력해 주세요.', field: 'customerName' };
  }
  if (customerName.length > L.nameMax) {
    return { ok: false, error: `이름은 ${L.nameMax}자 이하로 입력해 주세요.`, field: 'customerName' };
  }

  const phone = normalizeShopPhone(body.phone);
  if (!/^0\d+$/.test(phone) || phone.length < L.phoneMinDigits || phone.length > L.phoneMaxDigits) {
    return { ok: false, error: '연락처를 휴대폰 번호 형태로 정확히 입력해 주세요. (예: 010-1234-5678)', field: 'phone' };
  }

  const email = cleanText(body.email, L.emailMax + 20);
  if (email && !isShopEmail(email)) {
    return { ok: false, error: '이메일 주소 형식을 확인해 주세요.', field: 'email' };
  }

  const companyName = cleanText(body.companyName, L.companyMax + 20);
  if (companyName.length > L.companyMax) {
    return { ok: false, error: `업체명은 ${L.companyMax}자 이하로 입력해 주세요.`, field: 'companyName' };
  }
  const siteAddress = cleanText(body.siteAddress, L.addressMax + 20);
  if (siteAddress.length > L.addressMax) {
    return { ok: false, error: `현장 주소는 ${L.addressMax}자 이하로 입력해 주세요.`, field: 'siteAddress' };
  }
  const memo = cleanText(body.memo, L.memoMax + 50);
  if (memo.length > L.memoMax) {
    return { ok: false, error: `요청 메모는 ${L.memoMax}자 이하로 입력해 주세요.`, field: 'memo' };
  }

  return {
    ok: true,
    value: { items, customerName, phone, email, companyName, siteAddress, memo },
  };
}

/** 서버가 카탈로그 단가로 합계를 다시 계산한다 (클라이언트 합계 불신) */
export function priceShopOrder(items: ShopOrderLineInput[]): ShopOrderPricing {
  const lines: PricedShopLine[] = items.map((i) => {
    const p = PRODUCT_BY_SKU.get(i.sku)!;
    return {
      sku: p.sku,
      qty: i.qty,
      brand: p.brand,
      name: p.name,
      unit: p.unit,
      unitRefPriceKrw: p.refPriceKrw,
      lineRefPriceKrw: p.refPriceKrw * i.qty,
      leadTime: p.leadTime,
      image: p.image,
    };
  });
  return {
    lines,
    lineCount: lines.length,
    itemCount: lines.reduce((s, l) => s + l.qty, 0),
    subtotalKrw: lines.reduce((s, l) => s + l.lineRefPriceKrw, 0),
    currency: 'KRW',
    isSamplePrice: true,
    notice: SHOP_PRICE_NOTICE,
  };
}

/* ───────────── 주문번호 · 조회 응답 ───────────── */

const ORDER_NO_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 0/O, 1/I 혼동 제거

/** KST(UTC+9) 기준 YYYYMMDD */
export function shopDateKst(now: number | Date): string {
  const d = typeof now === 'number' ? new Date(now) : now;
  const k = new Date(d.getTime() + 9 * 3600_000);
  const y = k.getUTCFullYear();
  const m = String(k.getUTCMonth() + 1).padStart(2, '0');
  const day = String(k.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

/** 주문번호 — `LM-YYYYMMDD-XXXX` (KST 날짜 + 혼동 없는 4자리) */
export function makeShopOrderNo(now: number | Date = Date.now(), randomBytes?: Uint8Array): string {
  let bytes = randomBytes;
  if (!bytes || bytes.length < 4) {
    bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
  }
  let tail = '';
  for (let i = 0; i < 4; i++) tail += ORDER_NO_ALPHABET[bytes[i] % ORDER_NO_ALPHABET.length];
  return `LM-${shopDateKst(now)}-${tail}`;
}

export const SHOP_ORDER_NO_RE = /^LM-\d{8}-[A-HJ-NP-Z2-9]{4}$/;

export function isShopOrderNo(v: unknown): v is string {
  return typeof v === 'string' && SHOP_ORDER_NO_RE.test(v);
}

export interface ShopOrderRow {
  order_no: string;
  created_at: number;
  status: string;
  customer_name: string;
  phone: string;
  email: string;
  company_name: string;
  site_address: string;
  memo: string;
  items_json: string;
  item_count: number;
  line_count: number;
  subtotal_krw: number;
  is_sample_price: number;
  ip_hash: string;
}

/** 주문번호로 조회했을 때 돌려주는 요약 — 연락처·주소·메모는 내보내지 않는다 */
export function toShopOrderSummary(row: Pick<ShopOrderRow, 'order_no' | 'created_at' | 'status' | 'items_json' | 'item_count' | 'line_count' | 'subtotal_krw'>) {
  let items: Array<Record<string, unknown>> = [];
  try {
    const parsed = JSON.parse(row.items_json);
    if (Array.isArray(parsed)) items = parsed as Array<Record<string, unknown>>;
  } catch {
    items = [];
  }
  return {
    orderNo: row.order_no,
    createdAt: row.created_at,
    status: row.status,
    statusLabel: SHOP_ORDER_STATUS_LABEL,
    isSamplePrice: true,
    notice: SHOP_PRICE_NOTICE,
    paymentNote: SHOP_PAYMENT_NOTE,
    lineCount: Number(row.line_count) || items.length,
    itemCount: Number(row.item_count) || 0,
    subtotalKrw: Number(row.subtotal_krw) || 0,
    currency: 'KRW' as const,
    items: items.map((i) => ({
      sku: String(i.sku ?? ''),
      brand: String(i.brand ?? ''),
      name: String(i.name ?? ''),
      unit: String(i.unit ?? ''),
      qty: Number(i.qty) || 0,
      unitRefPriceKrw: Number(i.unitRefPriceKrw) || 0,
      lineRefPriceKrw: Number(i.lineRefPriceKrw) || 0,
      leadTime: String(i.leadTime ?? ''),
      image: String(i.image ?? ''),
    })),
  };
}

/* ───────────── D1 스키마 (지연 생성 · 멱등 — migrations/0039_shop_orders.sql 과 같은 표) ───────────── */

export const SHOP_ORDERS_DDL = [
  `CREATE TABLE IF NOT EXISTS shop_orders (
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
  )`,
  'CREATE INDEX IF NOT EXISTS idx_shop_orders_ip_created ON shop_orders(ip_hash, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_shop_orders_created ON shop_orders(created_at DESC)',
];

let ensured = false;

/** shop_orders 테이블 보강 (격리 프로세스당 한 번 · 멱등) */
export async function ensureShopSchema(db: D1Database): Promise<void> {
  if (ensured) return;
  try {
    for (const sql of SHOP_ORDERS_DDL) {
      try {
        await db.prepare(sql).run();
      } catch {
        // 하나가 실패해도 나머지는 진행
      }
    }
    ensured = true;
  } catch {
    // 다음 요청에서 다시 시도
  }
}
