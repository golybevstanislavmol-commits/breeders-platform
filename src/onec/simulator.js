const {describe} = require("../pickup");
// Read model only. No queue, mutations, partner searches by personal data or document posting.
const {orderFields}=require('./orderFields');
const redemption=require('../../public/deskRedemption');
const {html,rub}=require('../html');
const {ORDER_STATUS,orderStatus}=require('../orderStatus');
const {METHODS}=require('../checkout');
const {onReceipt,paymentLabel}=require('../paymentMethods');
const {read,condition}=require('./audit');
const {ref,guid,checkPack,packFields}=require('./identity');
const {filled}=require('./products');
const base='/admin/onec/simulator';
const number=id=>'KM-'+String(id).padStart(6,'0');
const date=v=>new Date(v).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'});
const skuOf=s=>String(s||'').trim();
const wouldBeId=v=>filled(v)?v:null;
async function lookup(products,external,query,retail){
 const out={items:new Map(),packs:new Map(),duplicate:null,template:null,limited:false};
 if(!query)return out;
 const attempt=async fn=>{try{await fn()}catch{out.limited=true}};
 await Promise.all([
  attempt(async()=>{out.duplicate=(await query('Document_ЗаказКлиента',['Ref_Key'],"НомерПоДаннымКлиента eq '"+external+"'",1)).length>0}),
  attempt(async()=>{
   if(retail){
    out.template=await require('./retailAccount').agreement(query,retail.partner,retail.party);
    return;
   }
   const a=await query('Catalog_СоглашенияСКлиентами',['Ref_Key','Статус','Типовое','Организация_Key','Валюта_Key','ВидЦен_Key','ЦенаВключаетНДС','ЭтапыГрафикаОплаты','Партнер_Key','Контрагент_Key','ДатаНачалаДействия','ДатаОкончанияДействия'],"DeletionMark eq false and Типовое eq true",20);
   const today=new Date(Date.now()+10800000).toISOString().slice(0,10);
   const usable=a.filter(r=>r.Статус==='Действует'&&!filled(r.Партнер_Key)&&!filled(r.Контрагент_Key)&&
    (!r.ДатаНачалаДействия||r.ДатаНачалаДействия.slice(0,10)<=today)&&(!r.ДатаОкончанияДействия||r.ДатаОкончанияДействия.startsWith('0001')||r.ДатаОкончанияДействия.slice(0,10)>=today));
   if(a.length<20&&usable.length===1)out.template=usable[0];
  }),
  attempt(async()=>{
   async function find(set,keys,fields,target,filter=''){
    const ids=[...new Set(keys.filter(guid))];
    for(let i=0;i<Math.min(ids.length,80);i+=8){
     const group=ids.slice(i,i+8);
     const rows=await query(set,fields,'DeletionMark eq false'+filter+' and ('+condition(group,'Ref_Key')+')',100);
     if(rows.length===100){out.limited=true;continue}
     for(const key of group)target.set(key,rows.filter(r=>ref(r.Ref_Key)===key));
    }
    if(ids.length>80)out.limited=true;
   }
   await find('Catalog_Номенклатура',products.map(p=>p.onec_ref),
    ['Ref_Key','Code','Description','СтавкаНДС_Key','ЕдиницаИзмерения_Key','ИспользованиеХарактеристик','ТипНоменклатуры'],
    out.items,' and IsFolder eq false');
   await find('Catalog_УпаковкиЕдиницыИзмерения',products.map(p=>p.onec_pack),packFields,out.packs);
  })
 ]);
 return out;
}
async function load(db,id,query=process.env.ONEC_ODATA_URL?read:null,revision=null){
 const {rows:[o]}=await db.query(`SELECT o.id,o.user_id,o.onec_auto,o.created_by,o.onec_manager_id,o.onec_manager_ref,o.created_at,o.status,o.warehouse_status,o.total,o.points_used,o.items,o.details,o.address,o.comment,
   u.name,u.phone,u.email,u.kennel,u.is_admin,
   ARRAY(SELECT phone FROM verified_phones WHERE uid=u.id) verified,
   (SELECT a.manager FROM analytics_actions a WHERE a.subject='u'||u.id ORDER BY a.id DESC LIMIT 1) manager
   FROM orders o JOIN users u ON u.id=o.user_id WHERE ($1::int IS NULL OR o.id=$1)
   ORDER BY (o.status<>'cancelled') DESC, (NOT u.is_admin) DESC,o.id DESC LIMIT 1`,[id]);
 if(!o)return null;
 if(revision)Object.assign(o,revision);
 const employee=require('./managerLinks').employeeId(o);
 if(employee)o.managerLabel=(await db.query('SELECT label FROM ut_managers WHERE uid=$1 AND ($2::uuid IS NULL OR manager_ref=$2)',
  [employee,o.onec_manager_ref])).rows[0]?.label;
 const {rows:products}=await db.query(`SELECT p.id,p.sku,p.pack,p.name,p.brand,
   p.onec_ref,p.onec_pack,p.onec_variant,p.onec_units,p.onec_issue
   FROM products p WHERE p.id=ANY($1::int[])`,[o.items.map(i=>i.product_id).filter(Number.isInteger)]);
 const byId=new Map(products.map(p=>[p.id,p]));
 const account=o.onec_auto&&require('./intake').retail()?require('./retailAccount').configured()||{}:null;
 const live=await lookup(products,number(o.id),query,account);
 return build(o,byId,live);
}
function build(o,products,live){
 const d=o.details||{},buyer=d.for_other?(d.buyer||{}):d;
 const external=number(o.id),name=buyer.name||o.name,phone=buyer.phone||o.phone;
 const digits=s=>String(s||'').replace(/\D/g,'').replace(/^8(?=\d{10}$)/,'7').replace(/^9(?=\d{9}$)/,'79');
 const verified=!!digits(phone)&&o.verified.some(n=>digits(n)===digits(phone));
 const priceKnown=d.method==='pickup'||Number.isFinite(d.delivery_price);
 const shipping=d.method==='pickup'?0:d.delivery_price;
 const payable=(Math.round(o.total*100)-o.points_used*100)/100+(priceKnown?shipping:0);
 const invoice=d.payment==='invoice';
 const issues=[];
 if(o.is_admin)issues.push('Заказ из кабинета администратора. Уточнить, является ли он рабочим.');
 const retail=o.onec_auto&&require('./intake').retail();
 if(o.status!=='confirmed'&&!(retail&&o.status==='new'))issues.push(o.status==='new'?'Заказ ещё не подтверждён.':'Не передавать повторно завершённый, отгруженный или отменённый заказ.');
 if(live.duplicate!==false)issues.push(live.duplicate?'В 1С найден такой номер. Новый документ создавать нельзя.':'Не удалось проверить внешний номер в 1С.');
 if(retail){
  const issue=require('./intake').retailContactIssue(o);
  if(issue)issues.push(issue);
 }else{
  if(!verified)issues.push('Телефон покупателя не подтверждён в этом кабинете.');
  if(!buyer.name||!buyer.phone)issues.push('Контакты заказа неполные. Данные профиля могли измениться.');
 }
 if(!d.method||!d.payment)issues.push('В заказе нет способа получения или оплаты.');
 if(!priceKnown)issues.push('Стоимость доставки не определена. Итог предварительный.');

 if(!live.template)issues.push('Нет однозначного действующего соглашения.');
 if(live.limited)issues.push('Часть запросов к 1С не дала полного результата.');
 const lines=o.items.map(i=>{
   const p=products.get(i.product_id),sku=skuOf(p?.sku),hits=live.items.get(p?.onec_ref);
   const packs=live.packs?.get(p?.onec_pack);
   const reason=p?.onec_issue || (!guid(p?.onec_ref)||!guid(p?.onec_pack)?'Нет привязки GUID 1С':
     !hits||!packs?'Нет ответа 1С':hits.length!==1||hits[0].ТипНоменклатуры!=='Товар'?'Проверить номенклатуру 1С':
     packs.length!==1||!checkPack(p,packs[0])?'Проверить упаковку 1С':
     hits[0].ИспользованиеХарактеристик!=='НеИспользовать'&&!guid(p.onec_variant)?'Требуется характеристика 1С':'');
   return {...i,sku,pack:p?.pack,reason,match:!reason?{...hits[0],Упаковка_Key:p.onec_pack,
     Характеристика_Key:p.onec_variant,units:p.onec_units}:null,amount:require('../money').lineCents(i)/100};
 });
 // Distribute the website's payable merchandise total by cumulative line share in kopecks.
 const goods=(Math.round(o.total*100)-o.points_used*100)/100;
 const consistent=lines.length>0&&lines.every(l=>Number.isFinite(l.amount)&&l.amount>=0&&l.qty>0)&&require('../money').totalFor(lines)===o.total&&goods>=0&&goods<=o.total;
 if(consistent)redemption.fits(lines,o.total,o.points_used,(line,net,unit,remainder)=>{
   if(remainder&&unit&&o.details?.offer)line.offerRemainder=remainder;
   line.net=net;
   line.unit=o.details?.offer&&line.price>0&&unit===0?null:unit;
 });
 if(consistent&&lines.some(l=>l.unit===null))issues.push('Цена за единицу не делится до копейки. Перед отправкой нужно согласовать округление.');
 const matched=lines.filter(l=>!l.reason).length;
 if(matched!==lines.length)issues.push('Проверить товарные строки без однозначного совпадения.');
 if(!consistent)issues.push('Проверить состав и сумму заказа.');
 if(retail)issues.push(d.onecNotes ? 'Розничный покупатель. Проверьте контакты в тексте для 1С.' : 'Розничный покупатель. Контакты заказа передаются в комментарии.');
 else issues.push('Проверить дубли клиента, плательщика и связь с партнёром. Старые карточки не изменять.',
   'Подтвердить соглашение, склад, упаковки, НДС и сопоставление менеджера с 1С.');
 if(d.method==='courier')issues.push('Проверить точку, зону доставки и дату отгрузки.');
 if(invoice)issues.push('Уточнить тип и реквизиты плательщика для счёта.');
 const simulation={retail,goods,consistent,o,d,external,name,phone,verified,buyer,priceKnown,shipping,payable,invoice,issues,lines,matched,live};
 return {...simulation,fields:orderFields(simulation)};
}
const field=(label,value,source)=>html`<div class="sim-field"><span>${label}</span><div><b>${value==null||value===''?'Не указано':value}</b><small>${source}</small></div></div>`;
const block=(title,body)=>html`<section class="panel"><h2>${title}</h2>${body}</section>`;
function view(s,recent){
 const selector=html`<div class="page-head"><h1>Симулятор заказа 1С</h1><a href="/admin/orders">Все заказы →</a></div>
 <p>Только просмотр. Документы и карточки не создаются. В 1С ничего не отправляется.</p>
 <form method="get" action="${base}" class="sim-select"><label>Последние заказы сайта<select name="id">
 ${recent.map(r=>html`<option value="${r.id}" ${s?.o.id===r.id?'selected':''}>№ ${r.id} · ${date(r.created_at)} · ${rub(r.total)}</option>`)}</select></label>
 <button class="btn small">Показать</button></form>
 <form method="get" class="sim-select"><input aria-label="Номер заказа" type="number" min="1" max="2147483647" required name="id" placeholder="Номер заказа"><button class="btn small ghost">Найти</button></form>`;
 if(!s)return html`<div class="sim">${selector}<p>Заказов на сайте пока нет.</p></div>`;
 const {o,d,external,name,phone,verified,buyer,priceKnown,shipping,payable,invoice,issues,lines,matched,live}=s;
 const a=live.template,stages=a?.ЭтапыГрафикаОплаты||[];
 const terms=stages.map(x=>x.ВариантОплаты).filter(Boolean).join(', ');
 const payer=invoice?'Уточнить физлицо, ИП или организацию':'Физическое лицо · предположение';
 return html`<div class="sim">${selector}
 <section class="panel"><h2>Заказ № ${o.id} · ${ORDER_STATUS[orderStatus(o)]||o.status}</h2>
 <p>${date(o.created_at)} МСК · <a href="/admin/users/${o.user_id}">Кабинет № ${o.user_id}</a></p>
 <div class="an-cards"><div><small>${priceKnown?'К оплате по заказу':'Без доставки'}</small><strong>${rub(payable)}</strong></div>
 <div><small>Сверены по GUID</small><strong>${matched} из ${lines.length}</strong></div></div>
 <details open><summary>Нужно проверить · ${issues.length}</summary><ul>${issues.map(x=>html`<li>${x}</li>`)}</ul></details></section>
 ${block('1. Партнёр',html`
 ${field('Наименование',[o.kennel,name].filter(Boolean).join(' · '),'Питомник из профиля и имя заказчика')}
 ${field('Телефон',phone,(buyer.phone?'Заказ':'Профиль')+(verified?' · подтверждён':s.retail?' · без подтверждения':' · требует проверки'))}
 ${field('Электронная почта',o.email,'Текущий профиль')}
 ${field('Клиент','Да · частное лицо','Предлагаемый вариант для заводчика')}
 ${field('Менеджер',o.managerLabel||'Нет привязки к 1С',o.onec_manager_id?'Выбран при оформлении':o.created_by?'Автор заказа на сайте':'Ответственный за клиента')}
 <p>Поиск дублей по персональным данным не выполнялся. Поле ВА_ИдентификаторСайта не используется.</p>`)}
 ${block('2. Контрагент',html`${field('Плательщик',payer,'В заказе нет отдельной карточки плательщика')}
 ${field('Заказчик',name,buyer.name?'Данные оформления':'Текущий профиль')}
 ${field('Связь с партнёром',null,'Потребуется проверенный идентификатор партнёра 1С')}`)}
 ${block('3. Соглашение',html`${field('Типовое',a?'Найден один кандидат':'Не определено','Справочник 1С · без привязки к клиенту')}
 ${field('Условия оплаты',terms,'Этапы графика соглашения')}
 ${field('Выбор покупателя',paymentLabel(d),'Форма заказа')}
 ${onReceipt(d.payment)&&/Предоплата/.test(terms)?html`<p class="minus">Оплата при получении расходится с предоплатой соглашения.</p>`:''}
 <details><summary>Ссылки из 1С</summary>${['Ref_Key','Организация_Key','Валюта_Key','ВидЦен_Key'].map(k=>field(k,wouldBeId(a?.[k]),'Типовое соглашение · требует согласования'))}</details>`)}
 ${block('4. Получение',html`${field('Способ',METHODS[d.method],'Заказ сайта')}
 ${field('Получатель',[d.name,d.phone].filter(Boolean).join(' · '),d.for_other?'Другой человек · не плательщик по умолчанию':'Контакты из заказа')}
 ${field(d.method==='pickup'?'Пункт':'Адрес',describe(d)||d.address||o.address,d.method==='pickup'?'Выбранный пункт самовывоза':'Адрес из заказа')}
 ${d.method==='courier'?html`${field('Дата и интервал',[d.date,d.slot].filter(Boolean).join(' · '),'Пожелание клиента')}
 ${field('Инструкция',d.onecNotes?.delivery ?? d.addr_note,d.onecNotes?'Дополнительная информация по доставке':'Комментарий к адресу')}${field('Точка и зона',null,'Требуется сопоставление в 1С')}`:''}`)}
 ${block('5. Заказ клиента',html`${field('Номер по данным клиента',external,live.duplicate===false?'Такой номер не найден в 1С':live.duplicate?'Уже есть в 1С':'Поиск не подтверждён')}
 ${field('Склад',null,'Склад отгрузки в заказе сайта не сохранён')}${field('Комментарий',d.onecNotes?.order ?? o.comment,d.onecNotes?'Текст для 1С':'Заказ сайта')}
 <details><summary>Поля для проведения в 1С</summary>
 ${field('Статус',s.fields.Статус,'До проведения')}
 ${field('Дата согласования',s.fields.ДатаСогласования.slice(0,10),'Если отправить сегодня по Москве')}
 ${field('Скидки рассчитаны',s.fields.СкидкиРассчитаны?'Да':'Требуется проверка','По итоговым ценам сайта. Платную доставку нужно сверить отдельно.')}
 <p>Проведение и согласование проверяем после Post(). В примере идентификаторы строк создаются заново при просмотре.</p>
 ${s.fields.Товары.map(t=>field('Строка '+t.LineNumber+' · ключ связи '+t.КлючСвязи,t.ИдентификаторСтроки,t.ВариантОбеспечения))}
 </details>
 ${lines.map((l,i)=>html`<article class="an-row"><b>${i+1}. ${l.name}</b>
 <p>${l.qty} шт. ${l.unit!=null?html`× ${rub(l.unit)}`:''} · <b>${l.net!=null?rub(l.net):'Проверить сумму'}</b></p>
 ${l.unit===null?html`<small>Требуется округление цены за единицу</small>`:''}
 <small>Артикул текущего каталога · ${l.sku||'—'}</small>
 <p class="${l.reason?'minus':''}">${l.reason||'Одно совпадение в 1С'}</p>
 ${l.match?html`<p>${l.match.Description} · код ${l.match.Code}</p><details><summary>Поля номенклатуры 1С</summary>
 ${['Ref_Key','Упаковка_Key','Характеристика_Key','СтавкаНДС_Key','ЕдиницаИзмерения_Key'].map(k=>field(k,wouldBeId(l.match[k]),'Справочник номенклатуры'))}
 <p>Базовых единиц в упаковке · ${l.match.units}</p></details>`:''}</article>`)}
 ${field('Товары',rub(s.goods),'Итоговая стоимость товаров после расчёта на сайте')}
 ${o.points_used?html`<details><summary>Сверка с сайтом · только для администратора</summary><p>До списания · ${rub(o.total)}. На сайте списано баллов · ${o.points_used}. В проекте 1С показаны конечные цены с пропорциональным распределением по строкам. Сведения о баллах остаются на сайте.</p></details>`:''}
 ${field('Доставка',priceKnown?rub(shipping):'Уточнит менеджер','Стоимость при оформлении')}`)}
 ${block('6. Счёт на оплату',html`${field('Действие',invoice?'Подготовить после проверки плательщика':d.payment?'Счёт не выбран':'Уточнить способ оплаты','Настройки заказа')}
 ${field('Основание',external,'Пока только проект номера заказа')}
 ${field(priceKnown?'Итого по заказу':'Предварительно',rub(payable),priceKnown?'Конечная стоимость товаров и доставка':'Стоимость доставки не включена')}
 <p>Оплата и проведение документов в этом режиме не проверяются.</p>`)}
 </div>`;
}
async function run(db){
 if(!process.env.RAILWAY_ENVIRONMENT_ID||!process.env.ONEC_ODATA_URL)return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('ut_simulator_check_2','started') ON CONFLICT DO NOTHING")).rowCount)return;
 const s=await load(db,null);
 if(!s)return console.log('ut-simulator2 empty');
 const rendered=String(view(s,[s.o])).includes(s.external);
 console.log('ut-simulator2',JSON.stringify({rendered,items:s.lines.length,matched:s.matched,template:!!s.live.template,duplicate:s.live.duplicate,limited:s.live.limited,admin:s.o.is_admin,method:!!s.d.method,issues:s.issues.length}));
}
module.exports={base,load,lookup,view,build,run,number};
