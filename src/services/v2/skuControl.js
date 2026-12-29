'use strict';
const {ref,variant}=require('../../onec/identity');
const {moscowDay}=require('../../delivery/runs');
const {sample}=require('./skuStock');
const {ensure,parse,priceRecords,integer}=require('./sku');

// The reference is a separate, local report of final prices and sellable
// packs. It never supplies values for the warehouse or the price list.
const key=(item,characteristic,pack)=>[ref(item),variant(characteristic),ref(pack)].join('/');
const shape=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));

function reconcile(text,packet,{cfg,products,prices,stocks}){
  if(text==null||typeof text==='string'&&!text.trim())return null;
  ensure(packet.type==='ut'&&typeof text==='string','Контрольная ведомость применима к совместному снимку УТ.');
  const control=parse(text);
  const day=moscowDay();
  ensure(shape(control,['version','day','owner','breeder','rows'])&&control.version===packet.version&&
    control.day===day&&ref(control.owner)===cfg.owner&&ref(control.breeder)===cfg.breeder,
    'Сверьте версию, дату по Москве и виды цен в контрольной ведомости.');
  ensure(Array.isArray(control.rows)&&control.rows.length===products.length,
    'Нужна одна контрольная строка на каждую фасовку.');
  const rows=new Map();
  for(const r of control.rows){
    ensure(shape(r,['item','variant','pack','units','owner','breeder','stock'])&&
      ref(r.item)&&ref(r.pack)&&typeof r.variant==='string'&&r.variant&&variant(r.variant),
      'Укажите GUID номенклатуры, характеристики и упаковки для каждой строки.');
    const id=key(r.item,r.variant,r.pack);
    ensure(!rows.has(id),'В контрольной ведомости повторяется фасовка.');
    rows.set(id,r);
  }
  const pricesById=new Map(prices.map(p=>[p.id+'/'+p.kind,p.cents]));
  const warehouses=[...new Set(stocks.map(s=>s.warehouse))];
  const expected=new Map();
  for(const p of products){
    const id=key(p.onec_ref,p.onec_variant,p.onec_pack);
    const row=rows.get(id);
    ensure(row&&row.units===p.onec_units,'Сверьте привязку и коэффициент фасовки № '+p.id+'.');
    rows.delete(id);
    for(const group of ['owner','breeder']){
      const value=pricesById.get(p.id+'/'+cfg[group])??null;
      ensure(row[group]===value,'Расхождение цены для группы «'+(group==='owner'?'Владельцы':'Заводчики')+'» у фасовки № '+p.id+'.');
    }
    ensure(shape(row.stock,warehouses),'Сверьте список складов у фасовки № '+p.id+'.');
    expected.set(p.id,row.stock);
  }
  // Unlike the on-screen sample this comparison must include every pack.
  const stock=sample(products,stocks,day,Infinity);
  for(const {product,warehouse,qty} of stock){
    const counts=expected.get(product.id);
    ensure(counts[warehouse]===qty,'Расхождение доступного количества для фасовки № '+product.id+' на складе '+warehouse+'.');
    delete counts[warehouse];
  }
  ensure([...expected.values()].every(x=>Object.keys(x).length===0),'Получены остатки не по всем складам.');
  return {packs:products.length,prices:products.length*2,stocks:stock.length};
}

// A separate read-only exercise for two anonymised files. The statement selects
// the scope, but no price or stock in it participates in the calculation.
async function checkSample(exportData,statement){
  const {complete,unpack}=require('./skuOdata');
  const {calculate}=require('./skuStock');
  ensure(typeof exportData==='string'&&typeof statement==='string'&&statement.trim(),
    'Нужны выгрузка УТ и контрольная ведомость.');
  const packet=parse(exportData),control=parse(statement);
  ensure(complete(packet)&&packet.type==='ut'&&packet.complete===true&&integer(packet.version),
    'Нужен полный совместный снимок УТ.');
  const owner=ref(control?.owner),breeder=ref(control?.breeder);
  ensure(owner&&breeder&&owner!==breeder,'Укажите два разных вида цен в ведомости.');
  ensure(Array.isArray(control.rows)&&control.rows.length,'Нет фасовок для сверки.');
  const cfg={owner,breeder};
  const products=control.rows.map((row,i)=>{
    ensure(ref(row?.item)&&ref(row.pack)&&row.variant&&variant(row.variant)&&integer(row.units,1000000),
      'Проверьте строку ведомости № '+(i+1)+'.');
    return {id:i+1,onec_ref:ref(row.item),onec_variant:variant(row.variant),onec_pack:ref(row.pack),onec_units:row.units};
  });
  const data=unpack(packet,products,cfg);
  // Verify the matrix before expanding the warehouse × package pairs.
  ensure(data.warehouses.length&&control.rows.every(r=>shape(r.stock,data.warehouses)),
    'Нужны остатки по каждому складу, включая нулевые.');
  const prices=await priceRecords(cfg,data.rows,data.products,[]);
  const stocks=await calculate(data,products,true,[]);
  return reconcile(statement,packet,{cfg,products,prices,stocks});
}
module.exports={reconcile,checkSample};
