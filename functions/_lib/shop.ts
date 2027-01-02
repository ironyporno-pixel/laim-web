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

/**
 * 상품 옵션 (2027-01-02) — 마감·색상·규격 같은 선택 그룹.
 *  · 선택지마다 추가금 priceDeltaKrw (0 또는 +금액). 기준 상품가 refPriceKrw 는 첫 번째(기본) 선택지의 가격이다.
 *  · 모든 그룹은 첫 선택지가 기본값 — 고르지 않아도(옵션 없이 보내도) 그 값으로 주문된다.
 *  · 클라이언트는 { 그룹id: 선택지id } 만 보낸다. 금액은 서버가 카탈로그로만 계산한다.
 */
export interface ShopOptionChoice {
  id: string;
  label: string;
  priceDeltaKrw: number;
}

export interface ShopOptionGroup {
  id: string;
  label: string;
  choices: ShopOptionChoice[];
}

/** P() 에 넘기는 옵션 스펙 — [그룹id, 그룹라벨, [[선택지id, 선택지라벨, 추가금], …]] */
export type ShopOptionSpec = [string, string, [string, string, number][]];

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
  /** 참고가(예시) — 원 (기본 옵션 기준) */
  refPriceKrw: number;
  /** 입고·배송 예상 (참고) */
  leadTime: string;
  /** /shop/img/ 안의 제품 사진 경로 */
  image: string;
  /** 모든 가격이 예시(참고가)라는 표시 — 항상 true */
  isSamplePrice: true;
  description: string;
  details: ShopProductDetail[];
  /** 선택 그룹(마감·색상·규격…) — 옵션이 없는 상품은 빈 배열 */
  options: ShopOptionGroup[];
  /** 품절 — 목록에 남아 있지만 주문할 수 없다 (2027-01-02 · 0043) */
  isSoldOut: boolean;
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
  options: ShopOptionSpec[] = [],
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
  options: options.map(([id, label, choices]) => ({
    id,
    label,
    choices: choices.map(([cid, clabel, delta]) => ({ id: cid, label: clabel, priceDeltaKrw: delta })),
  })),
  isSoldOut: false,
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
    [
      ['finish', '마감', [['steel', '브러시드 스테인리스', 0], ['matte-black', '무광 블랙', 2000], ['brass', '브러시드 브라스', 6000]]],
      ['size', '규격', [['192', '192mm (센터 160mm)', 0], ['256', '256mm (센터 224mm)', 4000]]],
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
    [['length', '길이', [['500', '500mm', 0], ['550', '550mm', 4000]]]],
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
    [['color', '색상', [['silver', '실버', 0], ['matte-black', '매트 블랙', 10000]]]],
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
    [['color', '색상', [['alpine-white', '알파인 화이트', 0], ['matte-black', '매트 블랙', 1500], ['cedar-grey', '사이더 그레이', 2000]]]],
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
    [['finish', '마감', [['brass', '브러시드 브라스', 0], ['chrome', '크롬', 0], ['matte-black', '매트 블랙', 25000]]]],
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
    [['finish', '마감', [['silver', '알루미늄 실버', 0], ['matte-black', '매트 블랙', 25000]]]],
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
    [
      ['finish', '마감', [['white', '화이트', 0], ['matte-black', '매트 블랙', 8000]]],
      ['beam', '빔각', [['36', '36° (기본)', 0], ['24', '24° (좁게)', 0], ['60', '60° (넓게)', 0]]],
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
    [['finish', '마감', [['black-gold', '글로시 블랙 · 골드', 0], ['silver', '글로시 실버', 0], ['opal', '글로시 오팔', 20000]]]],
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
    [
      ['finish', '마감', [['chrome', '크롬', 0], ['matte-black', '매트 블랙', 45000], ['brass', '브러시드 브라스', 70000]]],
      ['spout', '주둥이 길이', [['160', '160mm', 0], ['200', '200mm', 35000]]],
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
    [['finish', '마감', [['matte-black', '매트 블랙', 0], ['chrome', '크롬', 0], ['steel', '스테인리스', 20000]]]],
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
    [['finish', '마감', [['chrome', '크롬', 0], ['matte-black', '매트 블랙', 120000], ['brass', '브러시드 브라스', 160000]]]],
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
    [['finish', '마감', [['steel', '브러시드 스테인리스', 0], ['matte-black', '매트 블랙', 15000], ['brass', '브러시드 브라스', 30000]]]],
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

/* ───────────── 옵션 선택 · 추가금 (서버가 카탈로그로만 계산) ───────────── */

export interface PricedShopOption {
  groupId: string;
  groupLabel: string;
  choiceId: string;
  choiceLabel: string;
  priceDeltaKrw: number;
}

/** 추가금 표기 — 2000 → '2,000' */
function commaNum(n: number): string {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** '마감: 무광 블랙 (+2,000원) · 규격: 192mm' — 주문 줄·요약에 넣는 옵션 글자 */
export function formatShopOptionsText(opts: PricedShopOption[] | null | undefined): string {
  return (opts || [])
    .map((o) => `${o.groupLabel}: ${o.choiceLabel}${o.priceDeltaKrw > 0 ? ` (+${commaNum(o.priceDeltaKrw)}원)` : ''}`)
    .join(' · ');
}

/** 기본 옵션 — 모든 그룹의 첫 선택지 */
export function shopDefaultOptions(p: ShopProduct): Record<string, string> {
  const out: Record<string, string> = {};
  for (const g of p.options || []) {
    if (g.choices.length > 0) out[g.id] = g.choices[0].id;
  }
  return out;
}

export type ShopOptionResolution =
  | { ok: true; selection: Record<string, string>; groups: PricedShopOption[]; deltaKrw: number }
  | { ok: false; error: string };

/**
 * 클라이언트가 보낸 옵션({그룹id: 선택지id})을 상품의 옵션 화이트리스트로 검증한다.
 *  · 옵션 없음(null·undefined·{}) → 모든 그룹 기본값(첫 선택지) — 구버전 앱 {sku,qty} 와 호환
 *  · 그룹은 있는데 선택지가 없으면 기본값, 모르는 그룹·모르는 선택지는 거절
 *  · 추가금은 여기서 카탈로그의 priceDeltaKrw 만 더한다 — 클라이언트 금액은 읽지 않는다
 */
export function resolveShopOptions(p: ShopProduct, raw: unknown): ShopOptionResolution {
  const groups = p.options || [];
  let input: Record<string, unknown> = {};
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: '옵션 형식이 올바르지 않아요.' };
    }
    input = raw as Record<string, unknown>;
  }
  const known = new Map(groups.map((g) => [g.id, g]));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) {
      return { ok: false, error: `이 상품에서 고를 수 없는 옵션이에요: ${key}` };
    }
  }
  const selection: Record<string, string> = {};
  const priced: PricedShopOption[] = [];
  let deltaKrw = 0;
  for (const g of groups) {
    if (g.choices.length === 0) continue;
    const rawChoice = input[g.id];
    let choice = g.choices[0];
    if (rawChoice !== undefined && rawChoice !== null && rawChoice !== '') {
      const found = typeof rawChoice === 'string' ? g.choices.find((c) => c.id === rawChoice) : undefined;
      if (!found) {
        return { ok: false, error: `‘${g.label}’에서 고를 수 없는 옵션이에요: ${String(rawChoice).slice(0, 30)}` };
      }
      choice = found;
    }
    selection[g.id] = choice.id;
    const delta = Math.max(0, Math.round(Number(choice.priceDeltaKrw) || 0));
    deltaKrw += delta;
    priced.push({
      groupId: g.id,
      groupLabel: g.label,
      choiceId: choice.id,
      choiceLabel: choice.label,
      priceDeltaKrw: delta,
    });
  }
  return { ok: true, selection, groups: priced, deltaKrw };
}

/** 옵션을 고른 줄의 구분 키 — 같은 SKU 라도 옵션이 다르면 다른 줄이다 */
export function shopLineOptionKey(sku: string, selection: Record<string, string> | null | undefined): string {
  const parts = Object.entries(selection || {})
    .filter(([, v]) => typeof v === 'string' && v !== '')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`);
  return parts.length ? `${sku}#${parts.join('&')}` : sku;
}

/* ───────────── 공통 문구 · 한도 ───────────── */

export const SHOP_PRICE_NOTICE = '참고가(예시) 기준 · 확정 견적 별도 안내';
export const SHOP_PAYMENT_NOTE = '아직 온라인 결제는 받지 않습니다. 요청을 주시면 확인 후 확정 견적과 입금·배송 방법을 안내드립니다.';
/** 주문 상태 흐름 (2027-01-02) — 접수 → 확인 → 입금대기 → 입금확인 → 발주 → 완료 / 취소
 *  · 결제(PG)가 아직 없어 입금 확인(paid)은 관리자가 수동으로 체크한다.
 *  · 매출 집계는 입금 확인(paid) 이상 상태(paid · ordered · completed)만 센다. */
export const SHOP_ORDER_STATUS = 'requested';
export const SHOP_ORDER_STATUS_LABEL = '접수됨 · 확정 견적 안내 예정';
export const SHOP_ORDER_STATUS_FLOW = ['requested', 'confirmed', 'awaiting_payment', 'paid', 'ordered', 'shipping', 'completed'] as const;
export const SHOP_ORDER_STATUSES = [...SHOP_ORDER_STATUS_FLOW, 'cancelled'] as const;
export type ShopOrderStatus = (typeof SHOP_ORDER_STATUSES)[number];

/** 상태별 표기 — label 은 앱(고객)에게 보여 주는 문구, adminLabel 은 관리자 콘솔 필터·배지 */
export const SHOP_ORDER_STATUS_META: Record<ShopOrderStatus, { label: string; adminLabel: string }> = {
  requested: { label: SHOP_ORDER_STATUS_LABEL, adminLabel: '접수' },
  confirmed: { label: '확인됨 · 확정 견적 안내', adminLabel: '확인' },
  awaiting_payment: { label: '입금 대기', adminLabel: '입금 대기' },
  paid: { label: '입금 확인됨', adminLabel: '입금 확인' },
  ordered: { label: '발주 완료', adminLabel: '발주' },
  shipping: { label: '배송 중', adminLabel: '배송 중' },
  completed: { label: '완료', adminLabel: '완료' },
  cancelled: { label: '취소됨', adminLabel: '취소' },
};

/** 매출로 집계하는 상태 — 입금 확인(paid) 이상. 취소·입금 전 상태는 매출이 아니다 */
export const SHOP_REVENUE_STATUSES: readonly ShopOrderStatus[] = ['paid', 'ordered', 'shipping', 'completed'];
/** 아직 처리할 일이 남은 상태 — 현황판 '미처리' 카드에 센다 */
export const SHOP_ORDER_PENDING_STATUSES: readonly ShopOrderStatus[] = ['requested', 'confirmed', 'awaiting_payment'];

export function isShopOrderStatus(v: unknown): v is ShopOrderStatus {
  return typeof v === 'string' && (SHOP_ORDER_STATUSES as readonly string[]).includes(v);
}

export function shopOrderStatusLabel(status: unknown): string {
  if (isShopOrderStatus(status)) return SHOP_ORDER_STATUS_META[status].label;
  return SHOP_ORDER_STATUS_LABEL;
}

/** 지금 상태에서 바꿀 수 있는 다음 상태 — 다음 단계 하나(완료 전) + 취소(완료·취소는 끝) */
export function shopOrderNextStatuses(status: unknown): ShopOrderStatus[] {
  if (!isShopOrderStatus(status)) return [];
  if (status === 'completed' || status === 'cancelled') return [];
  const idx = (SHOP_ORDER_STATUS_FLOW as readonly string[]).indexOf(status);
  const next = idx >= 0 && idx < SHOP_ORDER_STATUS_FLOW.length - 1 ? [SHOP_ORDER_STATUS_FLOW[idx + 1]] : [];
  return [...next, 'cancelled'];
}

/* ───────────── 고객 주문 취소 · 반품/교환 요청 (2027-01-02 · 0042) ───────────── */

/** 고객이 접수하는 요청 종류 — 취소 요청(입금 후) · 반품 · 교환 */
export const SHOP_CLAIM_KINDS = ['cancel', 'return', 'exchange'] as const;
export type ShopClaimKind = (typeof SHOP_CLAIM_KINDS)[number];

export const SHOP_CLAIM_KIND_LABEL: Record<ShopClaimKind, string> = {
  cancel: '취소 요청',
  return: '반품 요청',
  exchange: '교환 요청',
};

export const SHOP_CLAIM_STATUSES = ['requested', 'approved', 'rejected', 'completed'] as const;
export type ShopClaimStatus = (typeof SHOP_CLAIM_STATUSES)[number];

export const SHOP_CLAIM_STATUS_LABEL: Record<ShopClaimStatus, string> = {
  requested: '접수됨',
  approved: '승인됨',
  rejected: '거절됨',
  completed: '처리 완료',
};

export const SHOP_CLAIM_STATUS_ADMIN_LABEL: Record<ShopClaimStatus, string> = {
  requested: '접수',
  approved: '승인',
  rejected: '거절',
  completed: '완료',
};

/** 사유 선택지 (필수) — 앱·웹이 같은 목록을 보낸다 */
export const SHOP_CLAIM_REASONS = ['단순 변심', '옵션·수량 변경', '배송 지연', '상품 파손·하자', '오배송', '기타'] as const;

export const SHOP_CLAIM_LIMITS = {
  reasonMax: 40,
  detailMax: 500,
  adminNoteMax: 300,
  /** 같은 IP 해시에서 10분에 접수(휴대폰 확인 시도 포함)할 수 있는 요청 수 */
  maxClaimRequestsPer10Min: 20,
  /** IP 해시별 10분 창 길이 */
  claimWindowMs: 10 * 60_000,
} as const;

/** 입금 확인·발주 이후 직접 취소가 막힐 때의 안내 */
export const SHOP_CLAIM_CANCEL_BLOCKED_MESSAGE = '입금 확인·발주 이후에는 취소 요청 또는 반품/교환으로 접수해 주세요.';

export function isShopClaimKind(v: unknown): v is ShopClaimKind {
  return typeof v === 'string' && (SHOP_CLAIM_KINDS as readonly string[]).includes(v);
}

export function isShopClaimStatus(v: unknown): v is ShopClaimStatus {
  return typeof v === 'string' && (SHOP_CLAIM_STATUSES as readonly string[]).includes(v);
}

export function shopClaimKindLabel(kind: unknown): string {
  return isShopClaimKind(kind) ? SHOP_CLAIM_KIND_LABEL[kind] : '';
}

export function shopClaimStatusLabel(status: unknown): string {
  return isShopClaimStatus(status) ? SHOP_CLAIM_STATUS_LABEL[status] : '';
}

/** 입금 전(접수·확인·입금 대기) — 고객이 바로 취소할 수 있는 상태 */
export function shopDirectCancelAllowed(status: unknown): boolean {
  return status === 'requested' || status === 'confirmed' || status === 'awaiting_payment';
}

/** 지금 주문 상태에서 접수할 수 있는 요청 종류 — paid/ordered: 취소 요청만 · completed: 반품·교환만 */
export function shopClaimAllowedKinds(status: unknown): ShopClaimKind[] {
  if (status === 'paid' || status === 'ordered') return ['cancel'];
  if (status === 'completed') return ['return', 'exchange'];
  return [];
}

/** 관리자 처리 — 접수 → 승인/거절 · 승인 → 완료 (그 밖에는 바꿀 수 없다) */
export function shopClaimNextStatuses(status: unknown): ShopClaimStatus[] {
  if (status === 'requested') return ['approved', 'rejected'];
  if (status === 'approved') return ['completed'];
  return [];
}

/**
 * 주문자 본인 확인 — 주문에 저장된 휴대폰 번호와 입력한 번호를 숫자만 남겨 비교한다.
 *  · 전체 번호가 같으면 통과 · 뒷자리 4자리만 보낸 경우에도 끝 4자리가 같으면 통과
 *  · 그 밖에는 거절(403) — 타인 주문을 임의로 취소하지 못하게 한다.
 */
export function shopPhoneMatches(stored: unknown, input: unknown): boolean {
  const a = normalizeShopPhone(stored);
  const b = normalizeShopPhone(input);
  if (!a || !b) return false;
  if (a === b) return true;
  return b.length === 4 && a.endsWith(b);
}

export interface ShopClaimRow {
  id: number;
  order_no: string;
  kind: string;
  reason: string;
  detail: string;
  status: string;
  admin_note: string;
  created_at: number;
  updated_at: number;
}

/** 관리자 콘솔용 요청 한 건 (전체) */
export function toShopClaim(row: ShopClaimRow) {
  const kind = isShopClaimKind(row.kind) ? row.kind : 'cancel';
  const status = isShopClaimStatus(row.status) ? row.status : 'requested';
  return {
    id: Number(row.id) || 0,
    orderNo: String(row.order_no || ''),
    kind,
    kindLabel: SHOP_CLAIM_KIND_LABEL[kind],
    status,
    statusLabel: SHOP_CLAIM_STATUS_LABEL[status],
    statusAdminLabel: SHOP_CLAIM_STATUS_ADMIN_LABEL[status],
    reason: String(row.reason || ''),
    detail: String(row.detail || ''),
    adminNote: String(row.admin_note || ''),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    nextStatuses: shopClaimNextStatuses(status),
  };
}

/** 주문 요약(고객 응답)·관리자 목록에 붙는 최신 요청 — 개인정보 없음 */
export function toShopClaimSummary(row: ShopClaimRow) {
  const kind = isShopClaimKind(row.kind) ? row.kind : 'cancel';
  const status = isShopClaimStatus(row.status) ? row.status : 'requested';
  return {
    id: Number(row.id) || 0,
    kind,
    kindLabel: SHOP_CLAIM_KIND_LABEL[kind],
    status,
    statusLabel: SHOP_CLAIM_STATUS_LABEL[status],
    reason: String(row.reason || ''),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

/** 직접 취소(POST .../cancel) 본문 검증 — { phone(필수), reason?(선택) } */
export function validateShopDirectCancel(raw: unknown):
  | { ok: true; value: { phone: string; reason: string } }
  | { ok: false; field: string; error: string } {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const phone = normalizeShopPhone(body.phone);
  if (phone.length < 4) {
    return { ok: false, field: 'phone', error: '주문자 휴대폰 번호를 입력해 주세요.' };
  }
  const reason = cleanText(body.reason, SHOP_CLAIM_LIMITS.reasonMax + 40);
  if (reason.length > SHOP_CLAIM_LIMITS.reasonMax) {
    return { ok: false, field: 'reason', error: `사유는 ${SHOP_CLAIM_LIMITS.reasonMax}자 이하로 선택해 주세요.` };
  }
  return { ok: true, value: { phone: String(body.phone ?? ''), reason } };
}

/** 반품·교환·취소 요청(POST .../claims) 본문 검증 — { kind, reason(필수 · 목록), detail?(500), phone } */
export function validateShopClaimInput(raw: unknown):
  | { ok: true; value: { kind: ShopClaimKind; reason: string; detail: string; phone: string } }
  | { ok: false; field: string; error: string } {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (!isShopClaimKind(body.kind)) {
    return { ok: false, field: 'kind', error: '요청 종류는 취소·반품·교환 중 하나여야 해요.' };
  }
  const reason = cleanText(body.reason, SHOP_CLAIM_LIMITS.reasonMax + 20);
  if (!reason) {
    return { ok: false, field: 'reason', error: '사유를 선택해 주세요.' };
  }
  if (!(SHOP_CLAIM_REASONS as readonly string[]).includes(reason)) {
    return { ok: false, field: 'reason', error: `사유는 다음 중에서 선택해 주세요: ${SHOP_CLAIM_REASONS.join(' · ')}` };
  }
  const detail = cleanText(body.detail, SHOP_CLAIM_LIMITS.detailMax + 50);
  if (detail.length > SHOP_CLAIM_LIMITS.detailMax) {
    return { ok: false, field: 'detail', error: `상세 내용은 ${SHOP_CLAIM_LIMITS.detailMax}자 이하로 입력해 주세요.` };
  }
  const phone = normalizeShopPhone(body.phone);
  if (phone.length < 4) {
    return { ok: false, field: 'phone', error: '주문자 휴대폰 번호를 입력해 주세요.' };
  }
  return { ok: true, value: { kind: body.kind, reason, detail, phone: String(body.phone ?? '') } };
}

/* ───────────── 배송비 · 무료배송 기준 (2027-01-02 · 0043) ───────────── */

export const SHOP_SHIPPING_DEFAULTS = { shippingFeeKrw: 3000, freeShippingThresholdKrw: 100000 } as const;

export interface ShopShipping {
  /** 기본 배송비 (원) — 0 이면 배송비 없음 */
  shippingFeeKrw: number;
  /** 이 금액 이상 상품 금액이면 무료배송 — 0 이면 무료배송 기준 없음 */
  freeShippingThresholdKrw: number;
}

function intIn(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^0-9]/g, ''));
  if (!Number.isFinite(n)) return fallback;
  const r = Math.round(n);
  if (r < min || r > max) return fallback;
  return r;
}

/** 설정 값 다듬기 — 없거나 범위 밖이면 기본값(배송비 3,000원 · 100,000원 이상 무료배송) */
export function normalizeShopShipping(raw: { shippingFeeKrw?: unknown; freeShippingThresholdKrw?: unknown } | null | undefined): ShopShipping {
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    shippingFeeKrw: intIn(o.shippingFeeKrw, SHOP_SHIPPING_DEFAULTS.shippingFeeKrw, 0, 1_000_000),
    freeShippingThresholdKrw: intIn(o.freeShippingThresholdKrw, SHOP_SHIPPING_DEFAULTS.freeShippingThresholdKrw, 0, 10_000_000),
  };
}

/** 상품 금액 합계 → 배송비 (서버·앱 같은 규칙) — 기준 이상이면 0원(무료) */
export function shopShippingFee(itemsSubtotalKrw: number, shipping?: ShopShipping | null): number {
  const s = normalizeShopShipping(shipping);
  const sub = Math.max(0, Math.round(Number(itemsSubtotalKrw) || 0));
  if (s.shippingFeeKrw <= 0) return 0;
  if (s.freeShippingThresholdKrw > 0 && sub >= s.freeShippingThresholdKrw) return 0;
  return s.shippingFeeKrw;
}

export interface ShopShippingSummary {
  itemsSubtotalKrw: number;
  shippingFeeKrw: number;
  totalKrw: number;
  freeShippingThresholdKrw: number;
  /** 무료배송까지 남은 금액 — 이미 무료거나 기준이 없으면 0 */
  freeShippingRemainingKrw: number;
  isFreeShipping: boolean;
  shipping: ShopShipping;
}

/** 상품 금액 → 배송비·총 결제 금액 요약 (앱 장바구니·주문 폼이 그대로 쓴다) */
export function shopShippingSummary(itemsSubtotalKrw: number, shipping?: ShopShipping | null): ShopShippingSummary {
  const s = normalizeShopShipping(shipping);
  const items = Math.max(0, Math.round(Number(itemsSubtotalKrw) || 0));
  const fee = shopShippingFee(items, s);
  const remaining = fee > 0 && s.freeShippingThresholdKrw > 0 ? Math.max(0, s.freeShippingThresholdKrw - items) : 0;
  return {
    itemsSubtotalKrw: items,
    shippingFeeKrw: fee,
    totalKrw: items + fee,
    freeShippingThresholdKrw: s.freeShippingThresholdKrw,
    freeShippingRemainingKrw: remaining,
    isFreeShipping: fee === 0,
    shipping: s,
  };
}

/* ───────────── 택배사 · 송장번호 (2027-01-02 · 0043) ───────────── */

export interface ShopCarrierDef {
  code: string;
  name: string;
  /** 배송 조회 주소 — {no} 자리에 송장번호 (직배송은 빈 문자열) */
  trackUrl: string;
}

export const SHOP_CARRIERS: ShopCarrierDef[] = [
  { code: 'cj', name: 'CJ대한통운', trackUrl: 'https://trace.cjlogistics.com/next/tracking.html?wblNo={no}' },
  { code: 'lotte', name: '롯데택배', trackUrl: 'https://www.lotteglogis.com/home/reservation/tracking/linkView?InvNo={no}' },
  { code: 'hanjin', name: '한진택배', trackUrl: 'https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&schLang=KR&wblnumText2={no}' },
  { code: 'post', name: '우체국택배', trackUrl: 'https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1={no}' },
  { code: 'logen', name: '로젠택배', trackUrl: 'https://www.ilogen.com/web/personal/trace/{no}' },
  { code: 'kd', name: '경동화물', trackUrl: 'https://www.kdexp.com/sub4_1.asp?stype=1&p_item={no}' },
  { code: 'direct', name: '직배송', trackUrl: '' },
];

export function isShopCarrier(code: unknown): boolean {
  return typeof code === 'string' && SHOP_CARRIERS.some((c) => c.code === code);
}

export function shopCarrierName(code: unknown): string {
  const c = SHOP_CARRIERS.find((x) => x.code === code);
  return c ? c.name : '';
}

const TRACKING_NO_RE = /^[0-9A-Za-z-]{4,30}$/;

/** 송장번호 다듬기 — 공백 제거 · 4~30자 영숫자/하이픈. 틀리면 '' */
export function normalizeShopTrackingNo(raw: unknown): string {
  const v = String(raw ?? '').replace(/\s+/g, '').trim();
  if (!v || !TRACKING_NO_RE.test(v)) return '';
  return v;
}

/** 택배사 · 송장번호 입력 검증 (관리자) — 둘 다 비우면 배송 정보 지움 · 직배송은 송장번호 없이도 된다 */
export function validateShopShippingInput(raw: unknown):
  | { ok: true; value: { carrier: string; trackingNo: string } }
  | { ok: false; field: string; error: string } {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const carrierRaw = String(body.carrier ?? '').trim();
  if (carrierRaw && !isShopCarrier(carrierRaw)) {
    return { ok: false, field: 'carrier', error: '택배사를 목록에서 골라 주세요.' };
  }
  const trackingRaw = String(body.trackingNo ?? '').trim();
  const trackingNo = trackingRaw ? normalizeShopTrackingNo(trackingRaw) : '';
  if (trackingRaw && !trackingNo) {
    return { ok: false, field: 'trackingNo', error: '송장번호는 4~30자의 숫자·영문·하이픈이어야 해요.' };
  }
  if (!carrierRaw && trackingNo) {
    return { ok: false, field: 'carrier', error: '택배사를 함께 골라 주세요.' };
  }
  if (carrierRaw && carrierRaw !== 'direct' && !trackingNo) {
    return { ok: false, field: 'trackingNo', error: '송장번호를 함께 입력해 주세요.' };
  }
  return { ok: true, value: { carrier: carrierRaw, trackingNo } };
}

/** 배송 조회 링크 — 택배사 조회 주소에 송장번호를 넣는다 (직배송·모르는 택배사는 '') */
export function shopTrackingUrl(carrier: unknown, trackingNo: unknown): string {
  const no = normalizeShopTrackingNo(trackingNo);
  if (!no) return '';
  const c = SHOP_CARRIERS.find((x) => x.code === carrier);
  if (!c || !c.trackUrl) return '';
  return c.trackUrl.replace('{no}', encodeURIComponent(no));
}

/* ───────────── 세금계산서 · 현금영수증 신청 (2027-01-02 · 0043) ───────────── */

export const SHOP_RECEIPT_TYPES = ['none', 'tax_invoice', 'cash_receipt'] as const;
export type ShopReceiptType = (typeof SHOP_RECEIPT_TYPES)[number];
export const SHOP_RECEIPT_TYPE_LABEL: Record<ShopReceiptType, string> = {
  none: '신청 안 함',
  tax_invoice: '세금계산서',
  cash_receipt: '현금영수증',
};
export const SHOP_CASH_USAGES = ['income', 'expense'] as const;
export type ShopCashUsage = (typeof SHOP_CASH_USAGES)[number];
export const SHOP_CASH_USAGE_LABEL: Record<ShopCashUsage, string> = { income: '소득공제', expense: '지출증빙' };

export interface ShopReceiptInput {
  /** none | tax_invoice | cash_receipt */
  type: ShopReceiptType;
  /** 세금계산서 — 사업자등록번호 10자리 · 상호 · 받을 이메일 */
  bizNo: string;
  bizName: string;
  email: string;
  /** 현금영수증 — 휴대폰 번호 또는 사업자등록번호 · 소득공제/지출증빙 */
  cashIdentify: string;
  cashUsage: ShopCashUsage | '';
}

export const SHOP_RECEIPT_EMPTY: ShopReceiptInput = {
  type: 'none',
  bizNo: '',
  bizName: '',
  email: '',
  cashIdentify: '',
  cashUsage: '',
};

export function isShopReceiptType(v: unknown): v is ShopReceiptType {
  return typeof v === 'string' && (SHOP_RECEIPT_TYPES as readonly string[]).includes(v);
}

export function isShopCashUsage(v: unknown): v is ShopCashUsage {
  return typeof v === 'string' && (SHOP_CASH_USAGES as readonly string[]).includes(v);
}

export interface ShopReceiptRow {
  tax_type?: string;
  tax_biz_no?: string;
  tax_biz_name?: string;
  tax_email?: string;
  cash_identify?: string;
  cash_usage?: string;
}

/** DB 행 → 증빙 DTO (관리자 상세·앱 표시용) */
export function toShopReceipt(row: ShopReceiptRow) {
  const type: ShopReceiptType = isShopReceiptType(row.tax_type) ? row.tax_type : 'none';
  const cashUsage: ShopCashUsage | '' = isShopCashUsage(row.cash_usage) ? row.cash_usage : '';
  return {
    type,
    typeLabel: SHOP_RECEIPT_TYPE_LABEL[type],
    bizNo: String(row.tax_biz_no || ''),
    bizName: String(row.tax_biz_name || ''),
    email: String(row.tax_email || ''),
    cashIdentify: String(row.cash_identify || ''),
    cashUsage,
    cashUsageLabel: cashUsage ? SHOP_CASH_USAGE_LABEL[cashUsage] : '',
  };
}

const RECEIPT_BIZ_NO_RE = /^[0-9]{10}$/;
const RECEIPT_CASH_ID_RE = /^(0[0-9]{9,10}|[0-9]{10})$/;

/**
 * 증빙 입력 검증 — body.receipt(또는 아무것도 없으면 '신청 안 함').
 *  · 세금계산서: 사업자등록번호 10자리 · 상호(1~40자) · 이메일(필수)
 *  · 현금영수증: 휴대폰 번호(0으로 시작 10~11자리) 또는 사업자등록번호 10자리 · 용도(소득공제/지출증빙)
 *  · 모두 비어 있고 type 이 없거나 none 이면 { type:'none', …빈 값 }
 */
export function validateShopReceipt(raw: unknown):
  | { ok: true; value: ShopReceiptInput }
  | { ok: false; field: string; error: string } {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const typeRaw = body.type === undefined || body.type === null || body.type === '' ? 'none' : body.type;
  if (!isShopReceiptType(typeRaw)) {
    return { ok: false, field: 'receipt', error: '증빙 종류는 신청 안 함 · 세금계산서 · 현금영수증 중 하나예요.' };
  }
  if (typeRaw === 'none') return { ok: true, value: { ...SHOP_RECEIPT_EMPTY } };

  if (typeRaw === 'tax_invoice') {
    const bizNo = String(body.bizNo ?? '').replace(/[^0-9]/g, '');
    const bizName = cleanText(body.bizName, 60);
    const email = cleanText(body.email, SHOP_ORDER_LIMITS.emailMax + 20);
    if (!RECEIPT_BIZ_NO_RE.test(bizNo)) {
      return { ok: false, field: 'receipt', error: '세금계산서 — 사업자등록번호 10자리를 입력해 주세요.' };
    }
    if (bizName.length < 1 || bizName.length > 40) {
      return { ok: false, field: 'receipt', error: '세금계산서 — 상호를 1~40자로 입력해 주세요.' };
    }
    if (!email || !isShopEmail(email)) {
      return { ok: false, field: 'receipt', error: '세금계산서 — 발행 받을 이메일 주소를 확인해 주세요.' };
    }
    return { ok: true, value: { type: 'tax_invoice', bizNo, bizName, email, cashIdentify: '', cashUsage: '' } };
  }

  // cash_receipt
  const cashIdentify = String(body.cashIdentify ?? '').replace(/[^0-9]/g, '');
  const cashUsage = body.cashUsage;
  if (!RECEIPT_CASH_ID_RE.test(cashIdentify)) {
    return { ok: false, field: 'receipt', error: '현금영수증 — 휴대폰 번호 또는 사업자등록번호를 정확히 입력해 주세요.' };
  }
  if (!isShopCashUsage(cashUsage)) {
    return { ok: false, field: 'receipt', error: '현금영수증 — 용도(소득공제 · 지출증빙)를 선택해 주세요.' };
  }
  return { ok: true, value: { type: 'cash_receipt', bizNo: '', bizName: '', email: '', cashIdentify, cashUsage } };
}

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
  /** 고른 옵션 { 그룹id: 선택지id } — 없으면 기본값 */
  options?: Record<string, string>;
}

export interface ShopOrderCustomer {
  customerName: string;
  phone: string;
  email: string;
  companyName: string;
  siteAddress: string;
  memo: string;
}

export interface PricedShopLine {
  sku: string;
  qty: number;
  brand: string;
  name: string;
  unit: string;
  /** 옵션 추가금을 더한 단가 (참고가) */
  unitRefPriceKrw: number;
  lineRefPriceKrw: number;
  leadTime: string;
  image: string;
  /** 고른 옵션(서버가 확정한 값)과 그 글자 */
  options: PricedShopOption[];
  optionsText: string;
  /** 단가에 더해진 옵션 추가금 합계 */
  unitOptionDeltaKrw: number;
}

export interface ShopOrderPricing {
  lines: PricedShopLine[];
  lineCount: number;
  itemCount: number;
  /** 상품 금액 합계 (배송비 제외) */
  subtotalKrw: number;
  /** 상품 금액 합계 — subtotalKrw 와 같은 값 (이름을 분명히) */
  itemsSubtotalKrw: number;
  /** 배송비 (무료배송 기준 이상이면 0) */
  shippingFeeKrw: number;
  /** 최종 결제 금액 = 상품 금액 + 배송비 (서버가 다시 계산 · 클라이언트 금액 불신) */
  totalKrw: number;
  freeShippingThresholdKrw: number;
  freeShippingRemainingKrw: number;
  isFreeShipping: boolean;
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
export function validateShopOrder(raw: unknown, catalog?: Map<string, ShopProduct>): ShopOrderValidation {
  const products = catalog ?? PRODUCT_BY_SKU;
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const L = SHOP_ORDER_LIMITS;

  const rawItems = Array.isArray(body.items) ? body.items : null;
  if (!rawItems || rawItems.length === 0) {
    return { ok: false, error: '장바구니가 비어 있어요. 자재를 하나 이상 담아 주세요.', field: 'items' };
  }
  if (rawItems.length > L.maxLines) {
    return { ok: false, error: `한 번에 요청할 수 있는 품목은 ${L.maxLines}종까지예요.`, field: 'items' };
  }

  // 같은 SKU 라도 옵션이 다르면 다른 줄 — 옵션을 기본값까지 확정한 키로 묶는다
  const merged = new Map<string, { sku: string; qty: number; options?: Record<string, string> }>();
  for (const it of rawItems) {
    const o = it && typeof it === 'object' && !Array.isArray(it) ? (it as Record<string, unknown>) : {};
    const sku = typeof o.sku === 'string' ? o.sku.trim().toUpperCase() : '';
    const product = sku ? products.get(sku) : undefined;
    if (!sku || !product) {
      return { ok: false, error: `취급하지 않는 품목이에요: ${sku || '(빈 코드)'}`, field: 'items' };
    }
    if (product.isSoldOut) {
      return { ok: false, error: `품절된 품목이에요: ${product.name}`, field: 'items' };
    }
    const resolved = resolveShopOptions(product, o.options);
    if (!resolved.ok) {
      return { ok: false, error: `${product.name} — ${resolved.error}`, field: 'items' };
    }
    const qtyRaw = o.qty;
    const qty = typeof qtyRaw === 'number' ? qtyRaw : Number(String(qtyRaw ?? '').replace(/[^0-9]/g, ''));
    if (!Number.isInteger(qty) || qty < 1) {
      return { ok: false, error: '수량은 1 이상의 정수여야 해요.', field: 'items' };
    }
    if (qty > L.maxQtyPerLine) {
      return { ok: false, error: `품목당 수량은 ${L.maxQtyPerLine}개까지예요.`, field: 'items' };
    }
    const hasOptions = resolved.groups.length > 0;
    const key = shopLineOptionKey(sku, hasOptions ? resolved.selection : undefined);
    const prev = merged.get(key);
    if (prev) {
      prev.qty = Math.min(L.maxQtyPerLine, prev.qty + qty);
    } else {
      merged.set(key, hasOptions ? { sku, qty, options: resolved.selection } : { sku, qty });
    }
  }
  const items: ShopOrderLineInput[] = [...merged.values()].map((l) =>
    l.options ? { sku: l.sku, qty: l.qty, options: l.options } : { sku: l.sku, qty: l.qty },
  );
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

/**
 * 서버가 카탈로그 단가(+옵션 추가금)로 합계를 다시 계산한다 (클라이언트 합계 불신).
 *  · 배송비 설정(shipping)을 주면 상품 금액 + 배송비 = totalKrw — 기준 금액 이상이면 배송비 0(무료).
 *  · shipping 을 주지 않으면 기본 설정(SHOP_SHIPPING_DEFAULTS)으로 계산한다.
 */
export function priceShopOrder(
  items: ShopOrderLineInput[],
  catalog?: Map<string, ShopProduct>,
  shipping?: ShopShipping | null,
): ShopOrderPricing {
  const products = catalog ?? PRODUCT_BY_SKU;
  const lines: PricedShopLine[] = items.map((i) => {
    const p = products.get(i.sku)!;
    const resolved = resolveShopOptions(p, i.options);
    // 검증을 거친 입력이면 항상 ok — 방어적으로 기본값에 떨어뜨린다
    const sel = resolved.ok ? resolved.selection : shopDefaultOptions(p);
    const groups = resolved.ok ? resolved.groups : [];
    const delta = resolved.ok ? resolved.deltaKrw : 0;
    const unit = p.refPriceKrw + delta;
    return {
      sku: p.sku,
      qty: i.qty,
      brand: p.brand,
      name: p.name,
      unit: p.unit,
      unitRefPriceKrw: unit,
      lineRefPriceKrw: unit * i.qty,
      leadTime: p.leadTime,
      image: p.image,
      options: groups,
      optionsText: formatShopOptionsText(groups),
      unitOptionDeltaKrw: delta,
    };
  });
  const subtotalKrw = lines.reduce((s, l) => s + l.lineRefPriceKrw, 0);
  const ship = shopShippingSummary(subtotalKrw, shipping);
  return {
    lines,
    lineCount: lines.length,
    itemCount: lines.reduce((s, l) => s + l.qty, 0),
    subtotalKrw,
    itemsSubtotalKrw: subtotalKrw,
    shippingFeeKrw: ship.shippingFeeKrw,
    totalKrw: ship.totalKrw,
    freeShippingThresholdKrw: ship.freeShippingThresholdKrw,
    freeShippingRemainingKrw: ship.freeShippingRemainingKrw,
    isFreeShipping: ship.isFreeShipping,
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
  let bytes: Uint8Array<ArrayBuffer> | undefined = randomBytes
    ? new Uint8Array(randomBytes.subarray(0, Math.max(4, randomBytes.length)))
    : undefined;
  if (!bytes || bytes.length < 4) {
    bytes = new Uint8Array(new ArrayBuffer(4));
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
  /** 상태가 마지막으로 바뀐 시각 (0 이면 바뀐 적 없음) */
  status_updated_at?: number;
  /** 마지막 상태 변경 사유 (선택) */
  status_reason?: string;
  /** 토스페이먼츠 연동 자리 (결제 없으면 'none') — 2027-01-02 골격 */
  payment_status?: string;
  payment_key?: string;
  payment_amount?: number;
  payment_method?: string;
  paid_at?: number;
  /** 배송비 · 최종 결제 금액 (2027-01-02 · 0043) — 옛 주문은 0 (total = subtotal 로 본다) */
  shipping_fee?: number;
  total_krw?: number;
  /** 증빙 (세금계산서 · 현금영수증) */
  tax_type?: string;
  tax_biz_no?: string;
  tax_biz_name?: string;
  tax_email?: string;
  cash_identify?: string;
  cash_usage?: string;
  /** 배송 — 택배사 코드 · 송장번호 · 배송 시작 시각 */
  carrier?: string;
  tracking_no?: string;
  shipped_at?: number;
}

export interface ShopOrderEventRow {
  id: number;
  order_no: string;
  from_status: string;
  to_status: string;
  reason: string;
  admin_id: string;
  admin_name: string;
  created_at: number;
}

export interface ShopOrderItemDto {
  sku: string;
  brand: string;
  name: string;
  unit: string;
  qty: number;
  unitRefPriceKrw: number;
  lineRefPriceKrw: number;
  leadTime: string;
  image: string;
  options: PricedShopOption[];
  optionsText: string;
  unitOptionDeltaKrw: number;
}

/** items_json → 주문 줄 목록 (망가진 값은 버린다 · 옵션 없는 옛 주문도 그대로 읽는다) */
export function parseShopOrderItems(itemsJson: string | null | undefined): ShopOrderItemDto[] {
  let items: Array<Record<string, unknown>> = [];
  try {
    const parsed = JSON.parse(String(itemsJson || '[]'));
    if (Array.isArray(parsed)) items = parsed as Array<Record<string, unknown>>;
  } catch {
    items = [];
  }
  return items.map((i) => {
    const rawOpts = Array.isArray(i.options) ? (i.options as Array<Record<string, unknown>>) : [];
    const options: PricedShopOption[] = rawOpts
      .map((o) => ({
        groupId: String(o.groupId ?? ''),
        groupLabel: String(o.groupLabel ?? ''),
        choiceId: String(o.choiceId ?? ''),
        choiceLabel: String(o.choiceLabel ?? ''),
        priceDeltaKrw: Math.max(0, Math.round(Number(o.priceDeltaKrw) || 0)),
      }))
      .filter((o) => o.groupId && o.choiceLabel);
    const optionsText = String(i.optionsText ?? '') || formatShopOptionsText(options);
    return {
      sku: String(i.sku ?? ''),
      brand: String(i.brand ?? ''),
      name: String(i.name ?? ''),
      unit: String(i.unit ?? ''),
      qty: Number(i.qty) || 0,
      unitRefPriceKrw: Number(i.unitRefPriceKrw) || 0,
      lineRefPriceKrw: Number(i.lineRefPriceKrw) || 0,
      leadTime: String(i.leadTime ?? ''),
      image: String(i.image ?? ''),
      options,
      optionsText,
      unitOptionDeltaKrw: Math.max(0, Math.round(Number(i.unitOptionDeltaKrw) || 0)),
    };
  });
}

/** 주문번호로 조회했을 때 돌려주는 요약 — 연락처·주소·메모는 내보내지 않는다 · 최신 요청(claim)은 종류·상태·사유·접수시각만 */
export function toShopOrderSummary(
  row: Pick<
    ShopOrderRow,
    'order_no' | 'created_at' | 'status' | 'items_json' | 'item_count' | 'line_count' | 'subtotal_krw'
  > &
    Partial<Pick<ShopOrderRow, 'shipping_fee' | 'total_krw' | 'carrier' | 'tracking_no' | 'shipped_at'>>,
  claim?: ShopClaimRow | null,
) {
  const items = parseShopOrderItems(row.items_json);
  const itemsSubtotal = Number(row.subtotal_krw) || 0;
  const shippingFee = Math.max(0, Math.round(Number(row.shipping_fee) || 0));
  const storedTotal = Math.max(0, Math.round(Number(row.total_krw) || 0));
  const totalKrw = storedTotal > 0 ? storedTotal : itemsSubtotal + shippingFee;
  const carrierName = shopCarrierName(row.carrier);
  const trackingNo = normalizeShopTrackingNo(row.tracking_no);
  return {
    orderNo: row.order_no,
    createdAt: row.created_at,
    status: row.status,
    statusLabel: shopOrderStatusLabel(row.status),
    isSamplePrice: true,
    notice: SHOP_PRICE_NOTICE,
    paymentNote: SHOP_PAYMENT_NOTE,
    lineCount: Number(row.line_count) || items.length,
    itemCount: Number(row.item_count) || 0,
    subtotalKrw: itemsSubtotal,
    itemsSubtotalKrw: itemsSubtotal,
    shippingFeeKrw: shippingFee,
    totalKrw,
    currency: 'KRW' as const,
    items,
    claim: claim ? toShopClaimSummary(claim) : null,
    carrierName,
    trackingNo: carrierName || trackingNo ? trackingNo : '',
    trackingUrl: shopTrackingUrl(row.carrier, trackingNo),
    shippedAt: Number(row.shipped_at) || 0,
  };
}

/** 관리자 콘솔 주문 목록·상세 DTO — 고객 정보·메모·옵션까지 (관리자 전용) */
export function toAdminShopOrder(row: ShopOrderRow) {
  const items = parseShopOrderItems(row.items_json);
  const status = isShopOrderStatus(row.status) ? row.status : 'requested';
  return {
    orderNo: row.order_no,
    createdAt: Number(row.created_at) || 0,
    status: row.status,
    statusLabel: shopOrderStatusLabel(row.status),
    statusAdminLabel: SHOP_ORDER_STATUS_META[status].adminLabel,
    statusUpdatedAt: Number(row.status_updated_at) || 0,
    statusReason: String(row.status_reason || ''),
    customerName: String(row.customer_name || ''),
    phone: String(row.phone || ''),
    email: String(row.email || ''),
    companyName: String(row.company_name || ''),
    siteAddress: String(row.site_address || ''),
    memo: String(row.memo || ''),
    lineCount: Number(row.line_count) || items.length,
    itemCount: Number(row.item_count) || 0,
    subtotalKrw: Number(row.subtotal_krw) || 0,
    itemsSubtotalKrw: Number(row.subtotal_krw) || 0,
    shippingFeeKrw: Math.max(0, Math.round(Number(row.shipping_fee) || 0)),
    totalKrw: (() => {
      const stored = Math.max(0, Math.round(Number(row.total_krw) || 0));
      return stored > 0 ? stored : (Number(row.subtotal_krw) || 0) + Math.max(0, Math.round(Number(row.shipping_fee) || 0));
    })(),
    currency: 'KRW' as const,
    isSamplePrice: true,
    isRevenue: SHOP_REVENUE_STATUSES.includes(status),
    paymentStatus: String(row.payment_status || 'none'),
    paymentMethod: String(row.payment_method || ''),
    paymentAmount: Number(row.payment_amount) || 0,
    paidAt: Number(row.paid_at) || 0,
    receipt: toShopReceipt(row),
    carrier: isShopCarrier(row.carrier) ? String(row.carrier) : '',
    carrierName: shopCarrierName(row.carrier),
    trackingNo: normalizeShopTrackingNo(row.tracking_no),
    trackingUrl: shopTrackingUrl(row.carrier, row.tracking_no),
    shippedAt: Number(row.shipped_at) || 0,
    items,
    nextStatuses: shopOrderNextStatuses(status),
  };
}

/* ───────────── 매출 요약 (관리자 자재 주문 화면 상단 · 2027-01-02) ───────────── */

/** KST(UTC+9) 기준 오늘 00:00 · 이번 주 월요일 00:00 · 이번 달 1일 00:00 (epoch ms) */
export function shopSalesBounds(now: number): { dayStart: number; weekStart: number; monthStart: number } {
  const k = new Date(now + 9 * 3600_000);
  const y = k.getUTCFullYear();
  const m = k.getUTCMonth();
  const d = k.getUTCDate();
  const toMs = (yy: number, mm: number, dd: number) => Date.UTC(yy, mm, dd) - 9 * 3600_000;
  const dayStart = toMs(y, m, d);
  const dow = k.getUTCDay(); // 0=일 … 6=토
  const sinceMonday = (dow + 6) % 7;
  const weekStart = toMs(y, m, d - sinceMonday);
  const monthStart = toMs(y, m, 1);
  return { dayStart, weekStart, monthStart };
}

export interface ShopSalesPeriod {
  /** 그 기간에 접수된 주문 수 (취소 포함) */
  orderCount: number;
  /** 그 기간에 접수된 주문의 합계 금액(참고가, 취소 포함) */
  orderAmountKrw: number;
  /** 매출로 집계하는 주문 수 — 입금 확인(paid) 이상 상태(paid · ordered · completed)만 */
  revenueCount: number;
  /** 매출 합계 금액 (원) */
  revenueKrw: number;
}

export interface ShopSalesStatusRow {
  status: ShopOrderStatus;
  label: string;
  adminLabel: string;
  /** 이 상태로 매출에 잡히는가 */
  isRevenue: boolean;
  count: number;
  amountKrw: number;
}

export interface ShopSalesSummary {
  rule: string;
  revenueStatuses: readonly ShopOrderStatus[];
  today: ShopSalesPeriod;
  week: ShopSalesPeriod;
  month: ShopSalesPeriod;
  byStatus: ShopSalesStatusRow[];
  totalOrders: number;
  totalRevenueKrw: number;
  computedAt: number;
}

export const SHOP_SALES_RULE =
  '매출은 입금 확인(paid) 이상 상태 — 입금 확인 · 발주 · 완료 — 만 집계합니다. 실제 PG·정산 연동 없이 관리자가 수동으로 입금 확인한 기준이며, 결제 수수료·정산 예정액은 계산하지 않습니다.';

/** 주문 행(접수 시각·상태·합계) → 오늘/이번 주/이번 달 + 상태별 요약 */
export function summarizeShopSales(
  rows: Array<{ created_at: number; status: string; subtotal_krw: number }>,
  now: number = Date.now(),
): ShopSalesSummary {
  const b = shopSalesBounds(now);
  const empty = (): ShopSalesPeriod => ({ orderCount: 0, orderAmountKrw: 0, revenueCount: 0, revenueKrw: 0 });
  const today = empty();
  const week = empty();
  const month = empty();
  const byStatus = new Map<ShopOrderStatus, ShopSalesStatusRow>();
  for (const s of SHOP_ORDER_STATUSES) {
    byStatus.set(s, {
      status: s,
      label: SHOP_ORDER_STATUS_META[s].label,
      adminLabel: SHOP_ORDER_STATUS_META[s].adminLabel,
      isRevenue: SHOP_REVENUE_STATUSES.includes(s),
      count: 0,
      amountKrw: 0,
    });
  }
  let totalRevenueKrw = 0;
  for (const r of rows || []) {
    const at = Number(r.created_at) || 0;
    const status = isShopOrderStatus(r.status) ? r.status : 'requested';
    const amount = Math.max(0, Math.round(Number(r.subtotal_krw) || 0));
    const isRev = SHOP_REVENUE_STATUSES.includes(status);
    const st = byStatus.get(status)!;
    st.count += 1;
    st.amountKrw += amount;
    if (isRev) totalRevenueKrw += amount;
    for (const [start, p] of [
      [b.dayStart, today],
      [b.weekStart, week],
      [b.monthStart, month],
    ] as Array<[number, ShopSalesPeriod]>) {
      if (at >= start) {
        p.orderCount += 1;
        p.orderAmountKrw += amount;
        if (isRev) {
          p.revenueCount += 1;
          p.revenueKrw += amount;
        }
      }
    }
  }
  return {
    rule: SHOP_SALES_RULE,
    revenueStatuses: SHOP_REVENUE_STATUSES,
    today,
    week,
    month,
    byStatus: [...byStatus.values()],
    totalOrders: (rows || []).length,
    totalRevenueKrw,
    computedAt: now,
  };
}

/* ───────────── D1 스키마 (지연 생성 · 멱등 — migrations/0039_shop_orders.sql · 0040_shop_order_status.sql 과 같은 표) ───────────── */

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
    ip_hash TEXT NOT NULL DEFAULT '',
    status_updated_at INTEGER NOT NULL DEFAULT 0,
    status_reason TEXT NOT NULL DEFAULT '',
    payment_status TEXT NOT NULL DEFAULT 'none',
    payment_key TEXT NOT NULL DEFAULT '',
    payment_amount INTEGER NOT NULL DEFAULT 0,
    payment_method TEXT NOT NULL DEFAULT '',
    paid_at INTEGER NOT NULL DEFAULT 0,
    shipping_fee INTEGER NOT NULL DEFAULT 0,
    total_krw INTEGER NOT NULL DEFAULT 0,
    tax_type TEXT NOT NULL DEFAULT '',
    tax_biz_no TEXT NOT NULL DEFAULT '',
    tax_biz_name TEXT NOT NULL DEFAULT '',
    tax_email TEXT NOT NULL DEFAULT '',
    cash_identify TEXT NOT NULL DEFAULT '',
    cash_usage TEXT NOT NULL DEFAULT '',
    carrier TEXT NOT NULL DEFAULT '',
    tracking_no TEXT NOT NULL DEFAULT '',
    shipped_at INTEGER NOT NULL DEFAULT 0
  )`,
  // 옛 0039 표에 새 컬럼을 더한다 — 이미 있으면 조용히 넘어간다
  "ALTER TABLE shop_orders ADD COLUMN status_updated_at INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE shop_orders ADD COLUMN status_reason TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'none'",
  "ALTER TABLE shop_orders ADD COLUMN payment_key TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN payment_amount INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE shop_orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN paid_at INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE shop_orders ADD COLUMN shipping_fee INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE shop_orders ADD COLUMN total_krw INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE shop_orders ADD COLUMN tax_type TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN tax_biz_no TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN tax_biz_name TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN tax_email TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN cash_identify TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN cash_usage TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN carrier TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN tracking_no TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE shop_orders ADD COLUMN shipped_at INTEGER NOT NULL DEFAULT 0",
  'CREATE INDEX IF NOT EXISTS idx_shop_orders_ip_created ON shop_orders(ip_hash, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_shop_orders_created ON shop_orders(created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_shop_orders_status ON shop_orders(status, created_at DESC)',
  `CREATE TABLE IF NOT EXISTS shop_order_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no TEXT NOT NULL,
    from_status TEXT NOT NULL DEFAULT '',
    to_status TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    admin_id TEXT NOT NULL DEFAULT '',
    admin_name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_shop_order_events_order ON shop_order_events(order_no, created_at DESC)',
];

/** 취소·반품·교환 요청 표(shop_order_claims) — migrations/0042_shop_order_claims.sql 과 같다 */
export const SHOP_CLAIMS_DDL = [
  `CREATE TABLE IF NOT EXISTS shop_order_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no TEXT NOT NULL,
    kind TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'requested',
    admin_note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT 0
  )`,
  'CREATE INDEX IF NOT EXISTS idx_shop_order_claims_order ON shop_order_claims(order_no, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_shop_order_claims_status ON shop_order_claims(status, created_at DESC)',
];

/* ───────────── 상품 표(shop_products) · 설정 표(shop_settings) — 2027-01-02 ───────────── */

export const SHOP_PRODUCTS_DDL = [
  `CREATE TABLE IF NOT EXISTS shop_products (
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
    is_sold_out INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
  )`,
  // 옛 0041 표에 품절 컬럼을 더한다 — 이미 있으면 조용히 넘어간다 (0043)
  "ALTER TABLE shop_products ADD COLUMN is_sold_out INTEGER NOT NULL DEFAULT 0",
  'CREATE INDEX IF NOT EXISTS idx_shop_products_sort ON shop_products(status, sort_order, sku)',
];

export const SHOP_SETTINGS_DDL = [
  `CREATE TABLE IF NOT EXISTS shop_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    bank_name TEXT NOT NULL DEFAULT '',
    bank_account_number TEXT NOT NULL DEFAULT '',
    bank_account_holder TEXT NOT NULL DEFAULT '',
    shipping_fee INTEGER NOT NULL DEFAULT 3000,
    free_shipping_threshold INTEGER NOT NULL DEFAULT 100000,
    updated_at INTEGER NOT NULL DEFAULT 0
  )`,
  // 옛 0041 표에 배송비 설정 컬럼을 더한다 (0043)
  "ALTER TABLE shop_settings ADD COLUMN shipping_fee INTEGER NOT NULL DEFAULT 3000",
  "ALTER TABLE shop_settings ADD COLUMN free_shipping_threshold INTEGER NOT NULL DEFAULT 100000",
  // app_settings 는 다른 기능도 쓰는 작은 key/value 표 — 없을 때만 만든다
  `CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL DEFAULT 0
  )`,
];

/** 입금 계좌 예금주 기본값 — 법인명 (계좌번호·은행은 관리자가 넣기 전까지 비어 있다) */
export const SHOP_ACCOUNT_HOLDER_DEFAULT = '주식회사 아무것도두려워말라';

let ensured = false;

/** shop 표들(주문 · 상품 · 설정) 보강 (격리 프로세스당 한 번 · 멱등) */
export async function ensureShopSchema(db: D1Database): Promise<void> {
  if (ensured) return;
  try {
    for (const sql of [...SHOP_ORDERS_DDL, ...SHOP_CLAIMS_DDL, ...SHOP_PRODUCTS_DDL, ...SHOP_SETTINGS_DDL]) {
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

export interface ShopProductRow {
  sku: string;
  category: string;
  brand: string;
  name: string;
  spec: string;
  unit: string;
  ref_price_krw: number;
  lead_time: string;
  image: string;
  description: string;
  details_json: string;
  options_json: string;
  sort_order: number;
  status: string;
  is_sample_price: number;
  is_sold_out?: number;
  created_at: number;
  updated_at: number;
}

function parseJsonArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  try {
    const v = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 상품의 스펙 표 · 옵션을 저장용 JSON 으로 다듬는다 (관리자 입력 검증도 같은 함수를 쓴다) */
export function normalizeShopDetails(raw: unknown): { ok: true; details: ShopProductDetail[] } | { ok: false; error: string } {
  const arr = Array.isArray(raw) ? raw : [];
  if (arr.length > 30) return { ok: false, error: '상세 스펙은 30줄까지 넣을 수 있어요.' };
  const out: ShopProductDetail[] = [];
  for (const it of arr) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
    const o = it as Record<string, unknown>;
    const label = String(o.label ?? '').trim().slice(0, 40);
    const value = String(o.value ?? '').trim().slice(0, 200);
    if (!label || !value) continue;
    out.push({ label, value });
  }
  return { ok: true, details: out };
}

export function normalizeShopOptions(raw: unknown): { ok: true; options: ShopOptionGroup[] } | { ok: false; error: string } {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) arr = raw;
  else if (typeof raw === 'string' && raw.trim()) {
    try {
      const v = JSON.parse(raw);
      if (!Array.isArray(v)) return { ok: false, error: '옵션은 [ { id, label, choices: [...] } ] 배열이어야 해요.' };
      arr = v;
    } catch {
      return { ok: false, error: '옵션 JSON 을 읽지 못했어요. 형식을 확인해 주세요.' };
    }
  }
  if (arr.length === 0) return { ok: true, options: [] };
  if (arr.length > 10) return { ok: false, error: '옵션 그룹은 10개까지예요.' };
  const out: ShopOptionGroup[] = [];
  const seenG = new Set<string>();
  for (const g of arr) {
    if (!g || typeof g !== 'object' || Array.isArray(g)) return { ok: false, error: '옵션 그룹 형식이 올바르지 않아요.' };
    const go = g as Record<string, unknown>;
    const id = String(go.id ?? '').trim();
    const label = String(go.label ?? '').trim().slice(0, 40);
    if (!/^[a-z0-9][a-z0-9_-]{0,29}$/.test(id)) {
      return { ok: false, error: `옵션 그룹 id 는 영문 소문자·숫자·-·_ 로 30자 이하예요: ${id || '(빈 값)'}` };
    }
    if (seenG.has(id)) return { ok: false, error: `옵션 그룹 id 가 중복됐어요: ${id}` };
    if (!label) return { ok: false, error: `옵션 그룹 ‘${id}’ 에 이름(label)이 없어요.` };
    seenG.add(id);
    const rawChoices = Array.isArray(go.choices) ? (go.choices as unknown[]) : [];
    if (rawChoices.length < 1 || rawChoices.length > 20) {
      return { ok: false, error: `옵션 그룹 ‘${label}’ 선택지는 1~20개여야 해요.` };
    }
    const choices: ShopOptionChoice[] = [];
    const seenC = new Set<string>();
    for (const c of rawChoices) {
      if (!c || typeof c !== 'object' || Array.isArray(c)) return { ok: false, error: `옵션 그룹 ‘${label}’ 선택지 형식이 올바르지 않아요.` };
      const co = c as Record<string, unknown>;
      const cid = String(co.id ?? '').trim();
      const clabel = String(co.label ?? '').trim().slice(0, 60);
      const deltaRaw = co.priceDeltaKrw === undefined || co.priceDeltaKrw === '' ? 0 : Number(co.priceDeltaKrw);
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(cid)) {
        return { ok: false, error: `옵션 선택지 id 가 올바르지 않아요: ${cid || '(빈 값)'}` };
      }
      if (seenC.has(cid)) return { ok: false, error: `옵션 그룹 ‘${label}’ 선택지 id 가 중복됐어요: ${cid}` };
      if (!clabel) return { ok: false, error: `옵션 선택지 ‘${cid}’ 에 이름이 없어요.` };
      if (!Number.isFinite(deltaRaw) || deltaRaw < 0 || !Number.isInteger(deltaRaw)) {
        return { ok: false, error: `옵션 ‘${clabel}’ 추가금은 0 이상의 정수(원)여야 해요.` };
      }
      seenC.add(cid);
      choices.push({ id: cid, label: clabel, priceDeltaKrw: Math.round(deltaRaw) });
    }
    if (choices[0].priceDeltaKrw !== 0) {
      return { ok: false, error: `옵션 그룹 ‘${label}’ 의 첫 번째 선택지(기본값)는 추가금 0원이어야 해요.` };
    }
    out.push({ id, label, choices });
  }
  return { ok: true, options: out };
}

/** D1 행 → 카탈로그 상품 */
export function rowToShopProduct(r: ShopProductRow): ShopProduct {
  const category = isShopCategory(r.category) ? r.category : 'hardware';
  const details = normalizeShopDetails(parseJsonArray(r.details_json));
  const options = normalizeShopOptions(parseJsonArray(r.options_json));
  return {
    sku: String(r.sku || '').trim().toUpperCase(),
    category,
    categoryLabel: shopCategoryLabel(category),
    brand: String(r.brand || ''),
    name: String(r.name || ''),
    spec: String(r.spec || ''),
    unit: String(r.unit || '개') || '개',
    refPriceKrw: Math.max(0, Math.round(Number(r.ref_price_krw) || 0)),
    leadTime: String(r.lead_time || ''),
    image: String(r.image || ''),
    isSamplePrice: true,
    description: String(r.description || ''),
    details: details.ok ? details.details : [],
    options: options.ok ? options.options : [],
    isSoldOut: Number(r.is_sold_out) === 1,
  };
}

let seededInIsolate = false;

/** shop_products 표가 비어 있으면 코드 카탈로그 20종을 시드로 채운다 (한 번만 — app_settings 표식) */
export async function ensureShopProductsSeeded(db: D1Database): Promise<void> {
  if (seededInIsolate) return;
  await ensureShopSchema(db);
  try {
    const marker = await db
      .prepare("SELECT value FROM app_settings WHERE key = 'shop_products_seeded'")
      .first<{ value: string }>();
    if (marker?.value) {
      seededInIsolate = true;
      return;
    }
    const cnt = await db.prepare('SELECT COUNT(*) AS n FROM shop_products').first<{ n: number }>();
    const now = Date.now();
    if (Number(cnt?.n ?? 0) === 0) {
      const stmts = SHOP_PRODUCTS.map((p, i) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO shop_products
               (sku, category, brand, name, spec, unit, ref_price_krw, lead_time, image, description,
                details_json, options_json, sort_order, status, is_sample_price, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?)`,
          )
          .bind(
            p.sku,
            p.category,
            p.brand,
            p.name,
            p.spec,
            p.unit,
            p.refPriceKrw,
            p.leadTime,
            p.image,
            p.description,
            JSON.stringify(p.details),
            JSON.stringify(p.options),
            i,
            now,
            now,
          ),
      );
      await db.batch(stmts);
    }
    await db
      .prepare(
        "INSERT INTO app_settings (key, value, updated_at) VALUES ('shop_products_seeded', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at",
      )
      .bind(now)
      .run();
    seededInIsolate = true;
  } catch {
    // 다음 요청에서 다시 시도 — 실패해도 호출부가 코드 카탈로그로 동작한다
  }
}

/** 판매중(status='active') 상품 목록 — 실패하면 코드 카탈로그로 떨어진다 */
export async function loadShopCatalog(db: D1Database): Promise<Map<string, ShopProduct>> {
  try {
    await ensureShopProductsSeeded(db);
    const res = await db
      .prepare("SELECT * FROM shop_products WHERE status = 'active' ORDER BY sort_order ASC, sku ASC")
      .all<ShopProductRow>();
    const rows = res.results ?? [];
    return new Map(rows.map((r) => [String(r.sku).toUpperCase(), rowToShopProduct(r)]));
  } catch {
    return PRODUCT_BY_SKU;
  }
}

/** 관리자 목록 — 숨김 포함 전체 */
export async function loadAllShopProducts(
  db: D1Database,
): Promise<Array<{ product: ShopProduct; status: string; sortOrder: number; updatedAt: number }>> {
  await ensureShopProductsSeeded(db);
  const res = await db
    .prepare('SELECT * FROM shop_products ORDER BY sort_order ASC, sku ASC')
    .all<ShopProductRow>();
  return (res.results ?? []).map((r) => ({
    product: rowToShopProduct(r),
    status: String(r.status) === 'hidden' ? 'hidden' : 'active',
    sortOrder: Number(r.sort_order) || 0,
    updatedAt: Number(r.updated_at) || 0,
  }));
}

export const SHOP_SKU_RE = /^[A-Z0-9][A-Z0-9-]{2,19}$/;
const SHOP_IMAGE_URL_RE = /^(\/shop\/img\/[A-Za-z0-9._/-]+|\/api\/shop\/img\/[A-Za-z0-9._/-]+|https:\/\/[^\s"']+)$/;

export type ShopProductInput = {
  sku: string;
  category: ShopCategoryKey;
  brand: string;
  name: string;
  spec: string;
  unit: string;
  refPriceKrw: number;
  leadTime: string;
  image: string;
  description: string;
  details: ShopProductDetail[];
  options: ShopOptionGroup[];
  sortOrder: number;
  status: 'active' | 'hidden';
  /** 품절 여부 (2027-01-02 · 0043) */
  isSoldOut: boolean;
};

export type ShopProductValidation = { ok: true; value: ShopProductInput } | { ok: false; field: string; error: string };

/**
 * 관리자 상품 등록/수정 입력 검증 — 있는 필드만 덮어쓴다(existing 을 주면 병합 후 검증).
 *  · 필수: sku(LM-.. 형식) · category(5종) · brand · name · unit · refPriceKrw(0 이상 정수)
 *  · 이미지: 빈 값 · /shop/img/.. · /api/shop/img/.. · https://.. 만 허용
 */
export function validateShopProductInput(raw: unknown, existing?: ShopProductInput | null): ShopProductValidation {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const pick = (key: string, fallback: unknown) => (body[key] !== undefined ? body[key] : fallback);
  const base = existing || null;
  const str = (v: unknown, max: number) => String(v == null ? '' : v).replace(/\r\n/g, '\n').trim().slice(0, max + 50);

  const skuRaw = String(pick('sku', base?.sku ?? '')).trim().toUpperCase();
  if (!SHOP_SKU_RE.test(skuRaw)) {
    return { ok: false, field: 'sku', error: 'SKU 는 영문 대문자·숫자·- 로 3~20자예요. (예: LM-HW-05)' };
  }
  const category = pick('category', base?.category ?? '');
  if (!isShopCategory(category)) {
    return { ok: false, field: 'category', error: '카테고리는 hardware · switch · lighting · water · tile 중 하나예요.' };
  }
  const brand = str(pick('brand', base?.brand ?? ''), 60);
  if (brand.length < 1 || brand.length > 60) return { ok: false, field: 'brand', error: '브랜드는 1~60자로 입력해 주세요.' };
  const name = str(pick('name', base?.name ?? ''), 120);
  if (name.length < 2 || name.length > 120) return { ok: false, field: 'name', error: '상품명은 2~120자로 입력해 주세요.' };
  const spec = str(pick('spec', base?.spec ?? ''), 160);
  if (spec.length > 160) return { ok: false, field: 'spec', error: '규격은 160자 이하로 입력해 주세요.' };
  const unit = str(pick('unit', base?.unit ?? '개'), 20) || '개';
  if (unit.length > 20) return { ok: false, field: 'unit', error: '단위는 20자 이하로 입력해 주세요.' };
  const priceRaw = pick('refPriceKrw', base?.refPriceKrw ?? 0);
  const refPriceKrw = typeof priceRaw === 'number' ? priceRaw : Number(String(priceRaw ?? '').replace(/[^0-9]/g, ''));
  if (!Number.isInteger(refPriceKrw) || refPriceKrw < 0 || refPriceKrw > 100_000_000) {
    return { ok: false, field: 'refPriceKrw', error: '가격은 0 이상 1억 원 이하의 정수(원)로 입력해 주세요.' };
  }
  const leadTime = str(pick('leadTime', base?.leadTime ?? ''), 40);
  if (leadTime.length > 40) return { ok: false, field: 'leadTime', error: '입고 예상은 40자 이하로 입력해 주세요.' };
  const image = str(pick('image', base?.image ?? ''), 300);
  if (image && !SHOP_IMAGE_URL_RE.test(image)) {
    return { ok: false, field: 'image', error: '사진 주소는 업로드한 사진(/api/shop/img/..) · /shop/img/.. · https:// 주소만 쓸 수 있어요.' };
  }
  const description = str(pick('description', base?.description ?? ''), 600);
  if (description.length > 600) return { ok: false, field: 'description', error: '설명은 600자 이하로 입력해 주세요.' };

  const detailsRes = normalizeShopDetails(pick('details', base?.details ?? []));
  if (!detailsRes.ok) return { ok: false, field: 'details', error: detailsRes.error };
  const optionsRes = normalizeShopOptions(pick('options', base?.options ?? []));
  if (!optionsRes.ok) return { ok: false, field: 'options', error: optionsRes.error };

  const sortRaw = pick('sortOrder', base?.sortOrder ?? 0);
  const sortOrder = Number(sortRaw);
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) {
    return { ok: false, field: 'sortOrder', error: '노출 순서는 0~9999 사이의 정수예요. (작을수록 앞에)' };
  }
  const statusRaw = String(pick('status', base?.status ?? 'active'));
  if (statusRaw !== 'active' && statusRaw !== 'hidden') {
    return { ok: false, field: 'status', error: "상태는 'active'(판매중) 또는 'hidden'(숨김)이에요." };
  }
  const soldRaw = pick('isSoldOut', base?.isSoldOut ?? false);
  const isSoldOut = soldRaw === true || soldRaw === 1 || soldRaw === '1' || soldRaw === 'true';

  return {
    ok: true,
    value: {
      sku: skuRaw,
      category,
      brand,
      name,
      spec,
      unit,
      refPriceKrw,
      leadTime,
      image,
      description,
      details: detailsRes.details,
      options: optionsRes.options,
      sortOrder,
      status: statusRaw,
      isSoldOut,
    },
  };
}

/** 상품 한 줄 저장 (등록·수정 공용) */
export async function saveShopProduct(db: D1Database, v: ShopProductInput, now = Date.now()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO shop_products
         (sku, category, brand, name, spec, unit, ref_price_krw, lead_time, image, description,
          details_json, options_json, sort_order, status, is_sample_price, is_sold_out, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
       ON CONFLICT(sku) DO UPDATE SET
         category = excluded.category, brand = excluded.brand, name = excluded.name, spec = excluded.spec,
         unit = excluded.unit, ref_price_krw = excluded.ref_price_krw, lead_time = excluded.lead_time,
         image = excluded.image, description = excluded.description, details_json = excluded.details_json,
         options_json = excluded.options_json, sort_order = excluded.sort_order, status = excluded.status,
         is_sold_out = excluded.is_sold_out,
         updated_at = excluded.updated_at`,
    )
    .bind(
      v.sku,
      v.category,
      v.brand,
      v.name,
      v.spec,
      v.unit,
      v.refPriceKrw,
      v.leadTime,
      v.image,
      v.description,
      JSON.stringify(v.details),
      JSON.stringify(v.options),
      v.sortOrder,
      v.status,
      v.isSoldOut ? 1 : 0,
      now,
      now,
    )
    .run();
}

/* ───────────── shop_settings — 입금 계좌 (관리자가 넣기 전까지 비어 있다) ───────────── */

export interface ShopSettings {
  bankName: string;
  accountNumber: string;
  accountHolder: string;
  /** 배송비 설정 (2027-01-02 · 0043) — 기본 배송비 · 무료배송 기준 금액 */
  shippingFeeKrw: number;
  freeShippingThresholdKrw: number;
  updatedAt: number;
}

export function emptyShopSettings(): ShopSettings {
  return {
    bankName: '',
    accountNumber: '',
    accountHolder: SHOP_ACCOUNT_HOLDER_DEFAULT,
    shippingFeeKrw: SHOP_SHIPPING_DEFAULTS.shippingFeeKrw,
    freeShippingThresholdKrw: SHOP_SHIPPING_DEFAULTS.freeShippingThresholdKrw,
    updatedAt: 0,
  };
}

export async function getShopSettings(db: D1Database): Promise<ShopSettings> {
  try {
    await ensureShopSchema(db);
    const row = await db
      .prepare(
        'SELECT bank_name, bank_account_number, bank_account_holder, shipping_fee, free_shipping_threshold, updated_at FROM shop_settings WHERE id = 1',
      )
      .first<{
        bank_name: string;
        bank_account_number: string;
        bank_account_holder: string;
        shipping_fee?: number;
        free_shipping_threshold?: number;
        updated_at: number;
      }>();
    if (!row) return emptyShopSettings();
    const shipping = normalizeShopShipping({ shippingFeeKrw: row.shipping_fee, freeShippingThresholdKrw: row.free_shipping_threshold });
    return {
      bankName: String(row.bank_name || ''),
      accountNumber: String(row.bank_account_number || ''),
      accountHolder: String(row.bank_account_holder || '') || SHOP_ACCOUNT_HOLDER_DEFAULT,
      shippingFeeKrw: shipping.shippingFeeKrw,
      freeShippingThresholdKrw: shipping.freeShippingThresholdKrw,
      updatedAt: Number(row.updated_at) || 0,
    };
  } catch {
    return emptyShopSettings();
  }
}

export interface ShopSettingsValue {
  bankName: string;
  accountNumber: string;
  accountHolder: string;
  shippingFeeKrw: number;
  freeShippingThresholdKrw: number;
}

/**
 * 관리자 설정 검증 — 은행명·계좌번호는 함께 비우거나 함께 채운다 (가짜 계좌 금지).
 *  · 배송비 · 무료배송 기준 금액: 상한을 넘거나 정수가 아니면 400. 보내지 않으면 기존 값(없으면 기본값).
 */
export function validateShopSettingsInput(
  raw: unknown,
  existing?: ShopShipping | null,
): { ok: true; value: ShopSettingsValue } | { ok: false; field: string; error: string } {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const bankName = String(body.bankName ?? '').trim().slice(0, 40);
  const accountNumber = String(body.accountNumber ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const accountHolder = String(body.accountHolder ?? '').trim().slice(0, 40) || SHOP_ACCOUNT_HOLDER_DEFAULT;
  if (bankName && !accountNumber) return { ok: false, field: 'accountNumber', error: '계좌번호를 함께 입력해 주세요.' };
  if (accountNumber && !bankName) return { ok: false, field: 'bankName', error: '은행명을 함께 입력해 주세요.' };
  if (accountNumber && !/[0-9]{6,}/.test(accountNumber.replace(/[^0-9]/g, ''))) {
    return { ok: false, field: 'accountNumber', error: '계좌번호 형식을 확인해 주세요. (숫자 6자리 이상)' };
  }
  const ex = normalizeShopShipping(existing);
  const readMoney = (v: unknown, fallback: number, field: string, label: string, max: number): { ok: true; n: number } | { ok: false; field: string; error: string } => {
    if (v === undefined || v === null || v === '') return { ok: true, n: fallback };
    const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9]/g, ''));
    if (!Number.isInteger(n) || n < 0 || n > max) {
      return { ok: false, field, error: `${label}은(는) 0 이상 ${max.toLocaleString('ko-KR')}원 이하의 정수(원)로 입력해 주세요.` };
    }
    return { ok: true, n };
  };
  const fee = readMoney(body.shippingFeeKrw, ex.shippingFeeKrw, 'shippingFeeKrw', '기본 배송비', 1_000_000);
  if (!fee.ok) return fee;
  const thr = readMoney(body.freeShippingThresholdKrw, ex.freeShippingThresholdKrw, 'freeShippingThresholdKrw', '무료배송 기준 금액', 10_000_000);
  if (!thr.ok) return thr;
  return {
    ok: true,
    value: {
      bankName,
      accountNumber,
      accountHolder,
      shippingFeeKrw: fee.n,
      freeShippingThresholdKrw: thr.n,
    },
  };
}

export async function saveShopSettings(db: D1Database, v: ShopSettingsValue, now = Date.now()): Promise<void> {
  await ensureShopSchema(db);
  await db
    .prepare(
      `INSERT INTO shop_settings (id, bank_name, bank_account_number, bank_account_holder, shipping_fee, free_shipping_threshold, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET bank_name = excluded.bank_name, bank_account_number = excluded.bank_account_number,
         bank_account_holder = excluded.bank_account_holder, shipping_fee = excluded.shipping_fee,
         free_shipping_threshold = excluded.free_shipping_threshold, updated_at = excluded.updated_at`,
    )
    .bind(v.bankName, v.accountNumber, v.accountHolder, v.shippingFeeKrw, v.freeShippingThresholdKrw, now)
    .run();
}

/* ───────────── 관리자 주문 CSV 내보내기 (2027-01-02 · 3차) ───────────── */

/**
 * CSV 한 칸 — 엑셀에서 한글·따옴표·줄바꿈이 깨지지 않게 하고, 수식 인젝션을 막는다.
 *  · '=', '+', '-', '@' 로 시작하는 값(또는 탭·CR)은 앞에 작은따옴표(')를 붙여 글자로만 읽게 한다.
 *    (전화번호 '010-…' 는 '-' 로 시작하지 않으므로 그대로 남는다)
 *  · 쉼표 · 큰따옴표 · 줄바꿈이 있으면 큰따옴표로 감싸고 " → "" 로 바꾼다.
 *  · 줄바꿈은 공백으로 접어 한 행이 한 줄을 넘지 않게 한다.
 */
export function csvSafeCell(v: unknown): string {
  let s = String(v == null ? '' : v)
    .replace(/\r\n|\r|\n/g, ' ')
    .trim();
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  if (/[",]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export const SHOP_ORDERS_CSV_HEADER = [
  '주문번호',
  '상태',
  '접수일시',
  '고객명',
  '연락처',
  '이메일',
  '업체명',
  '배송지 주소',
  '품목/옵션 요약',
  '상품금액',
  '배송비',
  '총금액',
  '증빙 구분',
  '사업자번호/현금영수증',
  '택배사',
  '송장번호',
  '메모',
  '최신 클레임',
] as const;

function csvKstDate(ts: number): string {
  const n = Number(ts) || 0;
  if (!n) return '';
  const d = new Date(n + 9 * 3600 * 1000);
  const iso = d.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

/** 주문 행들 → CSV 문자열 (UTF-8 BOM 포함 · 엑셀에서 바로 열면 한글 안 깨짐 · CRLF) */
export function toShopOrdersCsv(rows: ShopOrderRow[], claimsByOrder?: Map<string, ShopClaimRow[]>): string {
  const lines: string[] = [SHOP_ORDERS_CSV_HEADER.join(',')];
  for (const row of rows) {
    const items = parseShopOrderItems(row.items_json);
    const itemsText = items
      .map((it) => `${it.name}${it.optionsText ? ` (${it.optionsText})` : ''} × ${it.qty}`)
      .join(' / ');
    const receipt = toShopReceipt(row);
    const receiptDetail =
      receipt.type === 'tax_invoice'
        ? [receipt.bizNo, receipt.bizName, receipt.email].filter(Boolean).join(' ')
        : receipt.type === 'cash_receipt'
          ? `${receipt.cashIdentify} (${receipt.cashUsageLabel})`
          : '';
    const itemsSubtotal = Number(row.subtotal_krw) || 0;
    const shipping = Math.max(0, Math.round(Number(row.shipping_fee) || 0));
    const storedTotal = Math.max(0, Math.round(Number(row.total_krw) || 0));
    const total = storedTotal > 0 ? storedTotal : itemsSubtotal + shipping;
    const claimList = claimsByOrder?.get(row.order_no) ?? [];
    const latest = claimList[0] ?? null; // 최신순으로 정렬되어 들어온다
    const claimText = latest
      ? [toShopClaimSummary(latest).kindLabel, toShopClaimSummary(latest).statusLabel, latest.reason].filter(Boolean).join(' · ')
      : '';
    const cells: unknown[] = [
      row.order_no,
      shopOrderStatusLabel(row.status),
      csvKstDate(row.created_at),
      row.customer_name,
      row.phone,
      row.email,
      row.company_name,
      row.site_address,
      itemsText,
      itemsSubtotal,
      shipping,
      total,
      receipt.type === 'none' ? '신청 안 함' : receipt.typeLabel,
      receiptDetail,
      shopCarrierName(row.carrier),
      normalizeShopTrackingNo(row.tracking_no),
      row.memo,
      claimText,
    ];
    lines.push(cells.map(csvSafeCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
