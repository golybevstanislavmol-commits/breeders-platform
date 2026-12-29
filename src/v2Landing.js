'use strict';

const {html,pts}=require('./html');
const {ICON,landingVisual,landingTools,plural}=require('./views');
const {terms}=require('./services/v2/level');
const percent=bps=>(bps/100).toLocaleString('ru-RU')+'%';

function header(signedIn){
  return html`<div class="wrap"><header class="pill-top">
    <a class="brand" href="/" aria-label="ЛигаЛап, главная"><img src="/brand/ligalap.svg" width="150" height="40" alt="ЛигаЛап"></a>
    <nav aria-label="О клубе"><a href="#how">Как это работает</a><a href="#tools">Питомник</a>
      <a href="#points">Баллы</a><a href="/rules">Как вступить</a></nav>
    <div class="pill-actions">${signedIn?html`<a class="btn-cta-s" href="/app">В кабинет</a>`:
      html`<a class="btn-ghost-s" href="/login">Войти</a><a class="btn-cta-s" href="#join">Вступить →</a>`}</div>
  </header></div>`;
}

function actions(signedIn){
  return signedIn ? html`<a class="btn-cta" href="/app">В кабинет <span aria-hidden="true">→</span></a>` :
    html`<a href="/join/breeder" class="btn-cta">Подать заявку заводчика <span aria-hidden="true">→</span></a>
      <a href="/login" class="btn-ghost">Войти</a>`;
}

function levels(p){
  return html`<div class="soft-card">
    <table class="rules"><caption>${p.kind==='breeder'?'Заводчикам':'Владельцам питомцев'}</caption>
      <thead><tr><th>Уровень</th><th class="r">Начисление</th><th class="r">Можно списать</th></tr></thead>
      <tbody>${p.tiers.map(t=>html`<tr><td>${t.name}</td><td class="r">${percent(t.rateBps)}</td>
        <td class="r">до ${percent(t.limitBps)}</td></tr>`)}</tbody>
    </table>
    ${p.firstBps>0&&html`<p>За первую покупку начислим не менее ${percent(p.firstBps)} от оплаченной суммы за товары.</p>`}
    ${p.welcome>0&&html`<p>После одобрения начислим ${pts(p.welcome)} ${plural(p.welcome,'приветственный балл','приветственных балла','приветственных баллов')}.${p.welcomeDays>0&&html` Используйте их в течение ${p.welcomeDays} ${p.welcomeDays%10===1&&p.welcomeDays%100!==11?'дня':'дней'}.`}</p>`}
  </div>`;
}

async function landing(db,signedIn){
  // Keep the public page independent of personal balances, unpublished offers and future versions.
  const now=new Date();
  const [{policy:breeder},{policy:owner}]=await Promise.all(['breeder','owner'].map(kind=>terms(db,kind,now)));
  return html`<section class="wrap hero">
    <div class="hero-text">
      <div class="lbl"><span class="ping"></span>Клуб для заводчиков и владельцев</div>
      <h1 class="display">Всё для питомника — <span class="mark">в одном месте</span></h1>
      <p class="lead">ЛигаЛап объединяет заводчиков и тех, кто взял у них щенка или котёнка.</p>
      <ul class="dashes">
        <li>Корм для питомника по клубным ценам</li>
        <li>Наборы «Мой малыш» для помётов</li>
        <li>Баллы за покупки и отзывы</li>
        <li>Бесплатный сайт питомника, заявки и календарь</li>
      </ul>
      <div class="btn-row">${actions(signedIn)}</div>
      ${!signedIn&&html`<div class="join-paths">
        <a href="/family">Я взял щенка или котёнка</a>
        <a href="/join/returning">Я уже покупал у вас</a>
      </div>`}
    </div>
    ${landingVisual('Покупка корма',500)}
  </section>

  <section class="wrap section" id="how">
    <div class="section-head"><div class="lbl">Как это работает</div><h2 class="h2">Что даёт участие в клубе</h2></div>
    <div class="grid4">
      <div class="tile"><div class="ic">${ICON.cart}</div><h3>Заказывайте корм</h3><p>Заводчик может собрать заказ для питомника, а новая семья — найти корм, который малыш ел до переезда.</p></div>
      <div class="tile"><div class="ic">${ICON.gift}</div><h3>Регистрируйте помёты</h3><p>Укажите малышей в кабинете и подайте заявку на наборы «Мой малыш». Там же можно следить за выдачей.</p></div>
      <div class="tile"><div class="ic">${ICON.play}</div><h3>Делитесь опытом</h3><p>За одобренный видеоотзыв заводчик получит ${pts(breeder.reviewVideo)} баллов, за отзыв с текстом или фото — ${pts(breeder.reviewText)}.</p></div>
      <div class="tile"><div class="ic">${ICON.invite}</div><h3>Приглашайте</h3><p>Отправьте коллеге приглашение в клуб. Новому владельцу можно передать ссылку с рекомендацией корма для его питомца.</p></div>
    </div>
  </section>

  ${landingTools({club:true})}

  <section class="wrap section" id="points">
    <div class="section-head"><div class="lbl">Баллы</div><h2 class="h2">Как копить и тратить баллы</h2></div>
    <div class="points-row">
      <div class="yellow-card waves-w"><div class="big">1 балл<br>= 1 ₽</div>
        <p>Оплачивайте баллами часть заказа. У каждого профиля свой уровень и баланс.</p></div>
      <div class="level-list">${levels(breeder)}${levels(owner)}</div>
    </div>
  </section>

  <section class="wrap section" id="join">
    <div class="outline-card"><h2>Для кого клуб</h2><p>В клуб могут вступить заводчики собак и кошек, а также семьи, которые взяли у них малыша.
      Если у вас есть приглашение, откройте ссылку от заводчика. Без приглашения можно
      <a href="/family">подать заявку владельца</a>. <a href="/rules">Условия вступления</a></p></div>
  </section>
  <section class="wrap section last">
    <div class="final-cta">
      <img class="final-cat" src="/brand/cat.svg" alt="" aria-hidden="true">
      <h2>${signedIn?'Ваш кабинет в ЛигеЛап':'Вступайте в ЛигуЛап'}</h2>
      ${!signedIn&&html`<p>Подтвердите телефон и заполните заявку. Пока менеджер её проверяет, можно собрать корзину. Цены и оформление откроются после одобрения.</p>`}
      <div class="btn-row center">${actions(signedIn)}</div>
    </div>
  </section>`;
}

module.exports={landing,header};
