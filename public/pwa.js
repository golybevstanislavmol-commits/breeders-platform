// Установка на рабочий стол телефона и мелочи «как в приложении».
(function () {
  var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (standalone) document.documentElement.classList.add('standalone');

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  }

  // Меню «Ещё» в нижней панели: закрываем по Esc и при переходе назад.
  var more = document.querySelector('.tb-more');
  if (more) {
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') more.open = false; });
    window.addEventListener('pageshow', function () { more.open = false; });
  }

  // Вкладки, которые листаются вбок: прокручиваем к открытой, чтобы её было видно.
  Array.prototype.forEach.call(document.querySelectorAll('.tabs'), function (t) {
    var a = t.querySelector('a.on');
    if (!a || t.scrollWidth <= t.clientWidth) return;
    var tr = t.getBoundingClientRect(), r = a.getBoundingClientRect();
    if (r.left >= tr.left && r.right <= tr.right) return;
    t.scrollLeft += (r.left - tr.left) - (tr.width - r.width) / 2;
  });

  // Кнопка «Установить приложение» в меню «Ещё» — доступна на любой странице, пока приложение не установлено.
  var uaAll = navigator.userAgent;
  var iosAll = /iphone|ipad|ipod/i.test(uaAll) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var tbBtn = document.querySelector('.tb-install'), tbIos = document.querySelector('.tb-ios'), deferredAll = null;
  var inTg = document.documentElement.classList.contains('tg');
  if (tbBtn && !standalone && !inTg) {
    if (iosAll) tbBtn.hidden = false;
    window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferredAll = e; tbBtn.hidden = false; });
    tbBtn.addEventListener('click', function () {
      if (deferredAll) { deferredAll.prompt(); deferredAll.userChoice.then(function () { deferredAll = null; }); }
      else if (tbIos) tbIos.hidden = !tbIos.hidden;
    });
    window.addEventListener('appinstalled', function () { tbBtn.hidden = true; if (tbIos) tbIos.hidden = true; });
  }

  // Подсказка «Установить приложение» — только на главной кабинета, если ещё не установлено
  // и подсказку не закрывали последние 30 дней.
  var KEY = 'pwaHintClosed';
  var page = document.querySelector('body.in-app main.page');
  if (standalone || !page || location.pathname !== '/app' || document.documentElement.classList.contains('tg')) return;
  try { if (Date.now() - (+localStorage.getItem(KEY) || 0) < 30 * 864e5) return; } catch (e) { /* приватный режим */ }

  var ua = navigator.userAgent;
  var ios = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var SHARE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-label="«Поделиться»"><path d="M12 15V3M8 7l4-4 4 4"/><path d="M5 11v9h14v-9"/></svg>';

  function show(text, button) {
    var el = document.createElement('div');
    el.className = 'install-hint panel';
    el.innerHTML = '<img src="/icons/icon-192.png" alt="" width="48" height="48">' +
      '<div><b>Кабинет на экране телефона</b><span>' + text + '</span></div>' +
      (button ? '<button type="button" class="btn small js-install">Установить</button>' : '') +
      '<button type="button" class="install-x" aria-label="Скрыть подсказку">✕</button>';
    var flash = page.querySelector('.flash');
    page.insertBefore(el, flash ? flash.nextSibling : page.firstChild);
    el.querySelector('.install-x').addEventListener('click', function () {
      el.remove();
      try { localStorage.setItem(KEY, Date.now()); } catch (e) { /* приватный режим */ }
    });
    return el;
  }

  if (ios) {
    show('Нажмите ' + SHARE + ' «Поделиться» внизу Safari, затем «На экран „Домой“». Кабинет будет открываться как приложение.');
    return;
  }
  // Android, Chrome, Edge: браузер сам предлагает установку — показываем свою кнопку.
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferredAll = e;
    var el = show('Открывайте кабинет одним нажатием, как приложение, без адресной строки.', true);
    el.querySelector('.js-install').addEventListener('click', function () {
      e.prompt();
      e.userChoice.then(function () { el.remove(); });
    });
  });
  window.addEventListener('appinstalled', function () {
    var el = document.querySelector('.install-hint'); if (el) el.remove();
  });
})();
