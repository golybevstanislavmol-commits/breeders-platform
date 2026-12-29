'use strict';

const {pool}=require('../db');
const {inTx}=require('../db/transaction');
const {page,flash}=require('../http/pages');
const {wrap,admin,auth}=require('../http/access');
const {isStaff}=require('../department');
const {html,rub}=require('../html');
const {plural}=require('../views');
const {moscowDay}=require('../delivery/runs');
const sku=require('../services/v2/sku');
const content=require('../services/v2/skuContent');
const {stockSql,stockJoin,sample}=require('../services/v2/skuStock');
const shop=require('../services/v2/iamShop');
const demo=require('../services/v2/skuDemo');

const parseSnapshot=require('express').urlencoded({extended:false,limit:'4mb'});
function snapshotForm(req,res,next){
  parseSnapshot(req,res,err=>{
    if(!err)return next();
    if(err.status===413)return res.status(413).send('Слишком большая форма импорта. Допустимый размер — 4 МБ.');
    if(err.status>=400&&err.status<500)return res.status(err.status).send('Проверьте формат формы импорта.');
    next(err);
  });
}

function handle(fn){
  return wrap(async(req,res)=>{
    try {await fn(req,res);}
    catch(e) {
      if(!e.skuStatus) throw e;
      res.status(e.skuStatus);
      page(req,res,'Проверьте данные',html`<section class="panel"><h1>Проверьте данные</h1>
        <p>${e.message}</p><a href="${req.user?.is_admin?'/admin/sku':'/app/shop'}">Вернуться в каталог</a></section>`);
    }
  });
}
const revision=c=>html`<input type="hidden" name="revision" value="${c.revision}">`;
const state=p=>[p.hidden&&'Скрыт вручную',p.state==='review'&&'Нужна проверка',
  p.state==='missing'&&'Нет в XML',!p.active&&!p.state&&'Скрыт',p.onec_issue&&'Ошибка связи 1С']
  .filter(Boolean).join(' · ')||'В каталоге';
const title=p=>[p.brand,p.name,p.pack,'арт. '+(p.sku||p.id)].filter(Boolean).join(' · ');

async function demoPanel(c){
  const {applied,count}=await demo.status(pool);
  if(applied)return html`<section class="panel">
    <h2>Тестовые остатки · Москва</h2>
    <p>${count?`Фасовок с тестовыми остатками в каталоге · ${count}`:'Тестовые остатки отключены.'}</p>
    <a href="/manager/sku">Посмотреть остатки</a>
  </section>`;
  if(!count)return '';
  return html`<form method="post" action="/admin/sku/demo-stock" class="form panel">${revision(c)}
    <h2>Тестовые остатки · Москва</h2>
    <p>Для проверки покупки на стенде доступно фасовок · ${count}. Для каждой укажем 0, 1, 5 или 12 упаковок.
    Цены заводчиков и владельцев останутся прежними. После первого импорта тестовые остатки отключатся.</p>
    <label><input type="checkbox" name="confirm" value="yes" required> Загрузить один раз только для тестовых товаров</label>
    <button class="btn">Загрузить тестовые остатки</button>
  </form>`;
}

async function overview(req,res){
  const c=await sku.config(pool);
  const q=String(req.query.q||'').trim().slice(0,120);
  const {rows}=await pool.query(`SELECT p.id,p.name,p.brand,p.pack,p.sku,p.active,p.onec_issue,m.hidden,m.state
    FROM products p LEFT JOIN sku_content m ON m.product_id=p.id
    WHERE concat_ws(' ',p.name,p.sku,p.brand,p.id) ILIKE '%'||$1||'%'
    ORDER BY CASE m.state WHEN 'review' THEN 0 WHEN 'missing' THEN 1 ELSE 2 END,p.id LIMIT 101`,[q]);
  page(req,res,'Управление каталогом',html`<h1>Управление каталогом</h1>
    ${await demoPanel(c)}
    <section class="panel">
    <a href="/manager/sku">Остатки по складам</a>
    <form class="form" method="get"><label>Название, артикул или номер<input name="q" value="${q}"></label>
    <button class="btn">Найти</button></form>
    ${rows.slice(0,100).map(p=>html`<p><a href="/admin/sku/${p.id}">№ ${p.id} · ${title(p)}</a> · ${state(p)}</p>`)}
    ${rows.length>100&&html`<p>Показаны первые 100 позиций. Уточните запрос.</p>`}</section>
    <form method="post" action="/admin/sku/settings" class="form panel">${revision(c)}
      <h2>Виды цен в 1С</h2>
      <label>Заводчики<input required name="breeder" value="${c.breeder}"></label>
      <label>Владельцы<input required name="owner" value="${c.owner}"></label>
      <h2>Наличие по фасовкам</h2>
      <label>«Мало» до, включительно<input type="number" min="1" required name="low" value="${c.low}"></label>
      <label>«Много» от, включительно<input type="number" min="3" required name="high" value="${c.high}"></label>
      <label>Города и GUID складов в формате JSON<textarea rows="5" required name="cities">${JSON.stringify(c.cities,null,2)}</textarea></label>
      <p>Склад самовывоза или маршрута заменяет выбор по городу. Без привязки покупатель увидит «Уточняем».</p>
      <button class="btn">Сохранить настройки</button>
    </form>
    <details class="panel"><summary>Сверить два файла УТ без импорта</summary>
      <form method="post" action="/admin/sku/sample" class="form">
        <p>Сравните выгрузку и независимую ведомость за сегодня по Москве. Используйте обезличенные данные.
          Фасовки и виды цен берутся из ведомости. Эта проверка не меняет витрину и не проверяет привязки к ней.</p>
        <label>Выгрузка УТ с полными таблицами (JSON)<textarea required rows="4" name="exportData"></textarea></label>
        <label>Ведомость с ценами в копейках и остатками в упаковках (JSON)<textarea required rows="4" name="statement"></textarea></label>
        <p>Размер формы после кодирования — до 4 МБ.</p>
        <button class="btn">Сверить два файла</button>
      </form>
    </details>
    <details class="panel"><summary>Тестовый импорт</summary>
      <form method="post" action="/admin/sku/import" class="form">${revision(c)}
        <p>Последние версии. Цены ${c.price_version} · Остатки ${c.stock_version} · XML ${c.xml_version}</p>
        <label>Снимок в формате JSON<textarea required rows="5" name="snapshot"></textarea></label>
        <p>Размер всей формы после кодирования — до 4 МБ.
          Для совместной сверки выберите тип ut и передайте полные таблицы УТ с контрольным числом строк.
          Отдельные снимки цен и остатков тоже можно проверить без сохранения.</p>
        <details><summary>Независимая сверка УТ</summary>
          <p>Добавьте отдельный тестовый отчёт без контактов. Перед применением проверим все фасовки.
            Укажите версию, московскую дату, GUID видов цен для двух групп и массив строк.</p>
          <p>В строке нужны GUID товара, характеристики и упаковки, коэффициент, цены в копейках
            (null при отсутствии цены) и количество доступных упаковок по GUID каждого склада.</p>
          <label>Контрольная ведомость в JSON, необязательно<textarea rows="4" name="control"
            placeholder='{"version":2,"day":"ГГГГ-ММ-ДД","owner":"GUID","breeder":"GUID","rows":[{"item":"GUID","variant":"GUID","pack":"GUID","units":6,"owner":null,"breeder":59946,"stock":{"GUID":1}}]}'></textarea></label>
        </details>
        <button class="btn ghost" formaction="/admin/sku/check">Сверить без сохранения</button>
        <button class="btn">Проверить и применить</button>
      </form>
    </details>`);
}

async function check(req,res){
  const packet=sku.parse(req.body.snapshot);
  const {products,cfg,prices,stocks,names,control}=await inTx(db=>sku.preview(db,req.user,packet,req.body.revision,req.body.control));
  const today=moscowDay();
  const rows=stocks&&sample(products,stocks,today);
  const expired=stocks&&new Set(stocks.flatMap(s=>s.lots.filter(l=>l.expiry<today).map(l=>l.id)));
  const priceGroup=(key,label)=>{
    if(!prices)return '';
    const cents=new Map(prices.filter(x=>x.kind===cfg[key]).map(x=>[x.id,x.cents]));
    const missing=products.filter(p=>!cents.has(p.id));
    const list=[...missing,...products.filter(p=>cents.has(p.id))].slice(0,50);
    return html`<section class="panel"><h2>${label} · ${cents.size} из ${products.length}</h2>
      <p>Вид цены · ${names?.prices.get(cfg[key])||key} · ${cfg[key]}</p>
      ${missing.length>0&&html`<p>Без цены · ${missing.length}. Оформление этих фасовок будет закрыто для группы.</p>`}
      ${products.length>list.length&&html`<p>Первые 50 фасовок. В начале списка товары без цены.</p>`}
      ${list.map(p=>html`<p>${title(p)} · ${cents.has(p.id)?rub(cents.get(p.id)/100):'Уточнить цену'}</p>`)}
    </section>`;
  };
  page(req,res,'Сверка УТ',html`<a href="/admin/sku">← Управление каталогом</a>
    <h1>Сверка УТ · версия ${packet.version}</h1>
    <p>Без сохранения. Витрина, корзины и остатки не изменились.</p>
    ${control?html`<p>Независимая сверка пройдена · ${control.packs} ${plural(control.packs,'фасовка','фасовки','фасовок')} · ${control.prices} ${plural(control.prices,'цена','цены','цен')} · ${control.stocks} ${plural(control.stocks,'остаток','остатка','остатков')}</p>`:
      packet.type==='ut'&&html`<p>Без контрольной ведомости. Показан расчёт по самому снимку.</p>`}
    ${stocks&&html`<section class="panel"><h2>Остатки</h2>
      <p>Складов · ${new Set(stocks.map(s=>s.warehouse)).size}</p>
      <p>Общих остатков по складам, товарам и характеристикам · ${stocks.length}</p>
      <p>Серий с истёкшим сроком · ${expired.size}. Их остатки исключаются при расчёте наличия.</p>
      <p>До 50 примеров в полных упаковках. Фасовки одного товара используют общий запас.</p>
      ${rows.map(({warehouse,product,qty})=>html`<p>${names?.warehouses.get(warehouse)||warehouse} · ${title(product)} · ${qty} шт.</p>`)}
    </section>`}
    ${priceGroup('breeder','Заводчики')}${priceGroup('owner','Владельцы')}
    <p>Чтобы применить снимок, вернитесь к форме импорта. Перед сохранением данные будут проверены повторно.</p>`);
}

async function product(req,res){
  const c=await sku.config(pool);
  const {rows:[p]}=await pool.query(`SELECT p.*,m.line_id,m.similar_ids AS "similar",m.manual,m.state,m.hidden FROM products p
    LEFT JOIN sku_content m ON m.product_id=p.id WHERE p.id=$1`,[shop.positiveInt(req.params.id)]);
  sku.ensure(p,'Позиция не найдена.',404);
  const values=content.source(p);
  values.photo=values.photo.join('\n');
  const labels={...content.fieldNames};
  for(const [name,value] of values.features){
    labels['feature:'+name]=name;
    values['feature:'+name]=value;
  }
  const hidden=p.hidden??!p.active;
  page(req,res,p.name,html`<a href="/admin/sku">← Каталог</a><h1>${title(p)}</h1>
    <form method="post" class="panel form">${revision(c)}
      <p>${state(p)}</p>
      ${p.state==='review'&&html`<button class="btn" name="action" value="approve">Подтвердить возврат в XML</button>`}
      ${(!hidden||!p.state||p.state==='active')&&html`<button class="btn" name="action" value="${hidden?'show':'hide'}">${hidden?'Снять ручное скрытие':'Скрыть вручную'}</button>`}
    </form>
    <form method="post" class="panel form">${revision(c)}
      <label>Линейка<input name="line" maxlength="100" value="${p.line_id}"></label>
      <label>Похожие товары по порядку, номера через запятую<input name="similar" value="${p.similar?.join(', ')}"></label>
      <button class="btn" name="action" value="links">Сохранить связи</button>
    </form>
    ${Object.entries(labels).map(([field,label])=>html`<form class="panel form" method="post">${revision(c)}
      <input type="hidden" name="field" value="${field}">
      <label>${label} · ${p.manual?.includes(field)?'Исправлено вручную':'Из XML'}
        <textarea name="value" rows="${field==='description'?8:3}">${values[field]}</textarea></label>
      ${field==='photo'&&html`<p>По одной ссылке HTTPS на строку. Первое фото станет главным.</p>`}
      <button class="btn" name="action" value="edit">Сохранить и защитить от обновлений</button>
      ${p.manual?.includes(field)&&html`<button class="btn" name="action" value="reset">Вернуть значение из XML</button>`}
    </form>`)}`);
}

async function warehouse(req,res){
  if(!isStaff(req.user)&&!req.user.is_admin) return res.sendStatus(403);
  const {cities}=await sku.config(pool);
  const {rows}=await pool.query(`SELECT p.sku,p.name,p.brand,p.pack,p.id,stock.warehouse,stock.demo,
    floor((${stockSql})/nullif(stock.units,0))::int AS qty
    FROM products p JOIN sku_inventory stock ON ${stockJoin} ORDER BY stock.warehouse,p.id`);
  const name=w=>Object.keys(cities).filter(k=>cities[k]===w).join(', ')||w;
  page(req,res,'Остатки',html`<h1>Остатки по складам</h1><section class="panel">
    <p>Количество указано в полных упаковках. Остатки разных фасовок одной номенклатуры не складываются.</p>
    ${rows.length?rows.map(p=>html`<p>${title(p)} · ${name(p.warehouse)}${p.demo?" · тест":""} · <b>${p.qty} шт.</b></p>`):'Снимок остатков ещё не загружен.'}
    </section>`);
}

async function requestPrice(req,res){
  const iam=req.iam;
  sku.ensure(iam?.status==='approved','Доступ откроется после одобрения заявки.',403);
  const send=req.method==='POST';
  const name=await inTx(async db=>{
    if(send){
      const result=await db.query(`SELECT FROM iam_active a JOIN iam_memberships m USING(user_id,kind)
        JOIN users u ON u.id=a.user_id
        WHERE a.user_id=$1 AND m.kind=$2 AND m.status='approved' AND m.revision=$3 AND a.epoch=$4
        AND u.access_epoch=$5 FOR SHARE`,[req.user.id,iam.kind,iam.revision,iam.epoch,req.user.access_epoch]);
      sku.ensure(result.rowCount,'Обновите страницу.',409);
      await db.query('SELECT id FROM sku_config FOR SHARE');
    }
    const p=(await shop.catalog(db,iam)).find(row=>row.id===shop.positiveInt(req.params.id));
    sku.ensure(p,'Позиция не найдена.',404);
    sku.ensure(!p.price,'Цена уже появилась. Откройте товар заново.',409);
    const label=title(p);
    if(send) await db.query('INSERT INTO iam_questions(user_id,question) VALUES($1,$2)',
      [req.user.id,'Уточнить цену · '+label]);
    return label;
  });
  if(send){
    flash(req,'ok','Запрос цены передан менеджеру.');
    return res.redirect(303,'/app/product/'+req.params.id);
  }
  page(req,res,'Уточнить цену',html`<form class="panel form" method="post"><h1>Уточнить цену</h1>
    <p>${name}</p><button class="btn">Спросить менеджера</button></form>`);
}

function change(fn,target){
  return handle(async(req,res)=>{
    await inTx(db=>fn(db,req));
    flash(req,'ok','Изменения сохранены.');
    res.redirect(303,target?target(req):'/admin/sku');
  });
}
module.exports=function register(app){
  app.get('/admin/sku',admin,handle(overview));
  app.post('/admin/sku/settings',admin,change((db,r)=>sku.settings(db,r.user,r.body)));
  app.post('/admin/sku/sample',admin,snapshotForm,handle(async(req,res)=>{
    const result=await require('../services/v2/skuControl').checkSample(req.body.exportData,req.body.statement);
    page(req,res,'Сверка двух файлов УТ',html`<section class="panel"><h1>Сверка двух файлов УТ</h1>
      <p role="status">Расхождений не найдено. Проверены все строки ведомости.</p>
      <p>Фасовки · ${result.packs}</p><p>Цены · ${result.prices}</p><p>Остатки · ${result.stocks}</p>
      <p>Каталог не менялся. Привязки к витрине проверяются отдельно при тестовом импорте.</p>
      <a href="/admin/sku">К управлению каталогом</a></section>`);
  }));
  app.post('/admin/sku/check',admin,snapshotForm,handle(check));
  app.post('/admin/sku/import',admin,snapshotForm,change((db,r)=>sku.publish(db,r.user,sku.parse(r.body.snapshot),r.body.revision,r.body.control)));
  app.post('/admin/sku/demo-stock',admin,change((db,r)=>demo.install(db,r.user,r.body)));
  app.get('/admin/sku/:id',admin,handle(product));
  app.post('/admin/sku/:id',admin,change((db,r)=>content.edit(db,r.user,shop.positiveInt(r.params.id),r.body),
    r=>'/admin/sku/'+r.params.id));
  app.get('/manager/sku',auth,handle(warehouse));
  app.get('/app/shop/price/:id',auth,handle(requestPrice));
  app.post('/app/shop/price/:id',auth,handle(requestPrice));
};
