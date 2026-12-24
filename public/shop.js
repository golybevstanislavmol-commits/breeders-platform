// Магазин: корзина без перезагрузки страницы, фильтры, галерея, расчёт суммы при оформлении.
(function () {
  var fmt = function (n) { return new Intl.NumberFormat('ru-RU').format(n) + ' ₽'; };
  var onCartPage = location.pathname === '/app/cart';

  // Если браузер показал страницу из кэша «Назад/Вперёд», данные могли устареть — обновляем.
  window.addEventListener('pageshow', function (e) { if (e.persisted) location.reload(); });

  function renderBuy(form, qty) {
    var big = form.classList.contains('big');
    var pid = form.dataset.pid, max = +(form.dataset.max || 999);
    form.innerHTML = '<input type="hidden" name="product_id" value="' + pid + '">' + (qty
      ? '<input type="hidden" name="set" value="1"><div class="stepper"><button name="qty" value="' + (qty - 1) + '" aria-label="Меньше">−</button><span>' + qty + '</span><button name="qty" value="' + (qty + 1) + '" aria-label="Больше"' + (qty >= max ? ' disabled title="До ' + max + ' шт. на позицию"' : '') + '>+</button></div>'
      : big ? '<div class="qty-pick"><button type="button" data-d="-1" aria-label="Меньше">−</button><input name="qty" type="number" min="1" max="' + max + '" value="1" inputmode="numeric" aria-label="Количество"><button type="button" data-d="1" aria-label="Больше">+</button></div><button class="btn-add">Добавить в корзину</button>'
      : '<button name="qty" value="1" class="btn-add">В корзину</button>');
  }

  // Счётчик корзины есть в шапке и в нижней панели на телефоне — обновляем оба.
  function setCount(n) {
    document.querySelectorAll('.js-cart').forEach(function (c) {
      c.textContent = n;
      c.classList.toggle('hide', !n);
      c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump');
    });
  }

  var plural = function (n, one, few, many) {
    var m10 = n % 10, m100 = n % 100;
    return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many;
  };
  var num = function (n) { return new Intl.NumberFormat('ru-RU').format(n); };
  var $ = function (id) { return document.getElementById(id); };
  var setText = function (id, t) { var el = $(id); if (el) el.textContent = t; };

  var orderPoints = window.loyaltyPoints;

  // Корзина: итоги считаем только по отмеченным товарам.
  function cartTotals() {
    var rows = document.querySelectorAll('.cart-row[data-price]');
    var total = 0, count = 0, sel = 0;
    var panel = $('cartOffer'), selected = [];
    rows.forEach(function (r) {
      var cb = r.querySelector('.js-sel'), on = cb && cb.checked;
      r.classList.toggle('off', !on);
      if (!on) return;
      var q = +r.querySelector('.stepper span').textContent;
      sel++; count += q; total += q * Math.round(+r.dataset.price * 100);
      if (panel) selected.push({id:+r.dataset.pid, brand:r.dataset.brand, price:+r.dataset.price, qty:q});
    });
    var subtotal = total / 100;
    if (panel) {
      if (!window.ProductOffers || !window.ShopOffers || !window.deskRedemption) return;
      var rules = JSON.parse(panel.dataset.rules);
      var result = window.ProductOffers.calculate(selected, rules);
      var offer = result.offer, hint = offer ? '' : window.ShopOffers.hint(selected, rules);
      panel.hidden = !offer && !hint;
      panel.classList.toggle('hint', !!hint);
      panel.querySelector('b').textContent = offer ? offer.title : hint;
      panel.querySelector('strong').textContent = offer ? '−' + fmt(offer.saving) : '';
      panel.querySelector('small').textContent = window.ShopOffers.gift(offer, result.items, rules);
      subtotal = result.subtotal;
      total = Math.round(result.total * 100);
      count += offer && offer.giftQty || 0;
    }
    var sum = $('cartSum');
    if (sum && $('earnPts')) setText('earnPts', num(orderPoints(total, +sum.dataset.earn)));
    if (sum && $('maxPts')) {
      var cap = Math.min(100, Math.max(0, +sum.dataset.redeem));
      var limit = Math.min(+sum.dataset.balance, orderPoints(total, cap));
      if (panel) limit = window.ShopOffers.maxPoints(offer, result.items, result.total, limit);
      setText('maxPts', num(limit));
    }
    total /= 100;
    setText('itemsCount', count); setText('itemsTotal', fmt(subtotal)); setText('pay', fmt(total));
    setText('barTotal', fmt(total)); setText('barCount', count + ' ' + plural(count, 'товар', 'товара', 'товаров'));
    var bar = $('buybar'); if (bar) bar.classList.toggle('hide', !count);
    document.querySelectorAll('.js-go').forEach(function (a) { a.classList.toggle('disabled', !count); a.setAttribute('aria-disabled', count ? 'false' : 'true'); });
    document.querySelectorAll('.js-none').forEach(function (x) { x.classList.toggle('hide', !!count); });
    var del = $('delSel'); if (del) del.classList.toggle('hide', !sel);
    var all = $('selAll');
    if (all) { all.checked = rows.length > 0 && sel === rows.length; all.indeterminate = sel > 0 && sel < rows.length; }
  }
  function updateCart(pid, qty) {
    var row = document.querySelector('.cart-row[data-pid="' + pid + '"]');
    if (row) {
      if (!qty) {
        var box = row.closest('.cart-list');
        row.remove();
        if (box && !box.querySelector('.cart-row')) box.remove();
      } else row.querySelector('.c-sum').textContent = fmt(qty * +row.dataset.price);
    }
    if (!document.querySelector('.cart-row')) { location.reload(); return; } // покажем «Корзина пуста»
    cartTotals();
  }
  function postSelect(data) {
    data.append('_', '1');
    fetch('/app/cart/select', { method: 'POST', body: data, headers: { Accept: 'application/json' }, credentials: 'same-origin' }).catch(function () {});
  }
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.classList && t.classList.contains('js-sel')) {
      cartTotals();
      postSelect(new URLSearchParams({ product_id: t.value, on: t.checked ? '1' : '0' }));
    } else if (t.id === 'selAll') {
      document.querySelectorAll('.js-sel').forEach(function (c) { c.checked = t.checked; });
      cartTotals();
      postSelect(new URLSearchParams({ all: '1', on: t.checked ? '1' : '0' }));
    }
  });
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('.js-go.disabled');
    if (a) e.preventDefault();
  });
  if ($('selAll')) cartTotals();

  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form.matches('form.buy, form.c-del')) return;
    e.preventDefault();
    var data = new URLSearchParams(new FormData(form));
    if (e.submitter && e.submitter.name) data.set(e.submitter.name, e.submitter.value);
    var pid = data.get('product_id');
    form.classList.add('busy');
    fetch(form.action, { method: 'POST', body: data, headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (j) {
        // одинаковые кнопки одного товара на странице (карточка и «похожие») обновляем вместе
        document.querySelectorAll('form.buy[data-pid="' + pid + '"]').forEach(function (f) { renderBuy(f, j.qty); });
        if (j.capped) {
          var n = document.createElement('div'); n.className = 'buy-note'; n.textContent = 'До ' + j.max + ' шт. на позицию';
          form.after(n); setTimeout(function () { n.remove(); }, 3500);
        }
        setCount(j.count);
        var to = document.querySelector('.to-cart');
        if (to) to.classList.toggle('hide', !j.qty);
        if (onCartPage) updateCart(pid, j.qty);
      })
      .catch(function () { form.submit(); })
      .then(function () { form.classList.remove('busy'); });
  });

  // Карточка с несколькими фасовками: переключаем цену, кнопку, фото и ссылку.
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.pcard .var[data-vid]');
    if (!b || b.classList.contains('on')) return;
    var card = b.closest('.pcard');
    // У выбранной фасовки галерея уже на экране. Убираем её в свой шаблон
    // на время переключения, чтобы не передавать дубликат с сервера.
    var previous = card.querySelector('.var-pane:not([hidden]) .pack-photos');
    var current = card.querySelector('.tile-photos');
    card.querySelectorAll('.var').forEach(function (x) { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    card.querySelectorAll('.var-pane').forEach(function (p) { p.hidden = p.dataset.vid !== b.dataset.vid; });
    var link = card.querySelector('a.pcard-name');
    link.href = b.dataset.href;
    link.querySelector('.tile-brand').textContent = b.dataset.brand;
    link.querySelector('.tile-name').textContent = b.dataset.name;
    var photos = card.querySelector('.var-pane:not([hidden]) .pack-photos');
    current.replaceWith(photos.content);
    previous.content.replaceChildren(current);
    var strip = card.querySelector('.photo-strip');
    if (strip) {
      var selected = card.querySelector('.tile-dots [aria-pressed="true"]');
      var index = selected ? Array.from(selected.parentNode.children).indexOf(selected) : 0;
      showPhoto(strip, index, 'high');
      strip.scrollLeft = index * strip.clientWidth;
    }
  });

  // Выбор количества перед добавлением в корзину.
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.qty-pick button');
    if (!b) return;
    var i = b.parentNode.querySelector('input');
    i.value = Math.min(+i.max || 999, Math.max(1, (parseInt(i.value, 10) || 1) + +b.dataset.d));
  });

  // Фильтры: применяем сразу при изменении.
  var ff = document.getElementById('ff');
  if (ff) {
    var brandSearch = ff.querySelector('.brand-search');
    if (brandSearch) {
      var group = brandSearch.closest('.fgroup');
      var brands = group.querySelectorAll('input[name="brand"]');
      var moreBrands = group.querySelector('.fmore');
      var wasOpen = null;
      var normalizeBrand = function (s) {
        return s.toLowerCase().replace(/ё/g, 'е').replace(/[\s-]+/g, '');
      };
      var filterBrands = function () {
        var query = normalizeBrand(brandSearch.value);
        var matches = 0;
        brands.forEach(function (box) {
          var match = normalizeBrand(box.value).includes(query);
          box.closest('label').hidden = !match;
          if (match) matches++;
        });
        group.querySelector('.brand-empty').hidden = matches > 0;
        if (!moreBrands) return;
        if (query && wasOpen === null) wasOpen = moreBrands.open;
        if (query) moreBrands.open = true;
        else if (wasOpen !== null) {
          moreBrands.open = wasOpen || !!moreBrands.querySelector(':checked');
          wasOpen = null;
        }
      };
      brandSearch.hidden = false;
      brandSearch.addEventListener('input', filterBrands);
      brandSearch.addEventListener('change', function (e) { e.stopPropagation(); });
      brandSearch.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') e.preventDefault();
        if (e.key === 'Escape' && brandSearch.value) {
          e.preventDefault(); e.stopPropagation();
          brandSearch.value = '';
          filterBrands();
        }
      });
      ff.addEventListener('reset', function () { setTimeout(filterBrands, 0); });
    }
    // Ползунок веса: две ручки по ступеням реальных фасовок.
    [].forEach.call(ff.querySelectorAll('.wslider'), function (w) {
      var stops = w.dataset.stops.split(',').map(Number), last = stops.length - 1;
      var A = w.querySelector('.ws-a'), Bh = w.querySelector('.ws-b'), fill = w.querySelector('.ws-fill');
      var mn = w.querySelector('[name=wmin]'), mx = w.querySelector('[name=wmax]');
      var fmt = function (g) { return String(g < 1000 ? g : g / 1000).replace('.', ',') + (g < 1000 ? ' г' : ' кг'); };
      var draw = function (e) {
        var a = +A.value, b = +Bh.value;
        if (a > b) { if (e && e.target === A) A.value = a = b; else Bh.value = b = a; }
        w.querySelector('.ws-lo').textContent = fmt(stops[a]); w.querySelector('.ws-hi').textContent = fmt(stops[b]);
        fill.style.left = 'calc(12px + (100% - 24px) * ' + (a / last) + ')'; fill.style.right = 'calc(12px + (100% - 24px) * ' + (1 - b / last) + ')';
        mn.value = stops[a]; mn.disabled = a === 0 && a !== b; mx.value = stops[b]; mx.disabled = b === last && a !== b;
      };
      A.addEventListener('input', draw); Bh.addEventListener('input', draw); draw();
      // Перетаскивание: берём ближайшую ручку и ведём её за пальцем/мышью.
      var track = w.querySelector('.ws-track'), drag = null;
      var at = function (e) { var r = track.getBoundingClientRect(); return Math.round(Math.min(1, Math.max(0, (e.clientX - r.left - 12) / (r.width - 24))) * last); };
      track.addEventListener('pointerdown', function (e) {
        var i = at(e), a = +A.value, b = +Bh.value;
        drag = Math.abs(i - a) < Math.abs(i - b) || (Math.abs(i - a) === Math.abs(i - b) && i < a) ? A : Bh;
        track.setPointerCapture(e.pointerId); drag.focus(); drag.value = i; draw({ target: drag }); e.preventDefault();
      });
      track.addEventListener('pointermove', function (e) { if (drag) { drag.value = at(e); draw({ target: drag }); } });
      var end = function () { if (!drag) return; drag = null; if (window.matchMedia('(max-width: 900px)').matches) ff.dispatchEvent(new Event('change')); else ff.submit(); };
      track.addEventListener('pointerup', end); track.addEventListener('pointercancel', end);
    });
    var wait, mobile = function () { return window.matchMedia('(max-width: 900px)').matches; };
    var panel = document.getElementById('sfilters'), apply = panel && panel.querySelector('.sf-apply');
    // На телефоне фильтры — отдельный экран: выбираем, видим «Показать N товаров», жмём — применяем.
    var countTimer, countRequest, countVersion = 0;
    function stopRecount() {
      countVersion++;
      clearTimeout(countTimer);
      if (countRequest) countRequest.abort();
      countRequest = null;
    }
    var recount = function () {
      if (!apply) return;
      stopRecount();
      var version = countVersion;
      apply.disabled = false;
      apply.textContent = 'Показать';
      countTimer = setTimeout(function () {
        var q = new URLSearchParams(new FormData(ff)).toString();
        countRequest = window.AbortController ? new AbortController() : null;
        fetch('/app/shop/count?' + q, { credentials: 'same-origin', signal: countRequest && countRequest.signal })
          .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
          .then(function (d) {
            if (version !== countVersion) return;
            apply.textContent = d.n ? 'Показать ' + d.label : 'Ничего не найдено';
            apply.disabled = !d.n;
          })
          .catch(function () { /* При сбое подсчёта форма остаётся доступной. */ });
      }, 150);
    };
    ff.addEventListener('change', function (e) {
      if (mobile()) return recount();
      if (e.target.type !== 'range') return ff.submit();
      clearTimeout(wait); wait = setTimeout(function () { ff.submit(); }, 700); // стрелками — ждём паузу
    });
    var sort = document.querySelector('select[form="ff"]');
    if (sort) sort.addEventListener('change', function () { ff.submit(); });
    if (panel) {
      var opener = document.querySelector('.f-open'), isOpen = false;
      var show = function () {
        isOpen = true; panel.classList.add('open'); document.documentElement.classList.add('sheet-open');
        history.pushState({ filters: 1 }, ''); panel.querySelector('.sf-close').focus();
      };
      var hide = function () {
        if (!isOpen) return; isOpen = false; panel.classList.remove('open'); document.documentElement.classList.remove('sheet-open');
        stopRecount();
        ff.reset(); [].forEach.call(ff.querySelectorAll('.ws-a'), function (i) { i.dispatchEvent(new Event('input')); });
        if (apply) { apply.disabled = false; apply.textContent = apply.dataset.text; }
        if (opener) opener.focus();
      };
      if (apply) apply.dataset.text = apply.textContent;
      if (opener) opener.addEventListener('click', show);
      panel.querySelector('.sf-close').addEventListener('click', function () { history.back(); });
      window.addEventListener('popstate', hide); // «назад» на телефоне закрывает фильтры
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && isOpen) history.back(); });
    }
  }

  // «Показать ещё»: дописываем следующую порцию карточек, сама подгружается при прокрутке к кнопке.
  var loading = false;
  var loadMore = function (a) {
    if (loading) return; loading = true; a.classList.add('busy');
    fetch(a.href + (a.href.indexOf('?') < 0 ? '?' : '&') + 'part=1&gallery=3', { credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) {
        var grid = document.getElementById('pgrid'), wrap = a.closest('.more-wrap');
        var last = grid.lastElementChild;
        grid.insertAdjacentHTML('beforeend', d.html);
        for (var item = last ? last.nextElementSibling : grid.firstElementChild; item; item = item.nextElementSibling) {
          watchCover(item);
        }
        if (d.more) { wrap.insertAdjacentHTML('afterend', d.more); watch(wrap.nextElementSibling.querySelector('[data-more]')); }
        wrap.remove();
        history.replaceState(history.state, '', d.url); // «назад» с карточки товара вернёт на ту же глубину
      })
      .catch(function () { location.href = a.href; })
      .then(function () { loading = false; });
  };
  var io = 'IntersectionObserver' in window && new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { io.unobserve(e.target); loadMore(e.target); } });
  }, { rootMargin: '800px 0px' });
  var watch = function (a) { if (a && io) io.observe(a); };
  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-more]'); if (!a) return;
    e.preventDefault(); loadMore(a);
  });
  watch(document.querySelector('[data-more]'));

  // Подсказки под строкой поиска.
  var sInput = document.querySelector('.search input[name=q]'), sBox = document.getElementById('sugg');
  if (sInput && sBox) {
    var sForm = sInput.form, sTimer, sCtl, sActive = -1, sLast = '';
    var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    var rub = function (n) { return new Intl.NumberFormat('ru-RU').format(n) + ' ₽'; };
    var opts = function () { return sBox.querySelectorAll('[role=option]'); };
    var close = function () { sBox.hidden = true; sInput.setAttribute('aria-expanded', 'false'); sInput.removeAttribute('aria-activedescendant'); sActive = -1; };
    var mark = function (i) {
      var o = opts(); if (!o.length) return;
      sActive = (i + o.length) % o.length;
      o.forEach(function (x, k) { x.classList.toggle('on', k === sActive); x.setAttribute('aria-selected', k === sActive); });
      sInput.setAttribute('aria-activedescendant', o[sActive].id); o[sActive].scrollIntoView({ block: 'nearest' });
    };
    var ICON = { fix: '✎', smart: '⚲', brand: '★', category: '▦', taste: '•', age: '•', query: '↗' };
    var render = function (d) {
      var h = '', n = 0;
      var opt = function (inner, href, cls) { return '<a role="option" id="sg' + (n++) + '" class="sg ' + (cls || '') + '" href="' + esc(href) + '">' + inner + '</a>'; };
      d.items.forEach(function (it) {
        var label = it.type === 'fix' ? 'Возможно, вы искали <b>' + esc(it.label) + '</b>' : esc(it.label);
        h += opt('<span class="sg-ic" aria-hidden="true">' + (ICON[it.type] || '') + '</span><span class="sg-t">' + label +
          (it.hint ? ' <small>' + esc(it.hint) + '</small>' : '') + '</span>' + (it.count != null ? '<em>' + it.count + '</em>' : ''), it.href, 'sg-' + it.type);
      });
      if (d.products.length) {
        h += '<div class="sg-h">Товары</div>';
        d.products.forEach(function (p) {
          h += opt('<span class="sg-img">' + (p.image ? '<img src="' + esc(p.image) + '" alt="" loading="lazy">' : '') + '</span><span class="sg-t">' + esc(p.label) +
            (p.pack ? '<small>' + esc(p.pack) + '</small>' : '') + '</span><b class="sg-p">' + (p.from ? 'от ' : '') + rub(p.price) + '</b>', p.href, 'sg-prod');
        });
      }
      if (!d.items.length && !d.products.length) h = '<div class="sg-empty">Ничего не нашлось — попробуйте другое слово</div>';
      else if (d.allHref) h += opt('Все результаты <em>' + d.total + '</em>', d.allHref, 'sg-all');
      sBox.innerHTML = h; sBox.hidden = false; sInput.setAttribute('aria-expanded', 'true'); sActive = -1;
    };
    var ask = function () {
      var q = sInput.value.trim();
      if (q.length < 2) { close(); sLast = ''; return; }
      if (q === sLast && !sBox.hidden) return;
      sLast = q;
      if (sCtl) sCtl.abort();
      sCtl = 'AbortController' in window ? new AbortController() : null;
      fetch('/app/shop/suggest?' + new URLSearchParams({ q: q }), { credentials: 'same-origin', signal: sCtl && sCtl.signal })
        .then(function (r) { return r.json(); })
        .then(function (d) { if (sInput.value.trim() === q && document.activeElement === sInput) render(d); })
        .catch(function () {});
    };
    sInput.addEventListener('input', function () { clearTimeout(sTimer); sTimer = setTimeout(ask, 150); });
    sInput.addEventListener('focus', function () { if (sInput.value.trim().length >= 2) { sLast = ''; ask(); } });
    sInput.addEventListener('keydown', function (e) {
      if (sBox.hidden) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); mark(sActive + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); mark(sActive - 1); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); } // браузер по Esc стирает поле поиска — оставляем текст
      else if (e.key === 'Enter' && sActive >= 0) { e.preventDefault(); location.href = opts()[sActive].href; }
    });
    sBox.addEventListener('mousedown', function (e) { e.preventDefault(); }); // клик по подсказке не снимает фокус раньше перехода
    document.addEventListener('click', function (e) { if (!sForm.contains(e.target)) close(); });
    sInput.addEventListener('blur', function () { setTimeout(close, 150); });
  }

  // Сначала сообщаем ширину в CSS-пикселях. Браузер подберёт вариант с учётом плотности экрана.
  function sizePhoto(img) {
    if (img.clientWidth) img.sizes = img.clientWidth + 'px';
  }
  function showPhoto(strip, index, priority) {
    var slide = strip.children[index];
    var img = slide && slide.querySelector('img[data-photo-src]');
    if (!img) return;
    if (priority) {
      img.loading = 'eager';
      img.setAttribute('fetchpriority', priority);
    }
    if (img.dataset.photoSrcset) {
      sizePhoto(img);
      img.srcset = img.dataset.photoSrcset;
    }
    img.src = img.dataset.photoSrc;
    delete img.dataset.photoSrc;
    delete img.dataset.photoSrcset;
  }
  function failedPhoto(img) {
    if (!img.matches || !img.matches('img[data-original][src]') || img.retryTimer || img.dataset.failed) return;
    var attempt = Number(img.dataset.retry || 0);
    if (attempt < 2) {
      img.dataset.retry = String(attempt + 1);
      img.retryTimer = setTimeout(function () {
        img.retryTimer = null;
        if (!img.isConnected || img.naturalWidth) return;
        var src = attempt === 0 ? img.src : img.dataset.original;
        img.removeAttribute('srcset');
        img.src = src;
      }, attempt === 0 ? 500 : 1600);
      return;
    }
    img.dataset.failed = '1';
    if (!img.closest('.pcard-img,.g-main')) return;
    var action = document.createElement(img.closest('.g-main') ? 'button' : 'span');
    action.className = 'photo-retry';
    action.textContent = 'Загрузить фото ещё раз';
    img.after(action);
  }
  function resetPhoto(img) {
    clearTimeout(img.retryTimer);
    img.retryTimer = null;
    delete img.dataset.retry;
    delete img.dataset.failed;
    var action = img.nextElementSibling;
    if (action && action.classList.contains('photo-retry')) action.remove();
  }
  function retryPhoto(img) {
    resetPhoto(img);
    img.src = img.getAttribute('src');
  }
  document.addEventListener('error', function (e) { failedPhoto(e.target); }, true);
  document.addEventListener('load', function (e) {
    if (e.target.matches && e.target.matches('img[data-original]')) resetPhoto(e.target);
  }, true);
  document.querySelectorAll('img[data-original][src]').forEach(function (img) {
    if (img.complete && !img.naturalWidth) failedPhoto(img);
  });
  document.addEventListener('click', function (e) {
    var action = e.target.closest('.photo-retry');
    if (!action) return;
    e.preventDefault();
    retryPhoto(action.previousElementSibling);
  });
  window.addEventListener('online', function () {
    document.querySelectorAll('img[data-failed]').forEach(retryPhoto);
  });

  // Делегирование работает и для следующих страниц каталога.
  document.addEventListener('scroll', function (e) {
    var strip = e.target;
    if (!strip.classList || !strip.classList.contains('photo-strip') || !strip.clientWidth) return;
    var dots = strip.parentElement.querySelector('.tile-dots');
    if (!dots) return;
    var position = strip.scrollLeft / strip.clientWidth;
    showPhoto(strip, Math.floor(position), 'high');
    showPhoto(strip, Math.ceil(position), 'high');
    var index = Math.round(position);
    var active = dots.children[index];
    if (!active || active.getAttribute('aria-pressed') === 'true') return;
    dots.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
    active.setAttribute('aria-pressed', 'true');
  }, true);
  document.addEventListener('click', function (e) {
    var dot = e.target.closest('.tile-dots button');
    if (!dot) return;
    var strip = dot.closest('.tile-photos').querySelector('.photo-strip');
    var index = Array.from(dot.parentElement.children).indexOf(dot);
    showPhoto(strip, index, 'high');
    strip.scrollLeft = index * strip.clientWidth;
  });
  var sizeButton = document.querySelector('.photo-size');
  if (sizeButton) {
    function setSize(large) {
      $('pgrid').classList.toggle('large-photos', large);
      sizeButton.setAttribute('aria-pressed', String(large));
      sizeButton.textContent = large ? 'По два в ряд' : 'Крупные фото';
    }
    sizeButton.hidden = false;
    try { setSize(localStorage.getItem('largePhotos') !== '0'); } catch (_) { setSize(true); }
    sizeButton.addEventListener('click', function () {
      var large = !$('pgrid').classList.contains('large-photos');
      setSize(large);
      resizePhotos();
      try { localStorage.setItem('largePhotos', large ? '1' : '0'); } catch (_) {}
    });
  }

  // Для обложек отступ равен высоте окна (проценты rootMargin зависят от ширины).
  // Другие слайды видит только обработчик прокрутки, а скрытые фасовки остаются в template.
  var coverObserver;
  function watchCover(card, index) {
    var strip = card.querySelector('.photo-strip');
    if (!strip || !strip.querySelector(':first-child > img[data-photo-src]')) return;
    // Загружаем видимые карточки сразу, не ждём первого уведомления наблюдателя.
    // Длинную выдачу после «Назад» целиком не измеряем.
    if (index < 12) {
      var rect = strip.getBoundingClientRect();
      if (rect.top < window.innerHeight && rect.bottom > 0) return showPhoto(strip, 0, 'high');
    }
    if (coverObserver) coverObserver.observe(strip);
    else showPhoto(strip, 0); // в старом браузере остаётся встроенный loading=lazy
  }
  function observeCovers() {
    if (coverObserver) coverObserver.disconnect();
    if (window.IntersectionObserver) {
      coverObserver = new IntersectionObserver(function (entries, observer) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          observer.unobserve(entry.target);
          if (!entry.target.isConnected) return;
          var rect = entry.boundingClientRect;
          var visible = rect.top < window.innerHeight && rect.bottom > 0;
          showPhoto(entry.target, 0, visible ? 'high' : 'auto');
        });
      }, { rootMargin: window.innerHeight + 'px 0px' });
    }
    document.querySelectorAll('.pcard').forEach(watchCover);
  }
  function resizePhotos() {
    document.querySelectorAll('.photo-strip img[srcset]').forEach(sizePhoto);
  }
  if (document.querySelector('.pcard')) {
    observeCovers();
    var resizeTimer;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () { resizePhotos(); observeCovers(); }, 180);
    });
  }

  // Галерея на странице товара.
  var mainPhoto = document.querySelector('.g-main');
  if (mainPhoto) {
    var start;
    mainPhoto.addEventListener('touchstart', function(e) {
      start = e.touches.length === 1 ? e.touches[0] : null;
    }, {passive:true});
    mainPhoto.addEventListener('touchend', function(e) {
      if (!start || e.touches.length) return;
      var dx = e.changedTouches[0].clientX - start.clientX;
      var dy = e.changedTouches[0].clientY - start.clientY;
      start = null;
      if (Math.abs(dx) < Math.max(40, Math.abs(dy)*1.5)) return;
      var thumbs = Array.from(document.querySelectorAll('.g-thumbs button'));
      if (thumbs.length < 2) return;
      var i = thumbs.findIndex(function(b){ return b.classList.contains('on'); });
      var target = thumbs[(i + (dx < 0 ? 1 : -1) + thumbs.length) % thumbs.length];
      target.click();
      target.parentElement.scrollLeft = target.offsetLeft - thumbs[0].offsetLeft;
    }, {passive:true});
  }
  document.querySelectorAll('.g-thumbs button').forEach(function (b) {
    b.addEventListener('click', function () {
      var big = document.querySelector('.g-big');
      if (big) {
        resetPhoto(big);
        big.dataset.original = b.dataset.original;
        if (b.dataset.srcset) big.srcset = b.dataset.srcset;
        else big.removeAttribute('srcset');
        big.src = b.dataset.src;
      }
      document.querySelectorAll('.g-thumbs button').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
  });

  // Оформление заказа: способ получения, адрес, баллы и итог пересчитываем на месте.
  var co = $('co');
  if (co) {
    var goods = +co.dataset.goods, maxP = +co.dataset.max;
    var use = $('usePts'), inp = $('pointsInput');
    var deliveryBox = co.querySelector('[data-delivery-checkout]'), delivery;
    var courierLabel = co.querySelector('[name=method][value=courier] + .co-opt-body .muted');
    var orderButtons = document.querySelectorAll('#coSubmit, button[form=co]');
    var val = function (name) { var el = co.querySelector('[name="' + name + '"]:checked') || co.querySelector('input[type=hidden][name="' + name + '"]'); return el; };
    var upd = function () {
      var m = val('method'), method = m ? m.value : 'courier';
      co.querySelectorAll('.co-courier, [data-courier]').forEach(function (el) { el.hidden = method !== 'courier'; });
      co.querySelectorAll('.co-pickup').forEach(function (el) { el.hidden = method !== 'pickup'; });
      setText('coMethodLabel',method === 'pickup' ? 'Самовывоз' : 'Доставка');
      var pickupError = $('coPickupError');
      if (pickupError && (method !== 'pickup' || val('point'))) pickupError.hidden = true;
      var w = val('who'), other = !!w && w.value === 'other', wo = co.querySelector('.who-other');
      if (wo) wo.hidden = !other;
      var ml = co.querySelectorAll('.js-me-l');
      if (ml.length === 2) { ml[0].textContent = other ? 'Ваше имя*' : 'Имя и фамилия*'; ml[1].textContent = other ? 'Ваш телефон*' : 'Телефон*'; }
      var a = val('addr'), nw = co.querySelector('.addr-new'), ed = co.querySelector('[name=addr_edit]');
      if (nw) nw.hidden = !!a && a.value !== 'new' && !(ed && ed.value === '1');
      var used = 0;
      if (use) {
        inp.disabled = !use.checked; $('ptsRow').hidden = !use.checked;
        if (use.checked) used = Math.min(Math.max(Math.floor(+inp.value) || 0, 0), maxP);
      }
      $('ptsLine').hidden = !used; setText('ptsUsed', num(used));
      if ($('coEarnPts')) {
        var earned = orderPoints(Math.round(goods * 100), +co.dataset.earn, used);
        setText('coEarnPts', '+' + num(earned) + ' ' + plural(earned, 'балл', 'балла', 'баллов'));
      }
      var p = m && m.dataset.price, d = p === '' || p == null ? null : +p;
      var ready = true, caption = d === 0 ? 'Бесплатно' : d == null ? 'Рассчитает менеджер' : fmt(d);
      if (deliveryBox) {
        var courier = method === 'courier';
        var calc = delivery && delivery.sync(courier, goods);
        if (courier) {
          ready = !!(calc && calc.ready);
          d = calc ? calc.price : null;
          caption = calc ? calc.caption : 'Обновите страницу';
        }
        if (courierLabel) courierLabel.textContent = courier ? caption : 'По адресу';
        setText('coCaption', d == null ? 'Без доставки' : 'Итого');
        setText('coBarCaption', d == null ? 'Без доставки' : 'Итого');
        orderButtons.forEach(function (b) { b.disabled = !ready || !!co.dataset.sent; });
      }
      var finalPrice = (Math.round(goods * 100) - used * 100 + Math.round((d || 0) * 100)) / 100;
      setText('dLine', caption);
      setText('pay', fmt(finalPrice)); setText('barTotal', fmt(finalPrice));
      return ready;
    };
    var addressFields = window.checkoutAddress?.(co);
    if (deliveryBox && window.deliveryCheckout) delivery = window.deliveryCheckout(co, upd, addressFields);
    // Адресная книга: «Изменить» открывает форму с полями адреса, «+ Новый адрес» — пустую.
    var addrForm = function (data) {
      var ed = co.querySelector('[name=addr_edit]'), act = co.querySelector('.addr-act');
      ['city', 'street', 'flat', 'entrance', 'floor', 'intercom'].forEach(function (k) {
        var f = co.querySelector('[name=' + k + ']'); if (f) { f.value = data ? data[k] || '' : (f.dataset.def || ''); f.classList.remove('invalid'); }
      });
      addressFields?.load();
      var n = co.querySelector('[name=addr_note]'); if (n) n.value = data ? data.note || '' : '';
      var lb = co.querySelector('[name=addr_label]'); if (lb) lb.value = data ? data.label || '' : '';
      if (ed) ed.value = data ? '1' : '0';
      if (act) act.hidden = !data;
      var del = $('addrDel'); if (del && data) del.value = data.id;
      setText('addrTitle', data ? 'Изменить адрес' : 'Новый адрес');
    };
    co.addEventListener('click', function (e) {
      var b = e.target.closest('.addr-edit');
      if (b) {
        var data = JSON.parse(b.dataset.a);
        var r = co.querySelector('input[name=addr][value="' + data.id + '"]'); if (r) r.checked = true;
        addrForm(data); upd();
        var st = co.querySelector('[name=street]'); st.focus({ preventScroll: true });
        co.querySelector('.addr-new').scrollIntoView({ block: 'center', behavior: 'smooth' });
      } else if (e.target.id === 'addrCancel') {
        addrForm(null); var ed = co.querySelector('[name=addr_edit]'); if (ed) ed.value = '0';
        var cur = val('addr'); if (cur && cur.value === 'new') { var first = co.querySelector('input[name=addr]'); if (first) first.checked = true; }
        upd();
      }
    });
    co.addEventListener('change', function (e) {
      if (e.target.name === 'addr') {
        var ed = co.querySelector('[name=addr_edit]');
        if (e.target.value === 'new' || (ed && ed.value === '1')) addrForm(null);
      }
      if (e.target === use && use.checked && !(+inp.value > 0)) inp.value = maxP;
      upd();
    });
    co.addEventListener('input', function (e) {
      if (e.target.classList.contains('invalid') && e.target.value.trim()) e.target.classList.remove('invalid');
      if (e.target === inp) upd();
    });
    if (inp) inp.addEventListener('blur', function () { if (+inp.value > maxP) inp.value = maxP; if (+inp.value < 0 || !inp.value) inp.value = 0; upd(); });
    var allB = $('allPts'); if (allB) allB.addEventListener('click', function () { inp.value = maxP; upd(); });
    co.addEventListener('submit', function (e) {
      if (e.submitter && e.submitter.id === 'addrDel') { if (!confirm('Удалить этот адрес?')) e.preventDefault(); return; }
      // обязательные поля, которые сейчас видны (город при правке старого адреса не обязателен)
      var bad = [], editing = (co.querySelector('[name=addr_edit]') || {}).value === '1';
      if (val('method')?.value === 'pickup' && !val('point')) {
        $('coPickupError').hidden = false;
        bad.push(co.querySelector('[name=point]'));
      }
      co.querySelectorAll('[name=city], [name=street], [name=name], [name=phone], [name=r_name], [name=r_phone]').forEach(function (f) {
        var hidden = f.closest('[hidden]') || (editing && f.name === 'city');
        var ok = hidden || (/phone/.test(f.name) ? f.value.replace(/\D/g, '').length >= 10 : f.value.trim());
        f.classList.toggle('invalid', !ok);
        if (!ok) bad.push(f);
      });
      if (bad.length) {
        e.preventDefault();
        bad[0].scrollIntoView({ block: 'center', behavior: 'smooth' }); bad[0].focus({ preventScroll: true });
        return;
      }
      if (co.dataset.sent) { e.preventDefault(); return; } // двойное нажатие
      if (deliveryBox && !upd()) {
        e.preventDefault();
        deliveryBox.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }
      co.dataset.sent = '1';
      orderButtons.forEach(function (b) { b.classList.add('busy'); b.textContent = 'Оформляем…'; });
    });
    upd();
  }
})();
