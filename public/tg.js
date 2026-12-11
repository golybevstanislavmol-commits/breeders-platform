// Кабинет, открытый внутри Telegram: цвета, кнопка «Назад», внешние ссылки.
(function () {
  var W = window.Telegram && window.Telegram.WebApp;
  if (!W) return;
  W.ready();
  try { W.expand(); W.setHeaderColor('#ffffff'); W.setBackgroundColor('#F6FAFD'); W.setBottomBarColor && W.setBottomBarColor('#ffffff'); } catch (e) { /* старый Telegram */ }

  // «Назад» Telegram вместо кнопки браузера: на главных разделах её нет.
  var ROOTS = ['/app', '/app/shop', '/app/site', '/app/cart', '/admin/orders'];
  var B = W.BackButton;
  if (B && ROOTS.indexOf(location.pathname) < 0) {
    B.show();
    B.onClick(function () {
      var fromHere = document.referrer && document.referrer.indexOf(location.origin + '/') === 0 && document.referrer.indexOf('/tg') < 0;
      if (fromHere && history.length > 1) history.back(); else location.href = '/app';
    });
  }

  // Чужие сайты — в браузере, ссылки t.me — внутри Telegram; свои ссылки «в новой вкладке» — тут же.
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a || e.defaultPrevented) return;
    var url;
    try { url = new URL(a.getAttribute('href'), location.href); } catch (err) { return; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return; // tel:, mailto: — как есть
    if (url.origin === location.origin) {
      if (a.target === '_blank' && !a.hasAttribute('download')) { e.preventDefault(); location.href = url.href; }
      return;
    }
    e.preventDefault();
    if (url.hostname === 't.me' && W.openTelegramLink) W.openTelegramLink(url.href);
    else W.openLink(url.href);
  });
})();
