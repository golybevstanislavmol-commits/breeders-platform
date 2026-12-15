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
      ? '<input type="hidden" name="set" value="1"><div class="stepper"><button name="qty" value="' + (qty - 1) + '" aria-label="Меньше">−</button><span>' + qty + '</span><button name="qty" value="' + (qty + 1) + '" aria-label="Больше"' + (qty >= max ? ' disabled title="Больше нет на складе"' : '') + '>+</button></div>'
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

  // Корзина: пересчитываем строку и итоги на месте.
  function updateCart(pid, qty) {
    var row = document.querySelector('.cart-row[data-pid="' + pid + '"]');
    if (row) {
      if (!qty) row.remove();
      else row.querySelector('.c-sum').textContent = fmt(qty * +row.dataset.price);
    }
    var rows = document.querySelectorAll('.cart-row');
    if (!rows.length) { location.reload(); return; } // покажем «Корзина пуста»
    var total = 0, count = 0;
    rows.forEach(function (r) { var q = +r.querySelector('.stepper span').textContent; count += q; total += q * +r.dataset.price; });
    document.getElementById('itemsCount').textContent = count;
    document.getElementById('itemsTotal').textContent = fmt(total);
    var co = document.getElementById('checkout');
    co.dataset.total = total;
    if (co._upd) co._upd();
  }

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
        if (j.capped) { // больше, чем есть на складе
          var n = document.createElement('div'); n.className = 'buy-note'; n.textContent = 'На складе только ' + j.max + ' шт.';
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
    if (!b) return;
    var card = b.closest('.pcard');
    card.querySelectorAll('.var').forEach(function (x) { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    card.querySelectorAll('.var-pane').forEach(function (p) { p.hidden = p.dataset.vid !== b.dataset.vid; });
    card.querySelectorAll('a.pcard-img, a.pcard-name').forEach(function (a) { a.href = b.dataset.href; });
    var img = card.querySelector('.pcard-img img');
    if (img && b.dataset.img) img.src = b.dataset.img;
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
    // Ползунок веса: две ручки по ступеням реальных фасовок.
    [].forEach.call(ff.querySelectorAll('.wslider'), function (w) {
      var stops = w.dataset.stops.split(',').map(Number), last = stops.length - 1;
      var A = w.querySelector('.ws-a'), Bh = w.querySelector('.ws-b'), fill = w.querySelector('.ws-fill');
      var mn = w.querySelector('[name=wmin]'), mx = w.querySelector('[name=wmax]');
      var fmt = function (g) { return g < 1000 ? Math.round(g) + ' г' : String(Math.round(g / 100) / 10).replace('.', ',') + ' кг'; };
      var draw = function (e) {
        var a = +A.value, b = +Bh.value;
        if (a > b) { if (e && e.target === A) A.value = a = b; else Bh.value = b = a; }
        w.querySelector('.ws-lo').textContent = fmt(stops[a]); w.querySelector('.ws-hi').textContent = fmt(stops[b]);
        fill.style.left = 'calc(12px + (100% - 24px) * ' + (a / last) + ')'; fill.style.right = 'calc(12px + (100% - 24px) * ' + (1 - b / last) + ')';
        mn.value = stops[a]; mn.disabled = a === 0; mx.value = stops[b]; mx.disabled = b === last;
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
    var recount = function () {
      if (!apply) return;
      var q = new URLSearchParams(new FormData(ff)).toString();
      apply.disabled = true;
      fetch('/app/shop/count?' + q, { credentials: 'same-origin' }).then(function (r) { return r.json(); })
        .then(function (d) { apply.textContent = d.n ? 'Показать ' + d.label : 'Ничего не найдено'; apply.disabled = !d.n; })
        .catch(function () { apply.disabled = false; apply.textContent = 'Показать'; });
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
    fetch(a.href + (a.href.indexOf('?') < 0 ? '?' : '&') + 'part=1', { credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) {
        var grid = document.getElementById('pgrid'), wrap = a.closest('.more-wrap');
        grid.insertAdjacentHTML('beforeend', d.html);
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
            (p.pack ? '<small>' + esc(p.pack) + '</small>' : '') + '</span><b class="sg-p' + (p.out ? ' out' : '') + '">' + (p.out ? 'нет' : (p.from ? 'от ' : '') + rub(p.price)) + '</b>', p.href, 'sg-prod');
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

  // Галерея на странице товара.
  document.querySelectorAll('.g-thumbs button').forEach(function (b) {
    b.addEventListener('click', function () {
      var big = document.querySelector('.g-big');
      if (big) big.src = b.dataset.src;
      document.querySelectorAll('.g-thumbs button').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
  });

  // Оформление заказа: списание баллов и сумма к оплате.
  var co = document.getElementById('checkout');
  if (co) {
    var p = document.getElementById('pointsInput'), pay = document.getElementById('pay'), all = document.getElementById('allPts');
    // доля заказа, которую можно оплатить баллами, зависит от уровня участника
    var maxPts = function () { return Math.min(+co.dataset.balance, Math.floor(+co.dataset.total * (co.dataset.redeem == null ? 100 : +co.dataset.redeem) / 100)); };
    co._upd = function () {
      var max = maxPts();
      p.max = max;
      if (+p.value > max) p.value = max;
      if (all) { all.querySelector('span').textContent = new Intl.NumberFormat('ru-RU').format(max); all.classList.toggle('hide', !max); }
      pay.textContent = fmt(+co.dataset.total - Math.max(0, +p.value || 0));
    };
    p.addEventListener('input', co._upd);
    if (all) all.addEventListener('click', function () { p.value = maxPts(); co._upd(); });
    co._upd();
  }
})();
