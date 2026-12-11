// Стартовая страница кабинета в Telegram: передаём серверу подписанные данные Telegram.
(function () {
  var W = window.Telegram && window.Telegram.WebApp;
  var msg = document.getElementById('msg');
  function fail(text) {
    var spin = document.querySelector('.spin'); if (spin) spin.remove();
    msg.innerHTML = text;
  }
  if (!W || !W.initData) {
    fail('Эта страница открывается из Telegram-бота клуба.<br><br><a href="/login">Войти на сайте</a>');
    return;
  }
  W.ready();
  try { W.expand(); W.setHeaderColor('#ffffff'); W.setBackgroundColor('#F6FAFD'); } catch (e) { /* старый Telegram */ }
  var to = new URLSearchParams(location.search).get('to') || '';
  fetch('/tg/auth', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: W.initData, to: to }),
  }).then(function (r) { return r.json(); }).then(function (j) {
    if (j.go) location.replace(j.go);
    else fail((j.error || 'Не получилось войти.') + '<br><br><a href="/tg' + location.search + '">Попробовать ещё раз</a>');
  }).catch(function () {
    fail('Нет связи с сайтом.<br><br><a href="/tg' + location.search + '">Попробовать ещё раз</a>');
  });
})();
