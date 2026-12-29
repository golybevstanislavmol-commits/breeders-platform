'use strict';
const {html}=require('../../html');
const {label}=require('./calc');
const path='/manager/terms';
const number=(x,min,max)=>typeof x==='string'&&/^\d+$/.test(x)&&+x>=min&&+x<=max?+x:null;
const date=x=>typeof x==='string'&&/^20\d\d-\d\d-\d\d$/.test(x)&&!isNaN(Date.parse(x))&&new Date(x).toISOString().startsWith(x);
const list=x=>[...new Set(x.split(/[,;\s]+/).filter(Boolean))];
const id=n=>number(n,1,2147483647);
const cents=x=>{
 if(typeof x!=='string'||!/^\d{1,8}([.,]\d{1,2})?$/.test(x))return null;
 const n=Math.round(Number(x.replace(',','.'))*100);
 return n<=1000000000?n:null;
};
function parse(b){
 const limits={title:120,brand:80,tier:60,skus:2500,exclude:2500,giftSku:100};
 const v={};
 for(const [k,n] of Object.entries(limits)){
   if(b[k]!=null&&(typeof b[k]!=='string'||b[k].length>n))return;
   v[k]=(b[k]||'').trim();
 }
 const skus=list(v.skus),exclude=list(v.exclude);
 const min=cents(b.min||'0');
 const p={mode:b.mode,kind:b.kind,tier:v.tier,brand:v.brand,skus,exclude,
   combine:b.combine==='1',mix:b.mix==='1',priority:number(b.priority||'0',0,999),min};
 if(!v.title||(!p.brand&&!skus.some(k=>!exclude.includes(k)))||!date(b.starts)||!date(b.ends)||b.ends<b.starts||
    !['owner','breeder','all'].includes(p.kind)||p.priority==null||min==null)return;
 if(b.mode==='percent'){
   if(!number(b.percent,1,99))return;
   p.bps=+b.percent*100;
 }else if(b.mode==='fixed'){
   p.fixed=cents(b.fixed);
   if(!p.fixed)return;
 }else if(b.mode==='bundle'||b.mode==='gift'){
   if(!number(b.buy,1,99)||!number(b.free,1,99)||!number(b.repeat,1,999))return;
   Object.assign(p,{buy:+b.buy,free:+b.free,repeat:+b.repeat});
   if(b.mode==='gift'){
     if(!v.giftSku||/[,;\s]/.test(v.giftSku)||skus.includes(v.giftSku))return;
     p.giftSku=v.giftSku;
   }else{
     if(!['lowest','groups'].includes(b.method))return;
     p.method=b.method;
   }
 }else return;
 return {params:p,title:v.title};
}
async function legacy(db){
 const {rows}=await db.query(`SELECT id,title,rule,starts_on::text AS since,ends_on::text AS until,enabled,version
   FROM product_offers ORDER BY enabled DESC,id DESC`);
 if(!rows.length)return [];
 const ids=[...new Set(rows.flatMap(({rule:r})=>[...(r.ids||[]),...(r.exclude||[]),r.gift].filter(Boolean)))];
 const {rows:products}=await db.query(`SELECT p.id,p.sku FROM products p WHERE p.id=ANY($1::int[]) AND p.sku<>''
   AND NOT EXISTS(SELECT FROM products s WHERE s.sku=p.sku AND s.id<>p.id)`,[ids]);
 const lookup=k=>{
   const sku=products.find(p=>p.id===k)?.sku;
   return sku&&!/[,;\s]/.test(sku)?sku:null;
 };
 return rows.map(row=>{
   const r=row.rule;
   const mode=({pct:'percent',min:'percent',one:'bundle',two:'bundle',gift:'gift',fixed:'fixed'})[r.mode];
   const params={kind:'breeder',mode,brand:r.brands?.[0]||'',skus:(r.ids||[]).map(lookup),exclude:(r.exclude||[]).map(lookup),
     fixed:r.fixed&&Math.round(r.fixed*100),min:r.min&&Math.round(r.min*100),bps:r.pct&&r.pct*100,
     buy:r.buy||(r.mode==='one'?1:2),free:r.bonus||1,repeat:r.repeat?999:1,mix:r.group==='mix',method:'lowest',giftSku:lookup(r.gift)};
   const unsupported=!mode||r.first||r.tier||r.warehouse||r.channel!=='all'||r.scope==='cart'||r.brands?.length>1||
     [...params.skus,...params.exclude].some(k=>!k)||mode==='gift'&&!params.giftSku;
   return {...row,params,unsupported};
 });
}
async function save(db,u,b){
 const {rowCount}=await db.query(`SELECT FROM users WHERE id=$1 AND access_epoch=$2 AND
   (is_admin OR role='lead_manager') AND NOT desk_guest FOR SHARE`,[u.id,u.access_epoch]);
 if(!rowCount)return 403;
 await db.query('SELECT pg_advisory_xact_lock(792134)');
 const key=b.stop??b.resume??b.edit;
 const k=id(key);
 if(key!=null&&!k)return 422;
 const old=k&&(await db.query('SELECT * FROM v2_campaigns WHERE id=$1 FOR UPDATE',[k])).rows[0];
 if(k&&(!old||String(old.version)!==b.version))return 409;
 if(b.stop||b.resume){
   if(old.enabled===!!b.resume)return 409;
   if(b.resume&&!(await fits(db,k,old.starts,old.ends)))return 409;
   await db.query('UPDATE v2_campaigns SET enabled=$2,version=version+1,actor=$3 WHERE id=$1',[k,!!b.resume,u.id]);
   return 303;
 }
 const rule=parse(b);
 if(!rule)return 422;
 if(rule.params.giftSku){
   const {rows}=await db.query('SELECT id,active FROM products WHERE sku=$1',[rule.params.giftSku]);
   if(rows.length!==1||!rows[0].active)return 422;
 }
 if(b.legacy){
   await db.query('SELECT id FROM product_offers WHERE id=$1 FOR SHARE',[id(b.legacy)]);
   const source=(await legacy(db)).find(r=>r.id===id(b.legacy));
   if(!source||source.unsupported||String(source.version)!==b.sourceVersion||k)return 409;
   rule.params.sourceOffer=source.id;
   if((await db.query("SELECT FROM v2_campaigns WHERE params->>'sourceOffer'=$1",[String(source.id)])).rowCount)return 409;
 }else if(old?.params.sourceOffer)rule.params.sourceOffer=old.params.sourceOffer;
 if((!old||old.enabled)&&!(await fits(db,k,b.starts,b.ends)))return 409;
 const args=[rule.title,rule.params,b.starts,b.ends,u.id];
 if(old)await db.query(`UPDATE v2_campaigns SET title=$1,params=$2,starts=$3,ends=$4,actor=$5,version=version+1 WHERE id=$6`,[...args,k]);
 else await db.query('INSERT INTO v2_campaigns(title,params,starts,ends,actor) VALUES($1,$2,$3,$4,$5)',args);
 return 303;
}
async function fits(db,key,start,end){
 const {rows:[{n}]}=await db.query(`SELECT count(*)::int n FROM v2_campaigns WHERE enabled
    AND starts<=$2 AND ends>=$1 AND id IS DISTINCT FROM $3::int`,[start,end,key]);
 return n<12;
}
const choose=(values,value)=>Object.entries(values).map(([key,title])=>html`<option value="${key}" ${key===value&&'selected'}>${title}</option>`);
function editor(r,source){
 const p=r?.params||{};
 return html`<section class="panel"><form method="post" action="${path}" class="form">
    ${r&&html`<h2>${source?'Проверить условия переноса':'Изменить акцию'}</h2>
      <input type="hidden" name="${source?'legacy':'edit'}" value="${r.id}">
      <input type="hidden" name="${source?'sourceVersion':'version'}" value="${r.version}">
      <a href="${path}">Отменить</a>`}
    ${source&&html`<p>Новая акция будет включена. Проверьте группу, товары и расчёт. Для отдельного подарка покупатель добавляет артикул в корзину. Прежняя акция не изменится.</p>`}
    <label>Название<input name="title" value="${r?.title}" required maxlength="120"></label>
    <label>Для кого<select name="kind">${choose({breeder:'Заводчики',owner:'Владельцы',all:'Обе группы'},p.kind)}</select></label>
    <label>Уровень, если требуется<input name="tier" value="${p.tier}"></label>
    <div class="two"><label>Первый день<input type="date" name="starts" required value="${r?.since}"></label>
      <label>Последний день включительно<input type="date" name="ends" required value="${r?.until}"></label></div>
    <p>Укажите бренд или артикулы. Если заполнены оба поля, участвуют оба списка.</p>
    <label>Бренд<input name="brand" value="${p.brand}"></label>
    <label>Артикулы через запятую<input name="skus" value="${p.skus?.join(', ')}"></label>
    <label>Исключить артикулы<input name="exclude" value="${p.exclude?.join(', ')}"></label>
    <label>Сумма участвующих товаров от, ₽<input name="min" type="number" min="0" step="0.01" value="${(p.min||0)/100}"></label>
    <label>Условие<select name="mode">${choose({percent:'Скидка в процентах',bundle:'Товар в подарок',fixed:'Фиксированная цена',gift:'Отдельный подарок'},p.mode)}</select></label>
    <label>Скидка, %<input type="number" name="percent" min="1" max="99" value="${(p.bps||1000)/100}"></label>
    <label>Фиксированная цена, ₽<input name="fixed" inputmode="decimal" value="${p.fixed?p.fixed/100:''}"></label>
    <details ${['gift','bundle'].includes(p.mode)&&'open'}><summary>Настроить подарок</summary>
    <label>Артикул отдельного подарка<input name="giftSku" value="${p.giftSku}"></label>
    <small>В отдельном подарке укажите товар, который покупатель добавит в корзину для получения скидки.</small>
    <label>Купить<input type="number" name="buy" min="1" max="99" value="${p.buy||2}"></label>
    <label>Получить бесплатно<input type="number" name="free" min="1" max="99" value="${p.free||1}"></label>
    <label>Максимум наборов<input type="number" name="repeat" min="1" max="999" value="${p.repeat||99}"></label>
    <label><input type="checkbox" name="mix" value="1" ${p.mix&&'checked'}> Смешивать артикулы</label>
    <label>Расчёт для набора<select name="method">${choose({lowest:'Самые дешёвые во всём наборе',groups:'Самый дешёвый в каждой группе от дорогих к дешёвым'},p.method)}</select></label></details>
    <label><input type="checkbox" name="combine" value="1" ${p.combine&&'checked'}> Совмещать с другими разрешёнными акциями на другие товары</label>
    <label>Приоритет при равной выгоде<input type="number" name="priority" min="0" max="999" value="${p.priority||0}"></label>
    <button class="btn">${r&&!source?'Сохранить изменения':'Добавить на стенде'}</button>
  </form></section>`;
}
async function view(db,query){
 const {rows}=await db.query('SELECT *,ends::text AS until,starts::text AS since FROM v2_campaigns ORDER BY id DESC');
 const earlier=await legacy(db);
 const source=query.legacy!=null;
 const current=source?earlier.find(r=>r.id===id(query.legacy)&&!r.unsupported):rows.find(r=>r.id===id(query.edit));
 return html`<h1>Акции</h1>${editor(current,source)}
    ${rows.map(r=>html`<section class="panel"><h2>${r.title}</h2>
      <p>${r.since} — ${r.until} · ${r.params.brand} ${r.params.skus?.join(', ')} · ${label(r.params)}</p>
      ${r.params.exclude?.length>0&&html`<p>Исключения · ${r.params.exclude.join(', ')}</p>`}
      <a href="?edit=${r.id}">Изменить</a>
      <form method="post" action="${path}"><input type="hidden" name="version" value="${r.version}">
      <button class="link" name="${r.enabled?'stop':'resume'}" value="${r.id}">${r.enabled?'Остановить':'Возобновить'}</button></form></section>`)}
    ${earlier.length>0&&html`<section class="panel"><h2>Акции прежней версии</h2>${earlier.map(r=>html`<p>
      ${r.title} · ${r.since} — ${r.until} · ${r.enabled?'Включена':'Остановлена'} ·
      ${rows.some(x=>x.params.sourceOffer===r.id)?'Уже перенесена':r.unsupported?'Нужна ручная сверка условий':html`<a href="?legacy=${r.id}">Проверить и перенести</a>`}</p>`)}</section>`}`;
}
module.exports={parse,save,view};
