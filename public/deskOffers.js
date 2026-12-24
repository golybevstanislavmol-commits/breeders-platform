'use strict';

// Только проверка показанного варианта. На сервере цена, состав и условия
// заново рассчитываются из БД в транзакции создания заказа.
function offerStamp({offer,total,items}) {
  if (!offer) return '';
  return JSON.stringify([offer.id,offer.version,total,offer.saving,offer.gift,offer.giftQty,offer.freeQty,
    items.filter(p=>p.offerTotal!=null).map(p=>[p.product_id??p.id,p.sku,p.qty,p.offerTotal])]);
}
if (typeof module!=='undefined') module.exports=offerStamp;

function deskOffers({form, el, node, money, cart, loyalty, saved}) {
  const api=window.ProductOffers;
  const cards=new WeakMap();
  const date=iso=>iso.split('-').reverse().join('.');
  const title=r=>r.end ? r.title+' · до '+date(r.end) : r.title;
  const name=p=>[p.brand,p.name,p.pack].filter(Boolean).join(' · ');
  const empty=[];
  function progress(r,p,lines) {
    const eligible=lines.filter(line=>api.applies(r,line));
    if (r.mode==='min') {
      const spent=(r.scope==='cart'?lines:eligible).reduce((n,l)=>n+Math.round(l.price*100)*l.qty,0);
      const missing=Math.round(r.min*100)-spent;
      if (missing>0) return 'До скидки осталось '+money(missing/100);
    }
    if (['one','two','gift'].includes(r.mode)) {
      const qty=eligible.reduce((n,l)=>n+(r.mode==='gift'||r.group==='mix'||p.id===l.id?l.qty:0),0);
      const need=r.mode==='gift'?r.buy:r.mode==='one'?2:3;
      if (qty<need) return 'До подарка ещё '+(need-qty)+' шт.';
      if (r.mode==='gift') {
        const own=lines.find(l=>l.id===r.gift);
        if (own?.manual) return 'Для подарка верните цену каталога на подарочный товар.';
        const total=(own?.qty || 0)+r.bonus*(r.repeat?Math.floor(qty/r.buy):1);
        if (total>(r.giftProduct?.stockLimit??999)) return 'Недостаточно подарков на складе.';
      }
    }
    return '';
  }
  function badge(box, p, inCart) {
    const rules=loyalty.offers || empty;
    const line=cart.get(p.id);
    const custom=inCart && line?.customPrice!=null && window.deskPrice(line.customPrice)!==+p.price;
    const prev=cards.get(box);
    if (prev?.rules===rules && prev.custom===custom) return;
    const card={rules,p,inCart,custom,hints:[]};
    cards.set(box,card);
    const matches=api ? rules.filter(r=>api.applies(r,p)) : [];
    box.hidden=!matches.length;
    if (custom && matches.length) {
      box.classList.add('df-warning');
      box.textContent='Своя цена · скидка по акции не применяется. Верните цену каталога для участия.';
      return;
    }
    box.classList.remove('df-warning');
    box.replaceChildren(...matches.map(r=>{
      const hint=node('span');
      hint.append(node('b','',title(r)),node('span','',api.describe(r)));
      if (inCart && ['min','one','two','gift'].includes(r.mode)) {
        const note=node('b');
        card.hints.push({rule:r,note});
        hint.append(note);
      } else if (!inCart && r.mode==='pct') {
        const preview=api.calculate([{...p,qty:1}],[r]);
        if (preview.offer) hint.append(node('b','',money(preview.total)+' за шт.'));
      }
      return hint;
    }));
  }
  function attach(info,p,inCart) {
    if (!loyalty) return;
    const box=node('small','df-offer df-offers');
    badge(box,p,inCart);
    info.append(box);
  }

  function sync(lines,valid) {
    if (!loyalty && !saved) return null;
    const quote=valid && loyalty && api ? api.calculate(lines,loyalty.offers || []) : null;
    const offer=saved || quote?.offer;
    if (loyalty) {
      const status=el('offer-status');
      const rules=loyalty.offers;
      status.hidden=!!api && !!rules && rules.length<2;
      status.textContent=!api ? 'Не удалось загрузить расчёт акций. Обновите страницу.'
        : loyalty.pending ? 'Проверяем акции…'
        : !rules ? 'Не удалось проверить акции. Повторите проверку в разделе «Баллы покупателя».'
        : 'Применится одна акция с самой выгодной ценой заказа.';
      for (const box of form.querySelectorAll('.df-offers')) {
        const card=cards.get(box);
        if (card) badge(box,card.p,card.inCart);
        for (const {rule,note} of cards.get(box)?.hints || []) {
          const text=valid?progress(rule,card.p,lines):'';
          if (note.textContent!==text) note.textContent=text;
        }
      }
      const gift=quote?.items.find(p=>p.offerGift);
      const detail=el('offer-gift');
      detail.hidden=!gift;
      if (gift) detail.textContent='Добавлено в подарок · '+gift.offerGiftQty+' шт. · '+name(gift)+
        (gift.sku?' · Арт. '+gift.sku:'')+' · Без доплаты. Скидка распределена по товарам набора.';
      const byId=new Map(quote?.items.map(p=>[p.id,p]));
      for (const [id,line] of cart) {
        if (!line.p) continue;
        const row=byId.get(id);
        // В поле количества остаётся покупка. Ручные серии подбираем на всю отгрузку.
        line.offerQty=row?.offerGiftQty ? row.qty : undefined;
        const amount=el('amount-'+id);
        if (amount) amount.textContent=row?.offerTotal!=null && !gift ? money(row.offerTotal) : amount.dataset.original;
      }
    }
    const picker=el('picker-offer');
    const summary=el('offer');
    summary.hidden=picker.hidden=!offer;
    if (offer) {
      picker.textContent='Экономия · '+money(offer.saving);
      const row=node('div','df-row');
      row.append(node('span','','Скидка'),node('b','','−'+money(offer.saving)));
      summary.replaceChildren(node('b','',title(offer)),row);
      if (offer.freeQty) summary.append(node('small','','Бесплатно в наборе · '+offer.freeQty+' шт.'));
      if (offer.giftQty) summary.append(node('small','','В том числе в подарок · '+offer.giftQty+' шт.'));
    }
    return quote;
  }
  return {sync,attach};
}
