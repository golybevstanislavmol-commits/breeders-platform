const { randomUUID } = require('node:crypto');
const { html, rub } = require('./html');
const { ORDER_STATUS } = require('./views');
const CO = require('./checkout');
const D = require('./deskData');
const warehouse = require('./warehouseLabel');
const { form } = require('./deskForm');

const fmt = new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
const stamp = date => fmt.format(date);
const amount = o => rub((Math.round(o.total*100) - o.points_used*100 + Math.round((o.details?.delivery_price||0)*100))/100);
const unknownFee = o => o.details?.method==='courier' && o.details.delivery_price==null;
const state = o => html`<span class="ds-state ds-${o.status}">${ORDER_STATUS[o.status]}</span>`;
const channel = o => o.created_by?'Менеджер':'Сайт';
const exchange = {queued:'В очереди',working:'Идёт обмен',synced:'Сверено',done:'Завершено',error:'Требуется проверка'};
const actions = {confirmed:'Подтвердить заказ',shipped:'Отметить отгрузку',delivered:'Подтвердить получение',cancelled:'Отменить заказ'};

function frame(base,title,content,{newOrder=false,queue=false}={}) {
  const admin = base==='/admin/desk';
  return html`<link rel="stylesheet" href="/desk.css?v=1">
  <div class="desk">
    <nav class="ds-nav" aria-label="Рабочее место">
      <a href="${admin?'/admin/orders':'/manager'}">← ${admin?'Админка':'Мои заводчики'}</a>
      ${!queue && html`<a href="${base}">Очередь заказов</a>`}
    </nav>
    <div class="ds-head"><h1>${title}</h1>
      ${!newOrder && html`<a class="ds-btn" href="${base}/new">＋ Создать заказ</a>`}
    </div>${content}
  </div>`;
}

const repeatLink=(base,id,subject)=>html`<a class="ds-repeat" href="${base}/new?repeat=${id}&subject=${subject}">Повторить и изменить</a>`;

function queue(base,{rows,filters,counts,view,page,pages,q,source,subject},buyer,archive,archivePage) {
  function href(v,n=1) {
    const params=new URLSearchParams({view:v});
    if (q) params.set('q',q);
    if (subject) params.set('subject',subject);
    if (source) params.set('source',source);
    if (n>1) params.set('page',n);
    return base+'?'+params;
  }
  return html`
  ${buyer && html`<div class="ds-banner">Заказы клиента · ${buyer.name||buyer.phone}
    <a href="${base}/new?subject=${subject}">Оформить ещё один</a></div>`}
  <nav class="ds-filters" aria-label="Статус заказа">
    ${Object.entries(filters).map(([v,label])=>html`<a href="${href(v)}" aria-current="${view===v?'page':'false'}">${label} <b>${counts[v]}</b></a>`)}
  </nav>
  <form class="ds-search" method="get" action="${base}" autocomplete="off">
    <select name="view" class="ds-mobile-view" aria-label="Статус">
      ${Object.entries(filters).map(([v,label])=>html`<option value="${v}" ${v===view?'selected':''}>${label} · ${counts[v]}</option>`)}
    </select>
    ${subject && html`<input type="hidden" name="subject" value="${subject}">`}
    <input type="search" name="q" value="${q}" maxlength="100" placeholder="Номер, имя, телефон" aria-label="Поиск заказа">
    <select name="source" aria-label="Источник заказа">
      ${Object.entries({'':'Все источники',site:'С сайта',manager:'Менеджер'}).map(([v,label])=>html`<option value="${v}" ${v===source?'selected':''}>${label}</option>`)}
    </select>
    <button class="ds-btn">Найти</button>
    ${(q||source||subject) && html`<a href="${base}">Сбросить</a>`}
  </form>
  ${rows.length ? html`<section class="ds-orders">
    <div class="ds-line ds-labels"><span>Заказ · МСК</span><span>Покупатель</span><span>Получение</span><span>Статус</span><span>К оплате</span></div>
    ${rows.map(o=>{
      const d=o.details||{}, pickup=d.method==='pickup';
      return html`<a class="ds-line ds-row" href="${base}/${o.id}">
        <div><b>№ ${o.id}</b> · ${channel(o)}<small>${stamp(o.created_at)}</small></div>
        <div class="ds-person"><b>${o.name}</b><small>${o.phone}${base==='/admin/desk'?' · '+(o.owner||'Не назначен'):''}</small></div>
        <div class="ds-delivery">${pickup?'Самовывоз':d.method==='courier'?'Курьер':'Получение'}<small>${pickup?warehouse(d.point):[d.addr?.city, d.method?CO.deliveryDay(d):o.address,d.slot].filter(Boolean).join(' · ')}</small></div>
        <div class="ds-badge">${state(o)}${o.exchange==='error' && html`<small class="ds-warn">Проверить 1С</small>`}</div>
        <div class="ds-price"><b>${amount(o)}</b><small>${o.items.reduce((s,i)=>s+i.qty,0)} шт.${unknownFee(o)?' · без доставки':''}</small></div>
      </a>${buyer && html`<div class="ds-again"><span>${o.items[0]?.name}${o.items.length>1?' и ещё '+(o.items.length-1):''}</span>${repeatLink(base,o.id,subject)}</div>`}`;
    })}
  </section>`:archive.length?'':html`<section class="ds-box ds-empty"><h2>Заказов в этой выборке нет</h2>
    <a href="${base}?view=all">Показать все доступные заказы</a></section>`}
  ${(pages>1||page>1) && html`<nav class="ds-pages">
    ${page>1 && html`<a href="${href(view,page-1)}">← Назад</a>`}
    <span>${page} из ${pages}</span>
    ${page<pages && html`<a href="${href(view,page+1)}">Дальше →</a>`}
  </nav>`}
  ${(archive.length || archivePage>1) ? html`<section id="archive" class="ds-box ds-old"><h2>Прошлые заказы из 1С</h2>
    ${archive.slice(0,10).map(a=>html`<div class="ds-old-row">
      <div class="ds-pair"><b>№ ${a.num} · ${a.day}</b>${repeatLink(base,'a'+a.id,subject)}</div>
      ${a.items.filter(l=>!l.cancelled && l.qty>0).map(l=>html`<small>${l.name||l.sku||'Товар'} × ${l.pack>0?l.pack:l.qty}</small>`)}
    </div>`)}
    <nav class="ds-pages">
      ${archivePage>1 && html`<a href="${href('all')}&archivePage=${archivePage-1}#archive">← Новее</a>`}
      ${archive.length>10 && html`<a href="${href('all')}&archivePage=${archivePage+1}#archive">Старше →</a>`}
    </nav>
  </section>`:''}`;
}

function controls(base,o,token,runs) {
  const next=require('./orderFlow').nextStatuses(o);
  const canQuote=unknownFee(o) && !o.exchange && ['new','confirmed'].includes(o.status);
  const canSchedule=o.details?.delivery && !o.details.date && !o.exchange && ['new','confirmed'].includes(o.status);
  return html`<form method="post" class="ds-box ds-controls" action="${base}/${o.id}/status">
    <input type="hidden" name="token" value="${token}"><input type="hidden" name="from" value="${o.status}">
    <div class="ds-pair"><h2>Обработка</h2>${state(o)}</div>
    ${o.exchange && html`<p>1С · ${o.remote_number} ${exchange[o.exchange]}
      ${o.exchange==='error' && html`<br>Обратитесь к администратору.`}</p>`}
    ${base==='/admin/desk' && html`<a href="/admin/onec/orders/${o.id}">Обмен с 1С →</a>`}
    ${o.desk_guest && html`<p class="ds-tip">Клиент без кабинета. Номер не подтверждён, автоматическое создание клиента в 1С недоступно.</p>`}
    ${canSchedule && runs.length > 0 && html`<label>Согласованный рейс
      <select name="agreed_run" style="width:100%;margin-top:6px">
        <option value="">Не назначен</option>
        ${runs.map(r=>html`<optgroup label="${r.warehouse} · ${r.route}">
          ${r.dates.map(day=>html`<option value="${r.zoneId}/${day}">${CO.dayText(day)} · ${r.warehouse} · ${r.route}</option>`)}
        </optgroup>`)}
      </select></label><small>Выберите рейс или укажите отдельную дату ниже. Стоимость согласуйте с клиентом.</small>`}
    ${canSchedule && html`<label>Согласованная дата доставки
      <input type="date" name="agreed_day" min="${require('./delivery/runs').moscowDay()}"></label>
      <small>Укажите день после согласования с клиентом и складом.</small>`}
    ${canQuote && html`<label>Согласованная доставка, ₽
      <input type="text" inputmode="decimal" name="fee" placeholder="Например, 350" maxlength="10" pattern="[0-9]{1,7}([.,][0-9]{1,2})?">
    </label><small>Укажите цену до отгрузки. Для бесплатной доставки введите 0 ₽. Стоимость будет видна покупателю.</small>`}
    <label>Внутренняя заметка
      <textarea name="note" rows="3" maxlength="1000" placeholder="Что уточнили у клиента"></textarea>
    </label><small>Видна только сотрудникам. Сохранится и при смене статуса.</small>
    <button class="ds-btn ds-soft" name="status" value="${o.status}">${canQuote||canSchedule?'Сохранить изменения':'Сохранить заметку'}</button>
    ${next.map(s=>s==='cancelled'?html`<details class="ds-cancel"><summary>Отменить заказ</summary>
      <p>Укажите причину во внутренней заметке. Отмену нельзя отозвать.</p>
      <button class="ds-btn" name="status" value="cancelled">Отменить заказ № ${o.id}</button>
    </details>`:html`<button class="ds-btn" name="status" value="${s}">${actions[s]}</button>`)}
  </form>`;
}
function availabilityLine(item, snapshot) {
  if (!snapshot) return '';
  const row = snapshot.get(item.product_id);
  if (!row || (item.sku && row.sku !== item.sku)) return html`<small>Проверьте артикул в каталоге</small>`;
  if (!row.store_stock) return row.stock == null ? '' : html`<small>По каталогу · ${row.stock} шт.</small>`;
  const values = require('./cities').stores.map(s => warehouse(s) + ' ' + (row.store_stock[s] ?? 0));
  return html`<small>${values.join(' · ')} шт.</small>
    ${row.stock_snapshot_at && html`<small>Данные на ${stamp(row.stock_snapshot_at)} МСК</small>`}`;
}

function detail(base,o,events,token,assign,snapshot,runs) {
  const d=o.details||{},admin=base==='/admin/desk';
  const profile=admin?(o.subject.startsWith('c')?'/admin/breeders/contact/'+o.subject.slice(1):'/admin/users/'+o.user_id):'/manager/'+o.subject;
  return html`<p class="ds-sub">${channel(o)} · ${stamp(o.created_at)} МСК · Ответственный — ${o.owner||'Не назначен'}</p>
  <div class="ds-grid"><div class="ds-col">
    <section class="ds-box">
      <div class="ds-pair"><h2><a href="${profile}">${o.name}</a></h2>
        ${o.stopped?html`<b class="ds-warn">Не связываться</b>`:html`<a href="tel:${o.phone}">${o.phone}</a>`}</div>
      ${o.kennel && html`<p>${o.kennel}</p>`}
      <p class="ds-nav"><a href="${base}?view=all&subject=${o.subject}">Заказы клиента</a>
        <a href="${base}/new?subject=${o.subject}">+ Новый заказ</a></p>
      ${assign}
    </section>
    <section class="ds-box"><div class="ds-pair"><h2>Состав заказа</h2>${repeatLink(base,o.id,o.subject)}</div>
      ${snapshot && html`<p class="ds-tip">Остатки справочные. Согласуйте с клиентом количество и срок получения.</p>`}
      ${o.items.map(i=>html`<div class="ds-item"><div>${i.name}
        <small>${i.sku?'Арт. '+i.sku+' · ':''}${i.qty} × ${rub(i.price)}</small>${availabilityLine(i,snapshot)}</div>
        <b>${rub(Math.round(i.price*100)*i.qty/100)}</b></div>`)}
      <div class="ds-pair">Товары <b>${rub(o.total)}</b></div>
      ${o.points_used>0 && html`<div class="ds-pair">Списано баллами <b>−${rub(o.points_used)}</b></div>`}
      ${d.method==='courier' && html`<div class="ds-pair">Доставка <b>${CO.deliveryCost(d)}</b></div>`}
      <div class="ds-pair ds-total">${unknownFee(o)?'Без доставки':'К оплате'} <b>${amount(o)}</b></div>
      ${d.payment && html`<p>${CO.PAYMENTS[d.payment]?.[0]||d.payment}</p>`}
    </section>
    <section class="ds-box"><h2>${CO.METHODS[d.method]||'Получение'}</h2>
      <p>${warehouse(d.point)||d.address||o.address}</p>
      ${d.delivery && html`<p>${d.delivery.route ? d.delivery.warehouse+' · '+d.delivery.route : 'Маршрут требует согласования'}</p>`}
      ${d.method==='courier' && html`<p>${CO.deliveryDay(d)} ${d.slot}</p>`}
      ${d.addr_note && html`<p>${d.addr_note}</p>`}
      ${d.name && html`<p>Получатель · ${d.name} · ${d.phone}</p>`}
      ${d.contact && html`<p>Связь · ${{call:'Телефон',telegram:'Telegram',whatsapp:'WhatsApp'}[d.contact]}</p>`}
      ${o.comment && html`<p class="ds-tip">Комментарий к заказу<br>${o.comment}</p>`}
      ${o.manager_note && html`<p>Сообщение клиенту · ${o.manager_note}</p>`}
    </section>
  </div><aside class="ds-col">
    ${controls(base,o,token,runs)}
    <section class="ds-box"><h2>История заказа</h2>
      ${events.map(e=>html`<div class="ds-event">
        <b>${!e.from_status?'Заказ создан':e.from_status===e.status?'Заметка':ORDER_STATUS[e.from_status]+' → '+ORDER_STATUS[e.status]}</b>
        <small>${stamp(e.created)} · ${e.name}</small>
        ${e.note && html`<p>${e.note}</p>`}</div>`)}
      ${!o.created_by && html`<div class="ds-event"><b>Оформлен на сайте</b><small>${stamp(o.created_at)}</small></div>`}
    </section>
  </aside></div>`;
}

function register({app,pool,admin,wrap,flash,page,inTx,normPhone,checkoutConfig,token,assignment}) {
  app.use('/admin/desk',admin);
  // /manager middleware has already verified the manager role and session epoch.
  for (const base of ['/manager/orders','/admin/desk']) {
    app.use(base,(req,res,next)=>{
      res.set({'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Cache-Control':'no-store'});
      if (req.method==='POST' && (!req.body?.token || req.body.token!==req.session.staffToken)) {
        return res.status(403).json({error:'Обновите страницу и войдите заново.'});
      }
      token(req);
      next();
    });
    function route(fn,json=false) {
      return wrap(async(req,res)=>{
        try { await fn(req,res); }
        catch(e) {
          if (!(e instanceof D.DeskError)) throw e;
          res.status(e.status);
          if (json) return res.json({error:e.message});
          const path=req.params.id && e.status===409?base+'/'+req.params.id:base;
          page(req,res,'Проверьте заказ',html`<section class="panel"><h2>${e.message}</h2><a href="${path}">Вернуться к заказам</a></section>`);
        }
      });
    }
    const show = (req,res,title,body,opts)=>page(req,res,title,frame(base,title,body,opts),{wide:true});
    app.get(base,route(async(req,res)=>{
      const buyer=req.query.subject ? await D.client(pool,req.user,req.query.subject) : null;
      const data=await D.list(pool,req.user,req.query);
      const showArchive=buyer && data.view==='all' && !data.q && !data.source && data.page===1;
      const ap=showArchive ? Math.max(1,Math.min(100000,parseInt(req.query.archivePage,10)||1)) : 1;
      const old=showArchive ? await D.archive(pool,req.user,buyer,null,ap) : [];
      show(req,res,'Заказы магазина',queue(base,data,buyer,old,ap),{queue:true});
    }));
    app.get(base+'/new',route(async(req,res)=>{
      const {client,repeat}=req.query.repeat ? await D.repeatOrder(pool,req.user,req.query.repeat,req.query.subject,base)
        : {client:req.query.subject ? await D.client(pool,req.user,req.query.subject) : null};
      const cfg=await checkoutConfig();
      show(req,res,'Новый заказ',form({base,client,repeat,cfg,days:CO.dayOptions(cfg),token:token(req),key:randomUUID()}),{newOrder:true});
    }));
    app.get(base+'/products',route(async(req,res)=>{
      res.json({items:await D.products(pool,D.text(req.query.q))});
    },true));
    app.post(base+'/clients',route(async(req,res)=>{
      res.json({items:await D.clients(pool,req.user,D.text(req.body.q))});
    },true));
    app.post(base+'/new',route(async(req,res)=>{
      if (!Object.values(req.body).every(v=>typeof v==='string' && !v.includes('\0'))) throw new D.DeskError('Проверьте поля заказа');
      const id=await inTx(db=>D.create(db,req,normPhone));
      res.json({url:base+'/'+id});
    },true));
    app.get(base+'/:id',route(async(req,res)=>{
      const o=await D.order(pool,req.user,req.params.id);
      const events=await D.history(pool,o.id);
      const assign=req.user.is_admin ? await assignment(pool,o.subject,token(req)) : '';
      const runs = o.details?.delivery && !o.details.date && !o.exchange
        ? await D.deliveryRuns(pool, o.total) : [];
      show(req,res,'Заказ № '+o.id,detail(base,o,events,token(req),assign,await D.orderAvailability(pool,o),runs));
    }));
    app.post(base+'/:id/status',route(async(req,res)=>{
      const message=await inTx(db=>D.update(db,req));
      flash(req,'ok',message);
      res.redirect(303,base+'/'+req.params.id);
    }));
  }
}
module.exports={register};
