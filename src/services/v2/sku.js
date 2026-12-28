'use strict';

const {ref,zero}=require('../../onec/identity');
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

async function priceSnapshot(db,cfg,packet,products){
  const rows=packet.rows;
  ensure(Array.isArray(rows) && rows.length,'Пустой регистр цен.');
  const perItem=new Map();
  for (const r of rows){
    const item=ref(r?.Номенклатура_Key);
    ensure(item && ref(r.ВидЦены_Key) && ['ХарактеристикаЦО_Key','УпаковкаЦО_Key','Упаковка_Key'].every(k=>Object.hasOwn(r,k)));
    if(!perItem.has(item)) perItem.set(item,[]);
    perItem.get(item).push({...r,Номенклатура_Key:item,ВидЦены_Key:ref(r.ВидЦены_Key)});
  }
  const valid=[];
  const now=Date.now();
  for (const p of products){
    const data=perItem.get(p.onec_ref)||[];
    for (const group of ['owner','breeder']){
      const amount=cents(packagePrice(p,data,cfg[group],now));
      const result=await price({}, {group,[group+'Price']:amount});
      if (!result.purchasable) continue;
      valid.push({id:p.id,kind:cfg[group],item:p.onec_ref,variant:p.onec_variant||zero,
        pack:p.onec_pack,units:p.onec_units,cents:result.cents});
    }
  }
  ensure(valid.length,'В снимке нет цен по известным артикулам и видам цен.');
  const old=await db.query('SELECT product_id,price_type FROM sku_prices');
  for (const type of [cfg.owner,cfg.breeder]){
    const previous=old.rows.filter(x=>x.price_type===type);
    const current=new Set(valid.filter(x=>x.kind===type).map(x=>x.id));
    checkLoss('Проверка цен',previous.length,previous.filter(x=>current.has(x.product_id)).length,lossLimit());
  }
  await db.query('DELETE FROM sku_prices');
  await db.query(`INSERT INTO sku_prices(product_id,price_type,item,variant,pack,coefficient,cents,version)
    SELECT id,kind,item,variant,pack,units,cents,$2 FROM jsonb_to_recordset($1) AS p
    (id integer,kind uuid,item uuid,variant uuid,pack uuid,units integer,cents bigint)`,
    [JSON.stringify(valid),packet.version]);
}

const versions={prices:'price_version',stock:'stock_version',xml:'xml_version'};
async function publish(db,actor,packet,revision){
  const cfg=await lockAdmin(db,actor,revision);
  ensure(packet?.complete===true && !packet.nextLink && typeof packet.type==='string' && Object.hasOwn(versions,packet.type) && integer(packet.version));
  const key=versions[packet.type];
  ensure(packet.version>cfg[key],'Эта версия уже принята или устарела.',409);
  const {rows:products}=await db.query(`SELECT * FROM products
    WHERE onec_ref IS NOT NULL ORDER BY id FOR UPDATE`);
  ensure(products.length && products.every(p=>ref(p.onec_ref)&&ref(p.onec_pack)&&integer(p.onec_units)&&!p.onec_issue),
    'Нужны проверенные связи фасовок с 1С.');
  try {
    if (packet.type==='prices') await priceSnapshot(db,cfg,packet,products);
    if (packet.type==='stock') await require('./skuStock').snapshot(db,packet,products);
    if (packet.type==='xml') await require('./skuContent').applyXml(db,packet,products);
  } catch(e) {
    if(e instanceof CatalogError) ensure(false,e.message);
    throw e;
  }
  await db.query(`UPDATE sku_config SET ${key}=$1`,[packet.version]);
  await audit(db,actor,packet.type);
}
module.exports={ensure,integer,parse,price,supply,bands,band,importState,override,config,settings,publish,lockAdmin,audit};
