// Приложение на телефоне: установка на экран «Домой», меню «Ещё», мелочи для удобства на мобильных.
(function () {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  }

  var ua = navigator.userAgent;
  var isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (standalone) document.documentElement.classList.add('is-app');
  var deferred = null;

  // Кнопки «Установить приложение» (в баннере и в меню «Ещё»)
  function showInstall() {
    document.querySelectorAll('[data-install]').forEach(function (el) { el.hidden = false; });
    var bar = document.getElementById('installBar');
    var off = Number(localStorage.getItem('installOff') || 0);
    if (bar && Date.now() - off > 14 * 864e5) bar.hidden = false;
  }
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; if (!standalone) showInstall(); });
  window.addEventListener('appinstalled', function () {
    document.querySelectorAll('[data-install], #installBar').forEach(function (el) { el.hidden = true; });
  });
  // В Safari на iPhone нет системного окна установки — показываем подсказку.
  if (isIOS && !standalone && /Safari/.test(ua) && !/CriOS|FxiOS|YaBrowser/.test(ua)) showInstall();

  function openSheet(id) { var s = document.getElementById(id); if (s) { s.hidden = false; document.body.classList.add('sheet-open'); } }
  function closeSheets() { document.querySelectorAll('.sheet').forEach(function (s) { s.hidden = true; }); document.body.classList.remove('sheet-open'); }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-install]');
    if (t) {
      e.preventDefault();
      closeSheets();
      if (deferred) { deferred.prompt(); deferred.userChoice.finally(function () { deferred = null; }); }
      else openSheet('iosSheet');
      return;
    }
    if (e.target.closest('[data-install-off]')) {
      localStorage.setItem('installOff', String(Date.now()));
      var bar = document.getElementById('installBar'); if (bar) bar.hidden = true;
      return;
    }
    var o = e.target.closest('[data-sheet]');
    if (o) { e.preventDefault(); openSheet(o.getAttribute('data-sheet')); return; }
    if (e.target.closest('[data-close]') || e.target.classList.contains('sheet')) closeSheets();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheets(); });

  // Активная вкладка в горизонтально прокручиваемой ленте — в зоне видимости.
  document.querySelectorAll('.tabs, .scroll-x').forEach(function (row) {
    var on = row.querySelector('.on');
    if (on && row.scrollWidth > row.clientWidth) row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
  });

  // Двойная отправка форм на медленной мобильной сети.
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f.matches('form.buy, form.c-del') || e.defaultPrevented) return;
    if (f.dataset.sent) { e.preventDefault(); return; }
    f.dataset.sent = '1';
    setTimeout(function () { delete f.dataset.sent; }, 4000);
  });
})();
