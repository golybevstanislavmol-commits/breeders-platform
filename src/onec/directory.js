const warehouseLabel = require("../warehouseLabel");
const crypto=require('node:crypto');
const {html}=require('../html');
const utPayment=require('../utPaymentView');
const base='/admin/breeders';
const roles={pending:'Не определён',primary:'Основной',additional:'Дополнительный',delivery:'Получатель',service:'Служебный',separate:'Другой клиент'};
const dispositions={pending:'На проверке',customer:'Клиент',service:'Служебный',disputed:'Спорный'};
const date=d=>d?String(d).slice(0,10).split('-').reverse().join('.'):'—';
const money=(n,c)=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(n)+' '+(/руб|rub/i.test(c)?'₽':c);
const phone=n=>n.replace(/^\+7(\d{3})(\d{3})(\d\d)(\d\d)$/,'+7 $1 $2-$3-$4');
const options=(labels,value)=>Object.entries(labels).map(([v,label])=>html`<option value="${v}" ${v===value?'selected':''}>${label}</option>`);
const badge=c=>c.suspect&&c.disposition==='pending'?'Возможно, служебный':dispositions[c.disposition];
const selectOrder=`o.id,o.num,o.ordered::text AS day,o.status,o.posted,o.total,o.currency,o.phones,o.group_id,
  ${utPayment.snapshotField("CASE WHEN NOT (o.data ? 'redacted') THEN o.ref END")},
  o.data->>'name' AS guess,o.data->>'kennel' AS kennel,o.data->>'warehouse' AS warehouse,jsonb_array_length(o.data->'lines') AS lines`;
const contactStats=`WITH stats AS (
  SELECT n.phone, count(*)::int AS mentions, max(ordered)::text AS last_day,
    count(*) FILTER(WHERE group_id IS NULL)::int AS single_count,
    count(DISTINCT group_id)::int AS groups,
    (array_agg(NULLIF(data->>'name','') ORDER BY ordered DESC)
        FILTER(WHERE group_id IS NULL AND data->>'name'<>'') )[1] AS guess,
    (array_agg(NULLIF(data->>'kennel','') ORDER BY ordered DESC)
        FILTER(WHERE group_id IS NULL AND data->>'kennel'<>'') )[1] AS nursery
  FROM archive_orders CROSS JOIN LATERAL unnest(phones) AS n(phone) GROUP BY n.phone
) `;
const groupStats=`WITH stats AS (
 SELECT group_id,count(*)::int AS mentions,max(ordered)::text AS last_day FROM archive_orders
 WHERE group_id IS NOT NULL GROUP BY group_id
) `;
function orderLink(o){
  return html`<a class="ar-entry" href="${base}/order/${o.id}"><span><strong>№ ${o.num}</strong> · ${date(o.day)}
    <small>${warehouseLabel(o.warehouse)} · ${o.status} ${!o.posted?'· Не проведён':''}</small>
    ${utPayment.render(o,{archive:true})}
    <small>${o.phones.length?o.phones.map(phone).join(' · '):'Без телефона'}${o.guess?' · '+o.guess:''}</small></span>
    <span><b>${money(o.total,o.currency)}</b><small>Строк · ${o.lines}</small></span></a>`;
}
function contactLink(c){
  return html`<a class="ar-entry" href="${base}/contact/${c.id}"><span><strong>${phone(c.phone)}</strong>
    <small>${c.display_name || (c.guess?'Из комментария · '+c.guess:'Имя не указано')}</small>
    <small>${c.kennel||c.nursery||''}</small><small>${badge(c)}</small></span>
    <span><b>Заказов · ${c.mentions}</b><small>С одним номером · ${c.single_count}</small>
    <small>Групп · ${c.groups} · ${date(c.last_day)}</small></span></a>`;
}
function groupLink(g){
  return html`<a class="ar-entry" href="${base}/group/${g.id}"><span><strong>Группа № ${g.id}</strong>
    ${g.phones.map(n=>html`<small>${phone(n)}${g.roles[n]?' · '+roles[g.roles[n]]:''}</small>`)}</span>
    <span><b>Заказов · ${g.mentions}</b><small>${date(g.last_day)}</small>
      <small>${g.phones.every(n=>g.roles[n]&&g.roles[n]!=='pending')?'Разобрана':'На проверке'}</small></span></a>`;
}
const screens={
 contacts:['Телефоны',contactLink],groups:['Группы',groupLink],orders:['Заказы',orderLink],
 missing:['Без телефона',orderLink],suspect:['Служебные?',contactLink]
};
async function listing(pool,params){
  const view=Object.hasOwn(screens,params.view)?params.view:'contacts';
  const page=Math.min(100000,Math.max(1,parseInt(params.p,10)||1));
  const query=typeof params.q==='string'?params.q.trim().slice(0,100):'';
  const digits=query.replace(/\D/g,'').replace(/^[78](?=\d{10}$)/,'');
  const term='%'+query.replace(/[\\%_]/g,'\\$&')+'%';
  const num=digits.length>=3&&!/[A-Za-zА-Яа-я]/.test(query)?'%'+digits+'%':null;
  const {rows:[stats]}=await pool.query(`SELECT count(*)::int AS orders,
    count(*) FILTER(WHERE cardinality(phones)=0)::int AS missing,
    count(*) FILTER(WHERE group_id IS NOT NULL)::int AS grouped,
    min(ordered)::text AS first,max(ordered)::text AS last,
    (SELECT count(*) FROM archive_contacts) AS contacts,
    (SELECT count(*) FROM archive_groups) AS groups,
    (SELECT count(*) FROM archive_contacts WHERE (suspect AND disposition='pending') OR disposition='service') AS suspect
    FROM archive_orders`);
  let sql;
  if(view==='contacts'||view==='suspect'){
    sql=contactStats+`SELECT c.*,s.*,count(*) OVER() AS hits FROM archive_contacts c JOIN stats s USING(phone)
      WHERE (c.phone LIKE $2 OR concat_ws(' ',c.display_name,c.kennel,s.guess,s.nursery) ILIKE $1)
      ${view==='suspect'?"AND ((c.suspect AND c.disposition='pending') OR c.disposition='service')":''}
      ORDER BY (single_count>0) DESC,single_count DESC,mentions DESC,c.id`;
  }else if(view==='groups'){
    sql=groupStats+`SELECT g.*,s.*,count(*) OVER() AS hits FROM archive_groups g JOIN stats s ON s.group_id=g.id
      WHERE g.id::text ILIKE $1 OR EXISTS(SELECT 1 FROM archive_contacts c WHERE c.phone=ANY(g.phones)
        AND (c.phone LIKE $2 OR concat_ws(' ',c.display_name,c.kennel) ILIKE $1))
      ORDER BY mentions DESC,g.id`;
  }else{
    sql=`SELECT ${selectOrder},count(*) OVER() AS hits FROM archive_orders o
      WHERE (concat_ws(' ',num,data->>'name',data->>'kennel',data->>'note',data->>'warehouse') ILIKE $1
        OR array_to_string(phones,',') LIKE $2) ${view==='missing'?'AND cardinality(phones)=0':''}
      ORDER BY o.ordered DESC,o.id DESC`;
  }
  const {rows}=await pool.query(sql+' LIMIT 30 OFFSET $3',[term,num,(page-1)*30]);
  const hits=Number(rows[0]?.hits||0);
  const placeholder=view==='groups'?'Телефон, группа или имя':view==='orders'||view==='missing'?'Заказ, телефон или комментарий':'Телефон, имя или питомник';
  return html`<h1>База заводчиков</h1><p><a href="/admin/analytics">Аналитика и возврат клиентов →</a></p>
    <div class="panel"><b>Розничный клиент · 1С</b>
      <p>${stats.orders?html`${date(stats.first)} — ${date(stats.last)} · Заказов с несколькими номерами — ${stats.grouped}`:'История ещё не загружена.'}</p>
      <p class="muted">Телефоны из заказов — предварительные контакты. Номер может встречаться в нескольких группах. Для доступа к заказам нужны статус «Клиент» и подтверждение по СМС. В группе доступ получает только основной номер.</p>
      <p class="filters">${Object.entries(screens).map(([k,[title]])=>html`<a class="${k===view?'on':''}" href="${base}?view=${k}">${title} · ${stats[k]}</a>`)}</p>
      <form method="post" action="${base}" class="ar-search"><input type="hidden" name="view" value="${view}">
        <input type="search" autocomplete="off" aria-label="Поиск" maxlength="100" name="q" value="${query}" placeholder="${placeholder}">
        <button class="btn small">Найти</button>${query?html`<a href="${base}?view=${view}">Сбросить</a>`:''}</form>
      <p class="muted">Найдено · ${hits}</p>
      ${rows.map(screens[view][1])}
      <form method="post" action="${base}" class="ar-search"><input type="hidden" name="view" value="${view}"><input type="hidden" name="q" value="${query}">
        ${page>1?html`<button class="btn ghost small" name="p" value="${page-1}">← Назад</button>`:''}
        ${hits>30?html`<span>${page} / ${Math.ceil(hits/30)}</span>`:''}
        ${page*30<hits?html`<button class="btn small" name="p" value="${page+1}">Далее →</button>`:''}</form>
    </div>`;
}
const hidden=(token,row)=>html`<input type="hidden" name="token" value="${token}"><input type="hidden" name="revision" value="${row.revision}">`;
const back=view=>html`<p><a href="${base}?view=${view}">← ${screens[view][0]}</a></p>`;
async function contact(pool,id,token){
  const {rows:[c]}=await pool.query(`SELECT c.*,v.uid,v.main,
    (SELECT result FROM analytics_actions WHERE subject='c'||c.id ORDER BY id DESC LIMIT 1) AS result
    FROM archive_contacts c LEFT JOIN verified_phones v USING(phone) WHERE c.id=$1`,[id]);
  if(!c)return;
  const available=c.disposition==='customer'||(!c.suspect&&c.disposition==='pending');
  const subject='c'+c.id;
  const [addresses,shopOrders]=await Promise.all([
    available&&c.result!=='stop'?require('../services/clientAddresses').list(pool,subject):[],
    available?require('../adminClientOrders').clientOrders(pool,subject):'',
  ]);
  const {rows:orders}=await pool.query(`SELECT ${selectOrder} FROM archive_orders o WHERE o.phones @> ARRAY[$1::text] ORDER BY o.ordered DESC`,[c.phone]);
  const {rows:groups}=await pool.query(groupStats+`SELECT g.*,s.* FROM archive_groups g JOIN stats s ON g.id=s.group_id WHERE $1=ANY(g.phones) ORDER BY mentions DESC`,[c.phone]);
  const single=orders.filter(o=>!o.group_id);
  const guesses=[...new Set(single.map(o=>o.guess).filter(Boolean))];
  const kennels=[...new Set(single.map(o=>o.kennel).filter(Boolean))];
  const totals=new Map();
  for(const o of single.filter(o=>o.posted))totals.set(o.currency,(totals.get(o.currency)||0)+Math.round(Number(o.total)*100));
  return html`${back('contacts')}<h1>${phone(c.phone)}</h1>
    <section class="panel"><b>${badge(c)}</b>
    ${c.uid?html`<p>Подтверждён по СМС · кабинет № ${c.uid} · ${c.main?"основной":"дополнительный"}</p>`:""}
    <p>В архиве 1С с одним номером · ${single.length} &nbsp; В группах · ${orders.length-single.length}</p>
    ${totals.size?html`<p>Сумма проведённых заказов с одним номером · <b>${[...totals].map(([k,v])=>money(v/100,k)).join(' + ')}</b></p>`:''}
    ${c.suspect?html`<p class="minus">В исходных данных есть подпись менеджера, водителя или курьера. Проверьте назначение номера.</p>`:''}
    ${guesses.length?html`<p>Возможные имена из комментариев · ${guesses.slice(0,8).join(', ')}</p>`:''}
    ${kennels.length?html`<p>Возможные питомники · ${kennels.join(', ')}</p>`:''}
    <form method="post" class="ar-form">${hidden(token,c)}
      <label>Имя после проверки<input name="name" maxlength="160" value="${c.display_name}"></label>
      <label>Питомник<input name="kennel" maxlength="160" value="${c.kennel}"></label>
      <label>Контакт<select name="status">${options(dispositions,c.disposition)}</select></label>
      <button class="btn small">Сохранить</button>
    </form><p class="muted">Статус «Клиент» разрешает просмотр покупок после проверки по СМС. Для групп также нужна роль «Основной».</p></section>
    ${shopOrders}
    ${require('../managerClients').addressBook(addresses,subject)}
    ${available?await require('../manager').assignment(pool,subject,token):''}
    <details class="panel"><summary class="minus">Удалить из базы — не питомник</summary>
      <p>Удалить ${phone(c.phone)} и карточку контакта? Заказов только с этим номером будет удалено · ${single.length}.</p>
      <p>Общих заказов · ${orders.length-single.length}. В них останутся товары и другие номера. Адреса, комментарии и имена будут удалены, доступ покупателям закрыт.</p>
      <p>Действие необратимо. Повторный импорт пропустит номер. Данные в 1С, заказы магазина, карточка покупателя на сайте и подтверждённые телефоны сохранятся.</p>
      <form method="post">${hidden(token,c)}
        <label><input type="checkbox" name="confirm" value="yes" required> Подтверждаю удаление из архива сайта</label>
        <button class="btn small" name="action" value="remove">Удалить безвозвратно</button>
      </form></details>
    ${groups.length?html`<section class="panel"><h2>Группы · ${groups.length}</h2>${groups.map(groupLink)}</section>`:''}
    <section class="panel"><h2>Упоминания телефона в архиве 1С · ${orders.length}</h2>${orders.map(orderLink)}</section>`;
}
async function group(pool,id,token){
  const {rows:[g]}=await pool.query('SELECT * FROM archive_groups WHERE id=$1',[id]);
  if(!g)return;
  const {rows:contacts}=await pool.query(contactStats+`SELECT c.*,s.* FROM archive_contacts c JOIN stats s USING(phone)
    WHERE c.phone=ANY($1::text[]) ORDER BY c.phone`,[g.phones]);
  const {rows:orders}=await pool.query(`SELECT ${selectOrder} FROM archive_orders o WHERE o.group_id=$1 ORDER BY o.ordered DESC`,[id]);
  return html`${back('groups')}<h1>Группа № ${g.id}</h1>
    <section class="panel"><b>Вместе в заказах · ${orders.length}</b>
      <p>Нажмите на номер для сравнения с другими заказами. Выберите не более одного основного номера. Если данных мало, оставьте роль неопределённой.</p>
      <form method="post">${hidden(token,g)}
        ${contacts.map((c,i)=>html`<div class="ar-member">${contactLink(c)}
          <label>Роль в этой группе<select name="role${i}">${options(roles,g.roles[c.phone]||'pending')}</select></label></div>`)}
        <p class="muted">После подтверждения по СМС заказы группы увидит только «Основной» со статусом «Клиент». Контакты и кабинеты не объединяются.</p>
        <button class="btn small">Сохранить роли</button>
      </form></section>
    <section class="panel"><h2>Общие заказы</h2>${orders.map(orderLink)}</section>`;
}
async function order(pool,id){
  const {rows:[o]}=await pool.query(`SELECT ${selectOrder},data FROM archive_orders o WHERE o.id=$1`,[id]);
  if(!o)return;
  const {rows:contacts}=await pool.query('SELECT * FROM archive_contacts WHERE phone=ANY($1::text[]) ORDER BY phone',[o.phones]);
  const d=o.data;
  return html`${back(o.phones.length?'orders':'missing')}<h1>Заказ № ${o.num}</h1>
    <section class="panel"><b>${date(o.day)} · ${o.status} · ${o.posted?'Проведён':'Не проведён'}</b>
      <p>${warehouseLabel(o.warehouse)} · <strong>${money(o.total,o.currency)}</strong></p>
      ${utPayment.render(o,{archive:true,detail:true})}
      ${d.redacted?html`<p>Часть данных удалена. Заказ скрыт от покупателей.</p>`:''}
      ${o.group_id?html`<p><a class="btn small" href="${base}/group/${o.group_id}">Группа № ${o.group_id} →</a></p>`:''}
      ${contacts.length?contacts.map(c=>html`<p><a href="${base}/contact/${c.id}">${phone(c.phone)}</a> · ${c.display_name||badge(c)}
        ${d.service?.includes(c.phone)?' · служебная подпись':''}</p>`):html`<p>Телефон не найден</p>`}
      ${[['Комментарий',d.note],['Адрес доставки',d.address],['Доставка',d.delivery],['Дополнительно',d.extra]].filter(([,v])=>v).map(([k,v])=>html`<details class="ar-info"><summary>${k}</summary><div style="white-space:pre-wrap">${v}</div></details>`)}
    </section>
    <section class="panel"><h2>Товарные строки · ${d.lines.length}</h2>
      ${d.lines.map(l=>html`<div class="ar-entry"><span><strong>${l.name||l.ref}</strong>
        <small>Артикул ${l.sku||'—'} · Код ${l.code||'—'} · ${warehouseLabel(l.warehouse)}</small>
        <small>Количество ${l.qty} · Упаковок ${l.pack} · Цена ${money(l.price,o.currency)}</small>
        ${+l.manual||+l.auto?html`<small>Скидки · ручная ${money(l.manual||0,o.currency)}, автоматическая ${money(l.auto||0,o.currency)}</small>`:''}</span>
        <b>${l.cancelled?'Отменено':money(l.amount,o.currency)}</b></div>`)}
    </section>`;
}
function register({app,pool,admin,wrap,render,flash}){
  app.use(base,admin,(req,res,next)=>{
    res.set('Referrer-Policy','same-origin');
    res.set('X-Frame-Options','DENY');
    req.session.archiveToken ||=crypto.randomBytes(24).toString('hex');
    next();
  });
  app.get(base+"/value",wrap(async(req,res)=>render(req,res,await require("./value").view(pool))));
  const list=wrap(async(req,res)=>render(req,res,await listing(pool,req.method==='POST'?req.body:req.query)));
  app.get(base,list);
  app.post(base,list);
  for(const [kind,fn] of Object.entries({contact,group,order})){
    const path=base+'/'+kind+'/:id';
    app.get(path,wrap(async(req,res)=>{
      if(!/^\d{1,9}$/.test(req.params.id))return res.sendStatus(404);
      const body=await fn(pool,req.params.id,req.session.archiveToken);
      if(!body)return res.sendStatus(404);
      await render(req,res,body);
    }));
    if(kind==='order')continue;
    app.post(path,wrap(async(req,res)=>{
      const b=req.body,id=req.params.id;
      if(b.token!==req.session.archiveToken)return res.sendStatus(403);
      if(!/^\d{1,9}$/.test(id)||!/^\d{1,9}$/.test(b.revision))return res.sendStatus(400);
      let result;
      if(kind==='contact'){
        if(b.action==='remove'){
          if(b.confirm!=='yes')return res.sendStatus(400);
          const removed=await require('./removal').remove(pool,id,b.revision,req.user.id);
          if(!removed)return res.status(409).send('Контакт изменён или уже удалён. Обновите страницу.');
          flash(req,'success','Контакт удалён из базы заводчиков');
          return res.redirect(base);
        }
        if(!Object.hasOwn(dispositions,b.status)||typeof b.status!=='string')return res.sendStatus(400);
        const trim=v=>typeof v==='string'?v.trim().slice(0,160):'';
        result=await pool.query(`UPDATE archive_contacts SET disposition=$1,display_name=$2,kennel=$3,
          reviewed_by=$4,reviewed_at=now(),revision=revision+1 WHERE id=$5 AND revision=$6`,
          [b.status,trim(b.name),trim(b.kennel),req.user.id,id,b.revision]);
      }else{
        const {rows:[g]}=await pool.query('SELECT phones FROM archive_groups WHERE id=$1',[id]);
        if(!g)return res.sendStatus(404);
        const values=g.phones.map((_,i)=>b['role'+i]);
        if(values.some(v=>typeof v!=='string'||!Object.hasOwn(roles,v)))return res.sendStatus(400);
        if(values.filter(v=>v==='primary').length>1)return res.status(400).send('Можно выбрать только один основной номер.');
        const assigned=Object.fromEntries(g.phones.map((n,i)=>[n,values[i]]));
        result=await pool.query(`UPDATE archive_groups SET roles=$1,reviewed_by=$2,reviewed_at=now(),
          revision=revision+1 WHERE id=$3 AND revision=$4`,[JSON.stringify(assigned),req.user.id,id,b.revision]);
      }
      if(!result.rowCount)return res.status(409).send('Запись уже изменена. Обновите страницу.');
      flash(req,'success','Сохранено в архиве');
      res.redirect(base+'/'+kind+'/'+id);
    }));
  }
  app.use(base,(err,req,res,next)=>{
    console.error('archive page error');
    if(res.headersSent)return next(err);
    res.status(500).send('Не удалось открыть архив.');
  });
}
module.exports={register,listing,contact,group,order};
