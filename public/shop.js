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
    ff.addEventListener('change', function () { ff.submit(); });
    var sort = document.querySelector('select[form="ff"]');
    if (sort) sort.addEventListener('change', function () { ff.submit(); });
    var det = ff.closest('details');
    var mobile = function () { return window.matchMedia('(max-width: 900px)').matches; };
    if (det) {
      det.querySelector('summary').addEventListener('click', function (e) { if (!mobile()) e.preventDefault(); });
      if (mobile() && !location.search.match(/(pet|category|brand|age|taste|pack)=/)) det.removeAttribute('open');
    }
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
