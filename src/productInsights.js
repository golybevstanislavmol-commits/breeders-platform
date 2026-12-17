const {createHash}=require('node:crypto');
const {html,rub}=require('./html');
const idFor=line=>createHash('sha256').update(String(line.id||line.title||line.name)).digest('hex').slice(0,24);
const sum=(list,field)=>list.reduce((v,r)=>v+r[field],0);
const format=n=>Number(n.toFixed(2)).toLocaleString('ru-RU');
const weight=n=>n?format(n)+' кг':'—';
const money=n=>rub(Math.round(n));
const date=d=>new Date(d*86400000).toISOString().slice(0,10).split('-').reverse().join('.');
function median(list){
 const a=list.slice().sort((x,y)=>x-y),i=Math.floor(a.length/2);
 return a.length?(a[i]+a[a.length-1-i])/2:null;
}
// One entry per order and product. Contact details are resolved at request time.
function history(orders){
 const out={};
 for(const o of orders){
   const lines=new Map();
   for(const l of o.lines){
     const id=idFor(l);
     out[id]??={id,title:l.title||l.name,sku:l.sku,brand:l.name,orders:[]};
     if(!lines.has(id)){
       const row={key:o.key||null,day:o.day,rub:0,kg:0,qty:0};
       lines.set(id,row);
       out[id].orders.push(row);
     }
     const row=lines.get(id);
     row.rub+=l.rub;row.kg+=l.kg;row.qty+=Number(l.qty)||0;
   }
 }
 return out;
}
function summarize(orders){
 return {rub:sum(orders,'rub'),kg:sum(orders,'kg'),qty:sum(orders,'qty'),count:orders.length,
   buyers:new Set(orders.map(o=>o.key).filter(Boolean)).size};
}
function insights(product,clients,today,span){
 const global=new Map(clients.map(c=>[c.key,c])),groups=new Map();
 const start=today-span+1;
 const current=product.orders.filter(o=>o.day>=start);
 const previous=product.orders.filter(o=>o.day<start&&o.day>=start-span);
 for(const o of product.orders)if(o.key){
   if(!groups.has(o.key))groups.set(o.key,[]);
   groups.get(o.key).push(o);
 }
 const people=[];
 for(const [key,orders] of groups){
   const days=[...new Set(orders.map(o=>o.day))].sort((a,b)=>a-b);
   const last=days.at(-1),age=today-last;
   const cycle=median(days.slice(1).map((d,i)=>d-days[i]));
   const client=global.get(key);
   const lost=days.length>=3&&age>=Math.max(90,2*cycle);
   const state=client?.state==='check'?'check':days.length===1?'once':
     lost?(client?.last>last?'other':'pause'):age>=2*cycle?'late':'active';
   const recent=orders.filter(o=>o.day>=start);
   const baseline=orders.filter(o=>o.day>last-90);
   people.push({key,days,last,age,cycle,state,orders,now:summarize(recent),
     formerKg:sum(baseline,'kg')/3,formerRub:sum(baseline,'rub')/3,
     monthly:sum(recent,'kg')*30/span,otherLast:client?.last>last?client.last:null});
 }
 const n=span===365?12:6;
 const buckets=Array.from({length:n},(_,i)=>{
   const from=start+Math.floor(span*i/n),end=start+Math.floor(span*(i+1)/n)-1;
   return {from,end,...summarize(current.filter(o=>o.day>=from&&o.day<=end)),
     before:summarize(previous.filter(o=>o.day>=from-span&&o.day<=end-span))};
 });
 return {people,buckets,current:summarize(current),previous:summarize(previous),unknown:current.filter(o=>!o.key).length};
}
module.exports={history,idFor,insights,detail};

const states={active:'В ритме',late:'Задержка',other:'Покупали другое',pause:'Пауза во всех заказах',once:'Разовая покупка',check:'Проверить группу'};
const metrics={kg:['Вес',n=>format(n)+' кг'],rub:['Сумма',money],count:['Заказы',format],buyers:['Покупатели',format],qty:['Количество',format]};
async function detail(pool,p,clients,today,span,q,url,history){
 const {people,buckets,current,previous,unknown}=insights(p,clients,today,span);
 const m=Object.hasOwn(metrics,q.m)?q.m:current.kg?'kg':'rub';
 const fmt=metrics[m][1],max=Math.max(1,...buckets.flatMap(b=>[b[m],b.before[m]]));
 const interval=buckets.find(b=>String(b.from)===q.from);
 const filters={now:'За период',all:'Вся история',lost:'Перестали брать',...states};
 const group=Object.hasOwn(filters,q.group)?q.group:current.buyers?'now':'all';
 const lost=people.filter(c=>['other','pause'].includes(c.state));
 const switched=new Map(lost.filter(c=>c.state==='other').map(c=>[c.key,c]));
 const later=[];
 if(switched.size)for(const item of Object.values(history)){
   if(item.id===p.id)continue;
   const buyers=new Set();
   for(const o of item.orders){
     const c=switched.get(o.key);
     if(!c||o.day<=c.last)continue;
     buyers.add(o.key);
     if(!c.next||o.day<c.next.day)c.next={day:o.day,item};
   }
   if(buyers.size)later.push({item,n:buyers.size});
 }
 later.sort((a,b)=>b.n-a.n);
 const sort=Object.hasOwn({volume:1,amount:1,age:1,frequency:1},q.order)?q.order:'volume';
 const back={term:String(q.term||'').slice(0,100),sort:String(q.sort||'rub'),page:parseInt(q.page,10)||1};
 const href=(params,anchor='buyers')=>url({...back,item:p.id,m,group,order:sort,from:interval?.from??'',...params})+'#'+anchor;
 const names=new Map((await pool.query(`SELECT 'c'||id AS key,display_name AS name,kennel FROM archive_contacts
   UNION ALL SELECT 'u'||id,name,kennel FROM users`)).rows.map(x=>[x.key,[x.name,x.kennel].filter(Boolean).join(' · ')||'Контакт № '+x.key.slice(1)]));
 const inRange=people.filter(c=>names.has(c.key)&&(!interval||c.days.some(d=>d>=interval.from&&d<=interval.end)));
 const match=(c,g)=>g==='all'||(g==='now'?c.now.count>0:g==='lost'?lost.includes(c):c.state===g);
 const list=inRange.filter(c=>match(c,group));
 const by=c=>sort==='age'?c.age:sort==='frequency'?c.days.length:sort==='amount'?c.now.rub:group==='lost'||group==='other'||group==='pause'?c.formerKg:c.monthly;
 list.sort((a,b)=>by(b)-by(a)||b.last-a.last);
 const page=Math.min(Math.max(1,Math.ceil(list.length/20)),Math.max(1,parseInt(q.part,10)||1));
 const selected=people.filter(c=>c.now.count),repeat=selected.filter(c=>c.days.filter(d=>d>today-span).length>1);
 const cycle=median(selected.map(c=>c.cycle).filter(Boolean));
 const card=(title,val,sub)=>html`<div><small>${title}</small><strong>${val}</strong><small>${sub}</small></div>`;
 const range=b=>date(b.from).slice(0,5)+' – '+date(b.end).slice(0,5);
 const bar=(n,color)=>html`<svg width="45%" height="112" viewBox="0 0 20 112" preserveAspectRatio="none" aria-hidden="true"><rect x="1" y="${112-110*n/max}" width="18" height="${110*n/max}" rx="2" fill="${color}"/></svg>`;
 return html`<section class="panel pi">
 <a href="${url(back)}">← К товарам</a><h2>${p.title}</h2><p>${p.brand}${p.sku?' · арт. '+p.sku:''}</p>
 <div class="an-cards">
 ${card('Сумма заказов',money(current.rub),'Ранее '+money(previous.rub))}
 ${card('Вес за 30 дней',weight(current.kg*30/span),'За период '+weight(current.kg))}
 ${card('Покупатели',current.buyers,'Повторно за период · '+repeat.length)}
 ${card('Обычный интервал',cycle?format(cycle)+' дн.':'—','Медиана по покупателям')}
 </div></section>
 <section class="panel pi" id="demand"><h2>Спрос на товар</h2>
 <div class="filters">${Object.entries(metrics).map(([k,[v]])=>html`<a class="${k===m?'on':''}" href="${href({m:k},'demand')}">${v}</a>`)}</div>
 <p><b style="color:#1577a5">● ${fmt(current[m])}</b> за период　<span style="color:#647685">● ${fmt(previous[m])} ранее</span></p>
 <small>Нажмите на столбец, чтобы увидеть покупателей за эти даты. Прокрутите график вбок для просмотра всех дат.</small>
 <div class="an-plot pi-chart">${buckets.map(b=>html`<div><a class="${b===interval?'chosen':''}" href="${href({from:b.from,group:'now'})}" title="${range(b)} · ${fmt(b[m])} · ранее ${fmt(b.before[m])}">
 <b>${fmt(b[m])}</b><span>${bar(b[m],'#1587ba')}${bar(b.before[m],'#afc1cb')}</span>
 <small>${range(b)}</small><small>Было ${fmt(b.before[m])}</small></a></div>`)}</div>
 <small>Без определённого покупателя · ${unknown} заказов за период. Вес учитывается только для кормов и лакомств с известной фасовкой.</small></section>
 <section class="panel pi"><h2>Перестали брать · ${lost.length}</h2>
 <p>Прежний объём за 30 дней · <b>${weight(sum(lost,'formerKg'))} · ${money(sum(lost,'formerRub'))}</b></p>
 <p>Позже покупали другие товары · ${lost.filter(c=>c.state==='other').length}</p>
 <a href="${href({group:'lost',from:'',order:'volume'})}">Посмотреть покупателей →</a>
 ${later.length?html`<details><summary>Что эти покупатели брали потом</summary>
 <p>До пяти самых частых товаров после последней покупки этой позиции. Один человек может купить несколько товаров. Это не обязательно замена.</p>
 ${later.slice(0,5).map(({item,n})=>html`<div class="an-row"><a href="${url({item:item.id})}">${item.title} ↗</a><br>Покупателей · ${n}<meter style="width:100%" value="${n}" max="${switched.size}"></meter></div>`)}</details>`:''}
 <details><summary>Как считаем перерыв и объём</summary>
 <p>За всю историю нужны три разных дня покупки товара. Перерыв должен достигнуть и 90 дней, и двух обычных интервалов между покупками. Интервал — медиана по всей истории товара у клиента. Пауза не доказывает уход клиента.</p>
 <p>Прежний объём — покупки за 90 дней по дату последней закупки, делённые на три. Это ориентир для возврата, а не сумма убытка. Текущий объём за месяц — вес за выбранный период × 30 / число дней.</p></details></section>
 <section class="panel pi" id="buyers"><h2>Покупатели · ${list.length}</h2>
 ${interval?html`<p>Покупали ${range(interval)} · <a href="${href({from:''})}">Сбросить даты ×</a></p><p>Показатели карточек рассчитаны за весь выбранный период.</p>`:''}
 <div class="filters">${Object.entries(filters).map(([k,v])=>html`<a class="${k===group?'on':''}" href="${href({group:k})}">${v} · ${inRange.filter(c=>match(c,k)).length}</a>`)}</div>
 <div class="filters">${Object.entries({volume:'По весу',amount:'По сумме',age:'По паузе',frequency:'По дням закупок'}).map(([k,v])=>html`<a class="${k===sort?'on':''}" href="${href({order:k})}">${v}</a>`)}</div>
 ${list.length?list.slice((page-1)*20,page*20).map(c=>html`<article class="an-row">
 <div class="an-line"><div><a href="${(c.key.startsWith('c')?'/admin/breeders/contact/':'/admin/users/')+c.key.slice(1)}"><b>${names.get(c.key)} ↗</b></a><small>${states[c.state]}</small></div></div>
 <p><b>${c.monthly?weight(c.monthly)+' / мес.':c.now.count?'Вес неизвестен':'Нет покупок за период'}</b> · ${money(c.now.rub)} · заказов за период ${c.now.count}</p>
 <p>Последняя закупка ${date(c.last)} · ${c.age} дн. назад</p>
 <p>${c.cycle?'Обычно раз в '+format(c.cycle)+' дн.':'Один день покупки'} · всего дней закупок ${c.days.length}</p>
 ${c.otherLast?html`<p>Другой товар покупал ${date(c.otherLast)}</p>`:''}
 ${c.next?html`<p>Следующая закупка · ${date(c.next.day)} · <a href="${url({item:c.next.item.id})}">${c.next.item.title} ↗</a></p>`:''}
 <small>До последней закупки включительно за 30 дней в среднем · ${weight(c.formerKg)} · ${money(c.formerRub)}</small>
 <details><summary>История покупок · ${c.orders.length}</summary>${c.orders.slice().reverse().map(o=>html`<p>${date(o.day)} · кол-во ${format(o.qty)} · ${weight(o.kg)} · ${money(o.rub)}</p>`)}</details>
 </article>`):html`<p>Нет покупателей с такими условиями.</p>`}
 ${page>1?html`<a href="${href({part:page-1})}">← Назад</a>`:''}　
 ${page*20<list.length?html`<a href="${href({part:page+1})}">Далее →</a>`:''}</section>`;
}
