// 실행: /workspace/.tools/node/bin/node --test tests/shop-contrast.test.mjs
// 라임 자재 편집샵(shop/shop.css) 글자 대비 검사 — 배포 전 WCAG AA(4.5:1) 확인 (2027-01-02)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../shop/shop.css', import.meta.url), 'utf8');
const rootBlock = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
const vars = {};
for (const m of rootBlock.matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) vars[m[1]] = m[2].toLowerCase();

function lum(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a, b) {
  const la = lum(a), lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test('shop.css 팔레트 — 본문 글자 4.5:1 이상', () => {
  for (const [fg, bg] of [
    ['ink', 'paper'], ['ink-2', 'paper'], ['ink-3', 'paper'], ['ink-4', 'paper'],
    ['ink', 'card'], ['ink-2', 'card'], ['ink-3', 'card'], ['ink-4', 'card'],
    ['ink-3', 'paper-2'], ['ink-2', 'paper-2'], // 카테고리 태그칩 · 미니 주문 요약
    ['lime-ink', 'paper'], ['lime-ink', 'card'], // 강조 제목 · 포커스 테두리 글자
    ['ivory', 'charcoal'], ['lime', 'charcoal'], // 장바구니 알약 · 다크 버튼
    ['on-lime', 'lime'], // 담김 체크 · 완료 아이콘
    ['charcoal', 'lime'],
    ['danger', 'card'], // 오류 메시지
  ]) {
    const r = ratio(vars[fg], vars[bg]);
    assert.ok(r >= 4.5, `${fg}(${vars[fg]}) on ${bg}(${vars[bg]}) = ${r.toFixed(2)} < 4.5`);
  }
});

test('shop.css — 어두운 면(히어로 캡션·특징 카드) 글자 대비', () => {
  // .hero-media figcaption: rgba(20,20,18,.62) + ivory / .feat::after 어두운 그라디언트(18,18,16,.74) + ivory
  const rIvory = ratio(vars.ivory, '#121210');
  assert.ok(rIvory >= 4.5, `ivory on dark ${rIvory.toFixed(2)}`);
  const rLime = ratio(vars.lime, '#121210');
  assert.ok(rLime >= 4.5, `lime on dark ${rLime.toFixed(2)}`);
});

test('shop.css — 44px 안팎의 손가락 표적 · 모바일 한 줄 헤더 규칙', () => {
  assert.ok(/\.cartpill\s*\{[^}]*height:\s*40px/.test(css));
  assert.ok(/\.pill\s*\{[^}]*height:\s*38px/.test(css));
  assert.ok(/\.search input\s*\{[^}]*height:\s*44px/.test(css));
  assert.ok(/\.addbtn\s*\{[^}]*height:\s*36px/.test(css));
  assert.ok(/@media \(max-width: 559px\)/.test(css));
  assert.ok(/\.brand\s*\{[^}]*white-space:\s*nowrap/.test(css));
  assert.ok(/\.field input, \.field textarea\s*\{[^}]*font-family:\s*var\(--sans\)/.test(css));
});
