'use strict';
const {html}=require('./html');
const {ICON}=require('./views');

function active(req){
  return req.iam && ['breeder','owner'].includes(req.iam.kind) &&
    /^\/app\/(?:shop(?:\/saved)?|product\/\d+|cart(?:\/.*)?|checkout)\/?$/i.test(req.path);
}

function navigation(req,links){
  const approved=req.iam.status==='approved';
  const breeder=req.iam.kind==='breeder';
  const selected=req.path.replace(/\/$/,'');
  const cart=req.basket?.count||0;
  const badge=html`<span class="cnt js-cart ${cart?'':'hide'}" data-count>${cart}</span>`;
  const tabs=[
    [approved?'/app/home':'/app/profile',approved?'Главная':'Профиль',ICON.home],
    ['/app/shop','Магазин',ICON.bag],
    approved?(breeder?['/app/home/kennels','Питомник',ICON.paw]:['/app/home/pets','Питомцы',ICON.paw]):
      ['/app/shop/saved','Избранное',ICON.gift],
    ['/app/cart','Корзина',ICON.cart]
  ];
  const current=href=>selected===href||href==='/app/shop'&&selected.startsWith('/app/product/')||
    href==='/app/cart'&&selected==='/app/checkout';
  const out=html`<form method="post" action="/logout"><button class="tb-out">Выйти</button></form>`;
  const menu=html`<a href="/">Главная сайта</a><a href="/app/shop/saved">Избранное и история</a>${links}${out}`;
  const desk=[...tabs.slice(0,3),...(approved?[['/app/orders','Заказы'],['/app/profile/level','Баллы']]:[])];
  return {
    header:html`<header class="app-top"><div class="wrap app-top-in">
      <a class="brand" href="/" aria-label="ЛигаЛап, главная"><img class="logo-i" src="/brand/ligalap.svg" width="150" height="40" alt="ЛигаЛап"></a>
      <nav class="app-nav" aria-label="Кабинет">${desk.map(([url,name])=>html`<a href="${url}" class="${current(url)?'on':''}">${name}</a>`)}
        <details class="store-more"><summary>Ещё</summary><div>${menu}</div></details></nav>
      <div class="who">
        <a class="cart-btn" href="/app/cart" aria-label="Корзина">${ICON.cart}${badge}</a>
        <a class="who-link" href="/app/profile">${breeder?'Для питомника':'Для себя'} <span class="avatar">${(req.user.name||'Л').charAt(0).toUpperCase()}</span></a>
      </div>
    </div></header>`,
    mobile:html`<nav class="tabbar" aria-label="Разделы">
      ${tabs.map(([url,name,icon])=>html`<a href="${url}" class="${current(url)?'on':''}" ${current(url)&&html`aria-current="page"`}>
        <span class="tb-ic">${icon}${url==='/app/cart'&&badge}</span>${name}</a>`)}
      <details class="tb-more"><summary><span class="tb-ic">${ICON.menu}</span>Ещё</summary>
        <div class="tb-sheet">${menu}</div></details>
    </nav>`
  };
}
module.exports={active,navigation};
