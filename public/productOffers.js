// Единый расчёт на сервере, в подборе и в проверочной корзине администратора.
// На входе цены из прайса, на выходе снимок. Все промежуточные суммы в копейках.
(function(root,create) {
  if (typeof module!=='undefined' && module.exports) module.exports=create();
  else root.ProductOffers=create();
})(typeof window==='undefined'?null:window, function(){
  const id=p=>Number(p.product_id??p.id);
  const cents=n=>Math.round(Number(n)*100);
  const rub=n=>Number(n).toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₽';
  const unit=(p)=>cents(p.price);
  const value=p=>unit(p)*p.qty;
  const sum=rows=>rows.reduce((s,p)=>s+value(p),0);
  const manual=p=>p.manual||p.customPrice!=null||p.base_price!=null;
  function applies(r,p){
    return !!p && !manual(p) && !(r.mode==='gift' && id(p)===r.gift) &&
      !r.exclude?.includes(id(p)) && (r.ids?.includes(id(p)) || r.brands?.includes(p.brand)) || false;
  }
  function describe(r) {
    switch(r.mode){
      case 'pct':return 'Скидка '+r.pct+'% на товары акции';
      case 'fixed':return 'По '+rub(r.fixed)+' за упаковку, если это выгоднее';
      case 'min':return 'Скидка '+r.pct+'% на товары акции при покупке '+(r.scope==='cart'?'на сумму':'товаров акции на сумму')+' от '+rub(r.min);
      case 'one':case 'two':return (r.mode==='one'?'1 + 1':'2 + 1')+' · '+
        (r.group==='mix'?'можно сочетать товары акции, в подарок самые дешёвые упаковки':
         'из '+(r.mode==='one'?'двух':'трёх')+' одинаковых упаковок одна в подарок')+
        (r.repeat?' · за каждый набор':' · один раз за заказ');
      case 'gift':{
        const g=r.giftProduct;
        const name=g?[g.brand,g.name,g.pack].filter(Boolean).join(' '):'товар в подарок';
        return (r.repeat?'За каждые ':'За ')+r.buy+' шт. в подарок '+r.bonus+' шт. · '+name+(r.repeat?'':' · один раз за заказ');
      }
      default:return '';
    }
  }
  // Накопительное распределение общей стоимости набора не теряет копейки.
  // Для одинаковой корзины результат не зависит от порядка выбора позиций.
  function distribute(rows,net,totals) {
    const gross=sum(rows);
    let used=0,allocated=0;
    if(!gross||net<=0)return false;
    for(const p of [...rows].sort((a,b)=>id(a)-id(b))){
      used+=value(p);
      const current=Number((BigInt(used)*BigInt(net)+BigInt(Math.floor(gross/2)))/BigInt(gross));
      if(current-allocated<p.qty)return false;
      totals.set(id(p),current-allocated);
      allocated=current;
    }
    return true;
  }

  function evaluate(products,base,r) {
    if(r.enabled===false||r.paused)return;
    const rows=products.filter(p=>p.qty>0&&unit(p)>0&&applies(r,p));
    if(!rows.length)return;
    const gross=sum(rows),count=rows.reduce((s,p)=>s+p.qty,0),totals=new Map();
    let giftQty=0,extra=0,free=0,items=products;
    if(r.mode==='pct'||r.mode==='min'||r.mode==='fixed'){
      if(r.mode==='min'&&(r.scope==='cart'?base:gross)<cents(r.min))return;
      for(const p of rows){
        const price=r.mode==='fixed'?Math.min(unit(p),cents(r.fixed)):Math.max(1,Math.round(unit(p)*(100-r.pct)/100));
        if(price<unit(p)) totals.set(id(p),price*p.qty);
      }
    }else if(r.mode==='one'||r.mode==='two'){
      const n=r.mode==='one'?2:3;
      if(r.group==='mix'){
        free=Math.min(Math.floor(count/n),r.repeat?Infinity:1);
        if(!free)return;
        let left=free,discount=0;
        for(const p of [...rows].sort((a,b)=>unit(a)-unit(b))){
          const k=Math.min(p.qty,left);
          discount+=unit(p)*k;
          left-=k;
          if(!left)break;
        }
        if(!distribute(rows,gross-discount,totals))return;
      }else{
        for(const p of [...rows].sort((a,b)=>unit(b)-unit(a)||id(a)-id(b))){
          const k=Math.min(Math.floor(p.qty/n),r.repeat?Infinity:1);
          const amount=unit(p)*(p.qty-k);
          if(k&&amount>=p.qty){
            totals.set(id(p),amount);free+=k;
            if(!r.repeat)break;
          }
        }
      }
    }else if(r.mode==='gift'){
      const g=r.giftProduct;
      if(!g||id(g)!==r.gift||g.active===false||g.in_stock===false||!(unit(g)>0))return;
      const old=products.find(p=>id(p)===r.gift);
      if(old&&(manual(old)||unit(old)!==unit(g)))return;
      giftQty=Math.min(Math.floor(count/r.buy),r.repeat?Infinity:1)*r.bonus;
      const qty=giftQty+(old?.qty||0);
      if(!Number.isSafeInteger(giftQty)||giftQty<=0||qty>999||qty>(g.stockLimit??999)||(!old&&products.length>=100))return;
      const add={...g,qty:giftQty};
      extra=value(add);
      if(!distribute([...rows,add],gross,totals))return;
      totals.set(r.gift,totals.get(r.gift)+(old?value(old):0));
      // Один ключ номенклатуры даже при покупке подарочного артикула отдельно.
      items=old?products.map(p=>p===old?{...p,qty}:p):[...products,add];
    }else return;
    let net=0;
    const out=items.map(p=>{
      const touched=totals.has(id(p)),amount=touched?totals.get(id(p)):value(p);
      net+=amount;
      if(!touched)return p;
      const next={...p,offerPrice:p.price,offerTotal:amount/100,price:Math.round(amount/p.qty)/100};
      if(giftQty&&id(p)===r.gift){next.offerGift=true;next.offerGiftQty=giftQty}
      return next;
    });
    const saving=base+extra-net;
    if(!Number.isSafeInteger(saving)||saving<=0||net<=0||net>base)return;
    const offer={id:r.id,title:r.title,version:r.version,mode:r.mode,start:r.start,end:r.end,
      subtotal:(base+extra)/100,saving:saving/100};
    if(free)offer.freeQty=free;
    if(giftQty){offer.gift=r.gift;offer.giftQty=giftQty}
    return {items:out,total:net/100,subtotal:offer.subtotal,saving:offer.saving,offer};
  }
  function calculate(products,rules) {
    const base=sum(products);
    let best={items:products,total:base/100,subtotal:base/100,saving:0,offer:null};
    if(!Number.isSafeInteger(base)||base<=0)return best;
    for(const rule of rules||[]){
      const next=evaluate(products,base,rule);
      // Выбирается один минимальный итог. При равенстве предпочитаем
      // больший бонус, а затем более раннюю акцию.
      if(next&&(next.total<best.total||next.total===best.total&&
        (next.saving>best.saving||next.saving===best.saving&&next.offer.id<best.offer?.id)))best=next;
    }
    return best;
  }
  return {applies,describe,calculate};
});
