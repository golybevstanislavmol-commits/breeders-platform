// Просмотр фото на сайте питомника.
(function () {
  var lb = document.getElementById('lb');
  if (!lb) return;
  var img = lb.querySelector('img'), list = [], i = 0;
  function show(n) { i = (n + list.length) % list.length; img.src = list[i].href; }
  function close() { lb.hidden = true; img.src = ''; document.body.style.overflow = ''; }
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[data-lb]');
    if (!a) return;
    e.preventDefault();
    var box = a.closest('.k-gal, .k-photos') || document;
    list = Array.prototype.slice.call(box.querySelectorAll('a[data-lb]'));
    show(list.indexOf(a));
    lb.hidden = false; document.body.style.overflow = 'hidden';
  });
  lb.querySelector('.k-lb-x').onclick = close;
  lb.querySelector('.k-lb-p').onclick = function () { show(i - 1); };
  lb.querySelector('.k-lb-n').onclick = function () { show(i + 1); };
  lb.addEventListener('click', function (e) { if (e.target === lb) close(); });
  document.addEventListener('keydown', function (e) {
    if (lb.hidden) return;
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowLeft') show(i - 1);
    if (e.key === 'ArrowRight') show(i + 1);
  });
})();

// Кнопка «Копировать» у почты.
document.addEventListener('click', function (e) {
  var b = e.target.closest('[data-copy]');
  if (!b) return;
  var t = b.getAttribute('data-copy');
  var done = function () { b.textContent = 'Скопировано'; b.classList.add('ok'); setTimeout(function () { b.textContent = 'Копировать'; b.classList.remove('ok'); }, 1800); };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(done, function () { window.prompt('Скопируйте адрес:', t); });
  else window.prompt('Скопируйте адрес:', t);
});
