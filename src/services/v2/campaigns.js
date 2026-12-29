'use strict';
const {html}=require('../../html');
const {label}=require('./calc');
const scope=require('./campaignScope');
const channels={all:'Сайт и менеджеры',shop:'Сайт',desk:'Менеджеры'};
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
 const limits={title:120,brand:5000,tier:60,skus:16000,exclude:16000,giftSku:160};
 const v={};
 for(const [k,n] of Object.entries(limits)){
   if(b[k]!=null&&(typeof b[k]!=='string'||b[k].length>n))return;
   v[k]=(b[k]||'').trim();
 }
 const skus=list(v.skus),exclude=list(v.exclude);
 const min=cents(b.min||'0');
 const brands=[...new Set(v.brand.split(/[\n;]+/).map(s=>s.trim()).filter(Boolean))];
 const channel=b.channel||'all',warehouse=b.warehouse||'',threshold=b.scope||'items';
 const legacyTier=b.legacyTier?id(b.legacyTier):null;
 if(typeof channel!=='string'||!Object.hasOwn(channels,channel)||typeof warehouse!=='string'||
   !['items','cart'].includes(threshold)||threshold==='cart'&&b.mode!=='percent'||
   brands.some(s=>s.length>160)||b.legacyTier&&!legacyTier||legacyTier&&v.tier)return;
 const p={mode:b.mode,kind:b.kind,tier:v.tier,brand:brands[0]||'',brands,skus,exclude,
   channel,warehouse,legacyTier,scope:threshold,first:b.first==='1',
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
async function options(db,lock=false){
 const {rows:tiers}=await db.query('SELECT id,name FROM loyalty_tiers ORDER BY sort,id'+(lock?' FOR SHARE':''));
 return {tiers:Object.fromEntries(tiers.map(t=>[t.id,t.name])),stores:await scope.warehouses(db,lock)};
}
async function legacy(db,choices,k){
 const {rows}=await db.query(`SELECT id,title,rule,starts_on::text AS since,ends_on::text AS until,enabled,version
   FROM product_offers ${k?'WHERE id=$1':''} ORDER BY enabled DESC,id DESC ${k?'FOR SHARE':''}`,k?[k]:[]);
 if(!rows.length)return [];
 const ids=[...new Set(rows.flatMap(({rule:r})=>[...(r.ids||[]),...(r.exclude||[]),r.gift].filter(Boolean)))];
 const products=await scope.bindings(db,ids,[],!!k);
 const lookup=id=>products.find(p=>p.id===id);
 return rows.map(row=>{
   const r=row.rule;
   const mode=({pct:'percent',min:'percent',one:'bundle',two:'bundle',gift:'gift',fixed:'fixed'})[r.mode];
   const ids=r.ids||[],excludeIds=r.exclude||[],giftId=r.gift||null;
   const bindings=[...new Set([...ids,...excludeIds,giftId].filter(Boolean))].map(lookup);
   const brands=r.brands||[],legacyTier=r.tier||null;
   const params={kind:'breeder',mode,priority:0,combine:false,unlimited:mode==='bundle'&&!!r.repeat,brand:brands[0]||'',brands,ids,excludeIds,giftId,
     skus:ids.map(id=>lookup(id)?.sku),exclude:excludeIds.map(id=>lookup(id)?.sku),
     channel:r.channel||'all',warehouse:choices.stores.match(r.warehouse),scope:r.scope||'items',first:!!r.first,legacyTier,
     fixed:r.fixed&&Math.round(r.fixed*100),min:r.min?Math.round(r.min*100):0,bps:r.pct&&r.pct*100,
     buy:r.buy||(r.mode==='one'?1:2),free:r.bonus||1,repeat:r.repeat?999:1,mix:r.group==='mix',method:'lowest',
     giftSku:lookup(giftId)?.sku};
   const unsupported=!mode||!Object.hasOwn(channels,params.channel)||legacyTier&&!choices.tiers[legacyTier]||
     bindings.some(p=>!p)||mode==='gift'&&!params.giftSku;
   const sourceStamp=scope.stamp([row,bindings,choices.tiers[legacyTier],r.warehouse?choices.stores.options:null]);
   return {...row,params,bindings,sourceStamp,unsupported};
 });
}
// Keep the source IDs even when two different packs happen to share an article number.
async function identify(db,p,old){
 const all=[...p.skus,...p.exclude,p.giftSku].filter(Boolean);
 const original=old?.params;
 const rows=await scope.bindings(db,[],all,true);
 const find=(sku,originalIds)=>{
   const bound=rows.filter(r=>r.sku===sku&&originalIds?.includes(r.id));
   const possible=bound.length?bound:rows.filter(r=>r.sku===sku);
   return possible.length===1||bound.length?possible.map(r=>r.id):[];
 };
 p.ids=p.skus.flatMap(sku=>find(sku,original?.ids));
 p.excludeIds=p.exclude.flatMap(sku=>find(sku,original?.excludeIds));
 if(p.skus.some(s=>!find(s,original?.ids).length)||p.exclude.some(s=>!find(s,original?.excludeIds).length))return false;
 if(p.giftSku){
   const candidates=find(p.giftSku,[original?.giftId]);
   if(candidates.length!==1||!rows.find(r=>r.id===candidates[0])?.active)return false;
   p.giftId=candidates[0];
 }
 const ids=new Set([...p.ids,...p.excludeIds,p.giftId]);
 p.bindings=rows.filter(r=>ids.has(r.id)).map(({id,sku,key})=>({id,sku,key}));
 // An unchanged article number cannot silently acquire a different ID or pack at edit.
 if(old?.params.bindings&&!scope.intact(old.params.bindings.filter(r=>all.includes(r.sku)),p.bindings))return false;
 if(original?.unlimited&&p.mode==='bundle'&&p.repeat===999)p.unlimited=true;
 return true;
}
async function transfer(db,u,b,choices){
 // No user-supplied copy of a source rule. Re-read and lock the exact rows
 // approved on screen, then copy the full offer including its paused state.
 if(!id(b.legacy)||Object.keys(b).some(key=>!['legacy','sourceVersion','sourceStamp','warehouse'].includes(key)))return 409;
 const [source]=await legacy(db,choices,id(b.legacy));
 if(!source||source.unsupported||String(source.version)!==b.sourceVersion||source.sourceStamp!==b.sourceStamp)return 409;
 const warehouse=b.warehouse||'';
 if(!!warehouse!==!!source.rule.warehouse||typeof warehouse!=='string'||
   warehouse&&!Object.hasOwn(choices.stores.options,warehouse))return 422;
 if((await db.query("SELECT FROM v2_campaigns WHERE params->>'sourceOffer'=$1",[String(source.id)])).rowCount)return 409;
 if(source.enabled&&!await fits(db,null,source.since,source.until))return 409;
 const bindings=source.bindings.map(({id,sku,key})=>({id,sku,key}));
 const params={...source.params,warehouse,bindings,sourceOffer:source.id,sourceVersion:source.version};
 await db.query(`INSERT INTO v2_campaigns(title,params,starts,ends,actor,enabled) VALUES($1,$2,$3,$4,$5,$6)`,
   [source.title,params,source.since,source.until,u.id,source.enabled]);
 return 303;
}
async function save(db,u,b){
 const {rowCount}=await db.query(`SELECT FROM users WHERE id=$1 AND access_epoch=$2 AND
   (is_admin OR role='lead_manager') AND NOT desk_guest FOR SHARE`,[u.id,u.access_epoch]);
 if(!rowCount)return 403;
 await db.query('SELECT pg_advisory_xact_lock(792134)');
 const choices=await options(db,true);
 if(b.legacy!=null)return transfer(db,u,b,choices);
 const key=b.stop??b.resume??b.edit;
 const k=id(key);
 if(key!=null&&!k)return 422;
 const old=k&&(await db.query('SELECT * FROM v2_campaigns WHERE id=$1 FOR UPDATE',[k])).rows[0];
 if(k&&(!old||String(old.version)!==b.version))return 409;
 if(b.stop||b.resume){
   if(old.enabled===!!b.resume)return 409;
   if(b.resume&&!(await fits(db,k,old.starts,old.ends)))return 409;
   if(b.resume&&old.params.bindings?.length&&!scope.intact(old.params.bindings,
     await scope.bindings(db,old.params.bindings.map(p=>p.id),[],true)))return 409;
   await db.query('UPDATE v2_campaigns SET enabled=$2,version=version+1,actor=$3 WHERE id=$1',[k,!!b.resume,u.id]);
   return 303;
 }
 const rule=parse(b);
 if(!rule)return 422;
 const p=rule.params;
 if(p.legacyTier&&!choices.tiers[p.legacyTier]||p.warehouse&&!Object.hasOwn(choices.stores.options,p.warehouse))return 422;
 if(old?.params.sourceOffer){
   p.sourceOffer=old.params.sourceOffer;
   p.sourceVersion=old.params.sourceVersion;
 }
 if(!await identify(db,p,old))return 409;
 if((!old||old.enabled)&&!(await fits(db,k,b.starts,b.ends)))return 409;
 const args=[rule.title,rule.params,b.starts,b.ends,u.id];
 if(old)await db.query(`UPDATE v2_campaigns SET title=$1,params=$2,starts=$3,ends=$4,actor=$5,version=version+1 WHERE id=$6`,[...args,k]);
 else await db.query('INSERT INTO v2_campaigns(title,params,starts,ends,actor) VALUES($1,$2,$3,$4,$5)',args);
 return 303;
}
async function fits(db,key,start,end){
 // Count actual simultaneous campaigns. Twelve non-overlapping offers
 // inside a longer date range do not exhaust the daily computation limit.
 const {rows:[{fits}]}=await db.query(`WITH windows AS (
   SELECT greatest(starts,$1::date) AS since,ends FROM v2_campaigns WHERE enabled
    AND starts<=$2 AND ends>=$1 AND id IS DISTINCT FROM $3::int)
   SELECT NOT EXISTS(SELECT FROM (SELECT DISTINCT since FROM windows) d JOIN windows w
     ON d.since BETWEEN w.since AND w.ends GROUP BY d.since HAVING count(*)>=12) AS fits`,[start,end,key]);
 return fits;
}
const choose=(values,value)=>Object.entries(values).map(([key,title])=>html`<option value="${key}" ${key===value&&'selected'}>${title}</option>`);
function preview(r,choices){
 const p=r.params;
 const line=id=>{
   const item=r.bindings.find(b=>b.id===id);
   return html`<li>№ ${id} · ${item.name} · ${item.pack} · ${item.sku||'без артикула'}${!item.active&&' · недоступен'}</li>`;
 };
 return html`<section class="panel"><h2>Проверить условия переноса</h2>
    <h3>${r.title}</h3><p>${r.since} — ${r.until} · ${r.enabled?'Включена':'Остановлена'}</p>
    <p>Заводчики · ${channels[p.channel]}${p.first&&' · только первый заказ'}
       ${p.legacyTier&&' · прежний уровень «'+choices.tiers[p.legacyTier]+'»'}</p>
    <p>${label(p)}${p.min>0&&' от '+require('../../html').rub(p.min/100)+(p.scope==='cart'?' по всей корзине':' по товарам акции')}
       ${['bundle','gift'].includes(p.mode)&&(r.rule.repeat?' · за каждый набор':' · один раз за заказ')}
       ${p.mode==='bundle'&&(p.mix?' · разные товары вместе':' · по каждой фасовке')}</p>
    ${p.brands.length>0&&html`<h3>Бренды</h3><ul>${p.brands.map(name=>html`<li>${name}</li>`)}</ul>`}
    ${p.ids.length>0&&html`<h3>Товары</h3><ul>${p.ids.map(line)}</ul>`}
    ${p.excludeIds.length>0&&html`<h3>Исключения</h3><ul>${p.excludeIds.map(line)}</ul>`}
    ${p.giftId&&html`<h3>Автоматический подарок при наличии</h3><ul>${line(p.giftId)}</ul>
      <p>От бесплатного подарка можно отказаться в корзине и при оформлении.</p>`}
    <form method="post" action="${path}" class="form">
      <input type="hidden" name="legacy" value="${r.id}">
      <input type="hidden" name="sourceVersion" value="${r.version}">
      <input type="hidden" name="sourceStamp" value="${r.sourceStamp}">
      ${r.rule.warehouse&&html`<label>Прежний склад · ${r.rule.warehouse}. Подтвердите склад V2
        <select name="warehouse" required>${choose({'':'Выберите склад',...choices.stores.options},p.warehouse)}</select></label>`}
      <p>Прежняя акция останется без изменений. После переноса условия можно изменить отдельно.</p>
      <button class="btn">Подтвердить перенос</button> <a href="${path}">Отменить</a>
    </form></section>`;
}
function editor(r,choices){
 const p=r?.params||{};
 return html`<section class="panel"><form method="post" action="${path}" class="form">
    ${r&&html`<h2>Изменить акцию</h2>
      <input type="hidden" name="edit" value="${r.id}">
      <input type="hidden" name="version" value="${r.version}">
      <a href="${path}">Отменить</a>`}
    <label>Название<input name="title" value="${r?.title}" required maxlength="120"></label>
    <label>Для кого<select name="kind">${choose({breeder:'Заводчики',owner:'Владельцы',all:'Обе группы'},p.kind)}</select></label>
    <label>Канал продаж<select name="channel">${choose(channels,p.channel)}</select></label>
    <label>Склад выдачи или доставки<select name="warehouse">
      ${choose({'':'Все склады',...choices.stores.options},p.warehouse)}</select></label>
    <label><input type="checkbox" name="first" value="1" ${p.first&&'checked'}> Только первый заказ покупателя</label>
    <label>Уровень прежней программы<select name="legacyTier"><option value="">Без ограничения</option>
      ${choose(choices.tiers,String(p.legacyTier))}</select></label>
    <label>Или уровень V2<input name="tier" value="${p.tier}"></label>
    <div class="two"><label>Первый день<input type="date" name="starts" required value="${r?.since}"></label>
      <label>Последний день включительно<input type="date" name="ends" required value="${r?.until}"></label></div>
    <p>Укажите бренд или артикулы. Если заполнены оба поля, участвуют оба списка.</p>
    <label>Бренды, каждый с новой строки<textarea name="brand">${p.brands?.join('\n')||p.brand}</textarea></label>
    <label>Артикулы через запятую<input name="skus" value="${p.skus?.join(', ')}"></label>
    <label>Исключить артикулы<input name="exclude" value="${p.exclude?.join(', ')}"></label>
    <label>Порог скидки<select name="scope">${choose({items:'Сумма товаров акции',cart:'Вся корзина для процентной скидки'},p.scope)}</select></label>
    <label>Сумма от, ₽<input name="min" type="number" min="0" step="0.01" value="${(p.min||0)/100}"></label>
    <label>Условие<select name="mode">${choose({percent:'Скидка в процентах',bundle:'Товар в подарок',fixed:'Фиксированная цена',gift:'Отдельный подарок'},p.mode)}</select></label>
    <label>Скидка, %<input type="number" name="percent" min="1" max="99" value="${(p.bps||1000)/100}"></label>
    <label>Фиксированная цена, ₽<input name="fixed" inputmode="decimal" value="${p.fixed?p.fixed/100:''}"></label>
    <details ${['gift','bundle'].includes(p.mode)&&'open'}><summary>Настроить подарок</summary>
    <label>Артикул отдельного подарка<input name="giftSku" value="${p.giftSku}"></label>
    <small>При наличии отдельный подарок добавится бесплатно. От него можно отказаться в корзине и при оформлении.</small>
    <label>Купить<input type="number" name="buy" min="1" max="99" value="${p.buy||2}"></label>
    <label>Получить бесплатно<input type="number" name="free" min="1" max="99" value="${p.free||1}"></label>
    <label>Максимум наборов<input type="number" name="repeat" min="1" max="999" value="${p.repeat||99}"></label>
    <label><input type="checkbox" name="mix" value="1" ${p.mix&&'checked'}> Смешивать артикулы</label>
    <label>Расчёт для набора<select name="method">${choose({lowest:'Самые дешёвые во всём наборе',groups:'Самый дешёвый в каждой группе от дорогих к дешёвым'},p.method)}</select></label></details>
    <label><input type="checkbox" name="combine" value="1" ${p.combine&&'checked'}> Совмещать с другими разрешёнными акциями на другие товары</label>
    <label>Приоритет при равной выгоде<input type="number" name="priority" min="0" max="999" value="${p.priority||0}"></label>
    <button class="btn">${r?'Сохранить изменения':'Добавить на стенде'}</button>
  </form></section>`;
}
async function view(db,query){
 const {rows}=await db.query('SELECT *,ends::text AS until,starts::text AS since FROM v2_campaigns ORDER BY id DESC');
 const choices=await options(db);
 const earlier=await legacy(db,choices);
 const ids=[...new Set(rows.flatMap(r=>(r.params.bindings||[]).map(p=>p.id)))];
 const products=await scope.bindings(db,ids);
 for(const row of rows)row.verify=!scope.verified(row.params,products);
 const source=query.legacy!=null;
 const current=source?earlier.find(r=>r.id===id(query.legacy)&&!r.unsupported):rows.find(r=>r.id===id(query.edit));
 return html`<h1>Акции</h1>${source?(current?preview(current,choices):html`<p>Проверьте исходные данные акции. <a href="${path}">К списку акций</a></p>`):editor(current,choices)}
    ${rows.map(r=>html`<section class="panel"><h2>${r.title}</h2>
      <p>${r.since} — ${r.until} · ${r.params.brands?.join(', ')||r.params.brand} ${r.params.skus?.join(', ')} · ${label(r.params)}</p>
      ${r.verify&&html`<p role="alert">Акция не применяется. Проверьте артикул, фасовку и привязку товаров.</p>`}
      ${r.params.min>0&&html`<p>От ${require('../../html').rub(r.params.min/100)} · ${r.params.scope==='cart'?'вся корзина':'товары акции'}</p>`}
      <p>${channels[r.params.channel||'all']}${r.params.first&&' · первый заказ'}
        ${r.params.warehouse&&' · '+(choices.stores.options[r.params.warehouse]||'Склад недоступен')}
        ${r.params.legacyTier&&' · прежний уровень '+(choices.tiers[r.params.legacyTier]||'недоступен')}
        ${r.params.tier&&' · уровень V2 '+r.params.tier}</p>
      ${r.params.exclude?.length>0&&html`<p>Исключения · ${r.params.exclude.join(', ')}</p>`}
      <a href="?edit=${r.id}">Изменить</a>
      <form method="post" action="${path}"><input type="hidden" name="version" value="${r.version}">
      <button class="link" name="${r.enabled?'stop':'resume'}" value="${r.id}">${r.enabled?'Остановить':'Возобновить'}</button></form></section>`)}
    ${earlier.length>0&&html`<section class="panel"><h2>Акции прежней версии</h2>${earlier.map(r=>html`<p>
      ${r.title} · ${r.since} — ${r.until} · ${r.enabled?'Включена':'Остановлена'} ·
      ${rows.some(x=>x.params.sourceOffer===r.id)?'Уже перенесена':r.unsupported?'Нужна ручная сверка условий':html`<a href="?legacy=${r.id}">Проверить и перенести</a>`}</p>`)}</section>`}`;
}
module.exports={parse,save,view};
