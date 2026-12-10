// Магазин: корзина без перезагрузки страницы, фильтры, галерея, расчёт суммы при оформлении.
(function () {
  var fmt = function (n) { return new Intl.NumberFormat('ru-RU').format(n) + ' ₽'; };
  var onCartPage = location.pathname === '/app/cart';

  function renderBuy(form, qty) {
    var big = form.classList.contains('big');
    var pid = form.dataset.pid;
    form.innerHTML = '<input type="hidden" name="product_id" value="' + pid + '">' + (qty
      ? '<input type="hidden" name="set" value="1"><div class="stepper"><button name="qty" value="' + (qty - 1) + '" aria-label="Меньше">−</button><span>' + qty + '</span><button name="qty" value="' + (qty + 1) + '" aria-label="Больше">+</button></div>'
      : '<button name="qty" value="1" class="btn-add">' + (big ? 'Добавить в корзину' : 'В корзину') + '</button>');
  }

  function setCount(n) {
    var c = document.getElementById('cartCount');
    if (!c) return;
    c.textContent = n;
    c.classList.toggle('hide', !n);
    c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump');
  }

  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form.matches('form.buy, form.c-del') || onCartPage) return;
    e.preventDefault();
    var data = new URLSearchParams(new FormData(form));
    if (e.submitter && e.submitter.name) data.set(e.submitter.name, e.submitter.value);
    form.classList.add('busy');
    fetch(form.action, { method: 'POST', body: data, headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (j) {
        // одинаковые кнопки одного товара на странице (карточка и «похожие») обновляем вместе
        document.querySelectorAll('form.buy[data-pid="' + form.dataset.pid + '"]').forEach(function (f) { renderBuy(f, j.qty); });
        setCount(j.count);
        var to = document.querySelector('.to-cart');
        if (to) to.classList.toggle('hide', !j.qty);
      })
      .catch(function () { form.submit(); })
      .then(function () { form.classList.remove('busy'); });
  });

  // Фильтры: применяем сразу при изменении.
  var ff = document.getElementById('ff');
  if (ff) {
    ff.addEventListener('change', function () { ff.submit(); });
    var sort = document.querySelector('select[form="ff"]');
    if (sort) sort.addEventListener('change', function () { ff.submit(); });
    var sum = ff.closest('details') && ff.closest('details').querySelector('summary');
    if (sum) sum.addEventListener('click', function (e) { if (!window.matchMedia('(max-width: 900px)').matches) e.preventDefault(); });
    if (window.matchMedia('(max-width: 900px)').matches) {
      var det = ff.closest('details');
      if (det && !location.search.match(/(pet|category|age|taste|pack)=/)) det.removeAttribute('open');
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
    var total = +co.dataset.total, p = document.getElementById('pointsInput'), pay = document.getElementById('pay');
    var upd = function () {
      var max = Math.min(+co.dataset.balance, total), v = Math.max(0, Math.min(+p.value || 0, max));
      if (+p.value > max) p.value = max;
      pay.textContent = fmt(total - v);
    };
    p.addEventListener('input', upd);
    var all = document.getElementById('allPts');
    if (all) all.addEventListener('click', function () { p.value = Math.min(+co.dataset.balance, total); upd(); });
    upd();
  }
})();
