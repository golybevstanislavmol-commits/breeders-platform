'use strict';
const {html,rub}=require('../../html');

// Only customer-facing terms. Never copy contacts, private notes or technical
// revisions here. Keep the exact transport document for matching in UT.
function capture(order,document){
 const d=order.details;
 const byId=new Map(order.items.map(i=>[i.id,i]));
 const items=document.items.map(i=>{
   if(i.service)return {service:true,cash:i.cash};
   const product=i.kitId?null:byId.get(i.id);
   return {lineId:i.lineId,sku:i.sku,qty:i.qty,cash:i.cash,name:product?.name,pack:product?.pack,
     unit:product?.unit,gift:product?.gift||0};
 });
 return {items,total:document.total,method:document.method,...(d.paymentLabel&&{paymentLabel:d.paymentLabel}),
   date:document.method==='pickup'?d.date||d.desiredDate||null:document.date,interval:d.interval||null};
}
function index(items){
 const rows=new Map();
 let fee=0;
 for(const item of items){
   if(item.service){fee+=item.cash;continue;}
   const base=item.lineId||item.sku;
   let n=1;
   while(rows.has(base+'#'+n))n++;
   rows.set(base+'#'+n,item);
 }
 return {rows,fee};
}
function compare(initial,current){
 if(!initial?.items||!current?.items)return {showDiff:false};
 const a=index(initial.items),b=index(current.items);
 const lines=[];
 for(const key of new Set([...a.rows.keys(),...b.rows.keys()])){
  const before=a.rows.get(key)||null,after=b.rows.get(key)||null;
  if(!before||!after||before.sku!==after.sku||before.qty!==after.qty||before.cash!==after.cash||
    before.gift!=null&&after.gift!=null&&before.gift!==after.gift||
    before.unit!=null&&after.unit!=null&&before.unit!==after.unit)
    lines.push({before,after});
 }
 const change=(before,after)=>before===after?null:{before,after};
 // Older UT documents did not include the requested pickup day or time window.
 const full=Object.hasOwn(initial,'interval')&&Object.hasOwn(current,'interval');
 const date=doc=>[(!full&&doc.method==='pickup'?'':doc.date?.split('-').reverse().join('.')),full&&doc.interval].filter(Boolean).join(' · ');
 const day=change(date(initial),date(current)),fee=change(a.fee,b.fee);
 const method=change(initial.method,current.method),total=change(initial.total,current.total);
 const payment=initial.paymentLabel&&current.paymentLabel&&change(initial.paymentLabel,current.paymentLabel);
 return {showDiff:!!(lines.length||method||day||fee||total||payment),lines,day,method,fee,total,...(payment&&{payment}),
    delta:current.total-initial.total};
}
const price=value=>rub(value/100);
function product(x){
 if(!x)return '—';
 return html`<strong>${x.name||x.sku}</strong>
   <small>${[x.name&&x.sku,x.pack].filter(Boolean).join(' · ')}</small>
   ${x.qty} шт.${x.unit!=null&&' × '+price(x.unit)}${x.gift>0&&' · В подарок '+x.gift}
   <strong>${price(x.cash)}</strong>`;
}
const mode=value=>({delivery:'Доставка',pickup:'Самовывоз'})[value]||'—';
const pair=(label,entry,format)=>entry&&html`<div class="ord-pair">
  <strong>${label}</strong><div>${format(entry.before)}</div><div>${format(entry.after)}</div>
</div>`;
function render(changes,headers=['При подтверждении','Сейчас'],open=false){
 if(!changes?.showDiff)return '';
 const {lines,method,day,fee,total,delta}=changes;
 return html`<details class="ord-diff"${open&&' open'}><summary>Что изменилось</summary>
   <div class="ord-pair"><b>${headers[0]}</b><b>${headers[1]}</b></div>
   ${lines.map(r=>pair(!r.before?'Добавлено':!r.after?'Убрано':r.before.sku!==r.after.sku?'Замена':'Товар',r,product))}
   ${pair('Получение',method,mode)}
   ${pair('Способ оплаты',changes.payment,label=>label)}
   ${pair('Дата',day,d=>d||'По согласованию')}
   ${pair('Стоимость доставки',fee,price)}
   ${pair('Итого',total,price)}
   ${delta!==0&&html`<p>Сумма заказа ${delta>0?'увеличилась':'уменьшилась'} на <b>${price(Math.abs(delta))}</b></p>`}
 </details>`;
}
module.exports={capture,compare,render};
