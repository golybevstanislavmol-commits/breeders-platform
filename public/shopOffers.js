// Те же подсказки при первом открытии и после изменения корзины без перезагрузки.
(function (make) {
  if (typeof module !== 'undefined' && module.exports) module.exports = make(require('./productOffers'), require('./deskRedemption'));
  else window.ShopOffers = make(window.ProductOffers, window.deskRedemption);
})(function (offers, redemption) {
  const cents = n => Math.round(n * 100);
  function hint(products, rules) {
    for (const r of rules) {
      const rows = products.filter(p => offers.applies(r, p));
      if (!rows.length) continue;
      if (r.mode === 'min') {
        const scope = r.scope === 'cart' ? products : rows;
        const rest = cents(r.min) - scope.reduce((s, p) => s + cents(p.price) * p.qty, 0);
        if (rest > 0) return r.title + ' · до скидки ещё ' + (rest / 100).toLocaleString('ru-RU') + ' ₽' +
          (r.scope === 'cart' ? '' : ' товарами акции');
      } else if (['one','two','gift'].includes(r.mode)) {
        const step = r.mode === 'gift' ? r.buy : r.mode === 'two' ? 3 : 2;
        const same = r.mode !== 'gift' && r.group !== 'mix';
        const have = same ? Math.max(...rows.map(p => p.qty)) : rows.reduce((s,p) => s + p.qty, 0);
        if (have < step) return r.title + ' · до подарка ещё ' + (step - have) + ' шт. ' +
          (same ? 'того же артикула' : 'из товаров акции');
      }
    }
    return '';
  }
  function gift(offer, items, rules = []) {
    if (offer?.freeQty) return 'Из выбранных товаров в подарок · ' + offer.freeQty + ' шт.';
    if (!offer?.giftQty) return '';
    const p = items.find(i => i.offerGiftQty && i.name) || rules.find(r => r.id === offer.id)?.giftProduct;
    return p ? 'Подарок · ' + [p.brand,p.name,p.pack].filter(Boolean).join(' ') + ' × ' + offer.giftQty + '. Скидка распределена между товарами набора.' : '';
  }
  // После распределения баллов в каждой платной строке нужна хотя бы копейка за штуку.
  function maxPoints(offer, items, total, limit) {
    if (!offer || !limit) return limit;
    return redemption.suggest(items, total, Math.min(limit, Math.floor((cents(total) - 1) / 100)));
  }
  return {hint, gift, maxPoints};
});
