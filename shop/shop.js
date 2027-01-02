/* =====================================================================
   LAIM SHOP — 라임 자재 편집샵 (2027-01-02)
   의존성 없는 바닐라 JS. 카탈로그는 GET /api/shop/products,
   주문/견적 요청은 POST /api/shop/orders (합계는 서버가 다시 계산).
   · 가격은 모두 참고가(예시) — 실제 결제 없음.
   · 장바구니  localStorage `laim:shop:cart:v1`
   · 내 요청   localStorage `laim:shop:orders:v1`
   · 앱에서 열 때 `?return=laim://shop-return` 이 붙으면, 접수 후
     「라임 앱으로 돌아가기」 버튼으로 orderNo 를 넘겨 앱 「내 주문」에 저장한다.
   ===================================================================== */
(function () {
  'use strict';

  var API_PRODUCTS = '/api/shop/products';
  var API_ORDERS = '/api/shop/orders';
  var API_CONFIG = '/api/shop/config';
  var KEY_CART = 'laim:shop:cart:v1';
  var KEY_ORDERS = 'laim:shop:orders:v1';
  var MAX_QTY = 999;

  var $ = function (sel, root) { return (root || document).querySelector(sel); };

  var shopConfig = null; // GET /api/shop/config — 입금 계좌(관리자 설정)
  function bankLineText(){
    var b = shopConfig && shopConfig.bank;
    if (b && b.ready) return '입금 계좌 · ' + b.bankName + ' ' + b.accountNumber + (b.accountHolder ? ' (' + b.accountHolder + ')' : '');
    return '주문 접수 후 입금 계좌를 안내해 드려요';
  }
  function loadShopConfig(){
    return fetch(API_CONFIG, { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(function(r){ return r.json(); })
      .then(function(c){ if (c && c.ok) { shopConfig = c; if (state.view === 'form' || state.view === 'done' || state.view === 'cart') { try { renderDrawer(); } catch (e) {} } } })
      .catch(function(){});
  }

  var state = {
    products: [],
    categories: [],
    bySku: {},
    filter: 'all',
    query: '',
    cart: [],
    orders: [],
    detailSku: null,
    detailQty: 1,
    view: 'cart',
    lastOrder: null,
    loaded: false,
    loadError: false,
    submitting: false,
  };

  var returnUrl = readReturnUrl();

  /* ───────────── 작은 도우미 ───────────── */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function won(n) { return '₩' + Math.round(Number(n) || 0).toLocaleString('ko-KR'); }
  function unitShort(u) { return String(u || '').split('(')[0].trim(); }
  function comma(n) { return (Math.round(Number(n) || 0)).toLocaleString('ko-KR'); }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmtDate(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '.' + pad2(d.getMonth() + 1) + '.' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function readStore(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function writeStore(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 저장 공간 없음 — 이번 방문만 유지 */ }
  }
  function readReturnUrl() {
    try {
      var r = new URLSearchParams(location.search).get('return') || '';
      // 앱 딥링크(laim://…)만 받는다 — 다른 주소로 튕겨 보내지 않는다
      return /^laim:\/\/[A-Za-z0-9._~\-\/?#=&%]*$/.test(r) ? r : '';
    } catch (e) { return ''; }
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('on'); }, 1900);
  }

  /* ───────────── 저장소 ───────────── */

  function loadCart() {
    var raw = readStore(KEY_CART, []);
    if (!Array.isArray(raw)) return [];
    var out = [];
    raw.forEach(function (it) {
      if (!it || typeof it.sku !== 'string') return;
      var qty = Math.floor(Number(it.qty) || 0);
      if (qty < 1) return;
      if (state.bySku[it.sku]) {
        var prev = out.find(function (o) { return o.sku === it.sku; });
        if (prev) prev.qty = Math.min(MAX_QTY, prev.qty + Math.min(MAX_QTY, qty));
        else out.push({ sku: it.sku, qty: Math.min(MAX_QTY, qty) });
      }
    });
    return out;
  }
  function saveCart() { writeStore(KEY_CART, state.cart); }
  function loadOrders() {
    var raw = readStore(KEY_ORDERS, []);
    return Array.isArray(raw) ? raw.filter(function (o) { return o && typeof o.orderNo === 'string'; }) : [];
  }
  function saveOrders() { writeStore(KEY_ORDERS, state.orders.slice(0, 40)); }

  function cartCount() { return state.cart.reduce(function (s, i) { return s + i.qty; }, 0); }
  function cartSubtotal() {
    return state.cart.reduce(function (s, i) {
      var p = state.bySku[i.sku];
      return s + (p ? p.refPriceKrw * i.qty : 0);
    }, 0);
  }
  function updateCartCount(pop) {
    var el = $('#cartCount');
    if (!el) return;
    el.textContent = String(cartCount());
    if (pop) {
      el.classList.remove('pop');
      void el.offsetWidth;
      el.classList.add('pop');
    }
  }
  function addToCart(sku, qty, silent) {
    if (!state.bySku[sku]) return;
    var it = state.cart.find(function (i) { return i.sku === sku; });
    if (it) it.qty = Math.min(MAX_QTY, it.qty + qty);
    else state.cart.push({ sku: sku, qty: Math.min(MAX_QTY, qty) });
    saveCart();
    updateCartCount(true);
    if (!silent) toast('장바구니에 담았어요');
  }
  function setCartQty(sku, qty) {
    if (qty < 1) { state.cart = state.cart.filter(function (i) { return i.sku !== sku; }); }
    else {
      var it = state.cart.find(function (i) { return i.sku === sku; });
      if (it) it.qty = Math.min(MAX_QTY, qty);
    }
    saveCart();
    updateCartCount(false);
  }

  /* ───────────── 카탈로그 그리기 ───────────── */

  function renderPills() {
    var total = state.products.length;
    var html = '<button class="pill" role="tab" type="button" data-cat="all" aria-selected="' + (state.filter === 'all') + '">전체 <span class="n">' + total + '</span></button>';
    state.categories.forEach(function (c) {
      html += '<button class="pill" role="tab" type="button" data-cat="' + esc(c.key) + '" aria-selected="' + (state.filter === c.key) + '">' + esc(c.label) + ' <span class="n">' + c.count + '</span></button>';
    });
    $('#pills').innerHTML = html;
  }

  function renderFeature() {
    var host = $('#feature');
    if (state.loadError || !state.loaded) { host.innerHTML = ''; return; }
    if (state.query.trim()) { host.innerHTML = ''; return; }
    if (state.filter === 'all') {
      host.innerHTML = '<div class="feature-grid" aria-label="카테고리별로 보기">' + state.categories.map(function (c) {
        return '<button class="feat" type="button" data-cat="' + esc(c.key) + '" aria-label="' + esc(c.label) + ' 카테고리 ' + c.count + '종 보기">' +
          '<img src="' + esc(c.image) + '" alt="" width="1344" height="756" loading="lazy" decoding="async">' +
          '<span class="feat-txt"><span class="feat-en">' + esc(c.en) + '</span><span class="feat-ko" style="display:block">' + esc(c.label) + '</span><span class="feat-brands" style="display:block">' + esc(c.brands) + '</span></span>' +
          '</button>';
      }).join('') + '</div>';
      return;
    }
    var cat = state.categories.find(function (c) { return c.key === state.filter; });
    if (!cat) { host.innerHTML = ''; return; }
    host.innerHTML = '<div class="cat-banner">' +
      '<img src="' + esc(cat.image) + '" alt="" width="1344" height="756" decoding="async">' +
      '<div class="cat-banner-txt"><span class="en">' + esc(cat.en) + ' — ' + esc(cat.brands) + '</span><h2>' + esc(cat.label) + '</h2><p>' + esc(cat.blurb) + '</p></div>' +
      '</div>';
  }

  function matchesQuery(p, q) {
    if (!q) return true;
    var hay = [p.brand, p.name, p.spec, p.categoryLabel, p.description, p.sku].join(' ').toLowerCase();
    return q.split(/\s+/).every(function (w) { return !w || hay.indexOf(w) !== -1; });
  }

  function filteredProducts() {
    var q = state.query.trim().toLowerCase();
    return state.products.filter(function (p) {
      if (state.filter !== 'all' && p.category !== state.filter) return false;
      return matchesQuery(p, q);
    });
  }

  function cardHtml(p) {
    return '<article class="card">' +
      '<button class="card-media" type="button" data-open="' + esc(p.sku) + '" aria-label="' + esc(p.name) + ' 상세 보기">' +
        '<img src="' + esc(p.image) + '" alt="' + esc(p.brand + ' ' + p.name) + '" width="900" height="600" loading="lazy" decoding="async">' +
        '<span class="card-cat">' + esc(p.categoryLabel) + '</span>' +
      '</button>' +
      '<div class="card-body">' +
        '<span class="card-brand">' + esc(p.brand) + '</span>' +
        '<button class="card-name" type="button" data-open="' + esc(p.sku) + '">' + esc(p.name) + '</button>' +
        '<p class="card-spec">' + esc(p.spec) + '</p>' +
        '<div class="card-foot">' +
          '<div class="card-price"><span class="lab"></span><span class="val">' + won(p.refPriceKrw) + '<small>/' + esc(unitShort(p.unit)) + '</small></span></div>' +
          '<button class="addbtn" type="button" data-add="' + esc(p.sku) + '" aria-label="' + esc(p.name) + ' 장바구니에 담기">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>담기</button>' +
        '</div>' +
      '</div>' +
    '</article>';
  }

  function renderGrid() {
    var grid = $('#grid');
    var empty = $('#empty');
    var secTitle = $('#secTitle');
    var secCount = $('#secCount');

    if (state.loadError) {
      grid.innerHTML = '';
      secTitle.textContent = '자재 목록';
      secCount.textContent = '';
      $('#emptyTitle').textContent = '자재 목록을 불러오지 못했어요';
      $('#emptyText').textContent = '잠시 후 다시 시도해 주세요. 네트워크 연결을 확인해 주세요.';
      var rb = $('#emptyReset');
      rb.textContent = '다시 불러오기';
      rb.setAttribute('data-act', 'reload');
      empty.hidden = false;
      return;
    }
    var list = filteredProducts();
    var cat = state.categories.find(function (c) { return c.key === state.filter; });
    var q = state.query.trim();
    secTitle.textContent = q ? '검색 결과' : (cat ? cat.label : '전체 자재');
    secCount.textContent = list.length + ' / ' + state.products.length + '종';

    if (!list.length) {
      grid.innerHTML = '';
      $('#emptyTitle').textContent = '찾는 자재가 없어요';
      $('#emptyText').textContent = '다른 검색어로 찾아보거나, 전체 목록에서 다시 골라 보세요.';
      var eb = $('#emptyReset');
      eb.textContent = '전체 자재 보기';
      eb.setAttribute('data-act', 'reset');
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    grid.innerHTML = list.map(cardHtml).join('');
  }

  function renderAll() {
    renderPills();
    renderFeature();
    renderGrid();
    updateCartCount(false);
  }

  /* ───────────── 상세 시트 ───────────── */

  function openDetail(sku) {
    var p = state.bySku[sku];
    if (!p) return;
    state.detailSku = sku;
    state.detailQty = 1;
    $('#dImg').src = p.image;
    $('#dImg').alt = p.brand + ' ' + p.name;
    $('#dBrand').textContent = p.brand;
    $('#dCat').textContent = p.categoryLabel;
    $('#dSku').textContent = p.sku;
    $('#dName').textContent = p.name;
    $('#dDesc').textContent = p.description;
    $('#dPrice').textContent = won(p.refPriceKrw);
    $('#dUnit').textContent = '/ ' + p.unit;
    $('#dLead').textContent = p.leadTime;
    $('#dSpecs').innerHTML = p.details.map(function (d) {
      return '<div class="row"><dt>' + esc(d.label) + '</dt><dd>' + esc(d.value) + '</dd></div>';
    }).join('');
    $('#dQty').textContent = '1';
    $('#dMinus').disabled = true;
    $('#dAddText').textContent = '장바구니 담기';
    $('#dScroll').scrollTop = 0;

    showOverlay('#detail');
    pushOverlayState();
    setTimeout(function () { try { $('#dClose').focus({ preventScroll: true }); } catch (e) {} }, 60);
  }

  function setDetailQty(next) {
    state.detailQty = Math.max(1, Math.min(MAX_QTY, next));
    $('#dQty').textContent = String(state.detailQty);
    $('#dMinus').disabled = state.detailQty <= 1;
    var p = state.bySku[state.detailSku];
    $('#dAddText').textContent = state.detailQty > 1 && p
      ? '장바구니 담기 · ' + won(p.refPriceKrw * state.detailQty)
      : '장바구니 담기';
  }

  /* ───────────── 오버레이 공통 (스크림 · 스크롤 잠금 · 뒤로가기) ───────────── */

  var overlayOpen = false;
  var lastFocus = null;
  var hideTimers = {};

  function showOverlay(sel) {
    var el = $(sel);
    if (!el) return;
    if (!overlayOpen) lastFocus = document.activeElement;
    overlayOpen = true;
    clearTimeout(hideTimers[sel]);
    var scrim = $('#scrim');
    scrim.hidden = false;
    el.hidden = false;
    document.body.classList.add('locked');
    requestAnimationFrame(function () {
      scrim.classList.add('on');
      el.classList.add('on');
    });
  }
  function hideOverlay(sel) {
    var el = $(sel);
    if (!el || el.hidden) return;
    el.classList.remove('on');
    var scrim = $('#scrim');
    var others = ['#detail', '#drawer'].filter(function (s) { return s !== sel && $(s) && !$(s).hidden; });
    if (!others.length) {
      scrim.classList.remove('on');
      hideTimers['#scrim'] = setTimeout(function () { scrim.hidden = true; }, 260);
    }
    hideTimers[sel] = setTimeout(function () {
      el.hidden = true;
      if (!others.length) document.body.classList.remove('locked');
    }, 400);
    overlayOpen = others.length > 0;
    if (!overlayOpen && lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
    }
  }
  function pushOverlayState() {
    try {
      if (!(history.state && history.state.shopOverlay)) history.pushState({ shopOverlay: true }, '');
    } catch (e) {}
  }
  function closeAllOverlays(fromPop) {
    hideOverlay('#detail');
    hideOverlay('#drawer');
    state.detailSku = null;
    if (!fromPop) {
      try { if (history.state && history.state.shopOverlay) history.back(); } catch (e) {}
    }
  }
  window.addEventListener('popstate', function () {
    if (overlayOpen) {
      hideOverlay('#detail');
      hideOverlay('#drawer');
      state.detailSku = null;
    }
  });

  /* ───────────── 장바구니 · 주문/견적 요청 · 내 요청 드로어 ───────────── */

  function openDrawer(view) {
    state.view = view;
    renderDrawer();
    showOverlay('#drawer');
    pushOverlayState();
    setTimeout(function () { try { $('#drawerClose').focus({ preventScroll: true }); } catch (e) {} }, 60);
  }

  function drawerTitle() {
    if (state.view === 'form') return '주문/견적 요청';
    if (state.view === 'done') return '요청 완료';
    if (state.view === 'history') return '내 요청';
    return '장바구니';
  }
  function drawerSub() {
    if (state.view === 'cart') return cartCount() ? cartCount() + ' ITEMS' : '';
    if (state.view === 'form') return 'REQUEST';
    if (state.view === 'history') return state.orders.length ? state.orders.length + ' REQUESTS' : '';
    return '';
  }

  function renderDrawer() {
    if (!state.loaded && state.view === 'cart') { /* 아직 카탈로그 전 — 빈 장바구니로 보인다 */ }
    $('#drawerTitle').textContent = drawerTitle();
    $('#drawerSub').textContent = drawerSub();
    var body = $('#drawerBody');
    var foot = $('#drawerFoot');
    body.scrollTop = 0;

    if (state.view === 'cart') {
      if (!state.cart.length) {
        body.innerHTML = '<div class="blank">' +
          '<div class="blank-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 8.5h11l-.9 10.2a1.6 1.6 0 0 1-1.6 1.5H9a1.6 1.6 0 0 1-1.6-1.5L6.5 8.5Z"/><path d="M9 8.5V7a3 3 0 0 1 6 0v1.5"/></svg></div>' +
          '<strong>장바구니가 비어 있어요</strong><p>마음에 드는 자재를 담아<br>견적을 요청해 보세요.</p>' +
          '<button class="primary" type="button" data-act="browse" style="max-width:220px;margin:0 auto"><span class="dot" aria-hidden="true"></span>자재 둘러보기</button>' +
          '</div>';
        foot.innerHTML = '<p class="notice">요청을 남기면 확정 견적을 안내드려요. 아직 온라인 결제는 받지 않습니다.</p>';
        bindDrawerActs();
        return;
      }
      body.innerHTML = state.cart.map(function (i) {
        var p = state.bySku[i.sku];
        if (!p) return '';
        return '<div class="citem" data-sku="' + esc(p.sku) + '">' +
          '<div class="citem-img"><img src="' + esc(p.image) + '" alt="" width="76" height="76" loading="lazy"></div>' +
          '<div class="citem-main">' +
            '<div class="citem-top"><span class="citem-brand">' + esc(p.brand) + '</span>' +
              '<button type="button" class="citem-rm" data-act="rm" data-sku="' + esc(p.sku) + '" aria-label="' + esc(p.name) + ' 빼기">빼기</button></div>' +
            '<span class="citem-name">' + esc(p.name) + '</span>' +
            '<span class="citem-spec">' + esc(p.spec) + ' · ' + won(p.refPriceKrw) + '/' + esc(p.unit) + '</span>' +
            '<div class="citem-row">' +
              '<div class="qty sm" role="group" aria-label="' + esc(p.name) + ' 수량">' +
                '<button type="button" data-act="dec" data-sku="' + esc(p.sku) + '" aria-label="수량 줄이기"' + (i.qty <= 1 ? ' disabled' : '') + '>−</button>' +
                '<span aria-live="polite">' + i.qty + '</span>' +
                '<button type="button" data-act="inc" data-sku="' + esc(p.sku) + '" aria-label="수량 늘리기">+</button>' +
              '</div>' +
              '<span class="line">' + won(p.refPriceKrw * i.qty) + '</span>' +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('');
      foot.innerHTML =
        '<div class="sumrow"><span>품목 ' + state.cart.length + '종 · 수량 ' + cartCount() + '개</span><span>배송비 확정 견적 시 안내</span></div>' +
        '<div class="sumrow big"><span>합계</span><b>' + won(cartSubtotal()) + '</b></div>' +
        '<p class="notice">지금 결제되지 않으며, 요청을 확인한 뒤 확정 견적과 입금·배송 방법을 알려드립니다.</p>' +
        '<button class="primary" type="button" data-act="next"><span class="dot" aria-hidden="true"></span>주문/견적 요청하기</button>';
      bindDrawerActs();
      return;
    }

    if (state.view === 'form') {
      var itemLines = state.cart.map(function (i) {
        var p = state.bySku[i.sku];
        return p ? '<div class="mo-row"><span>' + esc(p.name) + ' × ' + i.qty + '</span><span>' + won(p.refPriceKrw * i.qty) + '</span></div>' : '';
      }).join('');
      body.innerHTML =
        '<button type="button" class="backlink" data-act="back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>장바구니로 돌아가기</button>' +
        '<div class="form-head"><h3>연락처를 남겨 주세요</h3><p>확인 후 <b>확정 견적</b>과 입금·배송 방법을 안내드려요. 지금은 결제가 없습니다.</p></div>' +
        '<div class="mini-order">' + itemLines +
          '<div class="mo-total"><span>합계 · ' + state.cart.length + '종 ' + cartCount() + '개</span><b>' + won(cartSubtotal()) + '</b></div>' +
        '</div>' +
        '<p class="bank-line">' + esc(bankLineText()) + '</p>' +
        '<form id="orderForm" novalidate autocomplete="on">' +
          '<div class="form-err" id="formErr" role="alert"></div>' +
          fieldHtml('customerName', '이름', true, '<input id="f-customerName" name="customerName" type="text" autocomplete="name" placeholder="주문하시는 분 성함" maxlength="40" required>') +
          fieldHtml('phone', '휴대폰 번호', true, '<input id="f-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="010-0000-0000" maxlength="20" required>') +
          fieldHtml('email', '이메일', false, '<input id="f-email" name="email" type="email" inputmode="email" autocomplete="email" placeholder="견적서를 받아볼 이메일" maxlength="120">', '선택') +
          fieldHtml('companyName', '업체명', false, '<input id="f-companyName" name="companyName" type="text" autocomplete="organization" placeholder="업체 · 상호" maxlength="60">', '선택') +
          fieldHtml('siteAddress', '현장 주소', false, '<input id="f-siteAddress" name="siteAddress" type="text" autocomplete="street-address" placeholder="시공 현장 주소" maxlength="200">', '선택') +
          fieldHtml('memo', '요청 메모', false, '<textarea id="f-memo" name="memo" placeholder="필요한 수량 · 색상 · 납기 등 참고하실 내용" maxlength="500"></textarea>', '선택') +
        '</form>' +
        '<p class="form-note">요청을 보내면 확인 후 연락드립니다. 온라인 결제는 아직 준비 중이에요.</p>';
      foot.innerHTML = '<button class="primary" type="submit" form="orderForm" id="submitOrder"><span class="dot" aria-hidden="true"></span><span id="submitText">주문/견적 요청 보내기</span></button>';
      bindDrawerActs();
      var form = $('#orderForm');
      form.addEventListener('submit', onSubmitOrder);
      restoreFormDraft();
      return;
    }

    if (state.view === 'done') {
      var o = state.lastOrder;
      if (!o) { state.view = 'cart'; renderDrawer(); return; }
      var sum = o.summary;
      var rows = sum.items.map(function (it) {
        return '<div class="drow"><span>' + esc(it.name) + ' × ' + it.qty + '</span><span>' + won(it.lineRefPriceKrw) + '</span></div>';
      }).join('');
      body.innerHTML =
        '<div class="done">' +
          '<div class="done-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></div>' +
          '<h3>요청이 접수되었어요</h3>' +
          '<p>확인 후 확정 견적과 입금·배송 방법을<br>남겨 주신 연락처로 안내드릴게요.</p>' +
          '<button class="orderno" type="button" data-act="copy" aria-label="주문번호 복사">' + esc(o.orderNo) + '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="10" height="10" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg></button>' +
          '<div class="statuschip">' + esc(o.statusLabel || '접수됨 · 확정 견적 안내 예정') + '</div>' +
        '</div>' +
        '<div class="done-list">' + rows +
          '<div class="drow"><span>합계 · ' + sum.lineCount + '종 ' + sum.itemCount + '개</span><span>' + won(sum.subtotalKrw) + '</span></div>' +
        '</div>' +
        '<p class="notice" style="margin-top:14px">' + esc(sum.paymentNote || '아직 온라인 결제는 받지 않습니다. 요청을 주시면 확인 후 확정 견적과 입금·배송 방법을 안내드립니다.') + '</p>' +
        '<p class="bank-line">' + esc(bankLineText()) + '</p>';
      var fh = '';
      if (returnUrl) {
        fh += '<button class="primary lime" type="button" data-act="return"><span>라임 앱으로 돌아가 내 주문에 저장</span></button>';
      }
      fh += '<div class="row2" style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
        '<button class="ghostbtn" type="button" data-act="copy">주문번호 복사</button>' +
        '<button class="ghostbtn" type="button" data-act="continue">쇼핑 계속하기</button></div>';
      foot.innerHTML = fh;
      bindDrawerActs();
      return;
    }

    if (state.view === 'history') {
      if (!state.orders.length) {
        body.innerHTML = '<div class="blank">' +
          '<div class="blank-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h10a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 17 20H7a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 7 4Z"/><path d="M8.5 9h7M8.5 12.5h7M8.5 16h4"/></svg></div>' +
          '<strong>아직 요청한 주문이 없어요</strong><p>자재 편집샵에서 담아 보세요.<br>요청을 남기면 이곳에 차곡차곡 쌓입니다.</p>' +
          '<button class="primary" type="button" data-act="browse" style="max-width:240px;margin:0 auto"><span class="dot" aria-hidden="true"></span>자재 편집샵에서 담아 보기</button>' +
          '</div>';
        foot.innerHTML = '<p class="notice">이 기기에서 남긴 주문/견적 요청만 보입니다. 주문번호를 누르면 접수 상태를 다시 확인합니다.</p>';
        bindDrawerActs();
        return;
      }
      body.innerHTML = state.orders.map(function (r) {
        var first = r.items && r.items[0] ? r.items[0].name : '주문 요청';
        var more = r.items && r.items.length > 1 ? ' 외 ' + (r.items.length - 1) + '종' : '';
        return '<button class="hist" type="button" data-act="refresh" data-no="' + esc(r.orderNo) + '">' +
          '<div class="hist-top"><span class="hist-no">' + esc(r.orderNo) + '</span><span class="hist-date">' + esc(fmtDate(r.createdAt)) + '</span></div>' +
          '<p class="hist-sum">' + esc(first + more) + ' · 수량 ' + (r.itemCount || 0) + '개</p>' +
          '<div class="hist-foot"><span class="statuschip">' + esc(r.statusLabel || '접수됨 · 확정 견적 안내 예정') + '</span><b>' + won(r.subtotalKrw) + '</b></div>' +
          '</button>';
      }).join('') +
        '<p class="notice" style="margin-top:12px">주문번호를 누르면 최신 접수 상태를 다시 확인합니다. 이 목록은 이 기기에만 저장됩니다.</p>';
      foot.innerHTML = '<button class="primary" type="button" data-act="browse"><span class="dot" aria-hidden="true"></span>자재 편집샵 둘러보기</button>';
      bindDrawerActs();
      return;
    }
  }

  function fieldHtml(name, label, required, inputHtml, optional) {
    return '<label class="field" id="fw-' + name + '" for="f-' + name + '">' +
      '<span class="lb">' + esc(label) + (required ? ' <i aria-hidden="true">*</i>' : '') + (optional ? ' <em>' + esc(optional) + '</em>' : '') + '</span>' +
      inputHtml +
      '<span class="msg" id="msg-' + name + '" role="alert"></span>' +
      '</label>';
  }

  function setFieldError(name, msg) {
    var w = $('#fw-' + name);
    var m = $('#msg-' + name);
    if (!w || !m) return;
    if (msg) { w.classList.add('err'); m.textContent = msg; }
    else { w.classList.remove('err'); m.textContent = ''; }
  }

  function bindDrawerActs() {
    var host = $('#drawer');
    var old = host.getAttribute('data-bound');
    if (old === '1') return;
    host.setAttribute('data-bound', '1');
    host.addEventListener('click', function (ev) {
      var el = ev.target.closest('[data-act]');
      if (!el) return;
      var act = el.getAttribute('data-act');
      var sku = el.getAttribute('data-sku');
      if (act === 'browse') {
        closeDrawerOnly();
        var cat = $('#catalog');
        if (cat) cat.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (act === 'next') { state.view = 'form'; renderDrawer(); return; }
      if (act === 'back') { state.view = 'cart'; renderDrawer(); return; }
      if (act === 'continue') { closeDrawerOnly(); return; }
      if (act === 'dec') {
        var it = state.cart.find(function (i) { return i.sku === sku; });
        if (it) { setCartQty(sku, it.qty - 1); renderDrawer(); }
        return;
      }
      if (act === 'inc') {
        var it2 = state.cart.find(function (i) { return i.sku === sku; });
        if (it2) { setCartQty(sku, it2.qty + 1); renderDrawer(); }
        return;
      }
      if (act === 'rm') { setCartQty(sku, 0); renderDrawer(); toast('장바구니에서 뺐어요'); return; }
      if (act === 'copy') {
        var no = state.lastOrder ? state.lastOrder.orderNo : '';
        copyText(no);
        return;
      }
      if (act === 'return') {
        if (!state.lastOrder || !returnUrl) return;
        var join = returnUrl.indexOf('?') === -1 ? '?' : '&';
        location.href = returnUrl + join + 'orderNo=' + encodeURIComponent(state.lastOrder.orderNo);
        return;
      }
      if (act === 'refresh') {
        refreshOrder(el.getAttribute('data-no'));
        return;
      }
    });
  }

  function closeDrawerOnly() {
    hideOverlay('#drawer');
    try { if (history.state && history.state.shopOverlay) history.back(); } catch (e) {}
  }

  function copyText(text) {
    if (!text) return;
    var done = function () { toast('주문번호를 복사했어요'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text, done); });
    } else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      done();
    } catch (e) { toast('주문번호: ' + text); }
  }

  function refreshOrder(orderNo) {
    if (!orderNo) return;
    toast('접수 상태를 확인하고 있어요…');
    fetch(API_ORDERS + '?orderNo=' + encodeURIComponent(orderNo), { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, data: d }; }); })
      .then(function (res) {
        if (!res.ok || !res.data || !res.data.order) {
          toast((res.data && res.data.error) || '주문 상태를 확인하지 못했어요');
          return;
        }
        var o = res.data.order;
        state.orders = state.orders.map(function (r) {
          if (r.orderNo !== o.orderNo) return r;
          return {
            orderNo: r.orderNo,
            createdAt: o.createdAt,
            status: o.status,
            statusLabel: o.statusLabel,
            itemCount: o.itemCount,
            lineCount: o.lineCount,
            subtotalKrw: o.subtotalKrw,
            items: (o.items || []).map(function (i) { return { brand: i.brand, name: i.name, qty: i.qty }; }),
          };
        });
        saveOrders();
        if (state.view === 'history') renderDrawer();
        toast('접수 상태 · ' + (o.statusLabel || '접수됨'));
      })
      .catch(function () { toast('네트워크 문제로 확인하지 못했어요'); });
  }

  /* ───────────── 폼 저장/복원 · 검증 · 전송 ───────────── */

  var DRAFT_KEY = 'laim:shop:formDraft:v1';
  function saveFormDraft() {
    var f = $('#orderForm');
    if (!f) return;
    var d = {};
    ['customerName', 'phone', 'email', 'companyName', 'siteAddress', 'memo'].forEach(function (k) {
      var el = f.elements[k];
      if (el) d[k] = el.value;
    });
    writeStore(DRAFT_KEY, d);
  }
  function restoreFormDraft() {
    var d = readStore(DRAFT_KEY, null);
    var f = $('#orderForm');
    if (!f || !d || typeof d !== 'object') return;
    ['phone', 'email', 'companyName', 'siteAddress', 'memo'].forEach(function (k) {
      if (f.elements[k] && typeof d[k] === 'string') f.elements[k].value = d[k];
    });
  }

  function validateForm(f) {
    var v = {
      customerName: f.elements.customerName.value.trim(),
      phone: f.elements.phone.value.trim(),
      email: f.elements.email.value.trim(),
      companyName: f.elements.companyName.value.trim(),
      siteAddress: f.elements.siteAddress.value.trim(),
      memo: f.elements.memo.value.trim(),
    };
    var errs = {};
    if (v.customerName.length < 2) errs.customerName = '이름을 2자 이상 입력해 주세요.';
    else if (v.customerName.length > 40) errs.customerName = '이름은 40자 이하로 입력해 주세요.';
    var digits = v.phone.replace(/[^0-9]/g, '').replace(/^82/, '0');
    if (!/^0\d{8,10}$/.test(digits)) errs.phone = '휴대폰 번호를 정확히 입력해 주세요. (예: 010-1234-5678)';
    if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) errs.email = '이메일 주소 형식을 확인해 주세요.';
    return { v: v, errs: errs };
  }

  function onSubmitOrder(ev) {
    ev.preventDefault();
    if (state.submitting) return;
    var form = $('#orderForm');
    var btn = $('#submitOrder');
    var errBox = $('#formErr');
    if (!form || !state.cart.length) { state.view = 'cart'; renderDrawer(); return; }
    var res = validateForm(form);
    ['customerName', 'phone', 'email', 'companyName', 'siteAddress', 'memo'].forEach(function (k) { setFieldError(k, res.errs[k] || ''); });
    errBox.classList.remove('on');
    errBox.textContent = '';
    var firstErr = Object.keys(res.errs)[0];
    if (firstErr) {
      var fe = form.elements[firstErr];
      if (fe && fe.focus) fe.focus();
      return;
    }

    state.submitting = true;
    if (btn) btn.disabled = true;
    var st = $('#submitText');
    if (st) st.textContent = '보내는 중…';

    var payload = {
      items: state.cart.map(function (i) { return { sku: i.sku, qty: i.qty }; }),
      customerName: res.v.customerName,
      phone: res.v.phone,
      email: res.v.email,
      companyName: res.v.companyName,
      siteAddress: res.v.siteAddress,
      memo: res.v.memo,
    };

    fetch(API_ORDERS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, data: d }; }).catch(function () { return { ok: false, status: r.status, data: {} }; }); })
      .then(function (out) {
        state.submitting = false;
        if (btn) btn.disabled = false;
        if (st) st.textContent = '주문/견적 요청 보내기';
        if (!out.ok || !out.data || !out.data.ok) {
          var d = out.data || {};
          if (d.fields && typeof d.fields === 'object') {
            Object.keys(d.fields).forEach(function (k) { setFieldError(k, String(d.fields[k])); });
          }
          errBox.textContent = d.error || ('요청을 보내지 못했어요. 잠시 후 다시 시도해 주세요. (' + out.status + ')');
          errBox.classList.add('on');
          errBox.scrollIntoView({ block: 'nearest' });
          return;
        }
        var data = out.data;
        state.lastOrder = data;
        var rec = {
          orderNo: data.orderNo,
          createdAt: data.createdAt || Date.now(),
          status: data.status || 'requested',
          statusLabel: data.statusLabel || '접수됨 · 확정 견적 안내 예정',
          itemCount: data.summary.itemCount,
          lineCount: data.summary.lineCount,
          subtotalKrw: data.summary.subtotalKrw,
          items: data.summary.items.map(function (i) { return { brand: i.brand, name: i.name, qty: i.qty }; }),
        };
        state.orders = [rec].concat(state.orders.filter(function (o) { return o.orderNo !== rec.orderNo; })).slice(0, 40);
        saveOrders();
        try { localStorage.removeItem(DRAFT_KEY); } catch (e) {}
        state.cart = [];
        saveCart();
        updateCartCount(false);
        state.view = 'done';
        renderDrawer();
        toast('주문/견적 요청을 접수했어요 · ' + data.orderNo);
      })
      .catch(function () {
        state.submitting = false;
        if (btn) btn.disabled = false;
        if (st) st.textContent = '주문/견적 요청 보내기';
        errBox.textContent = '네트워크 연결을 확인하고 다시 시도해 주세요.';
        errBox.classList.add('on');
      });
  }

  /* ───────────── 카탈로그 불러오기 ───────────── */

  function loadCatalog() {
    state.loadError = false;
    state.loaded = false;
    fetch(API_PRODUCTS, { headers: { Accept: 'application/json' } })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        if (!data || !data.ok || !Array.isArray(data.items)) throw new Error('bad payload');
        state.products = data.items;
        state.categories = Array.isArray(data.categories) ? data.categories : [];
        state.bySku = {};
        data.items.forEach(function (p) { state.bySku[p.sku] = p; });
        state.loaded = true;
        state.cart = loadCart();
        state.orders = loadOrders();
        renderAll();
        if (state.view === 'history' && !$('#drawer').hidden) renderDrawer();
      })
      .catch(function () {
        state.loadError = true;
        state.loaded = false;
        renderGrid();
      });
  }

  /* ───────────── 이벤트 연결 ───────────── */

  function scrollToCatalogTop() {
    var cat = document.getElementById('catalog');
    if (!cat) return;
    var y = cat.getBoundingClientRect().top;
    // sticky 헤더(64) + 필터 바(약 68) 아래로 목록 첫머리가 오게 — 이미 아래에 있으면 스크롤하지 않는다
    if (y < 120) window.scrollTo({ top: Math.max(0, window.scrollY + y - 150), behavior: 'smooth' });
  }

  function bind() {
    // 카테고리 알약
    $('#pills').addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-cat]');
      if (!b) return;
      state.filter = b.getAttribute('data-cat');
      renderPills();
      renderFeature();
      renderGrid();
      scrollToCatalogTop();
    });

    // 카테고리 특징 카드 · 배너
    $('#feature').addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-cat]');
      if (!b) return;
      state.filter = b.getAttribute('data-cat');
      renderPills();
      renderFeature();
      renderGrid();
      scrollToCatalogTop();
    });

    // 검색
    var q = $('#q');
    var onQuery = function () {
      state.query = q.value || '';
      $('#qClear').classList.toggle('on', state.query.length > 0);
      renderFeature();
      renderGrid();
    };
    q.addEventListener('input', onQuery);
    $('#qClear').addEventListener('click', function () {
      q.value = '';
      onQuery();
      q.focus();
    });

    // 빈 상태 버튼
    $('#emptyReset').addEventListener('click', function () {
      var act = this.getAttribute('data-act');
      if (act === 'reload') { loadCatalog(); return; }
      state.filter = 'all';
      state.query = '';
      q.value = '';
      $('#qClear').classList.remove('on');
      renderAll();
    });

    // 상품 카드 — 상세 열기 / 바로 담기
    $('#grid').addEventListener('click', function (ev) {
      var add = ev.target.closest('[data-add]');
      if (add) {
        addToCart(add.getAttribute('data-add'), 1, true);
        add.classList.add('done');
        add.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>담김';
        setTimeout(function () {
          add.classList.remove('done');
          add.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>담기';
        }, 1100);
        return;
      }
      var open = ev.target.closest('[data-open]');
      if (open) openDetail(open.getAttribute('data-open'));
    });

    // 상세
    $('#dClose').addEventListener('click', function () { closeAllOverlays(); });
    $('#dMinus').addEventListener('click', function () { setDetailQty(state.detailQty - 1); });
    $('#dPlus').addEventListener('click', function () { setDetailQty(state.detailQty + 1); });
    $('#dAdd').addEventListener('click', function () {
      if (!state.detailSku) return;
      addToCart(state.detailSku, state.detailQty, true);
      toast(state.detailQty + '개를 장바구니에 담았어요');
      closeAllOverlays();
    });

    // 드로어 열기/닫기
    $('#btnCart').addEventListener('click', function () { openDrawer(state.cart.length ? 'cart' : 'cart'); });
    $('#btnHistory').addEventListener('click', function () { state.orders = loadOrders(); openDrawer('history'); });
    $('#btnHistoryFoot').addEventListener('click', function () { state.orders = loadOrders(); openDrawer('history'); });
    $('#drawerClose').addEventListener('click', function () { closeDrawerOnly(); });
    $('#scrim').addEventListener('click', function () { closeAllOverlays(); });
    $('#btnTop').addEventListener('click', function () { window.scrollTo({ top: 0, behavior: 'smooth' }); });

    // ESC — 열린 오버레이 닫기
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && overlayOpen) closeAllOverlays();
    });

    // 폼 입력 시 오류 표시 지우기 · 초안 저장
    document.addEventListener('input', function (ev) {
      var f = ev.target;
      if (!f || !f.closest || !f.closest('#orderForm')) return;
      if (f.name) setFieldError(f.name, '');
      saveFormDraft();
    });
  }

  /* ───────────── 시작 ───────────── */

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  function start() {
    state.cart = loadCart();
    state.orders = loadOrders();
    bind();
    updateCartCount(false);
    renderPills();
    loadCatalog();
  }
})();

  // 입금 계좌 설정 불러오기 (2027-01-02)
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', loadShopConfig); else loadShopConfig();
