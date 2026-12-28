'use strict';
const {html,pts}=require('./html');

module.exports=function comparison(m,amount,lines){
 const {original,old,available,oldKg,kg,changed,blocked}=m.choices;
 function choice(title,rows,model,mass,action,allowed){
   const count=rows.reduce((n,r)=>n+r.qty,0);
   return html`<div><h3>${title}</h3>
    ${!count?html`<p>Нет выбранных товаров</p>`:html`
     ${lines(rows)}
     ${allowed?html`<p><b>${count} шт.${mass!=null&&' · '+pts(mass)+' кг'} · ${amount(model.total,model.details.feeCents)}</b></p>
       <p>Спишем ${model.loyalty.redeem} баллов</p>
       <button class="btn" name="action" value="${action}" formnovalidate>Оставить ${count} шт.</button>`:
       html`<p>Часть фасовок больше недоступна. Проверьте товары в корзине.</p>`}`}
   </div>`;
 }
 return html`<section class="panel ord-alert" role="alert" tabindex="-1">
   <h2>Корзина изменилась</h2>
   <p>Выберите товары для заказа. Мы пересчитали оба варианта по текущим условиям и сохранили поля формы.</p>
   ${changed&&html`<p>Условия снова изменились. Сравните варианты ещё раз.</p>`}
   ${blocked&&html`<p>Отложить больше 999 упаковок одной фасовки нельзя. Сначала измените количество в корзине.</p>`}
   <div class="ord-cart-options">
    ${choice('При открытии формы',available?old.items:original,old,oldKg,'cart-original',available)}
    ${choice('Сейчас в корзине',m.items,m,kg,'cart-current',true)}
   </div>
   <p>При возврате к прежнему составу новые позиции останутся отложенными. Заказ можно отправить после выбора.</p>
   <a href="/app/cart" target="_blank" rel="noopener">Открыть корзину в новой вкладке</a>
   · <a href="/app/orders" target="_blank" rel="noopener">Проверить мои заказы</a>
 </section>`;
};
