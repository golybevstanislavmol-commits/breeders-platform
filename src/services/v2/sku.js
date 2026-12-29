'use strict';

const {ref,zero,variant}=require('../../onec/identity');
const {validDay}=require('../../delivery/runs');
const {cents}=require('../../money');
const {packagePrice}=require('../../onec/wholesale');
const {CatalogError,checkLoss,lossLimit}=require('../../catalogImportGuard');

function ensure(ok, message='Проверьте данные снимка.', status=422) {
  if (!ok) throw Object.assign(new Error(message), {skuStatus:status});
}
function integer(n, max=2147483647) {
  return Number.isSafeInteger(n) && n>0 && n<=max;
}
function parse(s) {
  try {return JSON.parse(s);}
  catch {ensure(false,'Проверьте формат JSON.');}
}

// Опорные условия плана. Источник групп, цен и количества — сервер.
async function price(ctx,{group,breederPrice,ownerPrice}) {
  const amount=group==='owner'?ownerPrice:group==='breeder'?breederPrice:null;
  return integer(amount,99999999999999) ? {purchasable:true,cents:amount} : {purchasable:false,cents:null};
}
async function supply(ctx,{registers,required}) {
  return {publish:registers===3 && required===3};
}
function band(units,low,high){
  return !Number.isSafeInteger(units)||units<0 ? 'Уточняем' :
    units===0 ? 'Под заказ' : units<=low ? 'Мало' : units>=high ? 'Много' : 'В наличии';
}
async function bands(ctx,{units,role,low=3,high=11}) {
  const label=band(units,low,high);
  return ['manager','lead_manager','admin'].includes(role)?{label,units}:{label};
}
async function importState(ctx,{xmlComplete,reappeared,reviewed,missing,hidden}) {
  return {publish:xmlComplete===true,active:xmlComplete===true&&!missing&&!hidden&&(!reappeared||reviewed===true)};
}
async function override(ctx,{manual,changed}) {
  return {updated:changed.filter(f=>!manual.includes(f))};
}

async function config(db,lock=false){
  return (await db.query('SELECT * FROM sku_config WHERE id'+(lock?' FOR UPDATE':''))).rows[0];
}
async function audit(db,actor,action,productId,field){
  const {rows:[r]}=await db.query('UPDATE sku_config SET revision=revision+1 RETURNING revision');
  await db.query(`INSERT INTO sku_history(actor,action,version,product_id,field)
    VALUES($1,$2,$3,$4,$5)`,[actor.id,action,r.revision,productId,field]);
}
async function lockAdmin(db,actor,revision){
  const {rowCount}=await db.query(`SELECT FROM users WHERE id=$1 AND is_admin AND NOT desk_guest
    AND access_epoch=$2 FOR SHARE`,[actor.id,actor.access_epoch]);
  ensure(rowCount,'Нет доступа.',403);
  const cfg=await config(db,true);
  if (revision!=null) ensure(revision===String(cfg.revision),'Настройки изменились. Обновите страницу.',409);
  return cfg;
}
function normalizeCity(name) {
  return name.trim().replace(/\s+/g,' ').replace(/ё/gi,'е').toLowerCase();
}
async function settings(db,actor,body) {
  await lockAdmin(db,actor,body.revision);
  const owner=ref(body.owner),breeder=ref(body.breeder);
  ensure(owner && breeder && owner!==breeder,'Укажите разные GUID видов цен.');
  const low=Number(body.low),high=Number(body.high);
  ensure(integer(low,999998) && integer(high,1000000) && high>low+1,'Укажите две разные границы с промежутком.');
  const cities=parse(body.cities);
  ensure(cities && typeof cities==='object' && !Array.isArray(cities),'Укажите связь городов и складов.');
  const map=Object.create(null);
  for (const [city,key] of Object.entries(cities)){
    const name=normalizeCity(city);
    ensure(name && name.length<=120 && ref(key) && !map[name] && !Object.hasOwn(Object.prototype,name),'Проверьте город или GUID склада.');
    map[name]=ref(key);
  }
  await db.query('UPDATE sku_config SET owner=$1,breeder=$2,low=$3,high=$4,cities=$5',[owner,breeder,low,high,map]);
  await audit(db,actor,'settings');
}

function timestamp(s){
  if(typeof s!=='string'||!validDay(s.slice(0,10))||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(s))return NaN;
  return Date.parse(s+(/Z$|[+-]\d\d:\d\d$/.test(s)?'':'+03:00'));
}

// A complete price slice can leave an individual package without an offer.
// It cannot silently erase a group, or remove a previous offer without a row.
async function priceRecords(cfg,rows,products,previousPrices){
  ensure(Array.isArray(rows) && rows.length,'Пустой регистр цен.');
  const perItem=new Map(),latest=new Map();
  const now=Date.now();
  for(const r of rows){
    const item=ref(r?.Номенклатура_Key),type=ref(r?.ВидЦены_Key);
    ensure(item && type && ['ХарактеристикаЦО_Key','УпаковкаЦО_Key','Упаковка_Key'].every(k=>Object.hasOwn(r,k)&&variant(r[k])));
    if(type!==cfg.owner && type!==cfg.breeder)continue;
    const time=timestamp(r.Period);
    ensure(Number.isFinite(time)&&['string','number'].includes(typeof r.Цена)&&
      /^\d+(?:\.\d+)?$/.test(String(r.Цена).trim())&&Number.isFinite(+r.Цена),'Проверьте величину и период цены.');
    if(time>now)continue;
    const key=[item,type,variant(r.ХарактеристикаЦО_Key),variant(r.УпаковкаЦО_Key)].join('/');
    const old=latest.get(key);
    if(old && old.time>time)continue;
    const conflict=old?.time===time&&(old.conflict||+old.row.Цена!==+r.Цена||variant(old.row.Упаковка_Key)!==variant(r.Упаковка_Key));
    latest.set(key,{time,conflict,row:{...r,Номенклатура_Key:item,ВидЦены_Key:type}});
  }
  for(const {conflict,row} of latest.values()){
    ensure(!conflict,'Для одной фасовки пришли разные цены на один момент.');
    const key=row.Номенклатура_Key;
    if(!perItem.has(key)) perItem.set(key,[]);
    perItem.get(key).push(row);
  }
  const valid=[],explicitZero=new Set();
  for (const p of products){
    const data=perItem.get(p.onec_ref)||[];
    for (const group of ['owner','breeder']){
      const amount=cents(packagePrice(p,data,cfg[group],now));
      const result=await price({}, {group,[group+'Price']:amount});
      if (!result.purchasable){
        const matching=data.filter(r=>r.ВидЦены_Key===cfg[group]&&variant(r.ХарактеристикаЦО_Key)===variant(p.onec_variant));
        const exact=matching.filter(r=>variant(r.УпаковкаЦО_Key)===p.onec_pack);
        const basis=exact.length?exact:matching.filter(r=>[zero,p.baseUnit].includes(variant(r.УпаковкаЦО_Key)));
        if(basis.length){
          ensure(basis.every(r=>+r.Цена===0),'Некорректная стоимость или единица измерения фасовки.');
          explicitZero.add(p.id+'/'+cfg[group]);
        }
        continue;
      }
      valid.push({id:p.id,kind:cfg[group],item:p.onec_ref,variant:p.onec_variant||zero,
        pack:p.onec_pack,units:p.onec_units,cents:result.cents});
    }
  }

  for (const type of [cfg.owner,cfg.breeder]){
    const previous=previousPrices.filter(x=>x.price_type===type);
    const current=new Set(valid.filter(x=>x.kind===type).map(x=>x.id));
    ensure(current.size,'В снимке нужны действующие цены обеих групп.');
    ensure(previous.every(x=>current.has(x.product_id)||explicitZero.has(x.product_id+'/'+type)),
      'Прежняя цена отсутствует. Проверьте полноту данных или передайте явное обнуление.');
    checkLoss('Проверка цен',previous.length,previous.filter(x=>current.has(x.product_id)).length,lossLimit());
  }
  return valid;
}
async function writePrices(db,valid,version){
  await db.query('DELETE FROM sku_prices');
  await db.query(`INSERT INTO sku_prices(product_id,price_type,item,variant,pack,coefficient,cents,version)
    SELECT id,kind,item,variant,pack,units,cents,$2 FROM jsonb_to_recordset($1) AS p
    (id integer,kind uuid,item uuid,variant uuid,pack uuid,units integer,cents bigint)`,
    [JSON.stringify(valid),version]);
}

const versions={prices:'price_version',stock:'stock_version',xml:'xml_version'};
async function prepare(db,actor,packet,revision,control){
  const cfg=await lockAdmin(db,actor,revision);
  const {complete,unpack}=require('./skuOdata');
  ensure(complete(packet)&&packet.complete===true&&integer(packet.version)&&
    typeof packet.type==='string'&&(packet.type==='ut'||Object.hasOwn(versions,packet.type)));
  const types=packet.type==='ut'?['prices','stock']:[packet.type];
  ensure(types.every(type=>packet.version>cfg[versions[type]]),'Эта версия уже принята или устарела.',409);
  const {rows:products}=await db.query(`SELECT * FROM products
    WHERE onec_ref IS NOT NULL ORDER BY id FOR UPDATE`);
  ensure(products.length && products.every(p=>ref(p.onec_ref)&&ref(p.onec_pack)&&integer(p.onec_units)&&!p.onec_issue),
    'Нужны проверенные связи фасовок с 1С.');
  const data=packet.type==='ut'?unpack(packet,products,cfg):packet;
  try{
    const prices=types.includes('prices')?await priceRecords(cfg,data.rows,packet.type==='ut'?data.products:products,
      (await db.query('SELECT product_id,price_type FROM sku_prices')).rows):null;
    const stocks=types.includes('stock')?await require('./skuStock').records(db,data,products,cfg,packet.type==='ut'):null;
    const result={cfg,prices,stocks,types,products,names:packet.type==='ut'?data.names:null};
    result.control=require('./skuControl').reconcile(control,packet,result);
    return result;
  }catch(e){
    if(e instanceof CatalogError)ensure(false,e.message);
    throw e;
  }
}
async function preview(db,actor,packet,revision,control){
  ensure(packet?.type!=='xml','Для сверки цен и остатков выберите снимок УТ.');
  return prepare(db,actor,packet,revision,control);
}
async function publish(db,actor,packet,revision,control){
  const {prices,stocks,types,products}=await prepare(db,actor,packet,revision,control);
  if(prices)await writePrices(db,prices,packet.version);
  if(stocks)await require('./skuStock').write(db,stocks,packet.version);
  if(packet.type==='xml'){
    try{await require('./skuContent').applyXml(db,packet,products);}
    catch(e){
      if(e instanceof CatalogError)ensure(false,e.message);
      throw e;
    }
  }
  await db.query('UPDATE sku_config SET '+types.map(t=>versions[t]+'=$1').join(','),[packet.version]);
  await audit(db,actor,packet.type);
}
module.exports={priceRecords,ensure,integer,timestamp,parse,price,supply,bands,band,importState,override,config,settings,preview,publish,lockAdmin,audit};
